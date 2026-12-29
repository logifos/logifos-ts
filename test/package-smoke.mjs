import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkBrowser } from "./browser-smoke.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactDirectory = join(repo, "vendor/logifos-wasm");
assert.ok(existsSync(join(artifactDirectory, "receipt.json")),
  "Place the verified WASM artifact at vendor/logifos-wasm before running the package smoke");
const scratch = mkdtempSync(join(tmpdir(), "logifos-package-"));
const consumer = join(scratch, "consumer");
mkdirSync(consumer);
const env = { ...process.env, npm_config_cache: process.env.npm_config_cache ?? join(scratch, "npm-cache") };
const npmCommand = process.env.npm_execpath ? process.execPath : "npm";
const npmPrefix = process.env.npm_execpath ? [process.env.npm_execpath] : [];
const npm = (args, cwd) => execFileSync(npmCommand, [...npmPrefix, ...args], {
  cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
});
const [pack] = JSON.parse(npm(["pack", "--json", "--pack-destination", scratch], repo));
const modules = ["auto", "browser", "config", "errors", "explorer", "index", "integrity", "node", "pin", "png", "public", "runtime", "types", "verify"];
const artifactTargets = ["nodejs", "web"];
const artifactFiles = ["LICENSE.txt", "THIRD-PARTY-LICENSES.txt", "index.d.ts", "index.js",
  "logifos.d.ts", "logifos.js", "logifos_bg.wasm", "logifos_bg.wasm.d.ts", "package.json"];
const expected = ["LICENSE.txt", "README.md", "package.json",
  "dist/logifos.js", "dist/logifos.d.ts",
  ...modules.flatMap(name => [`dist/${name}.js`, `dist/${name}.d.ts`]),
  "vendor/logifos-wasm/receipt.json",
  ...artifactTargets.flatMap(target => artifactFiles.map(name => `vendor/logifos-wasm/${target}/${name}`))];
assert.deepEqual(pack.files.map(file => file.path).sort(), expected.sort());
writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }));
npm(["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
  "--package-lock=false", join(scratch, pack.filename)], consumer);
const installedArtifact = join(consumer, "node_modules/logifos/vendor/logifos-wasm");
writeFileSync(join(consumer, "check.mjs"), `
import * as api from "logifos";
import * as nodeApi from "logifos/node";
import * as browserApi from "logifos/browser";
import assert from "node:assert/strict";
import { runtimeCases } from ${JSON.stringify(pathToFileURL(join(repo, "test/runtime-cases.mjs")).href)};
assert.equal(api.initialize, nodeApi.initialize);
await runtimeCases(api, browserApi, ${JSON.stringify(installedArtifact)}, ${JSON.stringify(scratch)});
`);
execFileSync(process.execPath, ["--test", join(consumer, "check.mjs")], { cwd: consumer, env, stdio: "inherit" });

