import type { SvgResult } from "./types.js";

/** The lowercase hex SHA-256 of a document's UTF-8 bytes — the digest the
 * engine's receipt records as `svg_sha256` (rs#267). WebCrypto, so the same
 * call runs in the browser and in Node. */
export async function svgSha256(svg: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(svg));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Whether a render result's receipt names its document: the SVG's SHA-256
 * equals `receipt.svg_sha256`. A document changed by one byte after the
 * render fails the check; so does a result without a document or a digest. */
export async function verifyReceipt(result: SvgResult): Promise<boolean> {
  if (typeof result?.svg !== "string" || typeof result?.receipt?.svg_sha256 !== "string") return false;
  return (await svgSha256(result.svg)) === result.receipt.svg_sha256;
}
