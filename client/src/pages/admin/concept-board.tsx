/**
 * Concept Board — operator-only ideation. Cheap numbered thumbnails, a three-lever
 * feedback bar, an Approved column and a gated bulk Send to Design Studio.
 *
 * Approving costs nothing (status write). Only "Send" reaches the premium
 * pipeline, and only for ticked approved concepts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import AdminLayout from "@/components/admin-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, parseApiErrorMessage } from "@/lib/queryClient";
import {
  CONCEPT_BOARD_MAX_PER_LINE,
  CONCEPT_BOARD_QUALITIES,
  conceptNumbersLabel,
  formatCents,
  parseFeedbackLine,
  type ConceptBoardBrief,
  type ConceptBoardFeedbackStatus,
  type ConceptBoardLever,
  type ConceptBoardQuality,
  type ConceptBoardSendStatus,
  type ConceptBoardSettingsView,
  type ConceptBoardStatus,
} from "@shared/conceptBoard";

type Family = { id: string; name: string; feedbackId: string | null; createdAt: string };

type Concept = {
  id: string;
  number: number;
  familyId: string;
  parentId: string | null;
  feedbackId: string | null;
  status: ConceptBoardStatus;
  brief: ConceptBoardBrief;
  tags: string[];
  thumbUrl: string | null;
  model: string;
  quality: string;
  transparent: boolean;
  costUsd: number | null;
  durationMs: number | null;
  viewedAt: string | null;
  sendStatus: ConceptBoardSendStatus | null;
  sendError: string | null;
  candidateId: string | null;
  studioPath: string | null;
  sentAt: string | null;
  createdAt: string;
};

type FeedbackLine = {
  id: string;
  text: string;
  lever: ConceptBoardLever;
  targets: number[];
  requestedCount: number;
  seedCandidateIds: string[];
  status: ConceptBoardFeedbackStatus;
  cancelRequested: boolean;
  error: string;
  producedNumbers: number[];
  familyId: string | null;
  writerCostUsd: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
};

type BoardState = {
  settings: ConceptBoardSettingsView;
  spend: { thumbnailsUsd: number; writerUsd: number; count: number };
  queueActive: boolean;
  families: Family[];
  concepts: Concept[];
  feedback: FeedbackLine[];
};

type Seed = {
  id: string;
  title: string;
  punchline: string;
  species: string;
  humourOperator: string;
  artStyle: string;
  sales: number;
  atc: number;
  status: string;
  thumbUrl: string | null;
};

type View = "board" | "approved" | "duds" | "sent";
type GallerySize = "s" | "m" | "l";

const STATE_KEY = ["/api/platform/concept-board/state"];
const SEEDS_KEY = ["/api/platform/concept-board/seeds"];
/** Signed thumb URLs last 6h; keep the first one we saw per concept so polls don't re-download. */
const thumbUrlCache = new Map<string, { url: string; at: number }>();
const THUMB_CACHE_MS = 5 * 60 * 60 * 1000;

function cachedThumb(concept: Concept): string | null {
  const hit = thumbUrlCache.get(concept.id);
  if (hit && Date.now() - hit.at < THUMB_CACHE_MS) return hit.url;
  if (concept.thumbUrl) {
    thumbUrlCache.set(concept.id, { url: concept.thumbUrl, at: Date.now() });
    return concept.thumbUrl;
  }
  return hit?.url ?? null;
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!res.ok) throw new Error(parseApiErrorMessage(`${res.status}: ${text}`));
  return (text ? JSON.parse(text) : {}) as T;
}

function usd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value < 0.1 ? `${(value * 100).toFixed(1)}c` : `$${value.toFixed(2)}`;
}

function leverLabel(lever: ConceptBoardLever): string {
  return lever === "new" ? "New ideas" : lever === "edit" ? "Edit" : "Range";
}

