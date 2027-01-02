import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const serverDir = path.join(process.cwd(), "server");
const eventsSql = readFileSync(path.join(serverDir, "design-product-events.ts"), "utf8");
const migrationSql = readFileSync(path.join(serverDir, "migrations", "startup.ts"), "utf8");

function indexPredicate(name: string): string {
  const re = new RegExp(
    `CREATE UNIQUE INDEX IF NOT EXISTS "${name}"[\\s\\S]*?WHERE ([^\\n]+)`,
  );
  const match = migrationSql.match(re);
  if (!match) throw new Error(`missing unique index ${name}`);
  return match[1].replace(/"/g, "").replace(/[`,"\r]+$/g, "").replace(/\s+/g, " ").trim();
}

function conflictPredicate(constantName: string): string {
  const re = new RegExp(`${constantName} =\\s*\\n\\s*"([^"]+)"`);
  const match = eventsSql.match(re);
  if (!match) throw new Error(`missing ${constantName}`);
  const where = match[1].split(" WHERE ")[1];
  if (!where) throw new Error(`${constantName} has no WHERE`);
  return where.replace(/\s+/g, " ").trim();
}

describe("design product event conflict targets", () => {
  it("matches the sale partial unique index, including IS NOT NULL", () => {
    expect(conflictPredicate("SALE_CONFLICT_TARGET")).toBe(
      indexPredicate("design_product_events_sale_dedupe_idx"),
    );
  });

  it("matches the add-to-cart partial unique index, including IS NOT NULL", () => {
    expect(conflictPredicate("ATC_CONFLICT_TARGET")).toBe(
      indexPredicate("design_product_events_cart_token_idx"),
    );
  });
});
