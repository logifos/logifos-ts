import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PngOptions, PngResult, SvgResult } from "./types.js";

export type { PngOptions, PngProfile, PngResult } from "./types.js";

/** The categories of PNG conversion failure: a missing optional dependency,
 * a profile or input validation failure, a limit, or an svgpng native status. */
export type PngErrorCode =
  | "MISSING_DEPENDENCY"
  | "PROFILE"
  | "LIMIT"
  | "INPUT"
  | "FORBIDDEN_REFERENCE"
  | "FONT"
  | "ENCODING"
  | "NATIVE";

/** A PNG conversion failure. `status` carries the svgpng C ABI status when the
 * failure came from a native call. */
export class PngError extends Error {
  readonly name: string = "PngError";
  readonly status?: number;
  constructor(readonly code: PngErrorCode, message: string,
    options?: ErrorOptions & { status?: number }) {
    super(message, options);
    this.status = options?.status;
  }
}

/** PNG conversion needs the optional koffi package or the svgpng native library. */
export class MissingDependencyError extends PngError {
  readonly name = "MissingDependencyError";
  constructor(message: string, options?: ErrorOptions) {
    super("MISSING_DEPENDENCY", message, options);
  }
}

// svgpng's limits and the resolution rules of its RenderProfile (claricle/svgpng).
const MAX_DIMENSION = 32_768;
const MAX_PIXELS = 64_000_000;
const MAX_STRIDE = MAX_DIMENSION * 4;
const MAX_BUFFER_BYTES = 256 * 1024 * 1024;
const MAX_ROOT_NUMBER_BYTES = 1024;
const MAX_ROOT_EXPONENT = 4096n;
const DIAGNOSTIC_LIMIT = 4 * 1024 * 1024;
const SVG_BYTES = 16 * 1024 * 1024;
const POINTER_MAX = (1n << 64n) - 1n;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?![\s\S])/;
const SVG_NUMBER = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
const WS = "[ \\t\\r\\n\\f\\v]";
const LENGTH = new RegExp(`^(${SVG_NUMBER})(px|in|cm|mm|q|pt|pc|%)?(?![\\s\\S])`);
const VIEW_BOX = new RegExp(`^${SVG_NUMBER}(?:(?:${WS}*,${WS}*|${WS}+)${SVG_NUMBER}){3}(?![\\s\\S])`);
const DECIMAL_PARTS = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?(?![\s\S])/;
const BACKGROUND = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?(?![\s\S])/;
const DOCTYPE = new RegExp(`^<!DOCTYPE(?:${WS}|\\[|>)`);
const PROFILE_KEYS = new Set(["width", "height", "scale", "background"]);
const strip = (text: string): string => text.replace(/^[\u0000\t\n\v\f\r ]+|[\u0000\t\n\v\f\r ]+$/g, "");

const profileFailure = (message: string): PngError => new PngError("PROFILE", message);
const limitFailure = (message: string): PngError => new PngError("LIMIT", message);
const nativeFailure = (message: string, cause?: unknown): PngError =>
  new PngError("NATIVE", message, cause === undefined ? undefined : { cause });

const absBig = (value: bigint): bigint => (value < 0n ? -value : value);
const gcdBig = (a: bigint, b: bigint): bigint => {
  let left = absBig(a);
  let right = absBig(b);
  while (right !== 0n) {
    const remainder = left % right;
    left = right;
    right = remainder;
  }
  return left;
};

/** Exact rational arithmetic (svgpng resolves viewports with Rational). */
class Rational {
  private constructor(readonly numerator: bigint, readonly denominator: bigint) {}

  static of(numerator: bigint, denominator: bigint = 1n): Rational {
    if (denominator === 0n) throw new RangeError("zero denominator");
    let n = numerator;
    let d = denominator;
    if (d < 0n) {
      n = -n;
      d = -d;
    }
    const divisor = gcdBig(n, d);
    return new Rational(n / divisor, d / divisor);
  }

  /** Parses a decimal or scientific-notation number exactly. */
  static fromDecimal(text: string): Rational {
    const match = DECIMAL_PARTS.exec(text);
    if (!match) throw new RangeError(`invalid decimal: ${text}`);
    const sign = match[1] === "-" ? -1n : 1n;
    const fraction = match[3] ?? match[4] ?? "";
    const digits = (match[2] ?? "") + fraction;
    const exponent = BigInt((match[5] ?? "0").replace(/^\+/, ""));
    const scale = exponent - BigInt(fraction.length);
    const mantissa = sign * BigInt(digits);
    return scale >= 0n
      ? Rational.of(mantissa * 10n ** scale, 1n)
      : Rational.of(mantissa, 10n ** -scale);
  }

