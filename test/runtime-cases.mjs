import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { cp, readFile, writeFile, unlink, symlink } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { corpus, expected, replay } from "./corpus.mjs";

export async function runtimeCases(api, browserApi, artifactDirectory, scratch) {
  const { initialize, Runtime, RuntimeError, LogifosError } = api;
  let instance;
  await test("installed Node entry initializes asynchronously", async () => {
    const pending = initialize({ artifactDirectory });
    assert.ok(pending instanceof Promise);
    instance = await pending;
    assert.ok(instance instanceof Runtime);
  });
  await test("installed Node entry defaults to the bundled verified artifact", async () => {
    const bundled = await initialize();
    assert.ok(bundled instanceof Runtime);
    assert.deepEqual(await bundled.negotiate(), await instance.negotiate());
  });
  // The loader has already authenticated these files before this comparison.
  const direct = createRequire(import.meta.url)(join(artifactDirectory, "nodejs/index.js"));
  const encoder = new TextEncoder();
  const envelope = operation => ({ ...operation, abi_version: 1, schema_version: 1 });
  const wire = value => encoder.encode(JSON.stringify(value));
  const core = bytes => JSON.parse(new TextDecoder().decode(direct.request_json(bytes)));
  const foreign = { origin: "https://example.invalid/formula", revision: "0".repeat(40),
    schema_path: "formula.json", sha256: "0".repeat(64) };
  const font = { id: "Example", bytes: new Uint8Array([0, 128, 255, 1]) };
  const options = { fonts: [font], fallback_order: ["Example"], color: "#123456",
    font_size_px: 18, display: "block" };
  // The envelope the runtime builds from these options: the core sees bytes, not files.
  const envelopeOptions = value => ({ ...value, fonts: value.fonts.map(resource => ({
    id: resource.id, bytes_base64: Buffer.from(resource.bytes).toString("base64"),
    sha256: resource.sha256 ?? createHash("sha256").update(resource.bytes).digest("hex"),
    face_index: resource.face_index ?? 0 })) });
  const compareRefusal = async (promise, operation, expectedCode) => {
    if (operation.options?.fonts) operation = { ...operation, options: envelopeOptions(operation.options) };
    const expected = core(wire(envelope(operation)));
    assert.equal(expected.ok, false);
    assert.equal(expected.error.code, expectedCode);
    await assert.rejects(promise, error => {
      assert.ok(error instanceof LogifosError);
      for (const key of ["code", "message", "stage", "path"]) assert.equal(error[key], expected.error[key]);
      return true;
    });
  };
  const source = "<math><mi>x</mi><mo>+</mo><msup><mi>y</mi><mn>2</mn></msup></math>";
  let pinned;
  let model;
  await test("negotiation matches the core and names the implemented operations", async () => {
    const result = await instance.negotiate();
    assert.deepEqual(result, core(wire(envelope({ op: "negotiate" }))).result);
    assert.deepEqual(result.implemented_operations, ["negotiate", "parse", "render", "batch"]);
    assert.deepEqual(result.outputs, ["svg"]);
    assert.equal(result.syntax_contract, null);
    assert.match(result.formula_contract.revision, /^[0-9a-f]{40}$/);
    assert.match(result.formula_contract.sha256, /^[0-9a-f]{64}$/);
    assert.equal(result.limits.request_bytes, 8388608);
  });
  await test("parse returns the Formula model under the pinned contract", async () => {
    const result = await instance.parse(source);
    assert.deepEqual(result, core(wire(envelope({ op: "parse", format: "mathml", source }))).result);
    assert.equal(result.model.class, "Math::Formula");
    ({ model, formula_contract: pinned } = result);
    assert.deepEqual((await instance.negotiate()).formula_contract, pinned);
  });
  await test("parse refusals preserve the core envelope", async () => {
    // An unknown MathML element is read as absent since plurimath 0.1.9: the
    // document parses, it does not refuse.
    for (const [text, code] of [["<math>", "INVALID_SOURCE"], ["x", "INVALID_SOURCE"]]) {
      await compareRefusal(instance.parse(text), { op: "parse", format: "mathml", source: text }, code);
    }
    await assert.rejects(instance.parse("<math>"),
      error => error instanceof LogifosError && error.code === "INVALID_SOURCE" && error.path === "/source");
  });
  await test("render returns the typed missing-font refusal", async () => {
    await compareRefusal(instance.render({}, pinned),
      { op: "render", formula: {}, formula_contract: pinned, output: "svg" }, "MISSING_FONT");
    await assert.rejects(instance.render({}, pinned), error => error instanceof LogifosError && error.code === "MISSING_FONT");
  });
  await test("font bytes and complete options reach the core, and render refuses in its order", async () => {
    const caps = await instance.negotiate(options);
    assert.equal(caps.kind, "capabilities");
    const request = { op: "render", output: "svg", options };
    // The contract before the model, and the model before the face.
    await compareRefusal(instance.render({}, foreign, options), { ...request, formula: {}, formula_contract: foreign }, "UNSUPPORTED_CONTRACT");
    await compareRefusal(instance.render({}, pinned, options), { ...request, formula: {}, formula_contract: pinned }, "INVALID_FORMULA");
    await compareRefusal(instance.render(model, pinned, options), { ...request, formula: model, formula_contract: pinned }, "INVALID_FONT");
  });
  await test("supplied font identity is checked by the core", () => compareRefusal(
    instance.negotiate({ fonts: [{ ...font, sha256: "0".repeat(64) }] }),
    { op: "negotiate", options: { fonts: [{ ...font, sha256: "0".repeat(64) }] } }, "FONT_HASH_MISMATCH"));
  await test("font face indices and fallback order are transported", async () => {
    await compareRefusal(instance.negotiate({ fonts: [{ ...font, face_index: 65536 }] }),
      { op: "negotiate", options: { fonts: [{ ...font, face_index: 65536 }] } }, "INVALID_REQUEST");
    await compareRefusal(instance.negotiate({ ...options, fallback_order: ["Missing"] }),
      { op: "negotiate", options: { ...options, fallback_order: ["Missing"] } }, "INVALID_FONT");
  });
  await test("PNG refusal matches the core", () => compareRefusal(
    instance.render(model, pinned, undefined, "png"),
    { op: "render", formula: model, formula_contract: pinned, output: "png" }, "UNSUPPORTED_OUTPUT"));
  await test("transform refusal matches the core", () => compareRefusal(
    instance.request({ op: "transform", format: "mathml", direction: "syntax_to_formula", input: {},
      input_contract: foreign, output_contract: foreign }),
    { op: "transform", format: "mathml", direction: "syntax_to_formula", input: {},
      input_contract: foreign, output_contract: foreign }, "UNPINNED_CONTRACT"));
  await test("lowered source limit refuses and the instance remains reusable", async () => {
    await compareRefusal(instance.parse("αβ", { limits: { source_bytes: 3 } }),
      { op: "parse", format: "mathml", source: "αβ", options: { limits: { source_bytes: 3 } } }, "RESOURCE_LIMIT");
    assert.equal((await instance.negotiate()).kind, "capabilities");
  });
  await test("font resource refusal does not retain request options or bytes", async () => {
    await compareRefusal(instance.negotiate({ ...options, limits: { font_bytes: 3 } }),
      { op: "negotiate", options: { ...options, limits: { font_bytes: 3 } } }, "RESOURCE_LIMIT");
    assert.equal((await instance.negotiate(options)).kind, "capabilities");
    assert.equal((await instance.negotiate()).limits.font_bytes, 4194304);
  });
  await test("oversized raw request refuses before copying and remains reusable", async () => {
    assert.throws(() => instance.requestBytes(new Uint8Array(8388609)),
      error => error instanceof LogifosError && error.code === "RESOURCE_LIMIT");
    assert.equal((await instance.negotiate()).kind, "capabilities");
  });
  for (const [name, bytes, code] of [
    ["UTF-8", new Uint8Array([255]), "INVALID_UTF8"],
    ["JSON", encoder.encode("{"), "INVALID_JSON"],
    ["ABI", wire({ ...envelope({ op: "negotiate" }), abi_version: 2 }), "UNSUPPORTED_ABI"],
    ["schema", wire({ ...envelope({ op: "negotiate" }), schema_version: 2 }), "UNSUPPORTED_SCHEMA"],
    ["option", wire(envelope({ op: "negotiate", options: { unknown: true } })), "UNKNOWN_OPTION"],
  ]) {
    await test(`raw ${name} refusal matches the core`, () => {
      const expected = core(bytes);
      assert.equal(expected.error.code, code);
      assert.throws(() => instance.requestBytes(bytes), error => {
        assert.ok(error instanceof LogifosError);
        for (const key of ["code", "message", "path", "stage"]) assert.equal(error[key], expected.error[key]);
        return true;
      });
    });
  }
  await test("independent Node initializations do not share options", async () => {
    const other = await initialize({ artifactDirectory: pathToFileURL(artifactDirectory) });
    const [lowered, normal] = await Promise.all([
      other.negotiate({ limits: { source_bytes: 10 } }), instance.negotiate(),
    ]);
    assert.equal(lowered.limits.source_bytes, 10);
    assert.equal(normal.limits.source_bytes, 65536);
  });
  const fontPath = process.env.LOGIFOS_TEST_FONT;
  const grading = fontPath ? new Uint8Array(await readFile(fontPath)) : undefined;
  const gradingOptions = grading && { fonts: [{ id: "Grading", bytes: grading }], fallback_order: ["Grading"] };
  await test("a parsed model renders to SVG through a real face, the same bytes twice", { skip: !grading && "set LOGIFOS_TEST_FONT to a math font file" }, async () => {
    const rendered = await instance.render(model, pinned, gradingOptions);
    assert.match(rendered.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(rendered.svg, /<path/);
    assert.equal((await instance.render(model, pinned, gradingOptions)).svg, rendered.svg);
  });
  let replayed;
  await test("corpus replay: every document does its pinned outcome in Node", async () => {
    replayed = await replay(instance, { font: grading });
    assert.deepEqual(replayed.map(result => result.name), corpus.map(document => document.name));
    for (const [document, result] of corpus.map((document, index) => [document, replayed[index]])) {
      const want = expected(document, grading);
      for (const key of ["code", "path", "parsed"]) assert.deepEqual(result[key], want[key], `${document.name}: ${key}`);
      if (want.svg) assert.match(result.svg, /^<svg /, document.name);
      else assert.equal(result.svg, undefined, document.name);
    }
    // The browser replay compares its own results with these.
    await writeFile(join(scratch, "corpus-node.json"), JSON.stringify(replayed));
  });
  await test("latex parses through the core's latex format", async () => {
    const latex = await instance.parseLatex("x + 1");
    assert.deepEqual(latex, core(wire(envelope({ op: "parse", format: "latex", source: "x + 1" }))).result);
    await compareRefusal(instance.parseLatex("\\frac{a}{"),
      { op: "parse", format: "latex", source: "\\frac{a}{" }, "INVALID_SOURCE");
    if (grading) {
      const rendered = await instance.renderLatex("x + 1", gradingOptions);
      assert.match(rendered.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    }
  });
  await test("batch runs parse and render items with per-item outcomes", async () => {
    const items = [
      { op: "parse", format: "mathml", source: "<math/>" },
      { op: "parse", format: "latex", source: "\\frac{a}{" },
      { op: "render", formula: {}, formula_contract: pinned, output: "svg" },
    ];
    const expectedResult = core(wire(envelope({ op: "batch", items })));
    assert.equal(expectedResult.ok, true);
    assert.equal(expectedResult.result.items[0].ok, true);
    assert.equal(expectedResult.result.items[1].error.code, "INVALID_SOURCE");
    assert.deepEqual(await instance.batch(items), expectedResult.result);
    await compareRefusal(instance.batch(items, { limits: { batch_items: 1 } }),
      { op: "batch", items, options: { limits: { batch_items: 1 } } }, "RESOURCE_LIMIT");
  });
  await test("renderMany batches sources in order and reports refusals per item", { skip: !grading && "set LOGIFOS_TEST_FONT to a math font file" }, async () => {
    const outcomes = await instance.renderMany(
      ["<math><mi>x</mi><mo>+</mo><mn>1</mn></math>", "<math>", "<math><mi>y</mi></math>"], gradingOptions);
    assert.deepEqual(outcomes.map(outcome => outcome.ok), [true, false, true]);
    assert.match(outcomes[0].result.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.equal(outcomes[1].error.code, "INVALID_SOURCE");
    assert.equal(outcomes[1].error.path, "/source");
  });
  await test("web entry initializes verified modules from fetched bytes in Node", async () => {
    const fetchArtifact = async url => new Response(await readFile(join(artifactDirectory, new URL(url).pathname.slice(1))));
    const web = await browserApi.initialize({ artifactUrl: "https://example.invalid/", fetch: fetchArtifact });
    assert.deepEqual(await web.negotiate(), await instance.negotiate());
    assert.deepEqual(await web.parse(source), { model, formula_contract: pinned });
    await assert.rejects(web.render({}, pinned), error => error instanceof LogifosError && error.code === "MISSING_FONT");
    assert.throws(() => web.requestBytes(new Uint8Array(8388609)), error => error instanceof LogifosError && error.code === "RESOURCE_LIMIT");
    assert.equal((await web.negotiate()).kind, "capabilities");
    assert.deepEqual(await replay(web, { font: grading }), replayed);
    const other = await browserApi.initialize({ artifactUrl: "https://example.invalid/", fetch: fetchArtifact });
    // Different module instances give different exported WASM request functions.
    assert.notEqual(web, other);
    assert.deepEqual(await other.negotiate(), await web.negotiate());
  });
  const mutations = [
    ["receipt", async root => writeFile(join(root, "receipt.json"), "{}")],
    ["glue", async root => writeFile(join(root, "nodejs/logifos.js"), "throw Error('unchecked glue')")],
    ["WASM", async root => writeFile(join(root, "nodejs/logifos_bg.wasm"), new Uint8Array([0]))],
    ["web glue", async root => writeFile(join(root, "web/logifos.js"), "throw Error('unchecked glue')")],
    ["missing file", async root => unlink(join(root, "nodejs/index.d.ts"))],
    ["extra file", async root => writeFile(join(root, "web/extra.js"), "")],
    ["symlink", async root => { await unlink(join(root, "nodejs/logifos_bg.wasm"));
      await symlink(join(artifactDirectory, "nodejs/logifos_bg.wasm"), join(root, "nodejs/logifos_bg.wasm")); }],
  ];
  for (const [name, mutate] of mutations) {
    await test(`installed loader rejects ${name} mismatch`, async () => {
      const root = join(scratch, `altered-${name.replaceAll(" ", "-")}`);
      await cp(artifactDirectory, root, { recursive: true });
      await mutate(root);
      await assert.rejects(initialize({ artifactDirectory: root }),
        error => error instanceof RuntimeError && error.code === "RECEIPT_MISMATCH");
    });
  }
  await test("browser rejects altered glue and WASM before execution", async () => {
    for (const altered of ["web/logifos.js", "web/logifos_bg.wasm"]) {
      await assert.rejects(browserApi.initialize({ artifactUrl: "https://example.invalid/",
        fetch: async url => {
          const path = new URL(url).pathname.slice(1);
          return new Response(path === altered ? new Uint8Array([0]) : await readFile(join(artifactDirectory, path)));
        } }), error => error instanceof RuntimeError && error.code === "RECEIPT_MISMATCH");
    }
  });
}
