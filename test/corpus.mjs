// The replay corpus: one MathML document per construct the engine lays out, and
// the refusals it names. `outcome` is what the pinned engine revision does:
// "svg" when the document renders, "parse:<CODE>" when parsing refuses, or
// "render:<CODE>" when parsing succeeds and rendering refuses with CODE
// (`path` carries the refusal path when it is not empty). A re-pin
// that changes an outcome changes it here, in the same pull request.

export const corpus = [
  { name: "row", outcome: "svg", source: "<math><mi>x</mi><mo>+</mo><mn>1</mn></math>" },
  { name: "number", outcome: "svg", source: "<math><mn>3.14159</mn></math>" },
  { name: "greek", outcome: "svg", source: "<math><mi>α</mi><mo>=</mo><mn>2</mn><mi>π</mi><mi>r</mi></math>" },
  { name: "function-application", outcome: "svg", source: "<math><mi>sin</mi><mo>⁡</mo><mi>x</mi><mo>+</mo><mi>cos</mi><mo>⁡</mo><mi>y</mi></math>" },
  { name: "invisible-times", outcome: "svg", source: "<math><mi>a</mi><mo>⁢</mo><mi>b</mi></math>" },
  { name: "text", outcome: "svg", source: "<math><mtext>if </mtext><mi>x</mi><mo>&gt;</mo><mn>0</mn></math>" },
  { name: "string-literal", outcome: "svg", source: "<math><ms>a</ms></math>" },
  { name: "double-struck", outcome: "svg", source: "<math><mi mathvariant=\"double-struck\">R</mi></math>" },
  { name: "fraction", outcome: "svg", source: "<math><mfrac><mn>1</mn><mi>x</mi></mfrac></math>" },
  { name: "fraction-bevelled", outcome: "svg", source: "<math><mfrac bevelled=\"true\"><mn>1</mn><mi>x</mi></mfrac></math>" },
  { name: "fraction-no-bar", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mfrac linethickness=\"0\"><mi>a</mi><mi>b</mi></mfrac></math>" },
  { name: "derivative", outcome: "svg", source: "<math><mfrac><mrow><mi>d</mi><mi>y</mi></mrow><mrow><mi>d</mi><mi>x</mi></mrow></mfrac></math>" },
  { name: "binomial", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mrow><mo>(</mo><mfrac linethickness=\"0\"><mi>n</mi><mi>k</mi></mfrac><mo>)</mo></mrow></math>" },
  { name: "quadratic-formula", outcome: "svg", source: "<math><mi>x</mi><mo>=</mo><mfrac><mrow><mo>−</mo><mi>b</mi><mo>±</mo><msqrt><msup><mi>b</mi><mn>2</mn></msup><mo>−</mo><mn>4</mn><mi>a</mi><mi>c</mi></msqrt></mrow><mrow><mn>2</mn><mi>a</mi></mrow></mfrac></math>" },
  { name: "radical", outcome: "svg", source: "<math><msqrt><mi>x</mi><mo>+</mo><mn>1</mn></msqrt></math>" },
  { name: "root", outcome: "svg", source: "<math><mroot><mi>x</mi><mn>3</mn></mroot></math>" },
  { name: "superscript", outcome: "svg", source: "<math><msup><mi>x</mi><mn>2</mn></msup></math>" },
  { name: "subscript", outcome: "svg", source: "<math><msub><mi>a</mi><mi>n</mi></msub></math>" },
  { name: "subsuperscript", outcome: "svg", source: "<math><msubsup><mi>x</mi><mi>i</mi><mn>2</mn></msubsup></math>" },
  { name: "multiscripts", outcome: "svg", source: "<math><mmultiscripts><mi>X</mi><mi>a</mi><mi>b</mi><mprescripts/><mi>c</mi><mi>d</mi></mmultiscripts></math>" },
  { name: "n-ary-sum", outcome: "svg", source: "<math><munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover><mi>i</mi></math>" },
  { name: "n-ary-integral", outcome: "svg", source: "<math><msubsup><mo>∫</mo><mn>0</mn><mn>1</mn></msubsup><mi>x</mi><mi>d</mi><mi>x</mi></math>" },
  { name: "under-limit", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><munder><mo>lim</mo><mrow><mi>n</mi><mo>→</mo><mn>∞</mn></mrow></munder><mi>a</mi><mi>n</mi></math>" },
  { name: "over-arrow", outcome: "svg", source: "<math><mover><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mo>→</mo></mover></math>" },
  { name: "accent-hat", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mover accent=\"true\"><mi>x</mi><mo>^</mo></mover></math>" },
  { name: "accent-bar", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mover accent=\"true\"><mi>z</mi><mo>¯</mo></mover></math>" },
  { name: "fenced-fraction", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mrow><mo>(</mo><mfrac><mi>a</mi><mi>b</mi></mfrac><mo>)</mo></mrow></math>" },
  { name: "fenced-mfenced", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mfenced><mi>x</mi><mo>+</mo><mi>y</mi></mfenced></math>" },
  { name: "table", outcome: "svg", source: "<math><mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable></math>" },
  { name: "matrix-bracketed", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mrow><mo>[</mo><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>0</mn></mtd></mtr><mtr><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd></mtr></mtable><mo>]</mo></mrow></math>" },
  { name: "cases-braced", outcome: "svg", source: "<math><mrow><mo>{</mo><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mtext>if </mtext><mi>x</mi><mo>&gt;</mo><mn>0</mn></mtd></mtr><mtr><mtd><mn>0</mn></mtd><mtd><mtext>otherwise</mtext></mtd></mtr></mtable></mrow></math>" },
  { name: "elementary-stack", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mstack><mn>12</mn><msrow><mo>+</mo><mn>3</mn></msrow><msline/><mn>15</mn></mstack></math>" },
  { name: "carries", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mstack><mscarries><mn>1</mn></mscarries><mn>47</mn><msrow><mo>+</mo><mn>38</mn></msrow><msline/><mn>85</mn></mstack></math>" },
  { name: "long-division", outcome: "svg", source: "<math><mlongdiv longdivstyle=\"lefttop\"><mn>3</mn><mn>12</mn><mn>4</mn></mlongdiv></math>" },
  { name: "padded", outcome: "svg", source: "<math><mpadded voffset=\"0.5em\"><mi>x</mi></mpadded></math>" },
  { name: "padded-width", outcome: "svg", source: "<math><mpadded width=\"2em\"><mi>x</mi></mpadded></math>" },
  { name: "phantom", outcome: "svg", source: "<math><mi>a</mi><mphantom><mo>+</mo><mi>b</mi></mphantom><mi>c</mi></math>" },
  { name: "enclosed-box", outcome: "svg", source: "<math><menclose notation=\"box\"><mi>x</mi><mo>+</mo><mi>y</mi></menclose></math>" },
  { name: "style-display", outcome: "svg", source: "<math><mstyle displaystyle=\"true\"><mfrac><mi>a</mi><mi>b</mi></mfrac></mstyle></math>" },
  { name: "style-bold", outcome: "svg", source: "<math><mstyle mathvariant=\"bold\"><mi>x</mi></mstyle></math>" },
  { name: "style-color", outcome: "svg", source: "<math><mstyle mathcolor=\"#ff0000\"><mi>x</mi></mstyle></math>" },
  { name: "mathsize-big", outcome: "svg", source: "<math><mstyle mathsize=\"big\"><mi>x</mi></mstyle></math>" },
  { name: "right-to-left", outcome: "svg", source: "<math dir=\"rtl\"><mi>x</mi></math>" },
  { name: "semantics", outcome: "svg", source: "<math><semantics><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow><annotation encoding=\"application/x-tex\">x + 1</annotation></semantics></math>" },
  { name: "error", outcome: "svg", source: "<math><merror><mtext>unsupported</mtext></merror></math>" },
  { name: "malformed-close", outcome: "INVALID_SOURCE", source: "<math><mi>r</mi>" },
  { name: "dtd", outcome: "INVALID_SOURCE", source: "<!DOCTYPE math SYSTEM \"https://invalid.example/math.dtd\"><math/>" },
  { name: "unknown-element", outcome: "INVALID_SOURCE", source: "<math><munknown><mi>x</mi></munknown></math>" },
  { name: "movable-limits", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><munder movablelimits=\"true\"><mo>lim</mo><mi>n</mi></munder></math>" },
  { name: "math-background", outcome: "svg", source: "<math><mstyle mathbackground=\"red\"><mi>x</mi></mstyle></math>" },
  { name: "column-align", outcome: "svg", source: "<math><mtable columnalign=\"right center left\"><mtr><mtd><mi>a</mi></mtd><mtd><mo>=</mo></mtd><mtd><mn>1</mn></mtd></mtr></mtable></math>" },
  { name: "space", outcome: "svg", source: "<math><mi>a</mi><mspace width=\"1em\"/><mi>b</mi></math>" },
  { name: "stretchy", outcome: "render:INVALID_FORMULA", path: "/formula", source: "<math><mrow><mo stretchy=\"false\">(</mo><mi>x</mi><mo stretchy=\"false\">)</mo></mrow></math>" },
  { name: "script-level", outcome: "svg", source: "<math><mstyle scriptlevel=\"1\"><mi>x</mi></mstyle></math>" },
  { name: "enclosed-long-divisor", outcome: "render:NOT_IMPLEMENTED", source: "<math><menclose notation=\"longdiv\"><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow></menclose></math>" },
];

/** Parse, then render, every document through a runtime. A typed refusal is
 * recorded with its code and path; anything else is a protocol failure and
 * is rethrown. `font` is the bytes of the one face every render uses. */
export async function replay(runtime, { font, documents = corpus } = {}) {
  const options = font ? { fonts: [{ id: "Corpus", bytes: font }], fallback_order: ["Corpus"] } : undefined;
  const results = [];
  for (const { name, source } of documents) {
    const result = { name };
    try {
      const { model, formula_contract } = await runtime.parse(source);
      result.parsed = true;
      result.svg = (await runtime.render(model, formula_contract, options)).svg;
    } catch (error) {
      if (error?.name !== "LogifosError") throw error;
      result.code = error.code;
      result.path = error.path;
    }
    results.push(result);
  }
  return results;
}

// What a document must do with and without a font: without one, every render
// stops at the missing-font check, before the contract, the model and the layout.
export function expected(document, font) {
  const outcome = document.outcome;
  if (outcome === "svg") return font ? { parsed: true, svg: "svg" } : { parsed: true, code: "MISSING_FONT", path: "/options/fonts" };
  if (outcome.startsWith("render:")) {
    return font ? { parsed: true, code: outcome.slice("render:".length), path: document.path ?? "" }
                : { parsed: true, code: "MISSING_FONT", path: "/options/fonts" };
  }
  return { code: outcome, path: "/source" };
}
