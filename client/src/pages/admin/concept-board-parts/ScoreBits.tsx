/**
 * Score badge + detail strip shared by the card, the preview and Test these first.
 */
import { SCORE_MAX } from "@shared/conceptBoard";
import type { Concept, Format } from "./types";

export function scoreTone(score: number): string {
  if (score >= 75) return "bg-emerald-600 text-white";
  if (score >= 55) return "bg-amber-400 text-black";
  return "bg-neutral-500 text-white";
}

export function ScoreBadge({ concept }: { concept: Concept }) {
  if (concept.score == null) return null;
  const flagged = Boolean(concept.rights?.flag && !concept.rights.clearedAt);
  return (
    <span className="absolute right-1 bottom-1 flex items-center gap-1" data-testid={`concept-score-${concept.number}`}>
      {flagged ? <span className="rounded bg-red-600 px-1 text-white" title={(concept.rights?.reasons || []).join("; ") || "rights flag"}>rights</span> : null}
      {concept.saying === "filler" ? <span className="rounded bg-neutral-700 px-1 text-white" title="Invented shirt-speak nobody says">filler</span> : null}
      <span className={`rounded px-1 font-mono ${scoreTone(concept.score)}`} title={concept.scoreWhy || ""}>{concept.score}</span>
    </span>
  );
}

export function ScoreDetail({ concept, formats }: { concept: Concept; formats: Format[] }) {
  const parts = concept.scoreBreakdown;
  const format = formats.find((row) => row.id === concept.formatId);
  const craft = concept.craft;
  return (
    <div className="space-y-1 text-xs" data-testid={`concept-score-detail-${concept.number}`}>
      {format ? <p>Format: <span className="font-medium">{format.name}</span></p> : null}
      {concept.score != null && parts ? (
        <>
          <p className="font-medium">Sales score {concept.score}/100 — {concept.scoreWhy}</p>
          <p className="text-muted-foreground">
            format {parts.format}/{SCORE_MAX.format} · subject {parts.subject}/{SCORE_MAX.subject} · two seconds {parts.twoSeconds}/{SCORE_MAX.twoSeconds} · looks {parts.looks}/{SCORE_MAX.looks} · buyers say {parts.buyersSay}/{SCORE_MAX.buyersSay} · clean {parts.clean}/{SCORE_MAX.clean}
          </p>
        </>
      ) : <p className="text-muted-foreground">Not scored yet.</p>}
      {concept.saying && concept.saying !== "none" ? <p>Saying: {concept.saying === "real" ? "something owners really say" : concept.saying === "stretch" ? "a riff on a real saying" : "invented shirt-speak"}</p> : null}
      {concept.rights?.flag ? (
        <p className={concept.rights.clearedAt ? "text-muted-foreground" : "text-destructive"}>
          Rights: {concept.rights.reasons.join("; ") || "flagged"}{concept.rights.clearedAt ? " (cleared by you)" : ""}
        </p>
      ) : null}
      {craft && craft.status !== "skipped" ? (
        <p className="text-muted-foreground">
          Lettering check: {craft.status}{craft.attempts > 1 ? ` after ${craft.attempts} tries` : ""}{craft.readText ? ` · read “${craft.readText}”` : ""}
        </p>
      ) : null}
      {concept.dropReason ? <p className="text-destructive">Dropped: {concept.dropReason}</p> : null}
    </div>
  );
}