writeFileSync(join(consumer, "check.mts"), `
import { initialize, LogifosError, svgSha256, verifyReceipt, type Capabilities, type ParsedFormula, type SvgResult, type ContractIdentity } from "logifos";
import { initialize as browserInitialize } from "logifos/browser";
import { typeset } from "logifos/auto";
import { mountExplorer, nodeTree, speechSegments, subtreeSpeech, type ExplorerController, type ExplorerNode } from "logifos/explorer";
const runtime = await initialize({ artifactDirectory: "./artifact" });
const capabilities: Capabilities = await runtime.negotiate();
const contract: ContractIdentity = { origin: "example", revision: "0".repeat(40), schema_path: "formula.json", sha256: "0".repeat(64) };
const parsed: Promise<ParsedFormula> = runtime.parse("<math><mi>x</mi></math>");
const rendered: Promise<SvgResult> = runtime.render({}, contract, { fonts: [{ id: "Example", bytes: new Uint8Array([1]) }] });
const fromSource: Promise<SvgResult> = runtime.renderMathml("<math><mi>x</mi></math>");
const fromLatex: Promise<ParsedFormula> = runtime.parseLatex("x + 1");
const renderedLatex: Promise<SvgResult> = runtime.renderLatex("x + 1");
const outcomes = runtime.renderMany(["<math/>"], { fonts: [{ id: "Example", bytes: new Uint8Array([1]) }] });
const svg = {} as SVGSVGElement;
const explorer: ExplorerController = mountExplorer(svg, { speech: false, start: "n" });
const tree: ExplorerNode | null = nodeTree(svg);
const segments: Map<string, string> = speechSegments("<speak><mark name=\\"n\\"/>x</speak>");
const words: string = subtreeSpeech(segments, "n");
const moved: string = explorer.move("ArrowDown");
const digest: Promise<string> = svgSha256("<svg/>");
const verified: Promise<boolean> = rendered.then(verifyReceipt);
// @ts-expect-error the explorer mounts on an SVG element
mountExplorer({} as HTMLElement);
// @ts-expect-error verifyReceipt takes a render result
void verifyReceipt("<svg/>");
void explorer; void tree; void words; void moved; void digest; void verified;
void typeset({ runtime, font: { bytes: new Uint8Array([1]) } });
void typeset({ artifactUrl: "https://example.invalid/wasm/", font: { url: "https://example.invalid/font.ttf" }, mode: "annotate" });
// @ts-expect-error parseLatex takes the LaTeX source as a string
void runtime.parseLatex(42);
// @ts-expect-error a batch item is a parse or render envelope
void runtime.batch([{ op: "negotiate" }]);
void rendered;
void fromSource;
void fromLatex;
void renderedLatex;
void outcomes;
void parsed;
void capabilities;
void LogifosError;
void browserInitialize({ artifactUrl: "https://example.invalid/wasm/" });
void initialize();
void initialize({});
// @ts-expect-error artifactDirectory must be a path or URL
void initialize({ artifactDirectory: 42 });
// @ts-expect-error font bytes must be a Uint8Array
runtime.negotiate({ fonts: [{ id: "Example", bytes: "abc" }] });
// @ts-expect-error no PDF output
runtime.render({}, contract, {}, "pdf");
// @ts-expect-error renderMathml takes the MathML source as a string
void runtime.renderMathml(42);
// @ts-expect-error the pinned contract is never null
capabilities.formula_contract = null;
// @ts-expect-error a render returns the document only, no metrics
rendered.then(value => value.metrics);
`);
writeFileSync(join(consumer, "browser.mts"), `
import { initialize } from "logifos";
import { typeset } from "logifos/auto";
void initialize({ artifactUrl: "https://example.invalid/wasm/" });
void typeset({ artifactUrl: "https://example.invalid/wasm/", font: { url: "https://example.invalid/font.ttf" } });
// @ts-expect-error browser declarations do not accept filesystem locations
initialize({ artifactDirectory: "./artifact" });
`);
for (const browser of [false, true]) {
  const config = join(consumer, browser ? "tsconfig.browser.json" : "tsconfig.json");
  writeFileSync(config, JSON.stringify({ compilerOptions: {
    target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext",
    strict: true, noEmit: true, types: [], ...(browser ? { customConditions: ["browser"] } : {}),
  }, files: [browser ? "browser.mts" : "check.mts"] }));
  execFileSync(process.execPath, [join(repo, "node_modules/typescript/bin/tsc"), "--project", config],
    { cwd: consumer, env, stdio: "inherit" });
}

// Traverse the installed browser dependency graph, checking every reachable module.
const dist = join(consumer, "node_modules/logifos/dist");
const visited = new Set();
function inspectBrowser(name) {
  if (visited.has(name)) return;
  visited.add(name);
  const source = readFileSync(join(dist, name), "utf8");
  assert.doesNotMatch(source, /(?:node:|\brequire\s*\(|\bprocess\.|\bBuffer\b)/);
  for (const [, specifier] of source.matchAll(/(?:from\s*|import\s*)["']([^"']+)["']/g)) {
    assert.ok(specifier.startsWith("./"), `Unexpected browser dependency ${specifier}`);
    inspectBrowser(specifier.slice(2));
  }
}
inspectBrowser("browser.js");
inspectBrowser("auto.js");
inspectBrowser("explorer.js");
inspectBrowser("logifos.js");
assert.ok(visited.size >= 5);
assert.ok(!readdirSync(dist).some(name => name.endsWith(".wasm")));
console.log(`Installed declarations and browser dependency graph passed; ${pack.files.length} package files`);
if (process.argv.includes("--browser")) await checkBrowser(consumer, scratch, installedArtifact, {
  font: process.env.LOGIFOS_TEST_FONT ? readFileSync(process.env.LOGIFOS_TEST_FONT) : undefined,
  nodeResults: JSON.parse(readFileSync(join(scratch, "corpus-node.json"), "utf8")),
});
