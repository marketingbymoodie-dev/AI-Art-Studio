/**
 * My Pet quality helpers that stay free of sharp and network calls.
 * The pet mask is a box on the original artwork. Pixels outside it stay
 * the original design, including the lettering. The operator nudge shifts
 * that box in the same 0–1 space.
 */

export type PetMask = {
  x: number;
  y: number;
  w: number;
  h: number;
  nudgeX: number;
  nudgeY: number;
  nudgeW: number;
  nudgeH: number;
  letteringOverlapsPet: boolean;
};

export type NormRect = { x: number; y: number; w: number; h: number };

const MIN_SPAN = 0.02;

function unit(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return n;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

export function emptyPetMask(): PetMask {
  return { x: 0, y: 0, w: 1, h: 1, nudgeX: 0, nudgeY: 0, nudgeW: 0, nudgeH: 0, letteringOverlapsPet: false };
}

/** Accept a vision or stored payload. Invalid boxes become null. */
export function parsePetMask(raw: unknown): PetMask | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const x = unit(r.x, NaN);
  const y = unit(r.y, NaN);
  const w = unit(r.w, NaN);
  const h = unit(r.h, NaN);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return null;
  return {
    x: clamp01(x),
    y: clamp01(y),
    w: Math.min(1, Math.max(MIN_SPAN, w)),
    h: Math.min(1, Math.max(MIN_SPAN, h)),
    nudgeX: clampSpan(unit(r.nudgeX, 0)),
    nudgeY: clampSpan(unit(r.nudgeY, 0)),
    nudgeW: clampSpan(unit(r.nudgeW, 0)),
    nudgeH: clampSpan(unit(r.nudgeH, 0)),
    letteringOverlapsPet: r.letteringOverlapsPet === true,
  };
}

function clampSpan(n: number): number {
  return Math.min(1, Math.max(-1, n));
}

/** Box after the operator nudge, still inside the artwork. */
export function resolvedPetMask(mask: PetMask): NormRect {
  let x = clamp01(mask.x + mask.nudgeX);
  let y = clamp01(mask.y + mask.nudgeY);
  let w = Math.min(1 - x, Math.max(MIN_SPAN, mask.w + mask.nudgeW));
  let h = Math.min(1 - y, Math.max(MIN_SPAN, mask.h + mask.nudgeH));
  if (x + w > 1) w = Math.max(MIN_SPAN, 1 - x);
  if (y + h > 1) h = Math.max(MIN_SPAN, 1 - y);
  return { x, y, w, h };
}

export function withPetMaskNudge(mask: PetMask, nudge: Partial<Pick<PetMask, "nudgeX" | "nudgeY" | "nudgeW" | "nudgeH">>): PetMask {
  return parsePetMask({ ...mask, ...nudge }) || mask;
}

/**
 * Copy the edited pet back onto the original. Both buffers are RGBA of the
 * same width and height. Pixels outside the box are the original bytes.
 */
export function compositePetRegion(
  original: Uint8Array,
  edited: Uint8Array,
  width: number,
  height: number,
  rect: NormRect,
): Uint8Array {
  if (original.length !== width * height * 4 || edited.length !== original.length) {
    throw new Error("Pet mask composite expects matching RGBA buffers.");
  }
  const out = new Uint8Array(original);
  const x0 = Math.max(0, Math.floor(rect.x * width));
  const y0 = Math.max(0, Math.floor(rect.y * height));
  const x1 = Math.min(width, Math.ceil((rect.x + rect.w) * width));
  const y1 = Math.min(height, Math.ceil((rect.y + rect.h) * height));
  for (let y = y0; y < y1; y++) {
    const row = y * width * 4;
    const start = row + x0 * 4;
    const end = row + x1 * 4;
    out.set(edited.subarray(start, end), start);
  }
  return out;
}