  add(other: Rational): Rational {
    return Rational.of(this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator);
  }

  subtract(other: Rational): Rational {
    return Rational.of(this.numerator * other.denominator - other.numerator * this.denominator,
      this.denominator * other.denominator);
  }

  multiply(other: Rational): Rational {
    return Rational.of(this.numerator * other.numerator, this.denominator * other.denominator);
  }

  divide(other: Rational): Rational {
    return Rational.of(this.numerator * other.denominator, this.denominator * other.numerator);
  }

  compare(other: Rational): number {
    const left = this.numerator * other.denominator;
    const right = other.numerator * this.denominator;
    return left < right ? -1 : left > right ? 1 : 0;
  }

  min(other: Rational): Rational {
    return this.compare(other) <= 0 ? this : other;
  }

  isPositive(): boolean {
    return this.numerator > 0n;
  }

  floor(): bigint {
    if (this.numerator >= 0n) return this.numerator / this.denominator;
    return -((-this.numerator + this.denominator - 1n) / this.denominator);
  }

  /** The nearest double, matching Ruby's Rational#to_f across overflow and underflow. */
  toNumber(): number {
    if (this.numerator === 0n) return 0;
    const negative = this.numerator < 0n;
    const n = negative ? -this.numerator : this.numerator;
    const d = this.denominator;
    const shift = d.toString(2).length - n.toString(2).length;
    const scaledN = shift >= 0 ? n << BigInt(shift) : n;
    const scaledD = shift >= 0 ? d : d << BigInt(-shift);
    const quotient = (scaledN << 60n) / scaledD;
    const value = Number(quotient) * Math.pow(2, -shift - 60);
    return negative ? -value : value;
  }
}

const UNITS: Record<string, Rational> = {
  px: Rational.of(1n),
  in: Rational.of(96n),
  cm: Rational.of(4800n, 127n),
  mm: Rational.of(480n, 127n),
  q: Rational.of(120n, 127n),
  pt: Rational.of(4n, 3n),
  pc: Rational.of(16n),
};

const rootNumber = (value: string): Rational => {
  if (value.length > MAX_ROOT_NUMBER_BYTES) {
    throw limitFailure("root numeric representation exceeds limits");
  }
  const parts = value.split(/[eE]/);
  const exponent = parts.length > 1 ? BigInt(parts[1].replace(/^\+/, "")) : 0n;
  if (absBig(exponent) > MAX_ROOT_EXPONENT) {
    throw limitFailure("root numeric representation exceeds limits");
  }
  if (!Number.isFinite(Number(value))) throw profileFailure("root numbers must be finite");
  return Rational.fromDecimal(value);
};

const rootLength = (value: unknown, percentageBase: number): Rational | undefined => {
  if (value === undefined || value === null) return undefined;
  const match = LENGTH.exec(strip(String(value)));
  if (!match) throw profileFailure(`unsupported root length: ${JSON.stringify(value)}`);
  const number = rootNumber(match[1]);
  if (!number.isPositive()) throw profileFailure("root dimensions must be positive");
  const unit = match[2];
  if (unit === "%") return number.multiply(Rational.of(BigInt(percentageBase), 100n));
  return number.multiply(UNITS[unit] ?? Rational.of(1n));
};

const parseViewBox = (value: unknown): Rational[] | undefined => {
  if (value === undefined || value === null) return undefined;
  const text = strip(String(value));
  if (!VIEW_BOX.test(text)) throw profileFailure("viewBox must contain four finite numbers");
  const values = text.split(/[\s,]+/).map(rootNumber);
  return values[2].isPositive() && values[3].isPositive() ? values : undefined;
};

const intrinsicSize = (attributes: Record<string, unknown>): [Rational, Rational] => {
  const width = rootLength(attributes["width"], 300);
  const height = rootLength(attributes["height"], 150);
  const viewBox = parseViewBox(attributes["viewBox"]);
  if (width && height) return [width, height];
  if (width) {
    return [width, viewBox ? width.multiply(viewBox[3]).divide(viewBox[2]) : Rational.of(150n)];
  }
  if (height) {
    return [viewBox ? height.multiply(viewBox[2]).divide(viewBox[3]) : Rational.of(300n), height];
  }
  if (viewBox) return [viewBox[2], viewBox[3]];
  return [Rational.of(300n), Rational.of(150n)];
};

