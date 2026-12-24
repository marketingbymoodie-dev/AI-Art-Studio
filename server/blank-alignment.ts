/** How far an uploaded blank's shirt sits from the white master's mask. */

const SEARCH = 16;
const WARN_PX = 3;

export type AlignmentReport = {
  overlap: number;
  edgeOffsetPx: number;
  shiftX: number;
  shiftY: number;
  warning: string | null;
};

function lumAt(rgba: Uint8Array, i: number): number {
  const o = i * 4;
  return 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2];
}

function maskIou(mask: Uint8Array, w: number, h: number, sx: number, sy: number): number {
  let inter = 0;
  let union = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = mask[y * w + x] ? 1 : 0;
      const x2 = x - sx;
      const y2 = y - sy;
      const b = x2 >= 0 && y2 >= 0 && x2 < w && y2 < h && mask[y2 * w + x2] ? 1 : 0;
      if (a || b) union++;
      if (a && b) inter++;
    }
  }
  return union ? inter / union : 1;
}

function contourOffset(upload: Uint8Array, mask: Uint8Array, w: number, h: number): number {
  const offsets: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 800)));
  for (let y = 1; y < h - 1; y += step) {
    for (let x = 1; x < w - 1; x += step) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let nx = 0;
      let ny = 0;
      if (!mask[i - 1]) nx -= 1;
      if (!mask[i + 1]) nx += 1;
      if (!mask[i - w]) ny -= 1;
      if (!mask[i + w]) ny += 1;
      if (nx === 0 && ny === 0) continue;
      const len = Math.hypot(nx, ny) || 1;
      nx /= len;
      ny /= len;
      let bestT = 0;
      let bestG = -1;
      let prev: number | null = null;
      const reach = 8;
      for (let t = -reach; t <= reach; t++) {
        const x2 = Math.round(x + nx * t);
        const y2 = Math.round(y + ny * t);
        if (x2 < 0 || y2 < 0 || x2 >= w || y2 >= h) continue;
        const L = lumAt(upload, y2 * w + x2);
        if (prev != null) {
          const g = Math.abs(L - prev);
          if (g > bestG) {
            bestG = g;
            bestT = t;
          }
        }
        prev = L;
      }
      offsets.push(bestT);
    }
  }
  if (!offsets.length) return 0;
  offsets.sort((a, b) => Math.abs(a) - Math.abs(b));
  return Math.abs(offsets[Math.floor(offsets.length / 2)]);
}

export function measureGarmentAlignment(
  master: Uint8Array,
  upload: Uint8Array,
  mask: Uint8Array,
  w: number,
  h: number,
): AlignmentReport {
  const samples: number[] = [];
  const stride = Math.max(1, Math.floor(Math.sqrt((w * h) / 2500)));
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      if (mask[y * w + x]) samples.push(y * w + x);
    }
  }
  let shiftX = 0;
  let shiftY = 0;
  if (samples.length >= 4) {
    let bestSad = Infinity;
    for (let dy = -SEARCH; dy <= SEARCH; dy++) {
      for (let dx = -SEARCH; dx <= SEARCH; dx++) {
        let sad = 0;
        let n = 0;
        for (const i of samples) {
          const x = i % w;
          const y = (i - x) / w;
          const x2 = x + dx;
          const y2 = y + dy;
          if (x2 < 0 || y2 < 0 || x2 >= w || y2 >= h) continue;
          sad += Math.abs(lumAt(master, i) - lumAt(upload, y2 * w + x2));
          n++;
        }
        if (n < samples.length * 0.5) continue;
        const mean = sad / n;
        if (mean < bestSad) {
          bestSad = mean;
          shiftX = dx;
          shiftY = dy;
        }
      }
    }
  }
  const edgeOffsetPx = Math.round(Math.max(Math.hypot(shiftX, shiftY), contourOffset(upload, mask, w, h)) * 10) / 10;
  const overlap = Math.round(maskIou(mask, w, h, shiftX, shiftY) * 1000) / 1000;
  const warning = edgeOffsetPx > WARN_PX
    ? `The shirt or the props have moved about ${edgeOffsetPx} px from the white master. A design on this blank would sit in the wrong place.`
    : null;
  return { overlap, edgeOffsetPx, shiftX, shiftY, warning };
}

const ALIGN_SEARCH = 48;
const SCALE_MIN = 0.97;
const SCALE_MAX = 1.03;
const SCALE_STEP = 0.005;

export type GarmentTransform = {
  shiftX: number;
  shiftY: number;
  scale: number;
};

function maskCentroid(mask: Uint8Array, w: number, h: number): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      sx += x;
      sy += y;
      n++;
    }
  }
  if (!n) return { x: (w - 1) / 2, y: (h - 1) / 2 };
  return { x: sx / n, y: sy / n };
}