/** Largest one-pixel step on opaque pixels. A soft or downscaled edge scores lower. */
export function edgeEnergy(rgba: Uint8Array, width: number, height: number): number {
  let peak = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3] < 16 || rgba[i + 7] < 16) continue;
      const left = rgba[i] + rgba[i + 1] + rgba[i + 2];
      const right = rgba[i + 4] + rgba[i + 5] + rgba[i + 6];
      const step = Math.abs(left - right);
      if (step > peak) peak = step;
    }
  }
  return peak;
}

/**
 * Sent with the two images. Listed lettering is a required element: missing
 * words, different words, or the same words in another place all fail.
 */
export function myPetKeepElementsCheckText(note: string): string {
  const kept = String(note || "").trim();
  return [
    `Keep elements: ${kept || "None."}`,
    "elementsMatch is true when no keep-elements note is given, or when every listed element is still in Image 2 at the same position, size, and stroke weight as Image 1.",
    "A missing or changed element makes elementsMatch false.",
    "Lettering named in the keep-elements note is a required element. elementsMatch is false when that wording is missing, when any word is different, or when it is not in the stated position.",
    "Breed, species, coat, markings, and ear shape may change. A cat replacing a dog, or any other species swap, still matches.",
    "A keep-elements note overrides any no-outline or no-stroke wording: a listed frame, border, badge, or card edge is part of the artwork.",
  ].join(" ");
}

/**
 * A listed frame, border, badge, lettering line, or other graphic must still match Image 1.
 * An empty note has nothing to check.
 */
export function myPetElementsCheckPass(args: { note: string; elementsMatch: boolean }): { pass: boolean; reason: string } {
  if (!String(args.note || "").trim()) return { pass: true, reason: "" };
  if (args.elementsMatch) return { pass: true, reason: "" };
  return { pass: false, reason: "A listed element is missing or changed." };
}

/** A shopper generate records one render. The quality retry stays inside that one row. */
export function myPetQualityRetryAllowed(qaFailed: boolean, alreadyRetried: boolean): boolean {
  return qaFailed && !alreadyRetried;
}

/** Shown when both the first edit and the one retry miss the pose. The image is not saved. */
export const MY_PET_POSE_REJECTED_MESSAGE = "We couldn't match this design's pose, so this one wasn't saved. Please try again.";

/** Shown when the photo does not include the body and the retry still misses a paw position. */
export const MY_PET_BODY_PHOTO_MESSAGE = "A photo showing more of your pet's body works best, so this one wasn't saved.";

export class MyPetPoseRejectedError extends Error {
  constructor(message: string = MY_PET_POSE_REJECTED_MESSAGE) {
    super(message);
    this.name = "MyPetPoseRejectedError";
  }
}