const pixelDimension = (value: unknown, key: string): number => {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw profileFailure(`${key} must be a positive integer`);
  }
  if (value > MAX_DIMENSION) throw limitFailure(`${key} exceeds ${MAX_DIMENSION}`);
  return value;
};

const decimalScale = (value: unknown): Rational => {
  if (typeof value !== "string" || !DECIMAL.test(value)) {
    throw profileFailure("scale must be a positive finite base-10 decimal string");
  }
  const number = Rational.fromDecimal(value);
  if (!number.isPositive()) throw profileFailure("scale must be positive");
  return number;
};

type Color = readonly [number, number, number, number];

const parseBackground = (value: unknown): Color => {
  if (value === "transparent") return [0, 0, 0, 0];
  if (typeof value !== "string" || !BACKGROUND.test(value)) {
    throw profileFailure("background must be transparent, #RRGGBB, or #RRGGBBAA");
  }
  const channels: number[] = [];
  for (let index = 1; index < value.length; index += 2) {
    channels.push(Number.parseInt(value.slice(index, index + 2), 16));
  }
  const alpha = channels.length === 4 ? channels[3] : 255;
  const red = Math.floor((channels[0] * alpha + 127) / 255);
  const green = Math.floor((channels[1] * alpha + 127) / 255);
  const blue = Math.floor((channels[2] * alpha + 127) / 255);
  return [red, green, blue, alpha];
};

const roundDimension = (value: Rational): number => {
  const rounded = value.add(Rational.of(1n, 2n)).floor();
  return Number(rounded < 1n ? 1n : rounded);
};

const checkBounds = (width: number, height: number): void => {
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw limitFailure(`output dimension exceeds ${MAX_DIMENSION}`);
  }
  if (width * height > MAX_PIXELS) throw limitFailure(`output pixel count exceeds ${MAX_PIXELS}`);
  if (width * 4 > MAX_STRIDE) throw limitFailure(`output row stride exceeds ${MAX_STRIDE}`);
  if (width * height * 4 > MAX_BUFFER_BYTES) {
    throw limitFailure(`output buffer exceeds ${MAX_BUFFER_BYTES} bytes`);
  }
};

interface Layout {
  width: number;
  height: number;
  intrinsicWidth: Rational;
  intrinsicHeight: Rational;
  scale: Rational;
  translateX: Rational;
  translateY: Rational;
  background: Color;
  stride: number;
  bufferBytes: number;
}

/** svgpng's RenderProfile: validated profile values resolve a viewport into a
 * bounded canvas with exact arithmetic. */
class RenderProfile {
  private constructor(
    private readonly width: number | undefined,
    private readonly height: number | undefined,
    private readonly scale: Rational | undefined,
    private readonly background: Color,
  ) {}

  static parse(profile: unknown): RenderProfile {
    if (typeof profile !== "object" || profile === null || Array.isArray(profile)
      || Object.getOwnPropertySymbols(profile).length > 0) {
      throw profileFailure("profile must be an object with width, height, scale, background keys");
    }
    const record = profile as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!PROFILE_KEYS.has(key)) {
        throw profileFailure("profile must be an object with width, height, scale, background keys");
      }
    }
    const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
    if (has("scale") && (has("width") || has("height"))) {
      throw profileFailure("scale cannot be combined with width or height");
    }
    const width = has("width") ? pixelDimension(record.width, "width") : undefined;
    const height = has("height") ? pixelDimension(record.height, "height") : undefined;
    const scale = has("scale") ? decimalScale(record.scale) : undefined;
    const background = parseBackground(has("background") ? record.background : "transparent");
    return new RenderProfile(width, height, scale, background);
  }

  resolve(attributes: Record<string, unknown>): Layout {
    if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)) {
      throw profileFailure("root attributes must be an object with string keys");
    }
    const [sourceWidth, sourceHeight] = intrinsicSize(attributes);
    const [width, height] = this.outputSize(sourceWidth, sourceHeight);
    checkBounds(width, height);
    const canvasWidth = Rational.of(BigInt(width));
    const canvasHeight = Rational.of(BigInt(height));
    const scale = canvasWidth.divide(sourceWidth).min(canvasHeight.divide(sourceHeight));
    const translateX = canvasWidth.subtract(sourceWidth.multiply(scale)).divide(Rational.of(2n));
    const translateY = canvasHeight.subtract(sourceHeight.multiply(scale)).divide(Rational.of(2n));
    return {
      width,
      height,
      intrinsicWidth: sourceWidth,
      intrinsicHeight: sourceHeight,
      scale,
      translateX,
      translateY,
      background: this.background,
      stride: width * 4,
      bufferBytes: width * 4 * height,
    };
  }

  private outputSize(width: Rational, height: Rational): [number, number] {
    if (this.width !== undefined && this.height !== undefined) return [this.width, this.height];
    if (this.width !== undefined) {
      return [this.width, roundDimension(Rational.of(BigInt(this.width)).multiply(height).divide(width))];
    }
    if (this.height !== undefined) {
      return [roundDimension(Rational.of(BigInt(this.height)).multiply(width).divide(height)), this.height];
    }
    const factor = this.scale ?? Rational.of(1n);
    return [roundDimension(width.multiply(factor)), roundDimension(height.multiply(factor))];
  }
}

