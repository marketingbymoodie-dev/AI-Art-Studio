/**
 * Reference URL → style traits ONLY.
 *
 * The guardrail: the fetched image is shown to one vision call whose only job
 * is to describe palette, line weight, layout, texture and finish. What comes
 * back is plain text; the image bytes are dropped here and never stored, never
 * handed to the brief writer and never used as an image input to the renderer.
 * `processFeedbackLine` enforces the same thing structurally (see worker.test).
 */
import dns from "node:dns/promises";
import net from "node:net";
import sharp from "sharp";
import { catalogueDraftCostUsd } from "@shared/catalogueBulkImport";
import { runConceptEngine, takeConceptEngineUsage, type ConceptEngine, type ConceptUserContent } from "../concept-engine";

export const STYLE_TRAIT_KEYS = ["palette", "lineWeight", "layout", "texture", "finish"] as const;
export type StyleTraitKey = (typeof STYLE_TRAIT_KEYS)[number];
export type StyleTraits = Record<StyleTraitKey, string>;

const FETCH_TIMEOUT_MS = 15_000;
const MAX_BYTES = 12 * 1024 * 1024;
const TRAIT_TIMEOUT_MS = 60_000;
/** Uploads stored in the private mockup-library bucket, one path per line in reference_url. */
export const STORED_REFERENCE_PREFIX = "library:";
export const MAX_REFERENCE_UPLOADS = 4;
export const REFERENCE_UPLOADS_PER_HOUR = 20;
const STORED_REFERENCE_PATH = /^concept-board\/refs\/[0-9a-f-]{36}\.jpg$/i;
const UPLOAD_HOUR_MS = 60 * 60 * 1000;

/** Words that would smuggle content through a "style" field. The trait text is scrubbed of these sentences. */
const CONTENT_WORDS =
  /\b(dog|cat|puppy|kitten|pet|animal|person|man|woman|child|kid|face|eyes?|paws?|tail|character|mascot|logo|brand|text says|reads|caption|slogan|quote|joke|wording|words?|letters?|sign|scene shows|depicts|showing|wearing|holding|sitting|standing)\b/i;

function hostIsPrivate(address: string): boolean {
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80") || lower.startsWith("::ffff:");
  }
  const parts = address.split(".").map(Number);
  if (parts.length !== 4) return true;
  const [a, b] = parts;
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function parseReferenceUrl(raw: unknown): URL | null {
  const text = String(raw || "").trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("That reference URL is not a valid address.");
  }
  if (url.protocol !== "https:") throw new Error("Reference URLs must start with https://.");
  if (!url.hostname || url.hostname === "localhost" || url.hostname.endsWith(".local")) throw new Error("That reference host is not allowed.");
  if (url.username || url.password) throw new Error("Reference URLs cannot carry credentials.");
  return url;
}

