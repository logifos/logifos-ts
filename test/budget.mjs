#!/usr/bin/env node
// Budgets that keep the npm package fast and small, enforced by the package
// gate after the transport checks: a cold-start ceiling and package-size
// ceilings, so growth is a red gate, not a discovery.
//
//   LOGIFOS_TEST_FONT=/abs/STIXTwoMath-Regular.ttf node test/budget.mjs
//
// Cold start: a fresh Node process imports the package, verifies the bundled
// artifact (its receipt), initializes the WASM runtime and renders one fixed
// MathML document through the grading font. The budgeted number is the
// median over `LOGIFOS_BUDGET_RUNS` processes (default 7) of the time
// measured inside each process from its first import to the rendered SVG;
// Node's own start-up (the wall time of the process) is reported beside it
// and not budgeted. Sizes come from `npm pack --dry-run --json`: the tarball,
// the vendored `logifos_bg.wasm` (each target's; the receipt pins them) and
// the JS entries under dist/. Thresholds live in test/budget.json and move
// only deliberately, in a pull request that says why.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const budgets = JSON.parse(readFileSync(join(repo, "test/budget.json"), "utf8"));
const runs = Number(process.env.LOGIFOS_BUDGET_RUNS ?? budgets.cold_start_runs ?? 7);
const source = "<math display=\"block\"><mrow><mfrac><mrow><mo>-</mo><mi>b</mi><mo>&#177;</mo><msqrt><msup><mi>b</mi><mn>2</mn></msup><mo>-</mo><mn>4</mn><mi>a</mi><mi>c</mi></msqrt></mrow><mrow><mn>2</mn><mi>a</mi></mrow></mfrac></mrow></math>";

assert.ok(existsSync(join(repo, "vendor/logifos-wasm/receipt.json")),
  "Place the verified WASM artifact at vendor/logifos-wasm before measuring the budgets");
assert.ok(existsSync(join(repo, "dist/index.js")), "Build the package (npm run build) before measuring the budgets");
assert.ok(process.env.LOGIFOS_TEST_FONT, "Set LOGIFOS_TEST_FONT to a math font file: the cold start renders through a real face");

// One cold consumer: everything from the first import to the first SVG.
const consumer = `
  const { performance } = await import("node:perf_hooks");
  const { readFile } = await import("node:fs/promises");
  const start = performance.now();
  const { initialize } = await import("logifos");
  const runtime = await initialize();
  const bytes = new Uint8Array(await readFile(process.env.LOGIFOS_TEST_FONT));
  const { svg } = await runtime.renderMathml(${JSON.stringify(source)}, {
    fonts: [{ id: "Grading", bytes }], fallback_order: ["Grading"], font_size_px: 24, display: "block" });
  if (!svg.startsWith("<svg")) throw new Error("no svg");
  process.stdout.write(JSON.stringify({ ms: performance.now() - start, svg_bytes: svg.length }));
`;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

function coldStart() {
  const inside = [];
  const wall = [];
  let svgBytes = 0;
  for (let run = 0; run < runs; run += 1) {
    const start = performance.now();
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", consumer], {
      cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
    });
    wall.push(performance.now() - start);
    if (child.status !== 0) throw new Error(`the cold consumer failed (run ${run + 1})`);
    const report = JSON.parse(child.stdout);
    inside.push(report.ms);
    svgBytes = report.svg_bytes;
  }
  return { runs, inside_ms: inside, median_ms: median(inside), wall_median_ms: median(wall), svg_bytes: svgBytes };
}

function sizes() {
  // Under `npm run` the cli is npm_execpath; on a bare shell, `npm` on PATH.
  const npmCommand = process.env.npm_execpath ? process.execPath : "npm";
  const npmPrefix = process.env.npm_execpath ? [process.env.npm_execpath] : [];
  const [pack] = JSON.parse(execFileSync(npmCommand,
    [...npmPrefix, "pack", "--dry-run", "--json", "--ignore-scripts"],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
  return pack;
}

function measure(pack) {
  const wasm = pack.files.filter((file) => /^vendor\/logifos-wasm\/[^/]+\/logifos_bg\.wasm$/.test(file.path));
  assert.equal(wasm.length, 2, "one logifos_bg.wasm per target (nodejs, web)");
  const js = pack.files.filter((file) => /^dist\/.*\.js$/.test(file.path));
  return {
    tarball_bytes: pack.size,
    unpacked_bytes: pack.unpackedSize,
    wasm_bytes: Math.max(...wasm.map((file) => file.size)),
    dist_js_bytes: js.reduce((sum, file) => sum + file.size, 0),
    dist_largest_js_bytes: Math.max(...js.map((file) => file.size)),
  };
}

const cold = coldStart();
const pack = sizes();
const size = measure(pack);
const checks = [
  ["cold_start_ms", cold.median_ms, budgets.cold_start_ms, "ms"],
  ["tarball_bytes", size.tarball_bytes, budgets.tarball_bytes, "bytes"],
  ["wasm_bytes", size.wasm_bytes, budgets.wasm_bytes, "bytes"],
  ["dist_js_bytes", size.dist_js_bytes, budgets.dist_js_bytes, "bytes"],
];
const exceeded = checks.filter(([, measured, ceiling]) => measured > ceiling);
console.log(JSON.stringify({
  budgets_file: "test/budget.json",
  cold_start: {
    median_ms: Number(cold.median_ms.toFixed(1)),
    runs_ms: cold.inside_ms.map((ms) => Number(ms.toFixed(1))),
    wall_median_ms: Number(cold.wall_median_ms.toFixed(1)),
    svg_bytes: cold.svg_bytes,
  },
  sizes: size,
  checks: checks.map(([name, measured, ceiling, unit]) => ({
    name, measured: name === "cold_start_ms" ? Number(measured.toFixed(1)) : measured, ceiling, unit,
    pass: measured <= ceiling,
  })),
}, null, 2));
if (exceeded.length) {
  for (const [name, measured, ceiling, unit] of exceeded) {
    const value = name === "cold_start_ms" ? measured.toFixed(1) : measured;
    console.error(`budget exceeded: ${name} ${value} ${unit} over the ceiling ${ceiling} (test/budget.json moves only deliberately, in a pull request that says why)`);
  }
  process.exit(1);
}