const HIDDEN_BODY_PART = /\b(paws?|legs?|hindquarters?|haunches?|torso|lower body|body)\b/i;
const HIDDEN_BODY_PHRASE = /not visible|aren'?t visible|isn'?t visible|are not visible|is not visible|outside the frame|out of (?:the )?frame|can(?:not|'t) see|no visible/i;

/** True when the photo description says the paws or body are outside the frame. */
export function petPhotoOmitsBody(description: string): boolean {
  const text = String(description || "");
  return HIDDEN_BODY_PART.test(text) && HIDDEN_BODY_PHRASE.test(text);
}

/**
 * Extra paws, a missing knife, frame, lettering, or wrong wording keep the pose message.
 * A paw-position miss after a face-only photo asks for more of the body.
 */
export function myPetShopperRejectionMessage(args: {
  petDescription: string;
  elementsPass: boolean;
  extraPaw: boolean;
  positionMiss: boolean;
}): string {
  if (args.elementsPass && !args.extraPaw && args.positionMiss && petPhotoOmitsBody(args.petDescription)) {
    return MY_PET_BODY_PHOTO_MESSAGE;
  }
  return MY_PET_POSE_REJECTED_MESSAGE;
}

/** Reads the totals the pose note assigns. Null when that sentence is missing. */
export function poseNotePawCounts(note: string): { front: number | null; hind: number | null } {
  const read = (label: string) => {
    const match = new RegExp(`visible ${label} paws:\\s*(\\d+)`, "i").exec(note || "");
    if (!match) return null;
    const n = Number(match[1]);
    return Number.isInteger(n) && n >= 0 && n <= 12 ? n : null;
  };
  return { front: read("front"), hind: read("hind") };
}

/**
 * Extra means Image 2 shows more paws than the note. A position miss is a paw
 * that is raised, planted, folded, hidden, or holding the wrong thing, or a
 * required paw that was not drawn. Breed and species are not a miss.
 */
export function myPetPawMissKind(args: {
  note: string;
  visibleFrontPaws: number | null;
  visibleHindPaws: number | null;
  frontMatch: boolean;
  hindMatch: boolean;
}): { extraPaw: boolean; positionMiss: boolean } {
  const expected = poseNotePawCounts(args.note);
  const extraPaw =
    (expected.front != null && args.visibleFrontPaws != null && args.visibleFrontPaws > expected.front) ||
    (expected.hind != null && args.visibleHindPaws != null && args.visibleHindPaws > expected.hind);
  const fewerPaws =
    (expected.front != null && args.visibleFrontPaws != null && args.visibleFrontPaws < expected.front) ||
    (expected.hind != null && args.visibleHindPaws != null && args.visibleHindPaws < expected.hind);
  const countsMatch =
    expected.front != null &&
    expected.hind != null &&
    args.visibleFrontPaws === expected.front &&
    args.visibleHindPaws === expected.hind;
  return {
    extraPaw,
    positionMiss: fewerPaws || (countsMatch && (!args.frontMatch || !args.hindMatch)),
  };
}

/** True only when the note gives both paw totals. A missing or partial note is not compared. */
export function poseNoteHasPawCounts(note: string): boolean {
  const expected = poseNotePawCounts(note);
  return expected.front != null && expected.hind != null;
}

/**
 * The note's counts win. A matching count still fails when a paw is raised,
 * planted, folded, hidden, or holding the wrong thing. A note without both
 * counts skips this comparison, including a double-counted 4/4 reply.
 */
export function myPetPawCheckPass(args: {
  note: string;
  visibleFrontPaws: number | null;
  visibleHindPaws: number | null;
  frontMatch: boolean;
  hindMatch: boolean;
}): { pass: boolean; reason: string } {
  const expected = poseNotePawCounts(args.note);
  if (expected.front == null || expected.hind == null) {
    return { pass: true, reason: "The pose note has no paw counts, so paw count and position were not compared." };
  }
  if (args.visibleFrontPaws == null || args.visibleHindPaws == null) {
    return { pass: false, reason: "The vision check did not return paw counts." };
  }
  const reason = `Visible front paws ${args.visibleFrontPaws} (note ${expected.front}). Visible hind paws ${args.visibleHindPaws} (note ${expected.hind}).`;
  const countsOk = args.visibleFrontPaws === expected.front && args.visibleHindPaws === expected.hind;
  if (!countsOk || !args.frontMatch || !args.hindMatch) {
    const position = countsOk ? " A paw's position or what it holds does not match the note." : "";
    return { pass: false, reason: `${reason}${position}` };
  }
  return { pass: true, reason };
}

/**
 * Internal log label. An empty note never produces a pose rejection.
 * A missing frame, prop, or lettering is separate from a pose miss.
 */
export function myPetQualityRejection(args: {
  note: string;
  posePass: boolean;
  elementsPass: boolean;
}): string | null {
  const labels: string[] = [];
  if (!args.elementsPass) labels.push("rejected: elements missing");
  if (poseNoteHasPawCounts(args.note) && !args.posePass) labels.push("rejected: pose mismatch (note present)");
  return labels.length ? labels.join("; ") : null;
}

export function clipMyPetNote(value: unknown, max = 500): string {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}
