import { initialize as initializeBrowser } from "./browser.js";
import { RuntimeError } from "./errors.js";
import { Runtime } from "./runtime.js";
import type { Options } from "./types.js";

export * from "./public.js";

/** The caller-supplied math font: the bytes, or a URL this entry fetches. */
export type TypesetFont =
  | { bytes: Uint8Array; id?: string; sha256?: string; face_index?: number }
  | { url: string | URL; id?: string; sha256?: string; face_index?: number };

export interface TypesetOptions {
  /** An initialized runtime. When absent, `artifactUrl` initializes the browser entry. */
  runtime?: Runtime;
  /** Browser initialization options, used when no runtime is supplied. */
  artifactUrl?: string | URL;
  fetch?: typeof globalThis.fetch;
  /** The math font every formula renders through. */
  font: TypesetFont;
  /** Render options passed through: design, font_size_px, display, color, limits. */
  options?: Omit<Options, "fonts" | "fallback_order">;
  /** Where the formulas are scanned; defaults to the page's document. */
  root?: ParentNode;
  /** The formula selector; defaults to `math`. */
  selector?: string;
  /** `replace` swaps each formula for the rendered SVG; `annotate` leaves the
   * formula in place and inserts the SVG after it. Already typeset elements
   * carry the `data-logifos` mark and are skipped on later runs. */
  mode?: "replace" | "annotate";
}

export interface TypesetRefusal {
  /** The formula element left in place. */
  element: Element;
  code: string;
  message: string;
  path: string;
  stage: string;
}

export interface TypesetReport {
  /** Formulas replaced or annotated with an SVG. */
  rendered: number;
  /** Per-formula typed refusals; a refused formula stays in place. */
  refused: TypesetRefusal[];
  /** Elements skipped as already typeset. */
  skipped: number;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const MARK = "data-logifos";

interface ResolvedFont {
  id: string;
  bytes: Uint8Array;
  sha256?: string;
  face_index?: number;
}

async function resolveFont(
  font: TypesetFont, fetchFont: typeof globalThis.fetch | undefined,
): Promise<ResolvedFont> {
  if ("bytes" in font) {
    return { id: font.id ?? "Typeset", bytes: new Uint8Array(font.bytes),
      sha256: font.sha256, face_index: font.face_index };
  }
  const doFetch = fetchFont ?? globalThis.fetch;
  let response: Response;
  try {
    response = await doFetch(font.url);
  } catch (cause) {
    throw new RuntimeError("ARTIFACT_LOAD", `Cannot fetch math font: ${String(font.url)}`, { cause });
  }
  if (!response.ok) {
    throw new RuntimeError("ARTIFACT_LOAD",
      `Cannot fetch math font: ${String(font.url)} (HTTP ${response.status})`);
  }
  return { id: font.id ?? "Typeset", bytes: new Uint8Array(await response.arrayBuffer()),
    sha256: font.sha256, face_index: font.face_index };
}

/** Typeset every `<math>` element under `root` (default: the page): scan,
 * serialize each formula as MathML, render the page's formulas in batches
 * through one shared runtime and font, then replace (or annotate) each
 * element with its SVG. Already typeset elements carry `data-logifos` and are
 * skipped; a refused formula stays in place and is reported without stopping
 * the page. */
export async function typeset(options: TypesetOptions): Promise<TypesetReport> {
  const { font, mode = "replace", selector = "math" } = options;
  const root = options.root ?? globalThis.document;
  if (!root) throw new TypeError("typeset needs a root: pass one (the global document is unavailable)");
  if (!options.runtime && !options.artifactUrl) {
    throw new TypeError("typeset needs an initialized runtime or an artifactUrl");
  }
  const runtime = options.runtime
    ?? await initializeBrowser({ artifactUrl: options.artifactUrl!, fetch: options.fetch });
  const resource = await resolveFont(font, options.fetch);
  const found = Array.from(root.querySelectorAll(selector));
  const elements = found.filter(element =>
    element.closest(`[${MARK}]`) === null && element.parentElement?.closest(selector) === null);
  const report: TypesetReport = { rendered: 0, refused: [], skipped: found.length - elements.length };
  if (elements.length === 0) return report;
  const serializer = new XMLSerializer();
  const sources = elements.map(element => serializer.serializeToString(element));
  const outcomes = await runtime.renderMany(sources, {
    ...options.options, fonts: [resource], fallback_order: [resource.id],
  });
  const ownerDocument = elements[0].ownerDocument;
  const parser = new DOMParser();
  elements.forEach((element, index) => {
    const outcome = outcomes[index];
    if (!outcome.ok) {
      report.refused.push({ element, ...outcome.error });
      return;
    }
    if (!("svg" in outcome.result)) {
      report.refused.push({ element, code: "INVALID_RESPONSE",
        message: "the batch item returned no SVG", path: "", stage: "decode" });
      return;
    }
    const parsed = parser.parseFromString(outcome.result.svg, "image/svg+xml");
    const svg = parsed.documentElement;
    if (parsed.getElementsByTagName("parsererror").length > 0
      || svg.namespaceURI !== SVG_NS || svg.localName !== "svg") {
      report.refused.push({ element, code: "INVALID_RESPONSE",
        message: "the rendered SVG did not parse", path: "", stage: "decode" });
      return;
    }
    const imported = ownerDocument.importNode(svg, true);
    imported.setAttribute(MARK, "");
    if (mode === "replace") {
      element.replaceWith(imported);
    } else {
      element.setAttribute(MARK, "");
      element.after(imported);
    }
    report.rendered += 1;
  });
  return report;
}
