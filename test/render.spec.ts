import { describe, it } from "node:test";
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
    const rendered = runtime(success({ svg: "<svg/>" }));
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
    assert.deepEqual(await runtime(success({ svg: "<svg/>" })).render({ class: "Math::Formula" }, foreign), { svg: "<svg/>" });
    assert.deepEqual(await runtime(success({ kind: "capabilities" })).negotiate(), { kind: "capabilities" });
  });
  it("renderMathml parses the source and renders under the parsed contract", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const instance = new Runtime({ request_json: bytes => {
      const request = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      sent.push(request);
      return encode(request.op === "parse"
        ? success({ model: { class: "Math::Formula" }, formula_contract: foreign })
        : success({ svg: "<svg/>" }));
    }, max_request_bytes: () => 262144 });
    assert.deepEqual(await instance.renderMathml("<math><mi>x</mi></math>", { color: "#123456" }),
      { svg: "<svg/>" });
    assert.deepEqual(sent.map(request => request.op), ["parse", "render"]);
    assert.deepEqual(sent[1].formula, { class: "Math::Formula" });
    assert.deepEqual(sent[1].formula_contract, foreign);
    assert.deepEqual(sent[1].options, { color: "#123456" });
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
