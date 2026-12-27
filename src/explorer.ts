/**
 * The keyboard explorer over a render's node groups (logifos-rs#266): a
 * browser module with no engine or Node dependency. Render the formula with
 * `design.explorer: true` and `design.alt_text: "speech-ssml"`; the glyph
 * layer then nests one `<g data-logifos-node="n/…">` group per Formula node
 * (a subtree's glyphs one group) and the `<desc>` carries a
 * `<mark name="…"/>` at every node's first word, named by the same path.
 * The cursor walks the groups, highlights the current subtree and reads its
 * words — the piece MathJax's Explorer and MathCAT give their users.
 */

/** One node of the rendered tree: its path and its child nodes. */
export interface ExplorerNode {
  path: string;
  children: ExplorerNode[];
}

export interface ExplorerOptions {
  /** The live region that announces the current node's reading. Absent, the
   * module inserts one (`role="status"`, `aria-live="polite"`) after the SVG
   * and removes it on `destroy`. */
  liveRegion?: HTMLElement;
  /** Called after every move with the node path and its subtree's reading. */
  onAnnounce?: (path: string, reading: string) => void;
  /** Speak the current subtree through `speechSynthesis` on Space or Enter
   * where the browser has a voice (default true). */
  speech?: boolean;
  /** The cursor's starting node path (default `n`, the root). */
  start?: string;
}

export interface ExplorerController {
  /** The current node path. */
  readonly current: string;
  /** Every node path of the render, in document order. */
  readonly paths: readonly string[];
  /** Applies one key's move — `ArrowRight` and `ArrowLeft` between siblings,
   * `ArrowUp` to the parent, `ArrowDown` to the first child, `Home` to the
   * root — announces it and returns the new path. Other keys change nothing. */
  move(key: string): string;
  /** A node's reading: its own words then its descendants', in document
   * order (the current node by default). */
  reading(path?: string): string;
  /** Focuses the SVG so the keys act on the explorer. */
  focus(): void;
  /** Removes the listeners, the highlight and anything the module created. */
  destroy(): void;
}

const STYLE_ID = "logifos-explorer-style";
const STYLE = ".logifos-explorer [data-logifos-node] path{opacity:var(--logifos-explorer-dim,0.25);transition:opacity .12s}"
  + ".logifos-explorer [data-logifos-active] path{opacity:1;fill:var(--logifos-explorer-highlight,#135b94)}";
const LABEL = "Formula explorer: the arrow keys move between nodes, Space speaks the current subtree";
const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole: string, name: string) => {
    if (name[1] === "x" || name[1] === "X") return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name[0] === "#") return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return NAMED_ENTITIES[name] ?? whole;
  });
}

/** The reading of every node path, from the SSML text the `<desc>` carries:
 * a node's own words run from its `<mark name="…"/>` to the next mark;
 * `<break>` elements are silent. Paths keep their document order. */
export function speechSegments(ssml: string): Map<string, string> {
  const segments = new Map<string, string>();
  let current: string | null = null;
  const token = /<mark\s+name="([^"]*)"\s*\/>|<break\b[^>]*\/>|([^<]+)|<[^>]+>/g;
  for (const match of ssml.matchAll(token)) {
    if (match[1] !== undefined) {
      current = decodeEntities(match[1]);
      if (!segments.has(current)) segments.set(current, "");
    } else if (match[2] !== undefined && current !== null) {
      segments.set(current, segments.get(current) + decodeEntities(match[2]));
    }
  }
  for (const [path, text] of segments) segments.set(path, text.replace(/\s+/g, " ").trim());
  return segments;
}

/** A node's reading: its own words then its descendants', in document
 * order; a node nobody reads for has no words. */
export function subtreeSpeech(segments: ReadonlyMap<string, string>, path: string): string {
  const words: string[] = [];
  for (const [nodePath, text] of segments) {
    if ((nodePath === path || nodePath.startsWith(`${path}/`)) && text) words.push(text);
  }
  return words.join(" ");
}

const nodeGroups = (group: Element): Element[] =>
  Array.from(group.children).filter((child) => child.hasAttribute("data-logifos-node"));
const isNode = (element: Element | null | undefined): element is Element =>
  element !== null && element !== undefined && element.hasAttribute("data-logifos-node");
const pathOf = (group: Element): string => group.getAttribute("data-logifos-node") ?? "";

function buildNode(group: Element): ExplorerNode {
  return { path: pathOf(group), children: nodeGroups(group).map(buildNode) };
}

/** The rendered node tree under the root `n`, or null for a render without
 * node groups (`design.explorer` absent). */
