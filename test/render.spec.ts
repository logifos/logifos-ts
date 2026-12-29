import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { Runtime, RuntimeError, LogifosError } from "../src/public.js";
import { verifyArtifact, sha256 } from "../src/integrity.js";
import { initialize as initializeBrowser } from "../src/browser.js";
import { errorCodes, errorStages } from "../src/types.js";

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
const refusal = { abi_version: 1, schema_version: 1, ok: false,
  error: { code: "MISSING_FONT", message: "Caller fonts required", path: "/options/fonts", stage: "contract" } };
const foreign = { origin: "test", revision: "0".repeat(40), schema_path: "formula.json", sha256: "0".repeat(64) };
const success = (result: unknown) => ({ abi_version: 1, schema_version: 1, ok: true, result });
const invalid = (error: unknown) => error instanceof RuntimeError && error.code === "INVALID_RESPONSE";

// The wire's render result: the document and its receipt (rs#267).
const renderResult = (svg: string) => ({
  svg,
  receipt: {
    svg_sha256: createHash("sha256").update(svg, "utf8").digest("hex"),
    engine_version: "0.1.2",
    fonts: [{ id: "stix", sha256: "ab".repeat(32), face_index: 0 }],
    formula_contract: foreign,
  },
});

function runtime(reply: unknown): Runtime {
  return new Runtime({ request_json: () => encode(reply), max_request_bytes: () => 262144 });
}