/** Downloads a public https image and returns a ≤1024px JPEG for the vision call. Nothing is stored. */
export async function fetchReferenceImage(url: URL): Promise<Buffer> {
  const resolved = await dns.lookup(url.hostname).catch(() => null);
  if (!resolved || hostIsPrivate(resolved.address)) throw new Error("That reference host is not reachable from here.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: "follow", headers: { accept: "image/*" } });
    if (!res.ok) throw new Error(`The reference URL answered ${res.status}.`);
    const type = String(res.headers.get("content-type") || "").toLowerCase();
    if (!type.startsWith("image/")) throw new Error("The reference URL is not an image. Use the direct image address.");
    const length = Number(res.headers.get("content-length") || 0);
    if (length > MAX_BYTES) throw new Error("The reference image is larger than 12 MB.");
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_BYTES) throw new Error("The reference image is larger than 12 MB.");
    return toReferenceJpeg(bytes);
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new Error("The reference URL took too long to answer.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const TRAITS_SYSTEM = [
  "You describe the STYLE of an image for an art director. Never the content.",
  "Return JSON only: {\"palette\": string, \"lineWeight\": string, \"layout\": string, \"texture\": string, \"finish\": string}.",
  "palette: dominant and accent colours, saturation, contrast, warm/cool — as colours, not as named objects.",
  "lineWeight: outline presence and thickness, hand-drawn vs clean vector, hatching, edge softness.",
  "layout: composition — centred, stacked, badge, silhouette, negative space, density, framing devices.",
  "texture: flat fill, grain, halftone, paper, brush, gradients, noise.",
  "finish: overall print finish — distressed, crisp, screen-print, risograph, painterly, embroidery-like, etc.",
  "Forbidden: subjects, animals, people, objects, actions, scenes, text, words, jokes, brands, logos, named characters. If a trait would need any of those, describe the visual quality instead.",
  "Each field ≤ 25 words.",
].join("\n");

type TraitEngineRow = Partial<Record<StyleTraitKey, unknown>>;

const TRAITS_ENGINE: ConceptEngine<TraitEngineRow> = {
  id: "concept-board-style-traits",
  logTag: "[concept-board:traits]",
  noun: "Style reader",
  system: TRAITS_SYSTEM,
  maxTokens: 600,
  parse(raw: unknown) {
    const obj = Array.isArray(raw) ? raw[0] : raw;
    if (!obj || typeof obj !== "object") return null;
    return [obj as TraitEngineRow];
  },
};

/** Keeps only the five style keys, drops any sentence that names content. */
export function sanitizeStyleTraits(raw: TraitEngineRow | null | undefined): StyleTraits {
  const out = {} as StyleTraits;
  for (const key of STYLE_TRAIT_KEYS) {
    const value = String(raw?.[key] ?? "").replace(/\s+/g, " ").trim();
    const kept = value
      .split(/(?<=[.;])\s+/)
      .filter((sentence) => sentence && !CONTENT_WORDS.test(sentence))
      .join(" ")
      .slice(0, 240);
    out[key] = kept;
  }
  return out;
}

export function styleTraitsText(traits: StyleTraits): string {
  const labels: Record<StyleTraitKey, string> = {
    palette: "Palette",
    lineWeight: "Line weight",
    layout: "Layout",
    texture: "Texture",
    finish: "Finish",
  };
  return STYLE_TRAIT_KEYS.filter((key) => traits[key]).map((key) => `${labels[key]}: ${traits[key]}`).join("\n");
}

export type StyleTraitsResult = { traits: StyleTraits; text: string; costUsd: number | null; model: string };

/**
 * Runs the vision call. `run` is injectable so tests can assert that what leaves
 * this function is text only.
 */
export async function extractStyleTraits(
  image: Buffer,
  run: (engine: ConceptEngine<TraitEngineRow>, content: ConceptUserContent, timeoutMs: number) => Promise<TraitEngineRow[]> = runConceptEngine,
): Promise<StyleTraitsResult> {
  const rows = await run(
    TRAITS_ENGINE,
    [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image.toString("base64") } },
      { type: "text", text: "Describe the style only. JSON with the five keys." },
    ],
    TRAIT_TIMEOUT_MS,
  );
  const traits = sanitizeStyleTraits(rows[0]);
  const text = styleTraitsText(traits);
  if (!text) throw new Error("No usable style traits came back from that reference.");
  const usage = takeConceptEngineUsage();
  return {
    traits,
    text,
    costUsd: usage ? catalogueDraftCostUsd(usage.usage, usage.model) : null,
    model: usage?.model || "",
  };
}

/** URL in, plain-text traits out. The image buffer dies with this call. */
export async function styleTraitsFromUrl(raw: string): Promise<StyleTraitsResult> {
  const url = parseReferenceUrl(raw);
  if (!url) throw new Error("Paste an https:// image address.");
  const image = await fetchReferenceImage(url);
  return extractStyleTraits(image);
}

/** Same pixels the URL fetch hands to the vision call: ≤1024px JPEG. */
export function toReferenceJpeg(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes).flatten({ background: { r: 128, g: 128, b: 128 } }).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}

