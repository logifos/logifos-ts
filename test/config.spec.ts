import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ConfigError, parseConfig, resolveConfig, validateConfig } from "../src/config.js";
import type { Design, Options } from "../src/types.js";

const document = JSON.stringify({
  version: 1,
  math_constants: { axis_height: 0.3 },
  spacing: { scale: 1.5 },
  canvas: { padding_px: 4, background: "#ffffff" },
  alt_text: "mathml",
});

describe("validateConfig", () => {
  it("returns the design with a defaulted version", () => {
    const design = validateConfig({ math_constants: { axis_height: 0.25 } });
    assert.deepEqual(design, { version: 1, math_constants: { axis_height: 0.25 } });
  });

  it("refuses an unknown top-level field by name", () => {
    assert.throws(() => validateConfig({ typograpy: {} }),
      (error: unknown) => error instanceof ConfigError && /unknown configuration field: "typograpy"/.test(error.message));
  });

  it("refuses a non-mapping", () => {
    assert.throws(() => validateConfig([1, 2]), ConfigError);
    assert.throws(() => validateConfig("design"), ConfigError);
  });

  it("refuses an unsupported version", () => {
    assert.throws(() => validateConfig({ version: 2 }), /unsupported configuration version: 2/);
  });
});

describe("parseConfig", () => {
  it("parses a configuration document", () => {
    const design = parseConfig(document) as unknown as Record<string, unknown>;
    assert.equal(design.canvas !== undefined && (design.canvas as { padding_px: number }).padding_px, 4);
  });

  it("treats an empty document as the empty design", () => {
    assert.deepEqual(parseConfig("  \n"), { version: 1 });
  });
});

describe("resolveConfig", () => {
  const base: Options = { font_size_px: 24 };

  it("merges a configuration document into the options", () => {
    const merged = resolveConfig(base, document) as Options & { design: Design };
    assert.equal(merged.font_size_px, 24);
    assert.equal(merged.design.spacing?.scale, 1.5);
  });

  it("merges a mapping without mutating the caller's options", () => {
    const merged = resolveConfig(base, { canvas: { padding_px: 1 } }) as Options & { design: Design };
    assert.deepEqual(merged.design, { version: 1, canvas: { padding_px: 1 } });
    assert.equal(base.design, undefined);
  });

  it("accepts absent options", () => {
    assert.deepEqual(resolveConfig(undefined, { }), { design: { version: 1 } });
  });

  it("refuses a config beside an authored options.design", () => {
    assert.throws(() => resolveConfig({ design: { version: 1 } }, {}),
      (error: unknown) => error instanceof ConfigError && /not both/.test(error.message));
  });
});