const scanDeclarations = (text: string): void => {
  let cursor = 0;
  for (;;) {
    const opening = text.indexOf("<", cursor);
    if (opening === -1) break;
    cursor = tokenEnd(text, opening);
  }
};

const tokenEnd = (text: string, opening: number): number => {
  if (text.startsWith("<!--", opening)) return closingDeclaration(text, "-->", opening + 4);
  if (text.startsWith("<![CDATA[", opening)) return closingDeclaration(text, "]]>", opening + 9);
  if (text.startsWith("<?", opening)) return closingDeclaration(text, "?>", opening + 2);
  if (DOCTYPE.test(text.slice(opening, opening + 10))) {
    throw new PngError("FORBIDDEN_REFERENCE", "XML DOCTYPE declarations are forbidden");
  }
  return opening + 1;
};

const closingDeclaration = (text: string, delimiter: string, start: number): number => {
  const index = text.indexOf(delimiter, start);
  if (index === -1) throw new PngError("INPUT", "Unterminated XML comment, CDATA or instruction");
  return index + delimiter.length;
};

/** svgpng's RawInput: a byte-bounded, UTF-8, declaration-free snapshot. */
const rawInput = (input: string | Uint8Array): Uint8Array => {
  let bytes: Uint8Array;
  if (typeof input === "string") {
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = new Uint8Array(input);
  } else {
    throw new PngError("INPUT", "SVG input must be a string or Uint8Array");
  }
  if (bytes.length > SVG_BYTES) throw limitFailure(`SVG exceeds ${SVG_BYTES} bytes`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new PngError("INPUT", "SVG must contain UTF-8 XML bytes");
  }
  if (text.includes("\u0000")) throw new PngError("INPUT", "SVG must contain UTF-8 XML bytes");
  scanDeclarations(text);
  return bytes;
};

interface KoffiLibrary {
  func(definition: string): unknown;
}

interface Koffi {
  struct(name: string, definition: Record<string, unknown>): unknown;
  pointer(type: string): unknown;
  load(path: string): KoffiLibrary;
  view(pointer: unknown, length: number): ArrayBuffer;
  address(pointer: unknown): bigint;
}

interface NativeRenderOutput {
  pixels: unknown;
  pixels_length: number;
  diagnostics: unknown;
  diagnostics_length: number;
}

interface NativeRenderOptions {
  abi_version: number;
  width: number;
  height: number;
  background_rgba: number;
  intrinsic_width: number;
  intrinsic_height: number;
  fit: number;
  translate_x: number;
  translate_y: number;
}

interface NativePngOutput {
  bytes: unknown;
  length: number;
}

interface NativeLibrary {
  koffi: Koffi;
  rootAttributes(svg: Uint8Array, length: number, output: NativeRenderOutput): number;
  render(svg: Uint8Array, length: number, fonts: null, count: number,
    options: NativeRenderOptions, output: NativeRenderOutput): number;
  renderFree(output: NativeRenderOutput): void;
  rgbaToStraight(source: Uint8Array, sourceLength: number, sourceStride: number,
    destination: Uint8Array, destinationLength: number, destinationStride: number,
    width: number, height: number): number;
  pngEncode(source: Uint8Array, sourceLength: number, sourceStride: number,
    width: number, height: number, output: NativePngOutput): number;
  pngFree(output: NativePngOutput): void;
}

