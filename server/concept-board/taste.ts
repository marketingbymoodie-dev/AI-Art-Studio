/**
 * Taste file: per-brand house rules the writer always obeys.
 * Phase 1 ships the read side only (no rules yet → empty). The proposal /
 * approval flow and its tables land in a later commit.
 */
export async function approvedTasteMarkdown(_brand: string): Promise<string> {
  return "";
}
