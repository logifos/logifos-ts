import type { Design, Options } from "./types.js";

/** The closed set of a design's top-level fields. */
const designFields = new Set([
  "version", "math_constants", "typography", "script_scale_percent",
  "script_script_scale_percent", "spacing", "canvas", "alt_text", "structures", "explorer",
  "profile",
]);

/** A configuration is not a valid design block: wrong shape, unknown field, or
 * an unsupported version. The engine validates everything inside the fields. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Validates a parsed configuration and returns it as a Design. */
export function validateConfig(value: unknown): Design {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError("the configuration must be a mapping");
  }
  const design: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!designFields.has(key)) {
      throw new ConfigError(`unknown configuration field: ${JSON.stringify(key)}`);
    }
    design[key] = field;
  }
  const version = design.version === undefined ? 1 : design.version;
  if (version !== 1) {
    throw new ConfigError(`unsupported configuration version: ${JSON.stringify(version)}`);
  }
  design.version = 1;
  return design as unknown as Design;
}

/** Parses configuration text; the document is JSON, which is also valid YAML. */
export function parseConfig(text: string): Design {
  return validateConfig(text.trim() === "" ? {} : JSON.parse(text));
}

/** A configuration: a Design mapping, or the text of a configuration document. */
export type Config = Design | Record<string, unknown> | string;

/** Merges a configuration into render options without mutating either. A
 * configuration beside an authored `options.design` is a conflict, never an
 * override; the caller passes one or the other. */
export function resolveConfig(options: Options | undefined, config: Config): Options {
  if (options !== undefined && options.design !== undefined) {
    throw new ConfigError("pass either a config or options.design, not both");
  }
  const design = typeof config === "string" ? parseConfig(config) : validateConfig(config);
  return { ...options, design };
}
