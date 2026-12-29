import { LogifosError, RuntimeError } from "./errors.js";
import { base64, decodeUtf8, sha256 } from "./integrity.js";
import { errorCodes, errorStages } from "./types.js";
import type {
  BatchItem, BatchItemResult, BatchResult, Capabilities, ContractIdentity, ErrorDetails,
  Notation, Options, ParsedFormula, Receipt, ReceiptFont, Request, Result, SvgResult,
} from "./types.js";

export interface Transport {
  request_json(bytes: Uint8Array): Uint8Array;
  max_request_bytes(): number;
}

const encoder = new TextEncoder();
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
// The core's three result shapes carry no common tag; each is known by its own fields.
const capabilities = (value: unknown): value is Capabilities =>
  object(value) && value.kind === "capabilities";
const parsed = (value: unknown): value is ParsedFormula =>
  object(value) && object(value.model) && object(value.formula_contract);
const contract = (value: unknown): value is ContractIdentity =>
  object(value) && typeof value.origin === "string" && typeof value.revision === "string" &&
  typeof value.schema_path === "string" && typeof value.sha256 === "string";
const receiptFont = (value: unknown): value is ReceiptFont =>
  object(value) && typeof value.id === "string" && typeof value.sha256 === "string" &&
  typeof value.face_index === "number" && Number.isInteger(value.face_index);
const receipt = (value: unknown): value is Receipt =>
  object(value) && typeof value.svg_sha256 === "string" && typeof value.engine_version === "string" &&
  Array.isArray(value.fonts) && value.fonts.every(receiptFont) && contract(value.formula_contract);
const svg = (value: unknown): value is SvgResult =>
  object(value) && typeof value.svg === "string" && receipt(value.receipt);
const details = (value: unknown): value is ErrorDetails =>
  object(value) &&
  errorCodes.includes(value.code as ErrorDetails["code"]) &&
  errorStages.includes(value.stage as ErrorDetails["stage"]) &&
  typeof value.message === "string" && value.message.length > 0 &&
  typeof value.path === "string";
const batchItem = (value: unknown): value is BatchItemResult =>
  object(value) && (value.ok === true
    ? object(value.result) && (parsed(value.result) || svg(value.result))
    : value.ok === false && details(value.error));
const batchResult = (value: unknown): value is BatchResult =>
  object(value) && Array.isArray(value.items) && value.items.every(batchItem);
const result = (value: unknown): value is Result =>
  capabilities(value) || parsed(value) || svg(value) || batchResult(value);

/** A composite call's parse half reads the limits and the design block —
 * the mathjax profile reads the source in MathJax's display convention
 * (rs#304); fonts and the scalar render options stay on the render half. */
const parseOptions = (options?: Options): Options | undefined => {
  const subset: Options = {};
  if (options?.limits) subset.limits = options.limits;
  if (options?.design) subset.design = options.design;
  return subset.limits || subset.design ? subset : undefined;
};

const detailsOf = (error: LogifosError): ErrorDetails =>
  ({ code: error.code, message: error.message, path: error.path, stage: error.stage });

/** renderMany chunk size: page-sized batches that stay well inside the
 * response ceiling; a chunk refused a resource limit falls back per source. */
const RENDER_MANY_CHUNK = 64;

/** One initialized instance. Ordinary core refusals do not invalidate it. */
export class Runtime {
  #trapped = false;
  constructor(private readonly transport: Transport) {}

  /** Raw wire access for callers that already own a versioned UTF-8 envelope. */
  requestBytes(bytes: Uint8Array): Result {
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected Uint8Array");
    if (this.#trapped) {
      throw new RuntimeError("INSTANCE_TRAPPED", "Initialize a fresh WASM instance after a trap");
    }
    let reply: Uint8Array;
    try {
      reply = this.transport.request_json(bytes);
    } catch (cause) {
      this.#trapped = true;
      throw new RuntimeError("INSTANCE_TRAPPED", "WASM request trapped; initialize a fresh instance", { cause });
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(decodeUtf8(reply));
    } catch (cause) {
      throw new RuntimeError("INVALID_RESPONSE", "WASM returned invalid UTF-8 JSON", { cause });
    }
    if (!object(envelope) || envelope.abi_version !== 1 || envelope.schema_version !== 1) {
      throw new RuntimeError("INVALID_RESPONSE", "WASM returned an incompatible response envelope");
    }
    if (envelope.ok === false && object(envelope.error)) {
      const error = envelope.error;
      if (details(error)) {
        throw new LogifosError(error as unknown as ErrorDetails);
      }
    } else if (envelope.ok === true && result(envelope.result)) {
      return envelope.result;
    }
    throw new RuntimeError("INVALID_RESPONSE", "WASM returned an invalid result or refusal");
  }

