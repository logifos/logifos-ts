import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { svgSha256, verifyReceipt } from "../src/verify.js";
import type { Receipt, SvgResult } from "../src/types.js";

const foreign = { origin: "test", revision: "0".repeat(40), schema_path: "formula.json", sha256: "0".repeat(64) };
const result = (svg: string): SvgResult => ({
  svg,
  receipt: { svg_sha256: createHash("sha256").update(svg, "utf8").digest("hex"), engine_version: "0.1.2",
    fonts: [{ id: "stix", sha256: "ab".repeat(32), face_index: 0 }], formula_contract: foreign } as Receipt,
});

describe("verifyReceipt", () => {
  it("hashes a document's UTF-8 bytes to the receipt's digest", async () => {
    assert.equal(await svgSha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(await svgSha256("<svg>α</svg>"), createHash("sha256").update("<svg>α</svg>", "utf8").digest("hex"));
  });

  it("verifies the document the receipt names and refuses a changed one", async () => {
    const rendered = result("<svg xmlns=\"http://www.w3.org/2000/svg\"><path/></svg>");
    assert.equal(await verifyReceipt(rendered), true);
    assert.equal(await verifyReceipt({ ...rendered, svg: rendered.svg.replace("<path/>", "<path />") }), false);
  });

  it("refuses a result without a document or a digest", async () => {
    assert.equal(await verifyReceipt({ svg: "<svg/>" } as unknown as SvgResult), false);
    assert.equal(await verifyReceipt({ receipt: result("<svg/>").receipt } as unknown as SvgResult), false);
    assert.equal(await verifyReceipt(undefined as unknown as SvgResult), false);
  });
});