let koffiPromise: Promise<Koffi> | undefined;
let typesDefined = false;
const bindings = new Map<string, Promise<NativeLibrary>>();

const loadKoffi = async (): Promise<Koffi> => {
  if (!koffiPromise) {
    koffiPromise = import("koffi").then(
      module => ((module as { default?: unknown }).default ?? module) as unknown as Koffi,
      (cause: unknown) => {
        koffiPromise = undefined;
        throw new MissingDependencyError(
          "PNG conversion needs koffi: install `koffi` (npm install koffi)", { cause });
      });
  }
  return await koffiPromise;
};

/** Register the C ABI's struct layouts once per process (natural alignment,
 * matching svgpng_renderer/include/renderer.h and svgpng_shim). */
const defineTypes = (koffi: Koffi): void => {
  if (typesDefined) return;
  const bytePointer = koffi.pointer("uint8_t");
  const define = (name: string, fields: Record<string, unknown>): void => {
    try {
      koffi.struct(name, fields);
    } catch (error) {
      // A second copy of this module in one process registers the same ABI types on the shared koffi module.
      if (!(error instanceof Error) || !error.message.includes("Duplicate type name")) throw error;
    }
  };
  define("svgpng_v1_render_output", {
    pixels: bytePointer, pixels_length: "size_t",
    diagnostics: bytePointer, diagnostics_length: "size_t",
  });
  define("svgpng_v1_render_options", {
    abi_version: "uint32_t", width: "uint32_t", height: "uint32_t", background_rgba: "uint32_t",
    intrinsic_width: "double", intrinsic_height: "double", fit: "double",
    translate_x: "double", translate_y: "double",
  });
  define("svgpng_v1_png_output", { bytes: bytePointer, length: "size_t" });
  define("svgpng_v1_font", {
    bytes: bytePointer, length: "size_t",
    requested_family: bytePointer, family_length: "size_t",
    source_id: bytePointer, source_id_length: "size_t",
    fallback_order: "size_t",
  });
  typesDefined = true;
};

const loadBinding = async (path: string): Promise<NativeLibrary> => {
  const cached = bindings.get(path);
  if (cached) return await cached;
  const pending = (async (): Promise<NativeLibrary> => {
    const koffi = await loadKoffi();
    let library: KoffiLibrary;
    try {
      library = koffi.load(path);
    } catch (cause) {
      throw new MissingDependencyError(`Cannot load the svgpng native library: ${path}`, { cause });
    }
    try {
      defineTypes(koffi);
      const bind = <T>(definition: string): T => library.func(definition) as unknown as T;
      return {
        koffi,
        rootAttributes: bind("int svgpng_v1_root_attributes(const uint8_t *svg, size_t len, _Out_ svgpng_v1_render_output *output)"),
        render: bind("int svgpng_v1_render(const uint8_t *svg, size_t len, const svgpng_v1_font *fonts, size_t count, const svgpng_v1_render_options *options, _Out_ svgpng_v1_render_output *output)"),
        renderFree: bind("void svgpng_v1_render_free(_Inout_ svgpng_v1_render_output *output)"),
        rgbaToStraight: bind("int svgpng_v1_rgba_to_straight(const uint8_t *source, size_t source_length, size_t source_stride, uint8_t *destination, size_t destination_length, size_t destination_stride, size_t width, size_t height)"),
        pngEncode: bind("int svgpng_v1_png_encode(const uint8_t *source, size_t source_length, size_t source_stride, size_t width, size_t height, _Inout_ svgpng_v1_png_output *output)"),
        pngFree: bind("void svgpng_v1_png_free(_Inout_ svgpng_v1_png_output *output)"),
      };
    } catch (cause) {
      throw new MissingDependencyError(`Cannot load the svgpng native library ABI: ${path}`, { cause });
    }
  })();
  bindings.set(path, pending);
  try {
    return await pending;
  } catch (error) {
    bindings.delete(path);
    throw error;
  }
};

