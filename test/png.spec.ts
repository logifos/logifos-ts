import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { MissingDependencyError, PngError, svgToPng, toPng } from "../src/index.js";
import * as browserEntry from "../src/browser.js";
import * as nodeEntry from "../src/node.js";
import type { PngOptions, PngProfile, PngResult, SvgResult } from "../src/types.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10px" height="10px" viewBox="0 0 10 10">'
  + '<rect width="10" height="10" fill="#000000"/></svg>';
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const contract = {
  origin: "https://github.com/plurimath/plurimath-rs",
  revision: "1b814417eca56434b3b47762617217d9a6b80475",
  schema_path: "plurimath-facade/src/model.rs",
  sha256: "6fc084ad002863b5910b556b8a18b3ebf666b147b8a4d700202460fa3402e7e1",
};
const receipt = {
  svg_sha256: createHash("sha256").update(svg, "utf8").digest("hex"),
  engine_version: "0.1.2",
  fonts: [{ id: "stix", sha256: "ab".repeat(32), face_index: 0 }],
  formula_contract: contract,
};

const library = process.env.LOGIFOS_SVGPNG_LIBRARY;
const available = typeof library === "string" && library.length > 0 && existsSync(library);

// The native cases run through the svgpng library named by LOGIFOS_SVGPNG_LIBRARY.
const native = (name: string, body: (t: TestContext, options: PngOptions) => Promise<void>) =>
  it(name, async (t) => {
    if (!available || library === undefined) {
      t.skip(library === undefined || library === ""
        ? "set LOGIFOS_SVGPNG_LIBRARY to an svgpng native library"
        : `the svgpng native library is not a file: ${library}`);
      return;
    }
    const options = { library };
    try {
      // The library may be present but lack the complete svgpng ABI (the shim functions).
      await svgToPng(svg, options);
    } catch (error) {
      if (error instanceof MissingDependencyError && error.message.startsWith("Cannot load the svgpng native library ABI")) {
        t.skip(error.message);
        return;
      }
      throw error;
    }
    await body(t, options);
  });

describe("PNG conversion through svgpng", () => {
  native("converts an SVG document to PNG bytes at its viewport", async (_t, options) => {
    const result: PngResult = await svgToPng(svg, options);

    assert.ok(result.png instanceof Uint8Array);
    assert.deepEqual(Array.from(result.png.subarray(0, 8)), pngSignature);
    assert.deepEqual([result.width, result.height], [10, 10]);
  });

  native("carries svgpng's profile: scale and dimensions", async (_t, options) => {
    const scaled = await svgToPng(svg, { ...options, profile: { scale: "2" } });
    assert.deepEqual([scaled.width, scaled.height], [20, 20]);

    const sized = await svgToPng(svg, { ...options, profile: { width: 30, height: 30 } });
    assert.deepEqual([sized.width, sized.height], [30, 30]);
  });

  native("resolves the viewport from the root dimensions and viewBox exactly", async (_t, options) => {
    const viewBoxOnly = await svgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#000"/></svg>',
      options);
    assert.deepEqual([viewBoxOnly.width, viewBoxOnly.height], [20, 10]);

    // 5 x (10/20) = 2.5 rounds half up to 3.
    const widthOnly = await svgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#000"/></svg>',
      { ...options, profile: { width: 5 } });
    assert.deepEqual([widthOnly.width, widthOnly.height], [5, 3]);

    const physical = await svgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="50%"><rect width="96" height="75" fill="#000"/></svg>',
      options);
    assert.deepEqual([physical.width, physical.height], [96, 75]);
  });

  native("converts a render result through toPng", async (_t, options) => {
    const result: SvgResult = { svg, receipt };
    const png = await toPng(result, options);

    assert.ok(png.png instanceof Uint8Array);
    assert.deepEqual(Array.from(png.png.subarray(0, 8)), pngSignature);
    assert.deepEqual([png.width, png.height], [10, 10]);
  });

  native("surfaces svgpng statuses as typed errors", async (_t, options) => {
    await assert.rejects(svgToPng('<svg href="file:///tmp/x"/>', options), (error: unknown) =>
      error instanceof PngError && error.code === "FORBIDDEN_REFERENCE" && error.status === 7);

    await assert.rejects(svgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10px" height="10px"><text x="1" y="5">A</text></svg>',
      options), (error: unknown) => error instanceof PngError && error.code === "FONT" && error.status === 5);
  });

  native("validates root dimensions, viewBox and output limits", async (_t, options) => {
    await assert.rejects(svgToPng('<svg width="1em" height="10"/>', options),
      (error: unknown) => error instanceof PngError && error.code === "PROFILE");
    await assert.rejects(svgToPng('<svg width="32769" height="1"/>', options),
      (error: unknown) => error instanceof PngError && error.code === "LIMIT");
    await assert.rejects(svgToPng('<svg viewBox="0 0 20"/>', options),
      (error: unknown) => error instanceof PngError && error.code === "PROFILE");
    await assert.rejects(svgToPng(svg, { ...options, profile: { scale: "2000" } }),
      (error: unknown) => error instanceof PngError && error.code === "LIMIT");
    await assert.rejects(svgToPng(svg, { ...options, profile: { width: 8001, height: 8000 } }),
      (error: unknown) => error instanceof PngError && error.code === "LIMIT");

    const zeroViewBox = await svgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 10"><rect width="1" height="1" fill="#000"/></svg>',
      options);
    assert.deepEqual([zeroViewBox.width, zeroViewBox.height], [300, 150]);
  });
});

