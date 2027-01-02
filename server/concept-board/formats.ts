/**
 * Format taxonomy + hit rate by format.
 *
 * Niche start: the share of observed niche best-sellers in each format (from
 * approved research runs). Own data blends in as sent designs accumulate
 * (w = n/(n+K), K in shared/conceptBoard.ts). The operator approval rate is
 * kept as its own column — it is a taste signal, never a sales signal.
 */
import {
  STARTER_FORMATS,
  blendHitRate,
  formatSlug,
  formatTrackPoints,
  nicheHitRate,
  type FormatHitRate,
} from "@shared/conceptBoard";
import { formatTallies, insertFormats, listFormats, type FormatRow } from "./store";

export type FormatView = FormatRow & { hitRate: FormatHitRate; points: number };

/** Makes sure the brand has the starter taxonomy; returns every format row. */
export async function ensureFormats(brand: string): Promise<FormatRow[]> {
  const existing = await listFormats(brand);
  if (existing.length) return existing;
  await insertFormats(STARTER_FORMATS.map((row) => ({ brand, ...row, status: "active" as const, origin: "starter" as const })));
  return listFormats(brand);
}

/** Active formats (the writer's menu). Merged rows are hidden; proposed rows wait for the operator. */
export function activeFormats(rows: FormatRow[]): FormatRow[] {
  return rows.filter((row) => row.status === "active");
}

/** Resolve a writer/researcher-supplied format name or slug to an active row. Merged rows follow their survivor. */
export function matchFormat(rows: FormatRow[], raw: string | null | undefined): FormatRow | null {
  const slug = formatSlug(String(raw || ""));
  if (!slug) return null;
  const byId = rows.find((row) => row.id === raw);
  const hit = byId || rows.find((row) => row.slug === slug || formatSlug(row.name) === slug);
  if (!hit) return null;
  if (hit.status === "merged" && hit.mergedInto) {
    const survivor = rows.find((row) => row.id === hit.mergedInto);
    if (survivor) return survivor;
  }
  return hit;
}

export async function formatsWithHitRates(brand: string): Promise<FormatView[]> {
  const rows = await ensureFormats(brand);
  const tallies = await formatTallies(brand);
  const live = rows.filter((row) => row.status !== "merged");
  const rates: FormatHitRate[] = live.map((row) => {
    const nicheHits = tallies.niche.get(row.id) || 0;
    const own = tallies.own.get(row.id) || { made: 0, hits: 0 };
    const verdict = tallies.verdicts.get(row.id) || { approved: 0, dud: 0 };
    const nicheRate = nicheHitRate(nicheHits, tallies.nicheObserved, live.length);
    const ownRate = own.made > 0 ? own.hits / own.made : null;
    const blend = blendHitRate({ nicheRate, ownRate, ownMade: own.made });
    const approvalCount = verdict.approved + verdict.dud;
    return {
      formatId: row.id,
      nicheHits,
      nicheObserved: tallies.nicheObserved,
      nicheRate,
      ownMade: own.made,
      ownHits: own.hits,
      ownRate,
      approvalRate: approvalCount > 0 ? verdict.approved / approvalCount : null,
      approvalCount,
      blendWeight: blend.weight,
      blendedRate: blend.rate,
    };
  });
  const points = formatTrackPoints(rates);
  return rows.map((row) => {
    const hitRate = rates.find((rate) => rate.formatId === row.id) || {
      formatId: row.id, nicheHits: 0, nicheObserved: tallies.nicheObserved, nicheRate: null,
      ownMade: 0, ownHits: 0, ownRate: null, approvalRate: null, approvalCount: 0, blendWeight: 0, blendedRate: null,
    };
    return { ...row, hitRate, points: points.get(row.id) ?? 15 };
  });
}

/** Compact lines for the writer / scorer: name, slug, one-line description, track record. */
export function formatMenuMarkdown(views: FormatView[]): string {
  const active = views.filter((view) => view.status === "active");
  if (!active.length) return "";
  return active
    .map((view) => {
      const record = view.hitRate.blendedRate == null
        ? "no track record yet"
        : `${Math.round(view.hitRate.blendedRate * 100)}% of observed best-sellers` +
          (view.hitRate.ownMade ? `, ${view.hitRate.ownHits}/${view.hitRate.ownMade} own designs sold` : "");
      return `- ${view.slug}: ${view.name} — ${view.description} (${record})`;
    })
    .join("\n");
}
