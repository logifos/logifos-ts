export interface ContractIdentity {
  origin: string;
  revision: string;
  schema_path: string;
  sha256: string;
}

export type LimitName = "request_bytes" | "json_depth" | "source_bytes" |
  "tree_nodes" | "tree_depth" | "font_count" | "font_bytes" |
  "total_font_bytes" | "response_bytes" | "glyphs" | "batch_items";

export interface FontResource {
  id: string;
  bytes: Uint8Array;
  /** Omit to compute the digest; supplied identities are checked by the core. */
  sha256?: string;
  face_index?: number;
}

/** The 51 OpenType MATH MathValueRecords, by the wire's snake_case names. */
export type DesignConstant =
  | "math_leading" | "axis_height" | "accent_base_height"
  | "flattened_accent_base_height" | "subscript_shift_down" | "subscript_top_max"
  | "subscript_baseline_drop_min" | "superscript_shift_up"
  | "superscript_shift_up_cramped" | "superscript_bottom_min"
  | "superscript_baseline_drop_max" | "sub_superscript_gap_min"
  | "superscript_bottom_max_with_subscript" | "space_after_script"
  | "upper_limit_gap_min" | "upper_limit_baseline_rise_min"
  | "lower_limit_gap_min" | "lower_limit_baseline_drop_min"
  | "stack_top_shift_up" | "stack_top_display_style_shift_up"
  | "stack_bottom_shift_down" | "stack_bottom_display_style_shift_down"
  | "stack_gap_min" | "stack_display_style_gap_min"
  | "stretch_stack_top_shift_up" | "stretch_stack_bottom_shift_down"
  | "stretch_stack_gap_above_min" | "stretch_stack_gap_below_min"
  | "fraction_numerator_shift_up" | "fraction_numerator_display_style_shift_up"
  | "fraction_denominator_shift_down" | "fraction_denominator_display_style_shift_down"
  | "fraction_numerator_gap_min" | "fraction_num_display_style_gap_min"
  | "fraction_rule_thickness" | "fraction_denominator_gap_min"
  | "fraction_denom_display_style_gap_min" | "skewed_fraction_horizontal_gap"
  | "skewed_fraction_vertical_gap" | "overbar_vertical_gap" | "overbar_rule_thickness"
  | "overbar_extra_ascender" | "underbar_vertical_gap" | "underbar_rule_thickness"
  | "underbar_extra_descender" | "radical_vertical_gap"
  | "radical_display_style_vertical_gap" | "radical_rule_thickness"
  | "radical_extra_ascender" | "radical_kern_before_degree" | "radical_kern_after_degree";

/** The alignment spellings the design accepts. */
export type DesignAlign = "left" | "center" | "right";

/** The per-structure behavior defaults: each replaces only the model's
 * implicit default — an authored statement on the formula always wins. */
export interface DesignStructures {
  big_operator?: { inline_limits?: boolean; grow?: boolean };
  fraction?: { bar?: boolean; numerator_alignment?: DesignAlign;
               denominator_alignment?: DesignAlign };
  scripts?: { italic_kerning?: boolean; align_outward?: boolean };
  bracket?: { extent?: "symmetric"; center_on_axis?: boolean };
  matrix?: { equal_row_heights?: boolean; equal_column_widths?: boolean;
             gap_outside_rows?: boolean; gap_outside_columns?: boolean;
             cell_alignment?: DesignAlign; row_gap_em?: number; column_gap_em?: number };
  stack?: { tight_layout?: boolean };
  /** `adjustment_scale` is reserved on the wire (NOT_IMPLEMENTED). */
  group?: { nudge_x_em?: number; nudge_y_em?: number };
}

/** The design block of a render request: overrides in em, the operator
 * spacing, the structure behavior defaults, the emission's canvas, and the
 * alternative-text syntax. An absent field keeps the font's own value. */
export interface Design {
  version: 1;
  math_constants?: Partial<Record<DesignConstant, number>>;
  /** The friendly aliases; capital_height_em and italic_slant_deg are
   * reserved on the wire (NOT_IMPLEMENTED). */
  typography?: { axis_height_em?: number };
  script_scale_percent?: number;
  script_script_scale_percent?: number;
  /** `profile: "iso-80000"` applies the ISO 80000 thin binary and relational spacing. */
  spacing?: { profile?: "iso-80000"; scale?: number; thin_mu?: number; medium_mu?: number; thick_mu?: number };
  structures?: DesignStructures;
  canvas?: { padding_px?: number; background?: string | null };
  /** `speech` narrates the formula from the typed model (rs#236); `speech-ssml`
   * marks each node's reading for a speech engine (rs#265). */
  alt_text?: "none" | "mathml" | "latex" | "speech" | "speech-ssml";
  /** `explorer: true` groups the glyphs per Formula node under
   * `data-logifos-node` for a keyboard explorer (rs#266); the default emission
   * is unchanged. */
  explorer?: boolean;
  /** `profile: "mathjax"` applies MathJax 4's TeX layout rules (logifos-rs#284)
   * where the design names no value of its own. */
  profile?: "mathjax";
}