function sampleRgba(rgba: Uint8Array, w: number, h: number, x: number, y: number): [number, number, number, number] {
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(x)));
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(y)));
  const x1 = Math.max(0, Math.min(w - 1, x0 + 1));
  const y1 = Math.max(0, Math.min(h - 1, y0 + 1));
  const tx = Math.max(0, Math.min(1, x - x0));
  const ty = Math.max(0, Math.min(1, y - y0));
  const at = (px: number, py: number, c: number) => rgba[(py * w + px) * 4 + c];
  const mix = (c: number) => {
    const top = at(x0, y0, c) * (1 - tx) + at(x1, y0, c) * tx;
    const bot = at(x0, y1, c) * (1 - tx) + at(x1, y1, c) * tx;
    return Math.round(top * (1 - ty) + bot * ty);
  };
  return [mix(0), mix(1), mix(2), mix(3)];
}

function sourcePoint(
  x: number,
  y: number,
  transform: GarmentTransform,
  centre: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: centre.x + (x + transform.shiftX - centre.x) / transform.scale,
    y: centre.y + (y + transform.shiftY - centre.y) / transform.scale,
  };
}

function translationSad(
  master: Uint8Array,
  upload: Uint8Array,
  samples: number[],
  w: number,
  h: number,
  transform: GarmentTransform,
  centre: { x: number; y: number },
): number {
  let sad = 0;
  let n = 0;
  for (const i of samples) {
    const x = i % w;
    const y = (i - x) / w;
    const src = sourcePoint(x, y, transform, centre);
    if (src.x < 0 || src.y < 0 || src.x >= w || src.y >= h) continue;
    const sampled = sampleRgba(upload, w, h, src.x, src.y);
    const o = i * 4;
    sad += Math.abs(master[o] - sampled[0]) + Math.abs(master[o + 1] - sampled[1]) + Math.abs(master[o + 2] - sampled[2]);
    n++;
  }
  if (n < samples.length * 0.5) return Infinity;
  return sad / n;
}

function maskSamples(mask: Uint8Array, w: number, h: number): number[] {
  const samples: number[] = [];
  const stride = Math.max(1, Math.floor(Math.sqrt((w * h) / 2500)));
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      if (mask[y * w + x]) samples.push(y * w + x);
    }
  }
  return samples;
}

/** Best shirt translation, plus a uniform scale within ±3% when that lowers the mismatch. */
export function findGarmentTransform(
  master: Uint8Array,
  upload: Uint8Array,
  mask: Uint8Array,
  w: number,
  h: number,
): GarmentTransform {
  const samples = maskSamples(mask, w, h);
  const centre = maskCentroid(mask, w, h);
  let best: GarmentTransform = { shiftX: 0, shiftY: 0, scale: 1 };
  if (samples.length < 4) return best;
  let bestSad = Infinity;
  const consider = (candidate: GarmentTransform) => {
    const sad = translationSad(master, upload, samples, w, h, candidate, centre);
    if (sad < bestSad) {
      bestSad = sad;
      best = candidate;
    }
  };
  for (let dy = -ALIGN_SEARCH; dy <= ALIGN_SEARCH; dy++) {
    for (let dx = -ALIGN_SEARCH; dx <= ALIGN_SEARCH; dx++) {
      consider({ shiftX: dx, shiftY: dy, scale: 1 });
    }
  }
  const origin = best;
  for (let scale = SCALE_MIN; scale <= SCALE_MAX + 1e-9; scale += SCALE_STEP) {
    const rounded = Math.round(scale * 1000) / 1000;
    if (rounded === 1) continue;
    consider({ shiftX: origin.shiftX, shiftY: origin.shiftY, scale: rounded });
  }
  const scaled = best;
  for (let dy = scaled.shiftY - 2; dy <= scaled.shiftY + 2; dy++) {
    for (let dx = scaled.shiftX - 2; dx <= scaled.shiftX + 2; dx++) {
      if (dx === scaled.shiftX && dy === scaled.shiftY) continue;
      consider({ shiftX: dx, shiftY: dy, scale: scaled.scale });
    }
  }
  return best;
}

/** Move the upload onto the master. Pixels past the original edge repeat the edge pixel. */
export function applyGarmentTransform(
  upload: Uint8Array,
  w: number,
  h: number,
  transform: GarmentTransform,
  mask: Uint8Array,
): Uint8Array {
  const centre = maskCentroid(mask, w, h);
  const out = new Uint8Array(upload.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const src = sourcePoint(x, y, transform, centre);
      const sampled = sampleRgba(upload, w, h, src.x, src.y);
      const o = (y * w + x) * 4;
      out[o] = sampled[0];
      out[o + 1] = sampled[1];
      out[o + 2] = sampled[2];
      out[o + 3] = sampled[3];
    }
  }
  return out;
}