describe("PNG conversion validation", () => {
  it("is exported from the Node entries, not the browser entry", () => {
    assert.equal(typeof svgToPng, "function");
    assert.equal(typeof toPng, "function");
    assert.equal(nodeEntry.svgToPng, svgToPng);
    assert.equal(nodeEntry.toPng, toPng);
    assert.equal("svgToPng" in browserEntry, false);
    assert.equal("toPng" in browserEntry, false);
  });

  it("reports a missing svgpng native library as a typed error", async () => {
    await assert.rejects(svgToPng(svg, { library: join(tmpdir(), "missing-svgpng-native.dylib") }),
      (error: unknown) => error instanceof MissingDependencyError &&
        error.code === "MISSING_DEPENDENCY" &&
        /svgpng native library/.test(error.message));
  });

  it("accepts only svgpng's profile keys and shapes", async () => {
    const invalid: Array<[unknown, string]> = [
      [null, "PROFILE"],
      [[], "PROFILE"],
      [true, "PROFILE"],
      [{ unknown: 1 }, "PROFILE"],
      [{ width: 0 }, "PROFILE"],
      [{ width: -1 }, "PROFILE"],
      [{ width: 1.5 }, "PROFILE"],
      [{ width: "20" }, "PROFILE"],
      [{ height: Number.NaN }, "PROFILE"],
      [{ height: Number.POSITIVE_INFINITY }, "PROFILE"],
      [{ width: 32_769 }, "LIMIT"],
      [{ height: 32_769 }, "LIMIT"],
      [{ scale: 1 }, "PROFILE"],
      [{ scale: "" }, "PROFILE"],
      [{ scale: "0" }, "PROFILE"],
      [{ scale: "-1" }, "PROFILE"],
      [{ scale: "NaN" }, "PROFILE"],
      [{ scale: "Infinity" }, "PROFILE"],
      [{ scale: "1/2" }, "PROFILE"],
      [{ scale: "1e2" }, "PROFILE"],
      [{ scale: " 2 " }, "PROFILE"],
      [{ width: 10, scale: "2" }, "PROFILE"],
      [{ height: 10, scale: "2" }, "PROFILE"],
      [{ background: null }, "PROFILE"],
      [{ background: true }, "PROFILE"],
      [{ background: "red" }, "PROFILE"],
      [{ background: "#fff" }, "PROFILE"],
      [{ background: "#1234567" }, "PROFILE"],
      [{ background: "#zz1122" }, "PROFILE"],
      [{ background: "Transparent" }, "PROFILE"],
    ];
    for (const [profile, code] of invalid) {
      await assert.rejects(svgToPng(svg, { profile: profile as PngProfile }),
        (error: unknown) => error instanceof PngError && error.code === code);
    }
  });

  it("rejects a profile dimension above the limit before loading the library", async () => {
    await assert.rejects(svgToPng(svg, { profile: { width: 32_769 } }),
      (error: unknown) => error instanceof PngError && error.code === "LIMIT");
  });

  it("validates the SVG input before loading the library", async () => {
    await assert.rejects(svgToPng("<!DOCTYPE svg><svg/>"),
      (error: unknown) => error instanceof PngError && error.code === "FORBIDDEN_REFERENCE");
    await assert.rejects(svgToPng("<!--open"),
      (error: unknown) => error instanceof PngError && error.code === "INPUT");
    await assert.rejects(svgToPng(new Uint8Array([0xff])),
      (error: unknown) => error instanceof PngError && error.code === "INPUT");
    await assert.rejects(svgToPng("<svg>\u0000</svg>"),
      (error: unknown) => error instanceof PngError && error.code === "INPUT");
    await assert.rejects(svgToPng(42 as unknown as string),
      (error: unknown) => error instanceof PngError && error.code === "INPUT");
  });

  it("rejects a value that is not an SvgResult", async () => {
    await assert.rejects(toPng("<svg/>" as unknown as SvgResult),
      (error: unknown) => error instanceof PngError && error.code === "INPUT");
  });

  it("accepts profile keys and valid dimensions only as svgpng defines them", async () => {
    // Without a library the valid profile still fails at the dependency, not validation.
    for (const profile of [
      { width: 1 },
      { height: 1 },
      { width: 32768, height: 1 },
      { scale: ".5" },
      { scale: "+2" },
      { background: "transparent" },
      { background: "#80402080" },
      {},
    ] satisfies PngProfile[]) {
      await assert.rejects(svgToPng(svg, { profile, library: join(tmpdir(), "missing-svgpng-native.dylib") }),
        (error: unknown) => error instanceof MissingDependencyError);
    }
  });
});