describe("response handling", () => {
  it("preserves structured core refusals", () => {
    assert.throws(() => runtime(refusal).requestBytes(new Uint8Array()), error =>
      error instanceof LogifosError && error.code === "MISSING_FONT" &&
      error.path === "/options/fonts" && error.stage === "contract" &&
      error.message === refusal.error.message && error.abi_version === 1 && error.schema_version === 1);
  });
  for (const [label, reply] of Object.entries({
    null: null, version: { ...refusal, abi_version: 2 },
    code: { ...refusal, error: { ...refusal.error, code: "invented" } },
    stage: { ...refusal, error: { ...refusal.error, stage: "invented" } },
    path: { ...refusal, error: { ...refusal.error, path: null } },
    result: { abi_version: 1, schema_version: 1, ok: true, result: {} },
  })) {
    it(`rejects malformed ${label} responses`, () => {
      assert.throws(() => runtime(reply).requestBytes(new Uint8Array()),
        error => error instanceof RuntimeError && error.code === "INVALID_RESPONSE");
    });
  }
  it("rejects invalid response UTF-8", () => {
    const instance = new Runtime({ request_json: () => new Uint8Array([255]), max_request_bytes: () => 1 });
    assert.throws(() => instance.requestBytes(new Uint8Array()),
      error => error instanceof RuntimeError && error.code === "INVALID_RESPONSE");
  });
  it("stops using an instance after a trap", () => {
    let calls = 0;
    const instance = new Runtime({ request_json: () => { calls++; throw new WebAssembly.RuntimeError("unreachable"); },
      max_request_bytes: () => 1 });
    for (let i = 0; i < 2; i++) {
      assert.throws(() => instance.requestBytes(new Uint8Array()),
        error => error instanceof RuntimeError && error.code === "INSTANCE_TRAPPED");
    }
    assert.equal(calls, 1);
  });
  for (const code of errorCodes) for (const stage of errorStages) {
    it(`preserves a ${code} refusal at stage ${stage}`, () => {
      assert.throws(() => runtime({ ...refusal, error: { ...refusal.error, code, stage } }).requestBytes(new Uint8Array()),
        error => error instanceof LogifosError && error.code === code && error.stage === stage);
    });
  }
  it("rejects a result of another operation's shape", async () => {
    const rendered = runtime(success(renderResult("<svg/>")));
    await assert.rejects(rendered.negotiate(), invalid);
    await assert.rejects(rendered.parse("<math/>"), invalid);
    await assert.rejects(rendered.request({ op: "transform", format: "mathml", direction: "syntax_to_formula",
      input: {}, input_contract: foreign, output_contract: foreign }), invalid);
    const model = runtime(success({ model: { class: "Math::Formula" }, formula_contract: foreign }));
    await assert.rejects(model.negotiate(), invalid);
    await assert.rejects(model.render({}, foreign), invalid);
    const caps = runtime(success({ kind: "capabilities" }));
    await assert.rejects(caps.parse("<math/>"), invalid);
    await assert.rejects(caps.render({}, foreign), invalid);
  });
  it("returns each operation's own shape, and parse sends the MathML source", async () => {
    let sent: unknown;
    const instance = new Runtime({ request_json: bytes => {
      sent = JSON.parse(new TextDecoder().decode(bytes));
      return encode(success({ model: { class: "Math::Formula" }, formula_contract: foreign }));
    }, max_request_bytes: () => 262144 });
    assert.deepEqual(await instance.parse("<math><mi>x</mi></math>"), { model: { class: "Math::Formula" }, formula_contract: foreign });
    assert.deepEqual(sent, { op: "parse", format: "mathml", source: "<math><mi>x</mi></math>", abi_version: 1, schema_version: 1 });
    assert.deepEqual(await runtime(success(renderResult("<svg/>"))).render({ class: "Math::Formula" }, foreign), renderResult("<svg/>"));
    assert.deepEqual(await runtime(success({ kind: "capabilities" })).negotiate(), { kind: "capabilities" });
  });
  it("renderMathml parses the source and renders under the parsed contract", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const instance = new Runtime({ request_json: bytes => {
      const request = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      sent.push(request);
      return encode(request.op === "parse"
        ? success({ model: { class: "Math::Formula" }, formula_contract: foreign })
        : success(renderResult("<svg/>")));
    }, max_request_bytes: () => 262144 });
    assert.deepEqual(await instance.renderMathml("<math><mi>x</mi></math>", { color: "#123456" }),
      renderResult("<svg/>"));
    assert.deepEqual(sent.map(request => request.op), ["parse", "render"]);
    assert.deepEqual(sent[1].formula, { class: "Math::Formula" });
    assert.deepEqual(sent[1].formula_contract, foreign);
    assert.deepEqual(sent[1].options, { color: "#123456" });
  });
  it("renderMathml passes the design block (the mathjax profile) to the parse", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const instance = new Runtime({ request_json: bytes => {
      const request = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      sent.push(request);
      return encode(request.op === "parse"
        ? success({ model: { class: "Math::Formula" }, formula_contract: foreign })
        : success(renderResult("<svg/>")));
    }, max_request_bytes: () => 262144 });
    const design = { version: 1 as const, profile: "mathjax" as const };
    await instance.renderMathml("<math><msup><mi>x</mi><mn>2</mn></msup></math>", { design, color: "#123456" });
    assert.deepEqual(sent[0].options, { design });
    assert.deepEqual(sent[1].options, { design, color: "#123456" });
  });
  it("snapshots font subarrays, formulas and options before hashing", async () => {
    let actual: unknown;
    const instance = new Runtime({ request_json: bytes => {
      actual = JSON.parse(new TextDecoder().decode(bytes)); return encode(refusal);
    }, max_request_bytes: () => 262144 });
    const bytes = new Uint8Array([90, 0, 128, 255, 91]);
    const options = { fonts: [{ id: "Example", bytes: bytes.subarray(1, 4) }], color: "#123456" };
    const promise = instance.request({ op: "negotiate", options });
    bytes.fill(42); options.color = "#ffffff"; options.fonts[0].id = "Changed";
    await assert.rejects(promise, LogifosError);
    assert.deepEqual(actual, { op: "negotiate", abi_version: 1, schema_version: 1,
      options: { color: "#123456", fonts: [{ id: "Example", bytes_base64: "AID/",
        sha256: await sha256(new Uint8Array([0, 128, 255])), face_index: 0 }] } });
  });
});