export interface Options {
  limits?: Partial<Record<LimitName, number>>;
  font_size_px?: number;
  display?: "inline" | "block";
  color?: string;
  fonts?: readonly FontResource[];
  fallback_order?: readonly string[];
  design?: Design;
}

/** The source notations the core's `parse` accepts. */
export type Notation = "mathml" | "latex";

/** One batch item: a parse or render envelope without versions or options. */
export type BatchItem =
  | { op: "parse"; format: Notation; source: string }
  | { op: "render"; formula: Record<string, unknown>;
      formula_contract: ContractIdentity; output: "svg" | "png" };

export type Operation =
  | { op: "negotiate" }
  | { op: "parse"; format: Notation; source: string }
  | { op: "transform"; format: "mathml";
      direction: "syntax_to_formula" | "formula_to_syntax";
      input: Record<string, unknown>; input_contract: ContractIdentity;
      output_contract: ContractIdentity }
  | { op: "render"; formula: Record<string, unknown>;
      formula_contract: ContractIdentity; output: "svg" | "png" }
  | { op: "batch"; items: BatchItem[] };

export type Request = Operation & { options?: Options };

export interface Capabilities {
  kind: "capabilities";
  abi_versions: number[];
  schema_versions: number[];
  /** The only operations the core will not refuse as unimplemented. */
  implemented_operations: ("negotiate" | "parse" | "render" | "batch")[];
  outputs: "svg"[];
  /** The one Formula contract `render` accepts, as `parse` encoded against it. */
  formula_contract: ContractIdentity;
  syntax_contract: null;
  limits: Partial<Record<LimitName, number>>;
}

/** What `parse` returns: the Formula wire model (`{class, fields}`) and the contract it was encoded against. */
export interface ParsedFormula {
  model: Record<string, unknown>;
  formula_contract: ContractIdentity;
}

/** One face a render drew on, as the receipt names it (rs#267). */
export interface ReceiptFont {
  id: string;
  sha256: string;
  face_index: number;
}

/** The render receipt: what produced a document (rs#267). */
export interface Receipt {
  /** SHA-256 of the SVG document's UTF-8 bytes. */
  svg_sha256: string;
  /** The engine version (`logifos::ENGINE_VERSION`). */
  engine_version: string;
  /** The faces the layout drew on, in fallback order. */
  fonts: ReceiptFont[];
  /** The Formula contract the rendered model was encoded against. */
  formula_contract: ContractIdentity;
}

/** What `render` returns: the document and its receipt. The core reports no metrics. */
export interface SvgResult {
  svg: string;
  receipt: Receipt;
}

/** The svgpng render profile: dimensions in CSS pixels, a decimal-string
 * scale, or a background colour. */
export interface PngProfile {
  /** Output width in pixels (positive integer up to 32768). */
  width?: number;
  /** Output height in pixels (positive integer up to 32768). */
  height?: number;
  /** A positive base-10 decimal string such as "2"; cannot combine with width/height. */
  scale?: string;
  /** "transparent", "#RRGGBB", or "#RRGGBBAA". */
  background?: string;
}

/** Options for the Node-only PNG conversion through the svgpng renderer. */
export interface PngOptions {
  /** svgpng's profile; the SVG's viewport is the default. */
  profile?: PngProfile;
  /** Path to the svgpng native library; defaults to LOGIFOS_SVGPNG_LIBRARY. */
  library?: string | URL;
}

/** What the PNG conversion returns: the PNG document and its raster dimensions. */
export interface PngResult {
  png: Uint8Array;
  width: number;
  height: number;
}

/** One batch item's outcome: the op's result, or its typed refusal. */
export interface BatchItemSuccess {
  ok: true;
  result: ParsedFormula | SvgResult;
}
export interface BatchItemFailure {
  ok: false;
  error: ErrorDetails;
}
export type BatchItemResult = BatchItemSuccess | BatchItemFailure;

/** What `batch` returns: one outcome per request item, in request order. */
export interface BatchResult {
  items: BatchItemResult[];
}

export type Result = Capabilities | ParsedFormula | SvgResult | BatchResult;

/** The codes the core emits; a reply carrying another code is a protocol failure. */
export const errorCodes = [
  "INVALID_JSON", "INVALID_UTF8", "UNSUPPORTED_ABI", "UNSUPPORTED_SCHEMA",
  "INVALID_REQUEST", "UNKNOWN_OPTION", "RESOURCE_LIMIT", "INVALID_SOURCE",
  "INVALID_FORMULA", "UNSUPPORTED_CONTRACT", "UNSUPPORTED_OUTPUT",
  "MISSING_FONT", "INVALID_FONT", "FONT_HASH_MISMATCH", "NOT_IMPLEMENTED",
  "MISSING_GLYPH", "MISSING_METRICS", "INVALID_GEOMETRY", "RENDER_FAILED",
  "UNPINNED_CONTRACT", "UNSUPPORTED_ALT_TEXT",
] as const;
export type ErrorCode = typeof errorCodes[number];
export const errorStages = ["decode", "contract"] as const;
export interface ErrorDetails {
  code: ErrorCode;
  message: string;
  path: string;
  stage: typeof errorStages[number];
}