function sniffReferenceKind(bytes: Buffer): "jpeg" | "png" | "gif" | "webp" | "svg" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length >= 6) {
    const gif = bytes.subarray(0, 6).toString("ascii");
    if (gif === "GIF87a" || gif === "GIF89a") return "gif";
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  const head = bytes.subarray(0, Math.min(bytes.length, 512)).toString("utf8").replace(/^\uFEFF/, "").trim().toLowerCase();
  if (head.startsWith("<svg") || head.startsWith("<!doctype svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "svg";
  return null;
}

/** One uploaded file → the JPEG we store. Rejects SVG, other types, and files sharp cannot decode. */
export async function decodeReferenceUpload(bytes: Buffer): Promise<Buffer> {
  if (bytes.length > MAX_BYTES) throw new Error("Each reference image must be 12 MB or smaller.");
  const kind = sniffReferenceKind(bytes);
  if (kind === "svg") throw new Error("SVG reference images are not accepted. Use JPEG, PNG, WebP, or GIF.");
  if (!kind) throw new Error("Reference images must be JPEG, PNG, WebP, or GIF.");
  try {
    return await toReferenceJpeg(bytes);
  } catch {
    throw new Error("That file could not be read as an image.");
  }
}

export async function decodeReferenceUploads(files: Buffer[]): Promise<Buffer[]> {
  if (files.length > MAX_REFERENCE_UPLOADS) throw new Error("Up to 4 reference images per line.");
  const out: Buffer[] = [];
  for (let index = 0; index < files.length; index++) {
    try {
      out.push(await decodeReferenceUpload(files[index]));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Reference image ${index + 1}: ${message}`);
    }
  }
  return out;
}

/** Base64 strings (optionally data-URLs) from the feedback post. Absent means no uploads. */
export function referenceImageBuffers(value: unknown): Buffer[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error("Reference images must be a list.");
  return value.map((item, index) => {
    if (typeof item !== "string" || !item.trim()) throw new Error(`Reference image ${index + 1} was empty.`);
    const text = item.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
    const bytes = Buffer.from(text, "base64");
    if (!bytes.length) throw new Error(`Reference image ${index + 1} was empty.`);
    return bytes;
  });
}

export function storedReferencePaths(raw: string | null | undefined): string[] {
  const paths: string[] = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(STORED_REFERENCE_PREFIX)) continue;
    const path = trimmed.slice(STORED_REFERENCE_PREFIX.length);
    if (STORED_REFERENCE_PATH.test(path)) paths.push(path);
  }
  return paths;
}

export function hasStoredReference(raw: string | null | undefined): boolean {
  return String(raw || "").split(/\r?\n/).some((line) => line.trim().startsWith(STORED_REFERENCE_PREFIX));
}

/** https lines stay plain URLs. Stored files are `library:concept-board/refs/{uuid}.jpg`, one per line. */
export function splitReferenceField(raw: string): { urls: string[]; paths: string[] } {
  const urls: string[] = [];
  const paths: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith(STORED_REFERENCE_PREFIX)) {
      urls.push(trimmed);
      continue;
    }
    const path = trimmed.slice(STORED_REFERENCE_PREFIX.length);
    if (!STORED_REFERENCE_PATH.test(path)) throw new Error("That stored reference path is not valid.");
    paths.push(path);
  }
  return { urls, paths };
}

export function composeReferenceField(httpsUrl: string | null, paths: string[]): string | null {
  const lines: string[] = [];
  if (httpsUrl) lines.push(httpsUrl);
  for (const path of paths) {
    if (!STORED_REFERENCE_PATH.test(path)) throw new Error("That stored reference path is not valid.");
    lines.push(`${STORED_REFERENCE_PREFIX}${path}`);
  }
  return lines.length ? lines.join("\n") : null;
}

export async function removeStoredReferenceFiles(
  raw: string | null | undefined,
  remove: (path: string) => Promise<void>,
): Promise<void> {
  for (const path of storedReferencePaths(raw)) {
    try {
      await remove(path);
    } catch (err) {
      console.warn("[concept-board] reference cleanup failed:", path, (err as Error).message);
    }
  }
}

const uploadHits = new Map<string, Array<{ at: number; id: number }>>();
let uploadHitSeq = 0;

/** Counts images, not lines. Returns the slot ids so a failed post can give them back. */
export function reserveReferenceUploads(shop: string, count: number, now = Date.now()): number[] {
  if (count <= 0) return [];
  const recent = (uploadHits.get(shop) || []).filter((hit) => now - hit.at < UPLOAD_HOUR_MS);
  if (recent.length + count > REFERENCE_UPLOADS_PER_HOUR) {
    uploadHits.set(shop, recent);
    throw new Error("Reference upload limit reached: 20 images per hour for this shop. Try again later.");
  }
  const ids: number[] = [];
  const added = Array.from({ length: count }, () => {
    const id = ++uploadHitSeq;
    ids.push(id);
    return { at: now, id };
  });
  uploadHits.set(shop, recent.concat(added));
  return ids;
}

export function releaseReferenceUploads(shop: string, ids: number[]): void {
  if (!ids.length) return;
  const drop = new Set(ids);
  uploadHits.set(shop, (uploadHits.get(shop) || []).filter((hit) => !drop.has(hit.id)));
}

export function resetReferenceUploadLimitForTests(): void {
  uploadHits.clear();
}