describe("latex notation, batch and renderMany", () => {
  it("parseLatex sends format latex and renderLatex parses then renders", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const instance = new Runtime({ request_json: bytes => {
      const request = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      sent.push(request);
      return encode(request.op === "parse"
        ? success({ model: { class: "Math::Formula" }, formula_contract: foreign })
        : success(renderResult("<svg/>")));
    }, max_request_bytes: () => 262144 });
    assert.deepEqual(await instance.parseLatex("x + 1"),
      { model: { class: "Math::Formula" }, formula_contract: foreign });
    assert.equal(sent[0].format, "latex");
    assert.equal(sent[0].source, "x + 1");
    assert.deepEqual(await instance.renderLatex("x + 1", { color: "#123456" }), renderResult("<svg/>"));
    assert.deepEqual(sent.map(request => request.op), ["parse", "parse", "render"]);
    assert.equal(sent[1].format, "latex");
    // The parse half carries limits only: fonts and render options stay with render.
    assert.equal(sent[1].options, undefined);
    assert.deepEqual(sent[2].options, { color: "#123456" });
  });
  it("batch sends the items under one options block and returns the item outcomes", async () => {
    let sent: Record<string, unknown> | undefined;
    const items = [
      { ok: true, result: { model: { class: "Math::Formula" }, formula_contract: foreign } },
      { ok: false, error: { code: "INVALID_SOURCE", message: "parse failed", path: "/source", stage: "contract" } },
    ];
    const instance = new Runtime({ request_json: bytes => {
      sent = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      return encode(success({ items }));
    }, max_request_bytes: () => 262144 });
    const result = await instance.batch([
      { op: "parse", format: "mathml", source: "<math/>" },
      { op: "parse", format: "latex", source: "\\frac{a}{" },
    ], { limits: { batch_items: 4 } });
    assert.deepEqual(result, { items });
    assert.equal(sent?.op, "batch");
    assert.deepEqual(sent?.items, [
      { op: "parse", format: "mathml", source: "<math/>" },
      { op: "parse", format: "latex", source: "\\frac{a}{" },
    ]);
    assert.deepEqual(sent?.options, { limits: { batch_items: 4 } });
  });
  it("requires the render receipt on a render result", async () => {
    // A document without its receipt, and a receipt with a missing or mistyped field.
    for (const bad of [{ svg: "<svg/>" },
                       { svg: "<svg/>", receipt: { svg_sha256: "0".repeat(64) } },
                       { svg: "<svg/>", receipt: { ...renderResult("<svg/>").receipt, fonts: [{ id: "stix" }] } },
                       { svg: "<svg/>", receipt: { ...renderResult("<svg/>").receipt, engine_version: 1 } }]) {
      await assert.rejects(runtime(success(bad)).render({}, foreign), invalid);
    }
  });
  it("keeps the render receipt on the result", async () => {
    const result = await runtime(success(renderResult("<svg/>"))).render({}, foreign);
    assert.equal(result.receipt.svg_sha256, createHash("sha256").update("<svg/>", "utf8").digest("hex"));
    assert.deepEqual(result.receipt.fonts, [{ id: "stix", sha256: "ab".repeat(32), face_index: 0 }]);
    assert.deepEqual(result.receipt.formula_contract, foreign);
  });
  it("rejects malformed batch results", async () => {
    for (const result of [
      {},
      { items: [{ ok: true }] },
      { items: [{ ok: false, error: { code: "INVENTED", message: "x", path: "", stage: "contract" } }] },
      { items: [{ ok: false, error: { code: "INVALID_REQUEST", message: "", path: "", stage: "contract" } }] },
      { items: [{ ok: "yes", result: renderResult("<svg/>") }] },
    ]) {
      await assert.rejects(
        runtime(success(result)).batch([{ op: "parse", format: "mathml", source: "<math/>" }]), invalid);
    }
  });
  it("renderMany runs a batch parse then a batch render and keeps source order", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const instance = new Runtime({ request_json: bytes => {
      const request = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      sent.push(request);
      const items = request.items as Array<Record<string, unknown>>;
      if (items[0].op === "parse") {
        const parsedItems = (items as Array<{ source: string }>).map((item, index) => item.source === "<math>"
          ? { ok: false, error: { code: "INVALID_SOURCE", message: "parse failed", path: "/source", stage: "contract" } }
          : { ok: true, result: { model: { class: "Math::Formula", index }, formula_contract: foreign } });
        return encode(success({ items: parsedItems }));
      }
      const renderedItems = (items as Array<{ formula: { index: number } }>)
        .map(item => ({ ok: true, result: renderResult(`<svg data-i="${item.formula.index}"/>`) }));
      return encode(success({ items: renderedItems }));
    }, max_request_bytes: () => 262144 });
    const outcomes = await instance.renderMany(
      ["<math><mi>a</mi></math>", "<math>", "<math><mi>b</mi></math>"],
      { fonts: [{ id: "F", bytes: new Uint8Array([1]) }], fallback_order: ["F"], color: "#000000" });
    assert.deepEqual(sent.map(request => request.op), ["batch", "batch"]);
    // The parse half carries limits only; the render half carries the options.
    assert.equal(sent[0].options, undefined);
    assert.equal((sent[1].options as Record<string, unknown>).color, "#000000");
    assert.deepEqual(outcomes.map(outcome => outcome.ok), [true, false, true]);
    assert.deepEqual(outcomes[0], { ok: true, result: renderResult('<svg data-i="0"/>') });
    assert.deepEqual(outcomes[2], { ok: true, result: renderResult('<svg data-i="2"/>') });
  });
  it("renderMany passes the design block (the mathjax profile) to the parse half", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const instance = new Runtime({ request_json: bytes => {
      const request = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      sent.push(request);
      const items = request.items as Array<Record<string, unknown>>;
      return encode(request.op === "batch" && items[0].op === "parse"
        ? success({ items: [{ ok: true, result: { model: { class: "Math::Formula" }, formula_contract: foreign } }] })
        : success({ items: [{ ok: true, result: renderResult("<svg/>") }] }));
    }, max_request_bytes: () => 262144 });
    const design = { version: 1 as const, profile: "mathjax" as const };
    await instance.renderMany(["<math><mi>x</mi></math>"], { design, limits: { batch_items: 4 } });
    assert.deepEqual(sent[0].options, { limits: { batch_items: 4 }, design });
    assert.deepEqual(sent[1].options, { design, limits: { batch_items: 4 } });
  });
  it("renderMany falls back per source when a chunk refuses a resource limit", async () => {
    const instance = new Runtime({ request_json: bytes => {
      const request = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      const items = request.items as Array<Record<string, unknown>>;
      if (items.length > 1) {
        return encode({ abi_version: 1, schema_version: 1, ok: false,
          error: { code: "RESOURCE_LIMIT", message: "response limit", path: "", stage: "contract" } });
      }
      if (items[0].op === "parse") {
        return encode(success({ items: [items[0].source === "<math>"
          ? { ok: false, error: { code: "INVALID_SOURCE", message: "parse failed", path: "/source", stage: "contract" } }
          : { ok: true, result: { model: { class: "Math::Formula" }, formula_contract: foreign } }] }));
      }
      return encode(success({ items: [{ ok: true, result: renderResult("<svg/>") }] }));
    }, max_request_bytes: () => 262144 });
    const outcomes = await instance.renderMany(["<math><mi>a</mi></math>", "<math>", "<math><mi>b</mi></math>"]);
    assert.deepEqual(outcomes.map(outcome => outcome.ok), [true, false, true]);
  });
});

describe("artifact failures", () => {
  it("rejects an untrusted receipt before reading executable files", async () => {
    const reads: string[] = [];
    await assert.rejects(verifyArtifact(async path => { reads.push(path); return encode({}); }, "web"),
      error => error instanceof RuntimeError && error.code === "RECEIPT_MISMATCH");
    assert.deepEqual(reads, ["receipt.json"]);
  });
  it("maps browser HTTP failures", async () => {
    await assert.rejects(initializeBrowser({ artifactUrl: "https://example.invalid/wasm/",
      fetch: async () => new Response("missing", { status: 404 }) }),
    error => error instanceof RuntimeError && error.code === "ARTIFACT_LOAD");
  });
  it("rejects non-HTTP browser artifact URLs", async () => {
    await assert.rejects(initializeBrowser({ artifactUrl: "file:///wasm/" }),
      error => error instanceof RuntimeError && error.code === "ARTIFACT_LOAD");
  });
});