const libraryPath = (option: string | URL | undefined): string => {
  const configured = option ?? process.env.LOGIFOS_SVGPNG_LIBRARY;
  if (configured === undefined || configured === "") {
    throw new MissingDependencyError(
      "PNG conversion needs the svgpng native library: set LOGIFOS_SVGPNG_LIBRARY or pass the library option");
  }
  const path = configured instanceof URL ? fileURLToPath(configured) : configured;
  if (!existsSync(path)) {
    throw new MissingDependencyError(`Cannot find the svgpng native library: ${path}`);
  }
  return path;
};

const RGBA_STATUS_NAMES: Record<number, string> = {
  1: "invalid argument", 2: "arithmetic overflow", 3: "limit exceeded",
  4: "buffer too small", 5: "overlapping buffers",
};
const PNG_STATUS_NAMES: Record<number, string> = {
  1: "invalid argument", 2: "arithmetic overflow", 3: "limit exceeded",
  4: "buffer too small", 5: "allocation failed", 6: "encoding failed",
  7: "dependency version mismatch",
};

const renderFailure = (status: number): PngError => {
  const code: PngErrorCode = status === 1 ? "INPUT" : status === 2 ? "LIMIT" :
    status >= 3 && status <= 6 ? "FONT" : status === 7 ? "FORBIDDEN_REFERENCE" : "NATIVE";
  return new PngError(code, `SVGPNG rendering failed (status ${status})`, { status });
};

const rgbaFailure = (status: number): PngError => {
  const code: PngErrorCode = status === 1 || status === 4 || status === 5 ? "INPUT" :
    status === 2 || status === 3 ? "LIMIT" : "NATIVE";
  const name = RGBA_STATUS_NAMES[status] ?? `unknown status ${status}`;
  return new PngError(code, `SVGPNG RGBA conversion: ${name}`, { status });
};

const pngFailure = (status: number): PngError => {
  const code: PngErrorCode = status === 1 || status === 4 ? "INPUT" :
    status === 2 || status === 3 ? "LIMIT" : status === 5 || status === 6 ? "ENCODING" : "NATIVE";
  const name = PNG_STATUS_NAMES[status] ?? `unknown status ${status}`;
  return new PngError(code, `SVGPNG PNG encoding: ${name}`, { status });
};

const emptyRenderOutput = (): NativeRenderOutput =>
  ({ pixels: null, pixels_length: 0, diagnostics: null, diagnostics_length: 0 });

const pointerAddress = (binding: NativeLibrary, pointer: unknown): bigint => {
  if (pointer === null || pointer === undefined) return 0n;
  if (typeof pointer === "bigint") return pointer;
  if (typeof pointer === "number") return Number.isSafeInteger(pointer) ? BigInt(pointer) : 0n;
  try {
    return binding.koffi.address(pointer);
  } catch {
    return 0n;
  }
};

const copyRenderBytes = (binding: NativeLibrary, pointer: unknown, length: number,
  limit: number): Uint8Array => {
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) {
    throw nativeFailure("Renderer returned an invalid output pointer");
  }
  if (length > limit) throw limitFailure("Renderer output exceeds limits");
  const address = pointerAddress(binding, pointer);
  if (length <= 0 || address <= 0n || address > POINTER_MAX - BigInt(length)) {
    throw nativeFailure("Renderer returned an invalid output pointer");
  }
  let view: Uint8Array;
  try {
    view = new Uint8Array(binding.koffi.view(pointer, length));
  } catch (cause) {
    throw nativeFailure("Renderer returned an invalid output pointer", cause);
  }
  const copy = new Uint8Array(length);
  copy.set(view);
  return copy;
};

const decodeDiagnostics = (binding: NativeLibrary, output: NativeRenderOutput): unknown => {
  const bytes = copyRenderBytes(binding, output.diagnostics, output.diagnostics_length, DIAGNOSTIC_LIMIT);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch (cause) {
    throw nativeFailure("Renderer returned malformed diagnostics", cause);
  }
};

const rootAttributes = (binding: NativeLibrary, source: Uint8Array): Record<string, string> => {
  const output = emptyRenderOutput();
  try {
    const status = binding.rootAttributes(source, source.length, output);
    if (status !== 0) throw renderFailure(status);
    const attributes = decodeDiagnostics(binding, output);
    if (typeof attributes !== "object" || attributes === null || Array.isArray(attributes)
      || !Object.values(attributes).every(value => typeof value === "string")) {
      throw nativeFailure("Renderer returned invalid root attributes");
    }
    return attributes as Record<string, string>;
  } finally {
    binding.renderFree(output);
  }
};

