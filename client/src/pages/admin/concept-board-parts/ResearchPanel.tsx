/**
 * Research panel — the approval gate and the runner.
 *
 * Sources: the board proposes domains (text-only, nothing fetched); the operator
 * approves or removes. Only approved domains can ever be searched. Runs: one
 * button per lane, queued to the worker; results are patterns only.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, parseApiErrorMessage } from "@/lib/queryClient";
import type { ConceptBoardSourceKind } from "@shared/conceptBoard";
import { KIND_LABEL, STATE_KEY, readJson, usd, type ResearchRun, type Source } from "./types";

const KINDS: ConceptBoardSourceKind[] = ["competitor", "market", "buyer_language"];
const RECORDS_KEY = ["/api/platform/concept-board/research/records"];

type RecordsReply = {
  records: Array<{ id: string; kind: string; subject: string; text: string; count: number; url: string | null }>;
  grounding: string;
};

export function ResearchPanel(props: { sources: Source[]; runs: ResearchRun[]; onNotice: (text: string) => void }) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<ConceptBoardSourceKind>("competitor");
  const [domain, setDomain] = useState("");
  const [hint, setHint] = useState("");
  const [showRecords, setShowRecords] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: STATE_KEY });
  const fail = (err: unknown) => props.onNotice(parseApiErrorMessage(err));

  const records = useQuery<RecordsReply>({
    queryKey: RECORDS_KEY,
    queryFn: async () => readJson<RecordsReply>(await apiFetch("/api/platform/concept-board/research/records")),
    enabled: showRecords,
  });

  const propose = useMutation({
    mutationFn: async () => readJson<{ proposed: number; costUsd: number | null }>(await apiFetch("/api/platform/concept-board/sources/propose", { method: "POST", body: JSON.stringify({ kind, hint }) })),
    onSuccess: (result) => { props.onNotice(`${result.proposed} source${result.proposed === 1 ? "" : "s"} proposed for ${KIND_LABEL[kind]} (${usd(result.costUsd)}). Approve the ones you trust.`); void refresh(); },
    onError: fail,
  });
  const add = useMutation({
    mutationFn: async () => readJson(await apiFetch("/api/platform/concept-board/sources", { method: "POST", body: JSON.stringify({ kind, domain }) })),
    onSuccess: () => { setDomain(""); void refresh(); },
    onError: fail,
  });
  const decide = useMutation({
    mutationFn: async (args: { id: string; status: "approved" | "removed" }) => readJson(await apiFetch(`/api/platform/concept-board/sources/${args.id}`, { method: "POST", body: JSON.stringify({ status: args.status }) })),
    onSuccess: () => void refresh(),
    onError: fail,
  });
  const run = useMutation({
    mutationFn: async (lane: ConceptBoardSourceKind) => readJson<{ domains: string[] }>(await apiFetch("/api/platform/concept-board/research", { method: "POST", body: JSON.stringify({ kind: lane }) })),
    onSuccess: (result) => { props.onNotice(`Research queued on ${result.domains.join(", ")} only.`); void refresh(); },
    onError: fail,
  });

  const approvedFor = (lane: ConceptBoardSourceKind) => props.sources.filter((row) => row.kind === lane && row.status === "approved");
  const active = props.runs.some((row) => row.status === "queued" || row.status === "running");

  return (
    <div className="rounded-md border bg-muted/40 p-2 space-y-3 text-xs" data-testid="concept-board-research">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Research</span>
        <span className="text-muted-foreground">
          The runner only ever reaches <strong>approved</strong> sites. Competitor and marketplace research keeps patterns only (format, subject, has words, count) — never titles, wording or images. Buyer-language research keeps what owners say, with the page.
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {KINDS.map((lane) => (
          <Button key={lane} type="button" size="sm" variant={kind === lane ? "default" : "outline"} onClick={() => setKind(lane)} data-testid={`concept-board-research-kind-${lane}`}>
            {KIND_LABEL[lane]} ({approvedFor(lane).length} approved)
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input value={hint} onChange={(event) => setHint(event.target.value)} placeholder="Optional hint for proposals (e.g. Australian stores, Etsy best sellers)" className="min-w-[240px] flex-1 text-xs" maxLength={300} />
        <Button type="button" size="sm" variant="outline" disabled={propose.isPending} onClick={() => propose.mutate()} data-testid="concept-board-sources-propose">
          {propose.isPending ? "Thinking…" : "Propose sources"}
        </Button>
        <form className="flex items-center gap-1" onSubmit={(event) => { event.preventDefault(); if (domain.trim()) add.mutate(); }}>
          <Input value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="Add a site yourself (example.com)" className="w-56 text-xs" data-testid="concept-board-sources-domain" />
          <Button type="submit" size="sm" variant="outline" disabled={!domain.trim() || add.isPending}>Add (approved)</Button>
        </form>
        <Button
          type="button"
          size="sm"
          disabled={!approvedFor(kind).length || run.isPending || active}
          onClick={() => run.mutate(kind)}
          title={approvedFor(kind).length ? `Searches only: ${approvedFor(kind).map((row) => row.domain).join(", ")}` : "Approve a source first"}
          data-testid="concept-board-research-run"
        >
          Run {KIND_LABEL[kind].toLowerCase()} research
        </Button>
      </div>

      {(["proposed", "approved", "removed"] as const).map((status) => {
        const rows = props.sources.filter((row) => row.kind === kind && row.status === status);
        if (!rows.length) return null;
        return (
          <div key={status} data-testid={`concept-board-sources-${status}`}>
            <p className="font-medium capitalize">{status} ({rows.length})</p>
            <ul className="space-y-1">
              {rows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-2">
                  {status === "removed" ? (
                    <span className="font-mono">{row.domain}</span>
                  ) : (
                    <a
                      href={`https://${row.domain}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono underline"
                      data-testid={`concept-board-source-link-${row.domain}`}
                    >
                      {row.domain}
                    </a>
                  )}
                  {row.label ? <span>{row.label}</span> : null}
                  {row.reason ? <span className="text-muted-foreground">{row.reason}</span> : null}
                  <span className="text-muted-foreground">{row.addedBy === "operator" ? "yours" : "proposed by the board"}</span>
                  {status !== "approved" ? <button type="button" className="underline" onClick={() => decide.mutate({ id: row.id, status: "approved" })}>approve</button> : null}
                  {status !== "removed" ? <button type="button" className="underline" onClick={() => decide.mutate({ id: row.id, status: "removed" })}>remove</button> : null}
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      {props.runs.length ? (
        <div data-testid="concept-board-research-runs">
          <p className="font-medium">Runs</p>
          <ul className="space-y-1">
            {props.runs.slice(0, 8).map((row) => (
              <li key={row.id} className="flex flex-wrap items-start gap-2">
                <span className="rounded bg-muted px-1.5">{row.status}</span>
                <span>{KIND_LABEL[row.kind]}</span>
                <span className="text-muted-foreground">{new Date(row.createdAt).toLocaleString()}</span>
                {row.status === "done" ? <span className="text-muted-foreground">{row.observed} observed · {row.searches} searches · {usd(row.costUsd)}</span> : null}
                {row.error ? <span className="text-destructive">{row.error}</span> : null}
                {row.summary ? <span className="basis-full text-muted-foreground">{row.summary}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div>
        <button type="button" className="underline" onClick={() => setShowRecords((open) => !open)}>
          {showRecords ? "Hide" : "Show"} what the writer sees
        </button>
        {showRecords ? (
          records.isLoading ? <p>Loading…</p> : (
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded border bg-background p-2" data-testid="concept-board-grounding">
              {records.data?.grounding || "Nothing yet — run research first."}
            </pre>
          )
        ) : null}
      </div>
    </div>
  );
}
