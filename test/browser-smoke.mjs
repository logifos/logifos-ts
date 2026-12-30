import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// The installed browser entry in headless Chrome: initialization, negotiation,
// a typed refusal, a real render when a font is served, and the corpus replay,
// whose results must equal the Node replay's.
export async function checkBrowser(consumer, scratch, artifactDirectory, { font, nodeResults }) {
  assert.ok(nodeResults, "The Node corpus replay results are required");
  const page = `<!doctype html><body><script type="module">
const report = {};
try {
  const { initialize, LogifosError, verifyReceipt } = await import("/dist/browser.js");
  const { corpus, replay } = await import("/corpus.mjs");
  const pending = initialize({ artifactUrl: new URL("/artifact/", location.href) });
  if (!(pending instanceof Promise)) throw Error("Initialization must be asynchronous");
  const runtime = await pending;
  const capabilities = await runtime.negotiate();
  if (capabilities.kind !== "capabilities" || capabilities.implemented_operations.join() !== "negotiate,parse,render,batch") throw Error("Unexpected capabilities");
  try { await runtime.parse("<math>"); throw Error("A malformed document must refuse"); }
  catch (error) { if (!(error instanceof LogifosError) || error.code !== "INVALID_SOURCE") throw error; }
  const font = ${font ? 'new Uint8Array(await (await fetch("/font")).arrayBuffer())' : "undefined"};
  if (font) {
    const { model, formula_contract } = await runtime.parse(corpus[0].source);
    const { svg } = await runtime.render(model, formula_contract, { fonts: [{ id: "Browser", bytes: font }], fallback_order: ["Browser"] });
    if (!svg.startsWith("<svg ") || !svg.includes("<path")) throw Error("The browser did not render");
    const mathNs = "http://www.w3.org/1998/Math/MathML";
    const auto = await import("/dist/auto.js");
    const section = document.createElement("section");
    section.innerHTML = '<p><math><mi>x</mi><mo>+</mo><mn>1</mn></math></p><p><math><mi>y</mi><mo>−</mo><mn>2</mn></math></p>';
    // A formula whose serialized source exceeds the 65,536-byte source limit
    // refuses with RESOURCE_LIMIT and stays in place (an unknown element
    // parses as absent since plurimath 0.1.9).
    const bad = document.createElementNS(mathNs, "math");
    const huge = document.createElementNS(mathNs, "mtext");
    huge.textContent = "a".repeat(70000);
    bad.append(huge);
    section.append(bad);
    document.body.append(section);
    const first = await auto.typeset({ runtime, font: { bytes: font }, root: section });
    if (first.rendered !== 2 || first.refused.length !== 1 || first.refused[0].code !== "RESOURCE_LIMIT") throw Error("Unexpected auto-typeset report: " + JSON.stringify({ rendered: first.rendered, refused: first.refused.map(r => r.code) }));
    if (section.querySelectorAll("svg[data-logifos]").length !== 2) throw Error("Auto-typeset did not insert the SVGs");
    if (section.querySelectorAll("math").length !== 1) throw Error("Auto-typeset did not leave the refused formula in place");
    const annotated = document.createElement("div");
    annotated.innerHTML = '<math><mi>q</mi><mo>=</mo><mn>1</mn></math>';
    const annotateFirst = await auto.typeset({ runtime, font: { bytes: font }, root: annotated, mode: "annotate" });
    if (annotateFirst.rendered !== 1 || annotated.querySelectorAll("svg[data-logifos]").length !== 1 || !annotated.querySelector("math[data-logifos]")) throw Error("Annotate mode did not insert the SVG beside the marked formula");
    const annotateAgain = await auto.typeset({ runtime, font: { bytes: font }, root: annotated, mode: "annotate" });
    if (annotateAgain.rendered !== 0 || annotateAgain.skipped !== 1) throw Error("Annotated elements must be skipped: " + JSON.stringify({ rendered: annotateAgain.rendered, skipped: annotateAgain.skipped }));
    const single = await import("/dist/logifos.js");
    if (typeof single.initialize !== "function" || typeof single.typeset !== "function" || typeof single.Runtime !== "function") throw Error("The standalone build exports differ");
    const standalone = document.createElement("div");
    standalone.innerHTML = '<math><mi>z</mi><mo>=</mo><mn>3</mn></math>';
    const standaloneReport = await single.typeset({ artifactUrl: new URL("/artifact/", location.href), font: { bytes: font }, root: standalone });
    if (standaloneReport.rendered !== 1) throw Error("The standalone build did not typeset: " + JSON.stringify(standaloneReport.refused));
    const explored = await runtime.renderMathml('<math><mi>x</mi><mo>+</mo><mn>1</mn></math>', {
      fonts: [{ id: "Browser", bytes: font }], fallback_order: ["Browser"],
      design: { version: 1, explorer: true, alt_text: "speech-ssml" } });
    if (!(await verifyReceipt(explored))) throw Error("The browser could not verify the render receipt");
    if (await verifyReceipt({ svg: explored.svg.replace("</svg>", " </svg>"), receipt: explored.receipt })) throw Error("A changed document verified against its receipt");
    const host = document.createElement("div");
    host.innerHTML = explored.svg;
    document.body.append(host);
    const exploredSvg = host.querySelector("svg");
    if (!exploredSvg || exploredSvg.querySelectorAll("[data-logifos-node]").length < 3) throw Error("The explorer render has no node groups");
    const { mountExplorer } = await import("/dist/explorer.js");
    const explorer = mountExplorer(exploredSvg);
    if (explorer.current !== "n" || explorer.paths.join() !== "n,n/0,n/1,n/2") throw Error("The explorer did not start at the root over the node groups: " + explorer.paths.join());
    const status = host.querySelector("[data-logifos-explorer-status]");
    if (!status || status.textContent !== "Node n: x plus 1") throw Error("The explorer did not announce the root: " + status?.textContent);
    exploredSvg.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    exploredSvg.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    if (explorer.current !== "n/1") throw Error("The keys did not walk to n/1: " + explorer.current);
    const active = exploredSvg.querySelector("[data-logifos-active]");
    if (!active || active.getAttribute("data-logifos-node") !== "n/1") throw Error("The highlight did not follow the cursor");
    if (status.textContent !== "Node n/1: plus") throw Error("The live region did not announce n/1: " + status.textContent);
    if (explorer.move("ArrowUp") !== "n" || explorer.move("Home") !== "n") throw Error("The parent and home moves differ");
    explorer.destroy();
    if (exploredSvg.classList.contains("logifos-explorer") || host.querySelector("[data-logifos-explorer-status]") || exploredSvg.querySelector("[data-logifos-active]")) throw Error("destroy left the explorer mounted");
  }
  report.results = await replay(runtime, { font, documents: corpus });
} catch (error) { report.error = String(error?.stack ?? error); }
finally { await fetch("/result", { method: "POST", body: JSON.stringify(report) }); }
</script>`;
  const dist = join(consumer, "node_modules/logifos/dist");
  const fontBytes = font ? Buffer.from(font) : null;
  const requested = [];
  let complete;
  const completion = new Promise(resolve => { complete = resolve; });
  const server = createServer(async (request, response) => {
    requested.push(request.url);
    try {
      if (request.url === "/result" && request.method === "POST") {
        let body = "";
        request.setEncoding("utf8");
        for await (const chunk of request) body += chunk;
        response.end();
        complete(JSON.parse(body));
        return;
      }
      if (request.url === "/") { response.setHeader("Content-Type", "text/html; charset=utf-8"); response.end(page); return; }
      if (request.url === "/corpus.mjs") {
        response.setHeader("Content-Type", "text/javascript");
        response.end(await readFile(join(dirname(fileURLToPath(import.meta.url)), "corpus.mjs")));
        return;
      }
      if (request.url === "/font" && fontBytes) { response.setHeader("Content-Type", "application/octet-stream"); response.end(fontBytes); return; }
      const route = new URL(request.url, "http://localhost").pathname;
      const [root, suffix] = route.startsWith("/dist/") ? [dist, route.slice(6)] :
        route.startsWith("/artifact/") ? [artifactDirectory, route.slice(10)] : [null, ""];
      if (!root) throw Error("Unknown route");
      const path = resolve(root, suffix);
      if (!path.startsWith(resolve(root) + sep)) throw Error("Invalid path");
      response.setHeader("Content-Type", path.endsWith(".js") ? "text/javascript" : "application/octet-stream");
      response.end(await readFile(path));
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  let chrome;
  let closed;
  let timer;
  let stderr = "";
  try {
    // Virtual time can expire while asynchronous initialization is still pending.
    // Keep Chrome alive until the page reports completion, bounded by real time.
    chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
      "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      `--user-data-dir=${join(scratch, "chrome-profile")}`,
      `http://127.0.0.1:${server.address().port}/`,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    chrome.stderr.setEncoding("utf8");
    chrome.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-65536); });
    closed = once(chrome, "close");
    const report = await Promise.race([
      completion,
      closed.then(([code, signal]) => { throw Error(`Chrome exited before browser completion (${code ?? signal}): ${stderr}`); }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(`Browser smoke timed out waiting for page completion; requested: ${requested.join(" ")}; ${stderr}`)), 60000);
      }),
    ]);
    assert.equal(report.error, undefined, `Browser installed-package smoke failed: ${report.error}`);
    assert.deepEqual(report.results, nodeResults, "The browser corpus replay differs from Node's");
    console.log(`Browser installed-package transport smoke passed; ${report.results.length} corpus documents replay identically in Chrome`);
  } finally {
    clearTimeout(timer);
    if (chrome) {
      const killTimer = setTimeout(() => chrome.kill("SIGKILL"), 5000);
      chrome.kill();
      await closed.catch(() => {});
      clearTimeout(killTimer);
    }
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