const backgroundRgba = (channels: Color): number =>
  (((channels[0] << 24) | (channels[1] << 16) | (channels[2] << 8) | channels[3]) >>> 0);

const renderPixels = (binding: NativeLibrary, source: Uint8Array, layout: Layout): Uint8Array => {
  const options: NativeRenderOptions = {
    abi_version: 1,
    width: layout.width,
    height: layout.height,
    background_rgba: backgroundRgba(layout.background),
    intrinsic_width: layout.intrinsicWidth.toNumber(),
    intrinsic_height: layout.intrinsicHeight.toNumber(),
    fit: layout.scale.toNumber(),
    translate_x: layout.translateX.toNumber(),
    translate_y: layout.translateY.toNumber(),
  };
  const output = emptyRenderOutput();
  try {
    const status = binding.render(source, source.length, null, 0, options, output);
    if (status !== 0) throw renderFailure(status);
    if (output.pixels_length !== layout.bufferBytes) {
      throw nativeFailure("Renderer returned an invalid pixel buffer length");
    }
    const pixels = copyRenderBytes(binding, output.pixels, output.pixels_length, MAX_BUFFER_BYTES);
    const diagnostics = decodeDiagnostics(binding, output);
    if (typeof diagnostics !== "object" || diagnostics === null || Array.isArray(diagnostics)) {
      throw nativeFailure("Renderer returned invalid diagnostics");
    }
    return pixels;
  } finally {
    binding.renderFree(output);
  }
};

const rgbaToStraight = (binding: NativeLibrary, premultiplied: Uint8Array, layout: Layout): Uint8Array => {
  const straight = new Uint8Array(layout.bufferBytes);
  const status = binding.rgbaToStraight(premultiplied, premultiplied.length, layout.stride,
    straight, straight.length, layout.stride, layout.width, layout.height);
  if (status !== 0) throw rgbaFailure(status);
  return straight;
};

const encodePng = (binding: NativeLibrary, straight: Uint8Array, layout: Layout): Uint8Array => {
  const output: NativePngOutput = { bytes: null, length: 0 };
  try {
    const status = binding.pngEncode(straight, straight.length, layout.stride,
      layout.width, layout.height, output);
    if (status !== 0) throw pngFailure(status);
    const length = output.length;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length <= 0) {
      throw nativeFailure("PNG encoder returned an empty output");
    }
    if (length > MAX_BUFFER_BYTES) throw limitFailure("PNG encoder output exceeds limits");
    const address = pointerAddress(binding, output.bytes);
    if (address <= 0n || address > POINTER_MAX - BigInt(length)) {
      throw nativeFailure("PNG encoder returned an invalid output pointer");
    }
    let view: Uint8Array;
    try {
      view = new Uint8Array(binding.koffi.view(output.bytes, length));
    } catch (cause) {
      throw nativeFailure("PNG encoder returned an invalid output pointer", cause);
    }
    const copy = new Uint8Array(length);
    copy.set(view);
    return copy;
  } finally {
    binding.pngFree(output);
  }
};

/** Converts one SVG document (a string or UTF-8 bytes) to PNG through the
 * claricle svgpng native renderer (Node only). The svgpng native library
 * comes from `options.library` or `LOGIFOS_SVGPNG_LIBRARY`; koffi is loaded
 * lazily on the first conversion. A logifos SVG carries glyph outlines as
 * paths and no text, so no font input is passed. */
export async function svgToPng(svg: string | Uint8Array, options: PngOptions = {}): Promise<PngResult> {
  const source = rawInput(svg);
  const profile = RenderProfile.parse(options.profile === undefined ? {} : options.profile);
  const binding = await loadBinding(libraryPath(options.library));
  const attributes = rootAttributes(binding, source);
  const layout = profile.resolve(attributes);
  const pixels = renderPixels(binding, source, layout);
  const straight = rgbaToStraight(binding, pixels, layout);
  const png = encodePng(binding, straight, layout);
  return { png, width: layout.width, height: layout.height };
}

/** Converts a render result's SVG document to PNG; the same conversion as
 * `svgToPng(result.svg, options)`. */
export async function toPng(result: SvgResult, options: PngOptions = {}): Promise<PngResult> {
  if (typeof result !== "object" || result === null || typeof result.svg !== "string") {
    throw new PngError("INPUT", "toPng needs an SvgResult with an SVG document");
  }
  return await svgToPng(result.svg, options);
}
