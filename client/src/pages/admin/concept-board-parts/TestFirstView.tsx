/**
 * Test these first — one best bet plus the next nine, at most one per format.
 * Rights-flagged (unless cleared) and filler never make the list. Each row has
 * the owner's one-line reason. Rescore runs the text-only judge on anything
 * made before scoring existed.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiFetch, parseApiErrorMessage } from "@/lib/queryClient";
import { rankTestFirst } from "@shared/conceptBoard";
import { ScoreDetail, scoreTone } from "./ScoreBits";
import { STATE_KEY, readJson, usd, type Concept, type Format } from "./types";

export function TestFirstView(props: {
  concepts: Concept[];
  formats: Format[];
  thumbFor: (concept: Concept) => string | null;
  onPreview: (concept: Concept) => void;
  onApprove: (concept: Concept) => void;
  onNotice: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const fail = (err: unknown) => props.onNotice(parseApiErrorMessage(err));
  const rescore = useMutation({
    mutationFn: async () => readJson<{ scored: number; costUsd: number | null }>(await apiFetch("/api/platform/concept-board/rescore", { method: "POST", body: JSON.stringify({}) })),
    onSuccess: (result) => { props.onNotice(result.scored ? `Scored ${result.scored} concept${result.scored === 1 ? "" : "s"} (${usd(result.costUsd)}).` : "Everything is already scored."); void queryClient.invalidateQueries({ queryKey: STATE_KEY }); },
    onError: fail,
  });
  const clearRights = useMutation({
    mutationFn: async (id: string) => readJson(await apiFetch(`/api/platform/concept-board/concepts/${id}/rights-clear`, { method: "POST" })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: STATE_KEY }),
    onError: fail,
  });

  const { picks, alsoStrong } = rankTestFirst(props.concepts);
  const unscored = props.concepts.filter((row) => row.score == null && row.status !== "dropped").length;
  const flagged = props.concepts.filter((row) => row.rights?.flag && !row.rights.clearedAt && (row.status === "working" || row.status === "approved"));

  const row = (concept: Concept, rank: number | null) => (
    <li key={concept.id} className="flex gap-3 rounded border bg-background p-2" data-testid={`test-first-${concept.number}`}>
      <button type="button" className="relative shrink-0" onClick={() => props.onPreview(concept)}>
        {props.thumbFor(concept) ? <img src={props.thumbFor(concept) || ""} alt={concept.brief.title} className="aspect-[3/4] w-24 object-contain bg-neutral-100" loading="lazy" /> : <div className="aspect-[3/4] w-24 bg-neutral-200" />}
        <span className="absolute left-1 top-1 rounded bg-black/70 px-1 font-mono text-xs text-white">#{concept.number}</span>
      </button>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {rank != null ? <span className="font-medium">{rank === 1 ? "Best bet" : `#${rank}`}</span> : null}
          <span className={`rounded px-1.5 font-mono text-xs ${scoreTone(concept.score ?? 0)}`}>{concept.score}</span>
          <span className="truncate font-medium">{concept.brief.title}</span>
          <span className="text-xs text-muted-foreground">{concept.status}</span>
          <Button type="button" size="sm" variant={concept.status === "approved" ? "default" : "outline"} className="ml-auto h-6" onClick={() => props.onApprove(concept)}>
            {concept.status === "approved" ? "✓ approved" : "approve"}
          </Button>
        </div>
        <p className="text-sm">{concept.scoreWhy}</p>
        <ScoreDetail concept={concept} formats={props.formats} />
      </div>
    </li>
  );

  return (
    <section className="space-y-3" data-testid="concept-board-test-first">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">One per format, best first. Rights-flagged and filler stay off the list.</span>
        <Button type="button" size="sm" variant="outline" className="ml-auto" disabled={rescore.isPending || !unscored} onClick={() => rescore.mutate()} data-testid="concept-board-rescore">
          {rescore.isPending ? "Judging…" : unscored ? `Score ${Math.min(unscored, 40)} unscored` : "All scored"}
        </Button>
      </div>
      {picks.length === 0 ? <p className="text-sm text-muted-foreground">Nothing scored yet. New lines are scored as they finish; older concepts need the button above.</p> : null}
      <ol className="space-y-2">{picks.map((concept, index) => row(concept, index + 1))}</ol>
      {alsoStrong.length ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Also strong ({alsoStrong.length}) — same formats as the picks</summary>
          <ul className="mt-2 space-y-2">{alsoStrong.map((concept) => row(concept, null))}</ul>
        </details>
      ) : null}
      {flagged.length ? (
        <details data-testid="concept-board-rights">
          <summary className="cursor-pointer text-sm font-medium">Rights-flagged ({flagged.length}) — off the list until you clear them</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {flagged.map((concept) => (
              <li key={concept.id} className="flex flex-wrap items-center gap-2">
                <button type="button" className="font-mono underline" onClick={() => props.onPreview(concept)}>#{concept.number}</button>
                <span>{concept.brief.title}</span>
                <span className="text-destructive">{(concept.rights?.reasons || []).join("; ")}</span>
                <button type="button" className="underline" onClick={() => { if (window.confirm(`Clear the rights flag on #${concept.number}? It can then appear in Test these first.`)) clearRights.mutate(concept.id); }}>I own this — clear</button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