export function nodeTree(svg: Element): ExplorerNode | null {
  const root = svg.querySelector('g[data-logifos-node="n"]');
  return root ? buildNode(root) : null;
}

/** Mounts the explorer on a rendered SVG (logifos-rs#266): the cursor starts
 * at the root, the current subtree keeps its ink in the highlight colour while
 * every other glyph is dimmed, each move announces the subtree's reading, and
 * Space or Enter speaks it. Throws when the render has no node groups. */
export function mountExplorer(svg: SVGSVGElement, options: ExplorerOptions = {}): ExplorerController {
  const root = svg.querySelector('g[data-logifos-node="n"]');
  if (!root) throw new Error("logifos explorer: the SVG has no node groups; render with design.explorer");
  const ownerDocument = svg.ownerDocument;
  const segments = speechSegments(svg.querySelector("desc")?.textContent ?? "");
  const groups = new Map<string, Element>();
  const paths: string[] = [];
  const walk = (group: Element) => {
    groups.set(pathOf(group), group);
    paths.push(pathOf(group));
    for (const child of nodeGroups(group)) walk(child);
  };
  walk(root);
  let current = options.start !== undefined && groups.has(options.start) ? options.start : "n";

  if (!ownerDocument.getElementById(STYLE_ID)) {
    const style = ownerDocument.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLE;
    (ownerDocument.head ?? ownerDocument.documentElement).append(style);
  }
  svg.classList.add("logifos-explorer");
  const hadTabindex = svg.hasAttribute("tabindex");
  if (!hadTabindex) svg.setAttribute("tabindex", "0");
  const labelled = svg.hasAttribute("aria-label");
  if (!labelled) svg.setAttribute("aria-label", LABEL);

  let liveRegion = options.liveRegion ?? null;
  const createdRegion = liveRegion === null && svg.parentNode !== null;
  if (createdRegion) {
    liveRegion = ownerDocument.createElement("p");
    liveRegion.setAttribute("role", "status");
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("data-logifos-explorer-status", "");
    svg.parentNode!.insertBefore(liveRegion, svg.nextSibling);
  }

  const reading = (path: string) => subtreeSpeech(segments, path);
  const announce = () => {
    const words = reading(current);
    if (liveRegion) liveRegion.textContent = words ? `Node ${current}: ${words}` : `Node ${current}`;
    options.onAnnounce?.(current, words);
  };
  const show = () => {
    for (const active of Array.from(svg.querySelectorAll("[data-logifos-active]"))) active.removeAttribute("data-logifos-active");
    groups.get(current)?.setAttribute("data-logifos-active", "");
    announce();
  };
  const siblings = (path: string): string[] => {
    const parent = groups.get(path)?.parentElement;
    return isNode(parent) ? nodeGroups(parent).map(pathOf) : [path];
  };
  const moves: Record<string, () => string> = {
    ArrowRight: () => {
      const list = siblings(current);
      return list[Math.min(list.indexOf(current) + 1, list.length - 1)];
    },
    ArrowLeft: () => {
      const list = siblings(current);
      return list[Math.max(list.indexOf(current) - 1, 0)];
    },
    ArrowDown: () => {
      const first = groups.get(current) && nodeGroups(groups.get(current)!)[0];
      return first ? pathOf(first) : current;
    },
    ArrowUp: () => {
      const parent = groups.get(current)?.parentElement;
      return isNode(parent) ? pathOf(parent) : current;
    },
    Home: () => "n",
  };
  const speak = () => {
    const words = reading(current);
    const synthesis = (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
    const utterance = (globalThis as { SpeechSynthesisUtterance?: new (text: string) => SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
    if (words && options.speech !== false && synthesis && utterance) {
      synthesis.cancel();
      synthesis.speak(new utterance(words));
    }
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      speak();
      return;
    }
    if (event.key === "Escape") {
      svg.blur();
      return;
    }
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    current = move();
    show();
  };
  const focus = () => show();
  svg.addEventListener("keydown", keydown);
  svg.addEventListener("focus", focus);
  show();

  return {
    get current() { return current; },
    paths,
    move(key: string): string {
      const move = moves[key];
      if (move) {
        current = move();
        show();
      }
      return current;
    },
    reading,
    focus: () => svg.focus(),
    destroy() {
      svg.removeEventListener("keydown", keydown);
      svg.removeEventListener("focus", focus);
      for (const active of Array.from(svg.querySelectorAll("[data-logifos-active]"))) active.removeAttribute("data-logifos-active");
      svg.classList.remove("logifos-explorer");
      if (!hadTabindex) svg.removeAttribute("tabindex");
      if (!labelled) svg.removeAttribute("aria-label");
      if (createdRegion) liveRegion?.remove();
    },
  };
}
