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
    return sharp(bytes).flatten({ background: { r: 128, g: 128, b: 128 } }).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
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
