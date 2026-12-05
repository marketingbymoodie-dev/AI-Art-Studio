/**
 * Seeds: the operator's own designs, ranked by sales and add-to-carts, with the
 * recipe fields the writer needs. Ad performance gets a slot in this ranking later.
 */
import { pool } from "../db";
import { signedLibraryUrls } from "../mockup-library-store";
import type { WriterSeed } from "./writer";

export type SeedRow = WriterSeed & {
  id: string;
  artworkPath: string | null;
  thumbUrl: string | null;
  createdAt: string;
};

type Row = {
  id: string;
  title: string | null;
  punchline: string | null;
  status: string;
  species: string;
  humour_operator: string;
  art_style: string;
  funny_truth: string;
  device_text: string;
  artwork_path: string | null;
  created_at: Date;
  sales: string | null;
  atc: string | null;
};

export async function listOwnDesigns(brand: string, limit = 60): Promise<SeedRow[]> {
  const result = await pool.query<Row>(
    `SELECT c.id, c.title, c.punchline, c.status, c.species, c.humour_operator, c.art_style, c.funny_truth, c.device_text,
            c.artwork_path, c.created_at,
            perf.sales, perf.atc
     FROM design_candidates c
     LEFT JOIN LATERAL (
       SELECT SUM(CASE WHEN e.event_type = 'sale' THEN e.quantity ELSE 0 END) AS sales,
              SUM(CASE WHEN e.event_type = 'atc' THEN e.quantity ELSE 0 END) AS atc
       FROM design_products p
       LEFT JOIN design_product_events e ON e.design_product_id = p.id
       WHERE p.job_id = c.id
     ) perf ON true
     WHERE c.shop_domain = $1
       AND c.status IN ('approved', 'promoted', 'pending')
       AND c.artwork_path IS NOT NULL AND c.artwork_path <> ''
     ORDER BY COALESCE(perf.sales, 0) DESC, COALESCE(perf.atc, 0) DESC,
              CASE c.status WHEN 'promoted' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
              c.created_at DESC
     LIMIT $2`,
    [brand, limit],
  );
  const urls = await signedLibraryUrls(result.rows.map((row) => row.artwork_path || "").filter(Boolean), 6 * 60 * 60).catch(() => new Map<string, string>());
  return result.rows.map((row) => ({
    id: row.id,
    title: String(row.title || "").trim(),
    punchline: String(row.punchline || "").trim(),
    status: row.status,
    species: row.species,
    humourOperator: row.humour_operator,
    artStyle: row.art_style,
    funnyTruth: row.funny_truth,
    deviceText: row.device_text,
    sales: Number(row.sales || 0),
    atc: Number(row.atc || 0),
    artworkPath: row.artwork_path,
    thumbUrl: row.artwork_path ? urls.get(row.artwork_path) ?? null : null,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

/** The seeds a "new" line uses: the ticked ids, else the top five by performance. */
export async function seedsForLine(brand: string, seedCandidateIds: string[]): Promise<WriterSeed[]> {
  const all = await listOwnDesigns(brand);
  const picked = seedCandidateIds.length ? all.filter((row) => seedCandidateIds.includes(row.id)) : all.slice(0, 5);
  return picked.map(({ id: _id, artworkPath: _path, thumbUrl: _url, createdAt: _at, ...seed }) => seed);
}