  async request(request: Request): Promise<Result> {
    // Capture caller data before awaiting hashing; later caller edits cannot change this call.
    const { options, ...operation } = request;
    const fonts = options?.fonts?.map(font => ({ ...font, bytes: new Uint8Array(font.bytes) }));
    const wire = JSON.parse(JSON.stringify({ ...operation, options: options && { ...options, fonts: undefined } })) as Record<string, unknown>;
    if (fonts) {
      (wire.options as Record<string, unknown>).fonts = await Promise.all(fonts.map(async font => ({
        id: font.id,
        bytes_base64: base64(font.bytes),
        sha256: font.sha256 ?? await sha256(font.bytes),
        face_index: font.face_index ?? 0,
      })));
    }
    const reply = await this.requestBytes(encoder.encode(JSON.stringify({ ...wire, abi_version: 1, schema_version: 1 })));
    const accepted =
      (operation.op === "negotiate" && capabilities(reply)) ||
      (operation.op === "parse" && parsed(reply)) ||
      (operation.op === "render" && svg(reply)) ||
      (operation.op === "batch" && batchResult(reply));
    if (!accepted) {
      throw new RuntimeError("INVALID_RESPONSE", `${operation.op} returned an unexpected result`);
    }
    return reply;
  }

  async negotiate(options?: Options): Promise<Capabilities> {
    return await this.request({ op: "negotiate", options }) as Capabilities;
  }

  /** Parse a MathML document into the Formula wire model, under the pinned contract. */
  async parse(source: string, options?: Options): Promise<ParsedFormula> {
    return await this.request({ op: "parse", format: "mathml", source, options }) as ParsedFormula;
  }

  /** Parse a LaTeX document into the Formula wire model, under the pinned contract. */
  async parseLatex(source: string, options?: Options): Promise<ParsedFormula> {
    return await this.request({ op: "parse", format: "latex", source, options }) as ParsedFormula;
  }

  async render(formula: Record<string, unknown>, formulaContract: ContractIdentity,
    options?: Options, output: "svg" | "png" = "svg"): Promise<SvgResult> {
    return await this.request({ op: "render", formula, formula_contract: formulaContract, options, output }) as SvgResult;
  }

  /** Parse a MathML document and render it under the contract the parse returned. */
  async renderMathml(source: string, options?: Options): Promise<SvgResult> {
    const parsed = await this.request({ op: "parse", format: "mathml", source, options: parseOptions(options) }) as ParsedFormula;
    return await this.render(parsed.model, parsed.formula_contract, options);
  }

  /** Parse a LaTeX document and render it under the contract the parse returned. */
  async renderLatex(source: string, options?: Options): Promise<SvgResult> {
    const parsed = await this.request({ op: "parse", format: "latex", source, options: parseOptions(options) }) as ParsedFormula;
    return await this.render(parsed.model, parsed.formula_contract, options);
  }

  /** Run many parse/render items in one request: the shared options (fonts
   * included) are validated once; each item answers with its result or its
   * typed refusal. */
  async batch(items: readonly BatchItem[], options?: Options): Promise<BatchResult> {
    return await this.request({ op: "batch", items: [...items], options }) as BatchResult;
  }

  /** Parse and render many sources in page-sized batches, in source order:
   * a batch parse (limits only — parse reads no fonts) and a batch render
   * with the shared options and font set. Per-item outcomes: the rendered
   * SVG or the typed refusal of that item; a refused item never stops the
   * others. A chunk whose whole request refuses a resource limit is retried
   * per source. */
  async renderMany(sources: readonly string[], options?: Options, format: Notation = "mathml"): Promise<BatchItemResult[]> {
    const outcomes: BatchItemResult[] = [];
    for (let start = 0; start < sources.length; start += RENDER_MANY_CHUNK) {
      const chunk = sources.slice(start, start + RENDER_MANY_CHUNK);
      let results: BatchItemResult[];
      try {
        results = await this.renderChunk(chunk, options, format);
      } catch (error) {
        if (!(error instanceof LogifosError) || error.code !== "RESOURCE_LIMIT") throw error;
        results = [];
        for (const source of chunk) {
          try {
            results.push((await this.renderChunk([source], options, format))[0]);
          } catch (itemError) {
            if (!(itemError instanceof LogifosError)) throw itemError;
            results.push({ ok: false, error: detailsOf(itemError) });
          }
        }
      }
      outcomes.push(...results);
    }
    return outcomes;
  }

  private async renderChunk(sources: readonly string[], options: Options | undefined, format: Notation): Promise<BatchItemResult[]> {
    const outcomes: Array<BatchItemResult | undefined> = new Array(sources.length);
    const parsed = await this.batch(
      sources.map(source => ({ op: "parse" as const, format, source })), parseOptions(options));
    const renderIndexes: number[] = [];
    const renderItems: BatchItem[] = [];
    parsed.items.forEach((item, index) => {
      if (!item.ok) { outcomes[index] = item; return; }
      if (!("model" in item.result)) {
        throw new RuntimeError("INVALID_RESPONSE", "A parse item did not return a formula");
      }
      renderIndexes.push(index);
      renderItems.push({ op: "render", formula: item.result.model,
        formula_contract: item.result.formula_contract, output: "svg" });
    });
    if (renderItems.length > 0) {
      const rendered = await this.batch(renderItems, options);
      rendered.items.forEach((item, position) => { outcomes[renderIndexes[position]] = item; });
    }
    return outcomes as BatchItemResult[];
  }
}