function describeLine(parsed: ReturnType<typeof parseFeedbackLine>): string {
  if (parsed.lever === "edit") return `Edit ${conceptNumbersLabel(parsed.targets)} → 1 new thumbnail`;
  if (parsed.lever === "range") return `${parsed.count} more from ${conceptNumbersLabel(parsed.targets)}`;
  return `${parsed.count} new ideas`;
}

export default function ConceptBoardPage() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>("board");
  const [gallerySize, setGallerySize] = useState<GallerySize>("m");
  const [text, setText] = useState("");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [seedIds, setSeedIds] = useState<Set<string>>(new Set());
  const [seedsOpen, setSeedsOpen] = useState(false);
  const [preview, setPreview] = useState<Concept | null>(null);
  const [notice, setNotice] = useState<string>("");
  const viewedSent = useRef<Set<string>>(new Set());

  const state = useQuery<BoardState>({
    queryKey: STATE_KEY,
    queryFn: async () => readJson<BoardState>(await apiFetch("/api/platform/concept-board/state")),
    refetchInterval: (query) => (query.state.data?.queueActive ? 4000 : 30000),
  });
  const seeds = useQuery<{ seeds: Seed[] }>({
    queryKey: SEEDS_KEY,
    queryFn: async () => readJson<{ seeds: Seed[] }>(await apiFetch("/api/platform/concept-board/seeds")),
    enabled: seedsOpen,
    staleTime: 10 * 60 * 1000,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: STATE_KEY });
  const fail = (err: unknown) => setNotice(parseApiErrorMessage(err));

  const saveSettings = useMutation({
    mutationFn: async (patch: { model?: string | null; quality?: ConceptBoardQuality | null }) =>
      readJson(await apiFetch("/api/platform/concept-board/settings", { method: "POST", body: JSON.stringify(patch) })),
    onSuccess: () => { setNotice(""); void refresh(); },
    onError: fail,
  });
  const submit = useMutation({
    mutationFn: async () =>
      readJson<{ lever: ConceptBoardLever; count: number }>(
        await apiFetch("/api/platform/concept-board/feedback", {
          method: "POST",
          body: JSON.stringify({ text, seedCandidateIds: Array.from(seedIds) }),
        }),
      ),
    onSuccess: (result) => {
      setText("");
      setNotice(`Queued: ${leverLabel(result.lever)} × ${result.count}.`);
      void refresh();
    },
    onError: fail,
  });
  const cancelLine = useMutation({
    mutationFn: async (id: string) => readJson(await apiFetch(`/api/platform/concept-board/feedback/${id}/cancel`, { method: "POST" })),
    onSuccess: () => void refresh(),
    onError: fail,
  });
  const setStatus = useMutation({
    mutationFn: async (args: { ids: string[]; status: "approved" | "dud" | "working" }) =>
      readJson(await apiFetch("/api/platform/concept-board/concepts/status", { method: "POST", body: JSON.stringify(args) })),
    onSuccess: () => void refresh(),
    onError: fail,
  });
  const send = useMutation({
    mutationFn: async (ids: string[]) =>
      readJson<{ queued: number; skipped: number }>(
        await apiFetch("/api/platform/concept-board/send", { method: "POST", body: JSON.stringify({ ids }) }),
      ),
    onSuccess: (result) => {
      setTicked(new Set());
      setNotice(`${result.queued} queued for Design Studio${result.skipped ? `, ${result.skipped} skipped (not approved or already sent)` : ""}.`);
      void refresh();
    },
    onError: fail,
  });

  const data = state.data;
  const concepts = data?.concepts ?? [];
  const families = data?.families ?? [];
  const settings = data?.settings;

  // Mark fresh thumbnails as viewed once they have been on screen for a bit.
  useEffect(() => {
    if (!concepts.length) return;
    const unseen = concepts.filter((row) => !row.viewedAt && !viewedSent.current.has(row.id)).map((row) => row.id);
    if (!unseen.length) return;
    const timer = window.setTimeout(() => {
      unseen.forEach((id) => viewedSent.current.add(id));
      void apiFetch("/api/platform/concept-board/concepts/viewed", { method: "POST", body: JSON.stringify({ ids: unseen }) });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [concepts]);

  const byFamily = useMemo(() => {
    const map = new Map<string, Concept[]>();
    for (const row of concepts) {
      const list = map.get(row.familyId) || [];
      list.push(row);
      map.set(row.familyId, list);
    }
    for (const list of Array.from(map.values())) list.sort((a, b) => a.number - b.number);
    return map;
  }, [concepts]);

  const approved = concepts.filter((row) => row.status === "approved");
  const duds = concepts.filter((row) => row.status === "dud");
  const sent = concepts.filter((row) => row.status === "sent" || row.sendStatus === "queued" || row.sendStatus === "running");
  const sendable = approved.filter((row) => row.sendStatus !== "queued" && row.sendStatus !== "running");
  const tickedSendable = sendable.filter((row) => ticked.has(row.id));
  const parsed = text.trim() ? parseFeedbackLine(text) : null;
  const activeLines = (data?.feedback ?? []).filter((row) => row.status === "queued" || row.status === "running");
  const canGenerate = Boolean(settings?.keyConfigured && settings?.model);
  const activeEstimate = settings?.model ? settings.estimates[`${settings.model}|${settings.quality}`] ?? null : null;

  const toggleTick = (id: string) => {
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const thumbWidth = gallerySize === "s" ? "w-24" : gallerySize === "l" ? "w-56" : "w-36";

  return (
    <AdminLayout>
      <div className="space-y-4" data-testid="concept-board-page">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">Concept Board</h1>
            <p className="text-sm text-muted-foreground">
              {settings ? `${settings.brandLabel} · ` : ""}
              cheap numbered thumbnails. Approve freely (nothing renders); Send is the only step that spends on the premium model.{" "}
              <Link href="/admin/catalogue-studio" className="underline">Design Studio</Link>
            </p>
          </div>
          {data ? (
            <p className="text-sm" data-testid="concept-board-spend">
              {data.spend.count} thumbnails · {usd(data.spend.thumbnailsUsd)} on images · {usd(data.spend.writerUsd)} on writing (actual)
            </p>
          ) : null}
        </div>

        {state.error ? <p className="text-sm text-destructive">{parseApiErrorMessage(state.error)}</p> : null}
        {notice ? <p className="text-sm" data-testid="concept-board-notice">{notice}</p> : null}

        {settings ? (
          <section className="rounded-md border p-3 space-y-2" data-testid="concept-board-settings">
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <span className="font-medium">Thumbnail model</span>
              <label>
                Model{" "}
                <select
                  className="ml-1 rounded-md border bg-background px-2 py-1"
                  value={settings.model ?? ""}
                  onChange={(event) => saveSettings.mutate({ model: event.target.value || null })}
                  data-testid="concept-board-model"
                >
                  {!settings.model ? <option value="">Pick a model</option> : null}
                  {settings.models.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}{option.envDefault ? " (env default)" : ""} · low {formatCents(settings.estimates[`${option.id}|low`])}, medium {formatCents(settings.estimates[`${option.id}|medium`])}, high {formatCents(settings.estimates[`${option.id}|high`])}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Quality{" "}
                <select
                  className="ml-1 rounded-md border bg-background px-2 py-1"
                  value={settings.quality}
                  onChange={(event) => saveSettings.mutate({ quality: event.target.value as ConceptBoardQuality })}
                  data-testid="concept-board-quality"
                >
                  {CONCEPT_BOARD_QUALITIES.map((quality) => (
                    <option key={quality} value={quality}>
                      {quality} · {formatCents(settings.model ? settings.estimates[`${settings.model}|${quality}`] : null)}
                    </option>
                  ))}
                </select>
              </label>
              <span className="text-muted-foreground">
                {activeEstimate != null ? `${formatCents(activeEstimate)} per thumbnail (estimate; the spend counter above is actual)` : "No price known for this model — actual cost still recorded per thumbnail"}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Model {settings.modelSource === "board" ? "chosen on this board" : settings.modelSource === "env" ? "from CONCEPT_BOARD_IMAGE_MODEL" : "not set"},
              quality {settings.qualitySource === "board" ? "chosen on this board" : settings.qualitySource === "env" ? "from CONCEPT_BOARD_IMAGE_QUALITY" : "default"}.
              {settings.modelSource === "board" || settings.qualitySource === "board" ? (
                <>
                  {" "}
                  <button type="button" className="underline" onClick={() => saveSettings.mutate({ model: null, quality: null })}>Back to env defaults</button>
                </>
              ) : null}
              {" "}Key: {settings.keyConfigured ? "configured" : "OPENAI_API_KEY_CONCEPT_BOARD is not set in Railway — generation is off"}.
            </p>
          </section>
        ) : null}

        <section className="rounded-md border p-3 space-y-2" data-testid="concept-board-feedback">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (text.trim() && canGenerate) submit.mutate();
            }}
          >
            <Input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder='e.g. "107, ten more like it" · "remake 142 without the moons" · "20 more pet-scheming scenes with a funny spin"'
              className="min-w-[320px] flex-1"
              maxLength={600}
              data-testid="concept-board-input"
            />
            <Button type="submit" disabled={!text.trim() || !canGenerate || submit.isPending} data-testid="concept-board-submit">
              Go
            </Button>
            <Button type="button" variant="outline" onClick={() => setSeedsOpen((open) => !open)}>
              Seeds{seedIds.size ? ` (${seedIds.size})` : ""}
            </Button>
          </form>
          <p className="text-xs text-muted-foreground" data-testid="concept-board-parse">
            {parsed ? describeLine(parsed) : `Three levers: new ideas, edit a number, or a range from a number. Up to ${CONCEPT_BOARD_MAX_PER_LINE} per line.`}
            {parsed && activeEstimate != null ? ` · ${formatCents((parsed.lever === "edit" ? 1 : parsed.count) * activeEstimate)} estimated` : ""}
            {!canGenerate ? " · set the key and a model first" : ""}
          </p>

          {seedsOpen ? (
            <div className="rounded-md border bg-muted/40 p-2" data-testid="concept-board-seeds">
              <p className="text-xs text-muted-foreground mb-2">
                Tick your own designs to steer new ideas. Nothing ticked = the top sellers are used automatically.
              </p>
              {seeds.isLoading ? <p className="text-xs">Loading…</p> : null}
              <div className="flex flex-wrap gap-2 max-h-64 overflow-y-auto">
                {(seeds.data?.seeds ?? []).map((seed) => {
                  const on = seedIds.has(seed.id);
                  return (
                    <button
                      key={seed.id}
                      type="button"
                      className={`flex w-40 flex-col rounded border p-1 text-left text-xs ${on ? "border-primary ring-1 ring-primary" : ""}`}
                      onClick={() => setSeedIds((prev) => { const next = new Set(prev); if (next.has(seed.id)) next.delete(seed.id); else next.add(seed.id); return next; })}
                    >
                      {seed.thumbUrl ? <img src={seed.thumbUrl} alt="" className="h-24 w-full object-contain bg-neutral-200" loading="lazy" /> : <div className="h-24 bg-neutral-200" />}
                      <span className="truncate font-medium">{seed.title || seed.punchline || seed.id.slice(0, 8)}</span>
                      <span className="text-muted-foreground">{seed.sales} sold · {seed.atc} ATC · {seed.status}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {activeLines.length ? (
            <ul className="space-y-1 text-sm" data-testid="concept-board-queue">
              {activeLines.map((line) => (
                <li key={line.id} className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-muted px-1.5 text-xs">{line.status === "running" ? "working" : "queued"}</span>
                  <span>{leverLabel(line.lever)}: “{line.text}”</span>
                  <span className="text-muted-foreground">{line.producedNumbers.length}/{line.lever === "edit" ? line.targets.length : line.requestedCount}</span>
                  {line.cancelRequested ? <span className="text-xs text-muted-foreground">stopping…</span> : (
                    <button type="button" className="text-xs underline" onClick={() => cancelLine.mutate(line.id)}>stop</button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          {(["board", "approved", "duds", "sent"] as View[]).map((item) => {
            const count = item === "board" ? concepts.length : item === "approved" ? approved.length : item === "duds" ? duds.length : sent.length;
            return (
              <Button key={item} type="button" size="sm" variant={view === item ? "default" : "outline"} onClick={() => setView(item)} data-testid={`concept-board-view-${item}`}>
                {item === "board" ? "Board" : item === "approved" ? "Approved" : item === "duds" ? "Duds" : "Sent"} ({count})
              </Button>
            );
          })}
          <span className="ml-auto flex items-center gap-1">
            Size
            {(["s", "m", "l"] as GallerySize[]).map((size) => (
              <Button key={size} type="button" size="sm" variant={gallerySize === size ? "default" : "outline"} onClick={() => setGallerySize(size)}>
                {size.toUpperCase()}
              </Button>
            ))}
          </span>
        </div>

        {view === "board" ? (
          families.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet. Type what you want above — ten ideas is a good first line.</p>
          ) : (
            <div className="space-y-4">
              {families.map((family) => {
                const rows = (byFamily.get(family.id) || []).filter((row) => row.status !== "dud");
                if (!rows.length) return null;
                return (
                  <section key={family.id} className="space-y-2" data-testid="concept-board-family">
                    <h2 className="text-sm font-medium">
                      {family.name} <span className="text-muted-foreground">· {conceptNumbersLabel(rows.map((row) => row.number))}</span>
                    </h2>
                    <div className="flex flex-wrap gap-2">
                      {rows.map((row) => (
                        <ConceptCard
                          key={row.id}
                          concept={row}
                          width={thumbWidth}
                          onPreview={() => setPreview(row)}
                          onApprove={() => setStatus.mutate({ ids: [row.id], status: row.status === "approved" ? "working" : "approved" })}
                          onDud={() => setStatus.mutate({ ids: [row.id], status: "dud" })}
                          onUseNumber={() => setText((current) => (current.trim() ? `${current.trim()} ${row.number}` : `${row.number}, ten more like it`))}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          )
        ) : null}

        {view === "approved" ? (
          <section className="space-y-2" data-testid="concept-board-approved">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span data-testid="concept-board-ticked">{tickedSendable.length} of {sendable.length} ticked</span>
              <Button type="button" size="sm" variant="outline" onClick={() => setTicked(new Set(sendable.map((row) => row.id)))}>Tick all</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setTicked(new Set())}>Clear</Button>
              <Button
                type="button"
                size="sm"
                disabled={!tickedSendable.length || send.isPending}
                onClick={() => {
                  if (window.confirm(`Send ${tickedSendable.length} to Design Studio? Each one is a premium render, about the same cost as a studio draw.`)) {
                    send.mutate(tickedSendable.map((row) => row.id));
                  }
                }}
                data-testid="concept-board-send"
              >
                Send {tickedSendable.length || ""} to Design Studio
              </Button>
            </div>
            {approved.length === 0 ? <p className="text-sm text-muted-foreground">Approve thumbnails on the board and they collect here.</p> : null}
            <div className="flex flex-wrap gap-2">
              {approved.map((row) => (
                <ConceptCard
                  key={row.id}
                  concept={row}
                  width={thumbWidth}
                  ticked={ticked.has(row.id)}
                  onTick={row.sendStatus === "queued" || row.sendStatus === "running" ? undefined : () => toggleTick(row.id)}
                  onPreview={() => setPreview(row)}
                  onApprove={() => setStatus.mutate({ ids: [row.id], status: "working" })}
                  onDud={() => setStatus.mutate({ ids: [row.id], status: "dud" })}
                />
              ))}
            </div>
          </section>
        ) : null}

        {view === "duds" ? (
          <section className="flex flex-wrap gap-2" data-testid="concept-board-duds">
            {duds.length === 0 ? <p className="text-sm text-muted-foreground">No duds.</p> : null}
            {duds.map((row) => (
              <ConceptCard key={row.id} concept={row} width={thumbWidth} onPreview={() => setPreview(row)} onApprove={() => setStatus.mutate({ ids: [row.id], status: "working" })} />
            ))}
          </section>
        ) : null}

        {view === "sent" ? (
          <section className="flex flex-wrap gap-2" data-testid="concept-board-sent">
            {sent.length === 0 ? <p className="text-sm text-muted-foreground">Nothing sent yet.</p> : null}
            {sent.map((row) => (
              <ConceptCard key={row.id} concept={row} width={thumbWidth} onPreview={() => setPreview(row)} />
            ))}
          </section>
        ) : null}

        <details className="rounded-md border p-3" data-testid="concept-board-log">
          <summary className="cursor-pointer text-sm font-medium">Session log ({data?.feedback.length ?? 0} lines)</summary>
          <table className="mt-2 w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="p-1">When</th>
                <th className="p-1">Lever</th>
                <th className="p-1">Line</th>
                <th className="p-1">Produced</th>
                <th className="p-1">Status</th>
                <th className="p-1">Writer</th>
              </tr>
            </thead>
            <tbody>
              {(data?.feedback ?? []).map((line) => (
                <tr key={line.id} className="border-t align-top">
                  <td className="p-1 whitespace-nowrap">{new Date(line.createdAt).toLocaleString()}</td>
                  <td className="p-1">{leverLabel(line.lever)}{line.targets.length ? ` ${conceptNumbersLabel(line.targets)}` : ""}</td>
                  <td className="p-1">{line.text}</td>
                  <td className="p-1">{line.producedNumbers.length ? conceptNumbersLabel(line.producedNumbers) : "—"}</td>
                  <td className="p-1">{line.status}{line.error ? ` — ${line.error}` : ""}</td>
                  <td className="p-1">{usd(line.writerCostUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>

        {preview ? <ConceptPreview concept={preview} families={families} onClose={() => setPreview(null)} /> : null}
      </div>
    </AdminLayout>
  );
}

function ConceptCard(props: {
  concept: Concept;
  width: string;
  ticked?: boolean;
  onTick?: () => void;
  onPreview: () => void;
  onApprove?: () => void;
  onDud?: () => void;
  onUseNumber?: () => void;
}) {
  const { concept, width } = props;
  const url = cachedThumb(concept);
  const fresh = !concept.viewedAt;
  const sending = concept.sendStatus === "queued" || concept.sendStatus === "running";
  return (
    <div
      className={`${width} flex flex-col rounded border bg-background text-xs ${concept.status === "approved" ? "border-emerald-500" : ""} ${props.ticked ? "ring-2 ring-primary" : ""}`}
      data-testid={`concept-${concept.number}`}
    >
      <button type="button" className="relative block" onClick={props.onPreview} title={concept.brief.title}>
        {url ? (
          <img src={url} alt={concept.brief.title} className="aspect-[3/4] w-full object-contain bg-[repeating-conic-gradient(#e5e5e5_0_25%,#fafafa_0_50%)] bg-[length:16px_16px]" loading="lazy" />
        ) : (
          <div className="aspect-[3/4] w-full bg-neutral-200" />
        )}
        <span className="absolute left-1 top-1 rounded bg-black/70 px-1 font-mono text-white">#{concept.number}</span>
        {fresh ? <span className="absolute right-1 top-1 rounded bg-amber-400 px-1 text-black">new</span> : null}
        {concept.status === "sent" ? <span className="absolute bottom-1 left-1 rounded bg-sky-600 px-1 text-white">sent</span> : null}
        {sending ? <span className="absolute bottom-1 left-1 rounded bg-sky-600/80 px-1 text-white">sending…</span> : null}
        {concept.sendStatus === "failed" ? <span className="absolute bottom-1 left-1 rounded bg-red-600 px-1 text-white" title={concept.sendError || ""}>send failed</span> : null}
      </button>
      <div className="flex items-center gap-1 p-1">
        {props.onTick ? (
          <input type="checkbox" checked={Boolean(props.ticked)} onChange={props.onTick} aria-label={`Tick ${concept.number}`} data-testid={`concept-tick-${concept.number}`} />
        ) : null}
        <span className="truncate flex-1" title={concept.brief.title}>{concept.brief.title}</span>
        <span className="text-muted-foreground" title="actual cost">{usd(concept.costUsd)}</span>
      </div>
      {concept.status !== "sent" && !sending ? (
        <div className="flex gap-1 px-1 pb-1">
          {props.onApprove ? (
            <button type="button" className={`rounded border px-1 ${concept.status === "approved" ? "bg-emerald-500 text-white" : ""}`} onClick={props.onApprove} data-testid={`concept-approve-${concept.number}`}>
              {concept.status === "approved" ? "✓ approved" : concept.status === "dud" ? "restore" : "approve"}
            </button>
          ) : null}
          {props.onDud && concept.status !== "dud" ? (
            <button type="button" className="rounded border px-1" onClick={props.onDud}>dud</button>
          ) : null}
          {props.onUseNumber ? (
            <button type="button" className="ml-auto rounded border px-1" onClick={props.onUseNumber} title="Put this number in the feedback bar">#</button>
          ) : null}
        </div>
      ) : concept.studioPath ? (
        <Link href={concept.studioPath} className="px-1 pb-1 underline">open in Design Studio</Link>
      ) : null}
    </div>
  );
}

function ConceptPreview(props: { concept: Concept; families: Family[]; onClose: () => void }) {
  const { concept } = props;
  const [full, setFull] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void apiFetch(`/api/platform/concept-board/concepts/${concept.id}/artwork`)
      .then((res) => readJson<{ url: string }>(res))
      .then((body) => { if (live) setFull(body.url); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [concept.id]);
  const family = props.families.find((item) => item.id === concept.familyId);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={props.onClose} role="dialog">
      <div className="flex max-h-full max-w-4xl gap-4 overflow-auto rounded bg-background p-4" onClick={(event) => event.stopPropagation()}>
        <img
          src={full || cachedThumb(concept) || ""}
          alt={concept.brief.title}
          className="max-h-[80vh] w-auto bg-[repeating-conic-gradient(#e5e5e5_0_25%,#fafafa_0_50%)] bg-[length:16px_16px]"
        />
        <div className="w-72 space-y-2 text-sm">
          <p className="font-mono">#{concept.number}{family ? ` · ${family.name}` : ""}</p>
          <p className="font-medium">{concept.brief.title}</p>
          <p>{concept.brief.concept}</p>
          {concept.brief.exactWords ? <p>Words: “{concept.brief.exactWords}”</p> : null}
          <p className="text-xs text-muted-foreground">
            {concept.brief.species} · {concept.brief.humor} · {concept.brief.look} · {concept.brief.garment} garment
          </p>
          {concept.tags.length ? <p className="text-xs text-muted-foreground">{concept.tags.join(" · ")}</p> : null}
          <p className="text-xs text-muted-foreground">
            {concept.model} · {concept.quality} · {concept.transparent ? "transparent" : "opaque"} · {usd(concept.costUsd)} actual · {concept.durationMs ? `${Math.round(concept.durationMs / 1000)}s` : ""}
          </p>
          {concept.studioPath ? <Link href={concept.studioPath} className="underline">Open in Design Studio</Link> : null}
          {concept.sendError ? <p className="text-xs text-destructive">{concept.sendError}</p> : null}
          <Button type="button" size="sm" variant="outline" onClick={props.onClose}>Close</Button>
        </div>
      </div>
    </div>
  );
}
