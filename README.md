# logifos-ts

TypeScript transport for the shared Logifos Rust core, compiled to WASM. This
ES module package supports Node.js 22+ and a separate browser entry. It ships
the verified, receipt-pinned WASM artifact built from the pinned engine
revision, with no layout engine, bundled fonts, or rendering fallback.
`negotiate`, `parse`, `render` and `batch` are the implemented operations:
`parse` accepts MathML or LaTeX and returns the Formula wire model, `render`
returns an SVG document with a supplied math font, and `batch` runs many
parse/render items in one request under one options block. The core's typed refusals are preserved; there are no metrics, and the engine has no PNG
output (Node converts an SVG through the optional svgpng renderer; see
[PNG output](#png-output)).

## Installation

```sh
npm install logifos
```

The package is published under the unscoped name `logifos`. It carries the
precompiled WASM transport artifact at `vendor/logifos-wasm/`; installing and
running it needs no Rust toolchain.

## Node

`initialize()` loads the verified artifact bundled in the package:

```ts
import { initialize, LogifosError } from "logifos";

const runtime = await initialize();
const capabilities = await runtime.negotiate();
console.log(capabilities.implemented_operations); // ["negotiate", "parse", "render", "batch"]

const { model, formula_contract } = await runtime.parse("<math><mi>α</mi></math>");
const rendered = await runtime.render(model, formula_contract, {
  fonts: [{ id: "Grading", bytes: fontBytes }], fallback_order: ["Grading"],
});
console.log(rendered.svg.startsWith("<svg")); // true
console.log(rendered.receipt.svg_sha256, rendered.receipt.engine_version, rendered.receipt.fonts);
```

Every render result carries `receipt` (rs#267): `svg_sha256` of the document's
UTF-8 bytes, the `engine_version` that produced it, the `fonts` the layout
drew on in `fallback_order` (`{ id, sha256, face_index }`), and the
`formula_contract` identity. Batch outcomes and `renderMany` carry the same
receipt on each rendered item.

`runtime.renderMathml(source, options)` parses a MathML document and renders it
under the contract the parse returned — the same pair in one call:

```ts
const { svg } = await runtime.renderMathml("<math><mi>α</mi></math>", {
  fonts: [{ id: "Grading", bytes: fontBytes }], fallback_order: ["Grading"],
});
```

`runtime.parseLatex(source, options?)` and `runtime.renderLatex(source, options?)`
read LaTeX: the parse converts through plurimath's facade into the same Formula
model, and `renderLatex` renders under the contract the parse returned. The
composite helpers (`renderMathml`, `renderLatex`, `renderMany`) send only the
limits with their parse half: parse reads no fonts, so the render half carries
the font set.

`runtime.batch(items, options?)` runs many items in one request: each item is
a `parse` or `render` envelope without the version fields or options, the
shared `options` are validated once (fonts included), and each item answers
`{ ok: true, result }` or `{ ok: false, error }` with the typed refusal the
single request would return; one refused item never stops the rest.
`runtime.renderMany(sources, options?, format?)` renders a list of sources
in page-sized batches and returns one outcome per source, in order.

```ts
const outcomes = await runtime.renderMany(["<math><mi>x</mi></math>", "<math>"], {
  fonts: [{ id: "Grading", bytes: fontBytes }], fallback_order: ["Grading"],
});
// outcomes[0]: { ok: true, result: { svg } }; outcomes[1]: { ok: false, error: ... }
```

`initialize({ artifactDirectory })` names another copy of the same verified
artifact instead (the receipt is checked either way). `logifos/node` explicitly
selects the same Node loader. Initialization always returns a promise and
creates a new instance. There is no directory search, download, or alternate
engine.

## PNG output

The engine emits SVG; a PNG request is refused `UNSUPPORTED_OUTPUT` by the
engine's contract. In Node, a rendered document converts to PNG through the
claricle `svgpng` native renderer (github.com/claricle/svgpng), the
explicit-input SVG-to-PNG renderer. The conversion is Node-only; the browser
entry stays SVG-only.

The conversion needs the optional `koffi` npm package (loaded lazily by a
dynamic import only when a conversion runs) and the svgpng native library:

```sh
npm install koffi
export LOGIFOS_SVGPNG_LIBRARY=/path/to/svgpng.dylib   # or pass { library }
```

```ts
import { initialize, svgToPng, toPng } from "logifos";

const runtime = await initialize();
const result = await runtime.renderMathml(mathml, { fonts, fallback_order: ["Grading"] });
const png = await toPng(result);         // { png: Uint8Array, width, height }
console.log(png.width, png.height);      // the viewport in CSS pixels

// any SVG document, with svgpng's profile
const scaled = await svgToPng(result.svg, { profile: { scale: "2" } });
```

`svgToPng(svg, options?)` converts an SVG document (a string or UTF-8 bytes)
and `toPng(result, options?)` converts a render `SvgResult`; both return a
`PngResult` with `png` (the PNG bytes), `width` and `height`. Without `koffi`
or the svgpng native library the call throws `MissingDependencyError`
(`code: "MISSING_DEPENDENCY"`). Profile, input, limit and native failures
throw `PngError` with a typed `code` (`PROFILE`, `INPUT`, `LIMIT`,
`FORBIDDEN_REFERENCE`, `FONT`, `ENCODING`, `NATIVE`; `status` carries the
svgpng status when a native call failed). `options.profile` is svgpng's
profile: `width` and `height` in pixels (positive integers, each up to 32768;
64,000,000 pixels in total), a decimal-string `scale` such as `"4"` (the layout
is 18 px/em, so `"4"` renders at the 72 px/em the reference receipts rasterize
at; `scale` cannot combine with `width` or `height`), or a `background` colour
(`"transparent"`, `#RRGGBB` or `#RRGGBBAA`). The SVG's root dimensions and
`viewBox` resolve the output viewport exactly as svgpng's `RenderProfile`
does (CSS lengths and percentages, round-half-up dimensions). A logifos SVG
carries glyph outlines as paths and no text, so no font input is passed; the
caller's font bytes therefore do not travel to svgpng. The library path comes
from `options.library` or the `LOGIFOS_SVGPNG_LIBRARY` environment variable; no
subprocess or filesystem write is performed.

## Browser

```ts
import { initialize } from "logifos/browser";

const runtime = await initialize({
  artifactUrl: new URL("/wasm-transport/", location.href),
});
const capabilities = await runtime.negotiate();
```

The root export also selects the browser entry when the resolver supports the
`browser` condition. Browser modules have no filesystem or Node imports. Serve
the artifact's `receipt.json` and complete `web/` directory over HTTP(S) (the
same directory the package ships at `vendor/logifos-wasm/`), with
CORS permissions when needed. Initialization accepts an optional `fetch`
function. It verifies fetched bytes, imports the verified JavaScript through
`data:` module URLs, and passes verified WASM bytes to bindgen's asynchronous
initializer. A content security policy must permit those module URLs and WASM
compilation. Web Crypto requires a secure context, such as HTTPS or localhost.
Each initialization has independent bindgen/WASM state.

## Auto-typeset and the single-file browser build

`logifos/auto` typesets a page's `<math>` elements: it scans `root` (default the
document), serializes each formula as MathML, renders them in batches through
one shared runtime and caller-supplied font, and replaces (or annotates) each
element with its SVG. Elements already typeset carry `data-logifos` and are
skipped on later runs; a refused formula stays in place and is reported without
stopping the page.

```html
<script type="module">
  import { typeset } from "https://cdn.jsdelivr.net/npm/logifos@0.1.32/dist/auto.js";
  const report = await typeset({
    artifactUrl: "https://cdn.jsdelivr.net/npm/logifos@0.1.32/vendor/logifos-wasm/",
    font: { url: "/fonts/STIXTwoMath-Regular.ttf" },
    options: { design: { version: 1, alt_text: "speech" } },
  });
  console.log(report.rendered, report.refused);
</script>
```

No bundler is needed: the CDN serves the package's `dist/` modules and they
import each other relatively. For a single-file ES module the package also
ships `dist/logifos.js`, which exports the browser entry and `typeset` without
any imports:

```html
<script type="module">
  import { initialize, typeset } from "https://cdn.jsdelivr.net/npm/logifos@0.1.32/dist/logifos.js";
</script>
```

An import map serves the same entries under bare specifiers when a page prefers
them (`"logifos": ".../dist/browser.js"`, `"logifos/auto": ".../dist/auto.js"`).
The verified WASM artifact rides the npm package at `vendor/logifos-wasm/`
(`receipt.json`, `nodejs/`, `web/`), served with CORS where needed.

## The explorer and receipt verification

`logifos/explorer` walks a rendered formula by its node groups (logifos-rs#266):
render with `design.explorer: true` and `design.alt_text: "speech-ssml"` — the
glyph layer nests one `<g data-logifos-node="n/…">` group per Formula node
and the `<desc>` carries a `<mark>` per node path — then mount the explorer on
the SVG:

```ts
import { mountExplorer } from "logifos/explorer";

const { svg } = await runtime.renderMathml("<math><mi>x</mi><mo>+</mo><mn>1</mn></math>", {
  fonts: [{ id: "stix", bytes: font }],
  design: { version: 1, explorer: true, alt_text: "speech-ssml" },
});
const host = document.createElement("div");
host.innerHTML = svg;
document.body.append(host);
const explorer = mountExplorer(host.querySelector("svg")!);
// ←/→ move between siblings, ↑ to the parent, ↓ to the first child,
// Home to the root, Space/Enter speak the subtree, Esc leaves the formula.
explorer.move("ArrowDown");        // the first child
explorer.reading();                // its words, read from the SSML marks
explorer.destroy();
```

The current subtree keeps its ink in the highlight colour while the rest of
the glyphs dim (`--logifos-explorer-highlight` and `--logifos-explorer-dim`
override the colours); each move announces `Node <path>: <words>` in a
`role="status"` live region (pass `liveRegion`, or the module creates one
beside the SVG) and through `speechSynthesis` on Space where the browser has a
voice. `speechSegments(descText)`, `subtreeSpeech(segments, path)` and
`nodeTree(svg)` are exported for custom interfaces.

`verifyReceipt(result)` (exported from the package root) checks a render
result's provenance — the SHA-256 of the SVG's UTF-8 bytes through WebCrypto
against `receipt.svg_sha256` — in the browser or in Node; `svgSha256(svg)`
returns the digest itself. A document changed by one byte fails:

```ts
import { verifyReceipt } from "logifos";
if (!(await verifyReceipt(result))) throw new Error("the document is not the one the receipt names");
```

## Requests and refusals

`runtime.request(request)` returns a promise for the core result. The wrapper
supplies ABI and schema version 1 and passes explicit operations and options
through the facade JSON boundary. `runtime.negotiate(options?)` returns typed
capabilities: the implemented operations, the outputs, the one pinned
`formula_contract` (the identity `parse` encodes against), and the limits.
`runtime.parse(source, options?)` returns `{ model, formula_contract }`, the
Formula wire model (`{class, fields}`). `transform` is recognized by the
envelope and always refuses `UNPINNED_CONTRACT`.

`runtime.render(formula, formulaContract, options?, output = "svg")` returns
`{ svg }`, the document's markup; the core reports no metrics. `render` accepts
exactly the pinned contract (`UNSUPPORTED_CONTRACT` otherwise) and refuses, in
the core's order: a font resource with a bad shape (`INVALID_REQUEST`), bad
byte identities (`FONT_HASH_MISMATCH`, `INVALID_FONT`), no fonts at all
(`MISSING_FONT`), a model that does not decode as the wire vocabulary
(`INVALID_FORMULA`), and bytes that are not a usable math face (`INVALID_FONT`).
PNG produces `UNSUPPORTED_OUTPUT`. A construct the layout does not have yet
refuses `NOT_IMPLEMENTED`.

Options support `font_size_px`, `display`, `color`, `fallback_order`, resource
`limits`, and caller-supplied fonts:

```ts
const options = {
  fonts: [{ id: "Example", bytes: new Uint8Array([0, 128, 255]), face_index: 0 }],
  fallback_order: ["Example"],
  limits: { source_bytes: 1024 },
} as const;
await runtime.negotiate(options);
```

These example bytes only demonstrate transport, not a usable font. The wrapper
snapshots request data, base64-encodes exactly the supplied byte view, and computes
SHA-256 when omitted. A supplied `sha256` is passed through for core validation.
Font bytes, options, and lowered limits apply to one request only. The wrapper
does not interpret fonts, validate Formula, perform layout, or encode images.

`LogifosError` preserves the core's `code`, `message`, `path`, `stage`,
`abi_version`, and `schema_version`. Malformed requests, unknown options, and
resource limits remain core decisions. Ordinary refusals allow immediate reuse.
`RuntimeError` identifies artifact, initialization, protocol, and trap failures
with its own `code`. A trapped instance refuses further calls; initialize a
fresh one. No recovery after allocation exhaustion is promised.

`runtime.requestBytes(bytes)` is synchronous raw access for a complete versioned
UTF-8 JSON request. It returns a decoded result or throws the same typed errors.
Use the generated artifact's checked entry, never its raw bindgen function. Its
request ceiling prevents copying oversized caller buffers into WASM before the
core returns `RESOURCE_LIMIT`.

### Render configuration

The design of a render — the spacing, the MATH-table constants the layout
reads, the canvas and the alternative text — travels in `options.design`. The
`Design` type names all 51 MATH constants, so an unknown name is a compile
error and a misspelling never reaches the wire:

```ts
const options = resolveConfig(undefined, {
  version: 1,
  math_constants: { fraction_rule_thickness: 0.08, axis_height: 0.28 },
  spacing: { scale: 1.2 },        // multiplies the operator dictionary's spacing
  structures: {
    fraction: { bar: false },     // the per-structure behavior defaults
  },
  canvas: { padding_px: 4, background: "#ffffff" },
  alt_text: "mathml",             // the SVG <desc> carries the MathML spelling
  explorer: true,                 // groups glyphs per Formula node (data-logifos-node)
});
const { svg } = await runtime.render(model, formulaContract, options);
```

`resolveConfig(options, config)` accepts a mapping or the text of a
configuration document (`parseConfig` reads it; the document is JSON, which is
also valid YAML) and merges the design into the options without mutating
either. In Node, `loadConfig(path)` reads the file:

```ts
import { initialize, loadConfig } from "logifos";
const runtime = await initialize();
const { svg } = await runtime.render(model, formulaContract, resolveConfig(undefined, await loadConfig("design.json")));
```

A field the configuration does not name keeps the font's own value, so an empty
document changes nothing. `ConfigError` names an unknown top-level field or an
unsupported version; the closed set is every family of the design surface
(`version`, `math_constants`, `typography`, `script_scale_percent`,
`script_script_scale_percent`, `spacing`, `structures`, `canvas`, `alt_text`,
`explorer`, `profile`). `profile: "mathjax"` applies MathJax 4's TeX layout
rules (logifos-rs#284) where the design names no value of its own. `alt_text`
accepts `speech` (a narration of the typed model) and
`speech-ssml` (the narration with a `<mark>` per node path); `explorer: true`
nests the glyph layer in `<g data-logifos-node="n/0/…">` groups after the
Formula tree, so a keyboard explorer can address and highlight a subtree — the
emission without it is unchanged.
The engine validates every constant and value inside and
refuses typed with the field's path (`INVALID_REQUEST` at
`/options/design/math_constants/<name>`). Pass a config or an authored
`options.design`, never both.

## Artifact integrity and packaging

The package exports `receiptSha256`, an exact SHA-256 trust anchor for the
supported transport receipt. The receipt binds source inputs, Cargo.lock,
Rust 1.95.0, wasm-bindgen 0.2.130, wire-contract schemas, and generated artifact
files. Initialization rejects a different receipt before executing glue, then
checks each selected target file against the trusted receipt. Node additionally
checks the complete two-target file inventory and hashes both targets, rejecting
missing, extra, or symlinked artifact entries. The browser checks all nine web
files; HTTP does not expose a directory inventory. Hashes are integrity pins,
not supplier signatures.

The expected artifact layout is `receipt.json`, `nodejs/`, and `web/`; each target
contains `index.js`, `index.d.ts`, `logifos.js`, `logifos.d.ts`,
`logifos_bg.wasm`, `logifos_bg.wasm.d.ts`, `package.json`, `LICENSE.txt`, and
`THIRD-PARTY-LICENSES.txt`. Keep the generated notices with the artifact.
Node executes verified in-memory snapshots so glue cannot reopen changed files.
The browser imports snapshots and supplies the matching bytes directly.

The package vendors the verified artifact at `vendor/logifos-wasm/`: the exact
`receipt.json`, `nodejs/` and `web/` that the engine's WASM workflow built from
the pinned core revision. The package gate rebuilds that artifact from the
pinned revision, requires its receipt to match `receiptSha256`, and packs the
verified directory into the tarball; generated WASM and glue are never committed
to the repository. Publication is the `publish.yml` workflow: npm trusted
publishing with provenance, gated on the installed-package checks. An artifact
update requires rebuilding from the intended inputs, checking the supplier receipt,
updating `src/pin.ts`, and rerunning installed-package checks.

## Budgets

The package gate encodes its cold-start and package-size ceilings in
`test/budget.json` and enforces them with `npm run test:budget` after the
transport checks:

| Budget | Ceiling | First run (2026-12-26) |
| --- | ---: | ---: |
| `cold_start_ms` | 2,000 ms | 249 ms — median of 7 fresh Node processes: import, receipt verification, `initialize()`, first `renderMathml` through STIX Two Math (a second run on the same loaded host read 289 ms) |
| `tarball_bytes` | 9,000,000 | 7,188,928 — moved from 8,000,000 when engine 0.1.20 grew the vendored WASM (8,053,399 bytes measured 2027-01-01), and from 8,500,000 when engine 0.1.26 grew it again (24,502,718 bytes WASM; 8,518,563 bytes tarball measured 2027-01-01) |
| `wasm_bytes` | 25,000,000 | 22,593,868 — one `vendor/logifos-wasm/<target>/logifos_bg.wasm` per target |
| `dist_js_bytes` | 90,000 | 46,061 — the `dist/*.js` entries; moved from 60,000 when the Node-only PNG conversion (`dist/png.js`) landed (86,189 bytes, 2026-12-30) |

Cold start is measured inside each fresh Node process from its first import
to the rendered SVG; Node's own start-up is reported beside it and not
budgeted, and `LOGIFOS_BUDGET_RUNS` overrides the run count. The ceilings
are ceilings, not targets: a budget moves only deliberately, in a pull
request that says why.

## Local checks

```sh
npm ci
npm run build
npm run typecheck
npm test
# the package smoke packs vendor/logifos-wasm, as the package gate does:
# place the verified artifact there first (cp -R <artifact> vendor/logifos-wasm)
npm run test:package
LOGIFOS_TEST_FONT=/abs/STIXTwoMath-Regular.ttf npm run test:budget
```

The focused unit checks cover refusal mapping, invalid responses, traps,
snapshotting, and loader failures. The installed-package check packs and installs
a temporary tarball offline, exercises actual Node and web WASM transport in
Node, compares refusals to the pinned core, tests resource-refusal reuse and
artifact tampering, checks installed declarations for both resolution conditions,
and traverses browser imports for Node dependencies. The repository has no lint
script. With `LOGIFOS_TEST_FONT` naming a math font file, the installed-package
check renders every document of `test/corpus.mjs` - the replay corpus, whose
`outcome` per document is the pinned engine revision's - in Node and, with
`-- --browser` (an existing Chrome executable; `CHROME_BIN` may override it),
replays the same corpus in Chrome and requires the browser's results to equal
Node's. Without a font the replay still runs, stopping at the font refusals.
