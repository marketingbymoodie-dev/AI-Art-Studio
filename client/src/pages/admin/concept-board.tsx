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
  type ConceptBoardLever,
  type ConceptBoardPromptShape,
  type ConceptBoardQuality,
} from "@shared/conceptBoard";
import { MicButton } from "./concept-board-parts/MicButton";
import { ResearchPanel } from "./concept-board-parts/ResearchPanel";
import { FormatsPanel } from "./concept-board-parts/FormatsPanel";
import { TestFirstView } from "./concept-board-parts/TestFirstView";
import { ScoreBadge, ScoreDetail } from "./concept-board-parts/ScoreBits";
import { STATE_KEY, readJson, usd, type BoardState, type Concept, type Format } from "./concept-board-parts/types";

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

type TasteRule = {
  id: string;
  text: string;
  status: "proposed" | "approved" | "rejected";
  source: "board" | "operator";
  signals: string[];
  signalCount: number;
  createdAt: string;
};

type View = "board" | "test" | "approved" | "duds" | "sent" | "progress";
type Layout = "grid" | "tree";
type Freshness = "all" | "new" | "untouched";
type GallerySize = "s" | "m" | "l";

const SEEDS_KEY = ["/api/platform/concept-board/seeds"];
const TASTE_KEY = ["/api/platform/concept-board/taste"];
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

const MAX_REFERENCE_FILES = 4;
const MAX_REFERENCE_EDGE = 1024;

const KEEP_PARTS = [
  { id: "layout", label: "Keep layout" },
  { id: "lettering", label: "Keep lettering" },
  { id: "pose", label: "Keep pose" },
] as const;
type KeepPart = (typeof KEEP_PARTS)[number]["id"];
type LocalReference = { id: string; preview: string; base64: string; own: boolean; keep: KeepPart[] };

function imageFilesFromClipboard(data: DataTransfer): File[] {
  const fromFiles = Array.from(data.files).filter((file) => file.type.startsWith("image/"));
  if (fromFiles.length) return fromFiles;
  const fromItems: File[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) fromItems.push(file);
  }
  return fromItems;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** ≤1024px JPEG, grey behind any transparency, so the post stays small. The server resizes again. */
async function referenceFileToJpeg(file: File): Promise<LocalReference> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_REFERENCE_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not read that image.");
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("Could not read that image."))), "image/jpeg", 0.85);
    });
    return { id: crypto.randomUUID(), preview: URL.createObjectURL(blob), base64: await blobToBase64(blob), own: false, keep: [] };
  } finally {
    bitmap.close();
  }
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
  const [referenceUrl, setReferenceUrl] = useState("");
  const [referenceFiles, setReferenceFiles] = useState<LocalReference[]>([]);
  const referenceFileRef = useRef<HTMLInputElement>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [seedIds, setSeedIds] = useState<Set<string>>(new Set());
  const [seedsOpen, setSeedsOpen] = useState(false);
  const [preview, setPreview] = useState<Concept | null>(null);
  const [notice, setNotice] = useState<string>("");
  const [layout, setLayout] = useState<Layout>("grid");
  const [freshness, setFreshness] = useState<Freshness>("all");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [focusFamily, setFocusFamily] = useState<string | null>(null);
  const [tasteOpen, setTasteOpen] = useState(false);
  const [researchOpen, setResearchOpen] = useState(false);
  const [formatsOpen, setFormatsOpen] = useState(false);
  const [interim, setInterim] = useState("");
  const [ruleText, setRuleText] = useState("");
  const viewedSent = useRef<Set<string>>(new Set());
  const familyRefs = useRef<Map<string, HTMLElement>>(new Map());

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
  const taste = useQuery<{ rules: TasteRule[] }>({
    queryKey: TASTE_KEY,
    queryFn: async () => readJson<{ rules: TasteRule[] }>(await apiFetch("/api/platform/concept-board/taste")),
    enabled: tasteOpen,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: STATE_KEY });
  const refreshTaste = () => queryClient.invalidateQueries({ queryKey: TASTE_KEY });
  const fail = (err: unknown) => setNotice(parseApiErrorMessage(err));

  const addReferenceFiles = async (files: File[]) => {
    const room = MAX_REFERENCE_FILES - referenceFiles.length;
    if (room <= 0) {
      setNotice("Up to 4 reference images per line.");
      return;
    }
    const take = files.slice(0, room);
    if (files.length > room) setNotice("Up to 4 reference images per line.");
    const added: LocalReference[] = [];
    try {
      for (const file of take) added.push(await referenceFileToJpeg(file));
    } catch (err) {
      for (const file of added) URL.revokeObjectURL(file.preview);
      setNotice(err instanceof Error ? err.message : "Could not read that image.");
      return;
    }
    setReferenceFiles((current) => [...current, ...added].slice(0, MAX_REFERENCE_FILES));
  };

  const proposeRules = useMutation({
    mutationFn: async () => readJson<{ proposed: TasteRule[]; considered: number }>(await apiFetch("/api/platform/concept-board/taste/propose", { method: "POST" })),
    onSuccess: (result) => {
      setNotice(result.proposed.length ? `${result.proposed.length} rule${result.proposed.length === 1 ? "" : "s"} proposed — approve or reject below.` : `No rule had three signals yet (${result.considered} considered).`);
      void refreshTaste();
    },
    onError: fail,
  });
  const addRule = useMutation({
    mutationFn: async () => readJson(await apiFetch("/api/platform/concept-board/taste", { method: "POST", body: JSON.stringify({ text: ruleText }) })),
    onSuccess: () => { setRuleText(""); void refreshTaste(); },
    onError: fail,
  });
  const decideRule = useMutation({
    mutationFn: async (args: { id: string; status: "approved" | "rejected" | "deleted" }) =>
      readJson(await apiFetch(`/api/platform/concept-board/taste/${args.id}`, { method: "POST", body: JSON.stringify({ status: args.status }) })),
    onSuccess: () => void refreshTaste(),
    onError: fail,
  });

  const saveSettings = useMutation({
    mutationFn: async (patch: { model?: string | null; quality?: ConceptBoardQuality | null; promptShape?: ConceptBoardPromptShape }) =>
      readJson(await apiFetch("/api/platform/concept-board/settings", { method: "POST", body: JSON.stringify(patch) })),
    onSuccess: () => { setNotice(""); void refresh(); },
    onError: fail,
  });
  const submit = useMutation({
    mutationFn: async () =>
      readJson<{ lever: ConceptBoardLever; count: number }>(
        await apiFetch("/api/platform/concept-board/feedback", {
          method: "POST",
          body: JSON.stringify({
            text,
            seedCandidateIds: Array.from(seedIds),
            referenceUrl: referenceUrl.trim() || undefined,
            referenceImages: referenceFiles.length ? referenceFiles.map((file) => file.base64) : undefined,
            referenceKeeps: referenceFiles.length ? referenceFiles.map((file) => ({ own: file.own, keep: file.own ? file.keep : [] })) : undefined,
          }),
        }),
      ),
    onSuccess: (result) => {
      for (const file of referenceFiles) URL.revokeObjectURL(file.preview);
      setReferenceFiles([]);
      setText("");
      setReferenceUrl("");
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
  // Dropped rows (failed lettering check) are board-made, not verdicts: hidden everywhere except the log count.
  const allConcepts = data?.concepts ?? [];
  const concepts = useMemo(() => allConcepts.filter((row) => row.status !== "dropped"), [allConcepts]);
  const droppedCount = allConcepts.length - concepts.length;
  const families = data?.families ?? [];
  const formats: Format[] = data?.formats ?? [];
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
  const inProgress = concepts.filter((row) => row.status === "working");
  const testFirstCount = concepts.filter((row) => row.score != null && (row.status === "working" || row.status === "approved") && !(row.rights?.flag && !row.rights.clearedAt) && row.saying !== "filler").length;
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of concepts) for (const tag of row.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 24);
  }, [concepts]);
  const matchesFilters = (row: Concept) =>
    (freshness === "all" || (freshness === "new" ? !row.viewedAt : row.status === "working" && Boolean(row.viewedAt)))
    && (!tagFilter || row.tags.includes(tagFilter));
  const byId = useMemo(() => new Map(concepts.map((row) => [row.id, row])), [concepts]);
  const familyOf = (id: string) => families.find((family) => family.id === id);
  const crumbs = (row: Concept): string => {
    const chain: number[] = [];
    let cursor: Concept | undefined = row;
    while (cursor?.parentId && chain.length < 8) {
      cursor = byId.get(cursor.parentId);
      if (cursor) chain.unshift(cursor.number);
    }
    return [familyOf(row.familyId)?.name || "Family", ...chain.map((n) => `#${n}`), `#${row.number}`].join(" › ");
  };
  const jumpToFamily = (id: string) => {
    setView("board");
    setFocusFamily(id);
    window.setTimeout(() => familyRefs.current.get(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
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
              {data.spend.count} thumbnails{droppedCount ? ` (${droppedCount} dropped)` : ""} · {usd(data.spend.thumbnailsUsd)} on images · {usd(data.spend.writerUsd)} on writing · {usd(data.spend.passesUsd)} on checks and scoring · {usd(data.spend.researchUsd)} on research (actual)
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
              <label title="House = the shared Petposterous prompt (unchanged). Structured = a board-only five-line prompt with positive-only briefs and the exact-text line. Thumbnails only; the premium send path is untouched.">
                Prompt{" "}
                <select
                  className="ml-1 rounded-md border bg-background px-2 py-1"
                  value={settings.promptShape}
                  onChange={(event) => saveSettings.mutate({ promptShape: event.target.value as ConceptBoardPromptShape })}
                  data-testid="concept-board-prompt-shape"
                >
                  <option value="house">house</option>
                  <option value="structured">structured (positive-only)</option>
                </select>
              </label>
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
            <MicButton value={text} onCommit={setText} onInterim={setInterim} disabled={submit.isPending} />
            <Button type="submit" disabled={!text.trim() || !canGenerate || submit.isPending} data-testid="concept-board-submit">
              Go
            </Button>
            <Button type="button" variant="outline" onClick={() => setSeedsOpen((open) => !open)}>
              Seeds{seedIds.size ? ` (${seedIds.size})` : ""}
            </Button>
            <Button type="button" variant="outline" onClick={() => setTasteOpen((open) => !open)}>
              Taste
            </Button>
            <Button type="button" variant="outline" onClick={() => setResearchOpen((open) => !open)} data-testid="concept-board-research-toggle">
              Research{data?.sources.some((row) => row.status === "proposed") ? " •" : ""}
            </Button>
            <Button type="button" variant="outline" onClick={() => setFormatsOpen((open) => !open)} data-testid="concept-board-formats-toggle">
              Formats{formats.some((row) => row.status === "proposed") ? " •" : ""}
            </Button>
          </form>
          {interim ? (
            <p className="text-xs italic text-muted-foreground" data-testid="concept-board-interim" aria-live="polite">
              hearing: “{interim}” — press Go when it reads right
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2" onPaste={(event) => {
            const images = imageFilesFromClipboard(event.clipboardData);
            if (!images.length) return;
            event.preventDefault();
            void addReferenceFiles(images);
          }}>
            <Input
              value={referenceUrl}
              onChange={(event) => setReferenceUrl(event.target.value)}
              placeholder="Optional reference image URL (https://…) — style traits only: palette, line weight, layout, texture, finish. Never the content."
              className="min-w-[320px] flex-1 text-xs"
              data-testid="concept-board-reference"
            />
            <input
              ref={referenceFileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              hidden
              data-testid="concept-board-reference-file"
              onChange={(event) => {
                const picked = Array.from(event.target.files || []);
                event.target.value = "";
                if (picked.length) void addReferenceFiles(picked);
              }}
            />
            <Button type="button" variant="outline" disabled={referenceFiles.length >= MAX_REFERENCE_FILES} onClick={() => referenceFileRef.current?.click()}>
              Image{referenceFiles.length ? ` (${referenceFiles.length})` : ""}
            </Button>
          </div>
          {referenceFiles.length ? (
            <div className="flex flex-col gap-2" data-testid="concept-board-reference-previews">
              {referenceFiles.map((file) => (
                <div key={file.id} className="flex items-start gap-2 rounded border p-2" data-testid="concept-board-reference-file-row">
                  <div className="relative">
                    <img src={file.preview} alt="" className="h-14 w-14 rounded border object-cover" />
                    <button
                      type="button"
                      className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-background text-[10px] leading-none ring-1"
                      aria-label="Remove reference image"
                      onClick={() => {
                        URL.revokeObjectURL(file.preview);
                        setReferenceFiles((current) => current.filter((item) => item.id !== file.id));
                      }}
                    >
                      ×
                    </button>
                  </div>
                  <div className="space-y-1 text-xs">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={file.own}
                        data-testid="concept-board-own-design"
                        onChange={(event) => {
                          const own = event.target.checked;
                          setReferenceFiles((current) => current.map((item) => (item.id === file.id ? { ...item, own, keep: own ? item.keep : [] } : item)));
                        }}
                      />
                      Own design
                    </label>
                    <p className="text-muted-foreground">Only tick for designs you created or own.</p>
                    {file.own ? (
                      <div className="space-y-1">
                        {KEEP_PARTS.map((part) => {
                          const taken = referenceFiles.some((other) => other.id !== file.id && other.keep.includes(part.id));
                          return (
                            <label key={part.id} className="flex items-center gap-2" title={taken ? "Already taken from another image" : undefined}>
                              <input
                                type="checkbox"
                                checked={file.keep.includes(part.id)}
                                disabled={taken}
                                data-testid={`concept-board-keep-${part.id}`}
                                onChange={() => {
                                  if (taken) return;
                                  setReferenceFiles((current) => current.map((item) => {
                                    if (item.id !== file.id) return item;
                                    const has = item.keep.includes(part.id);
                                    return { ...item, keep: has ? item.keep.filter((kept) => kept !== part.id) : [...item.keep, part.id] };
                                  }));
                                }}
                              />
                              {part.label}
                              {taken ? <span className="text-muted-foreground">Already taken from another image</span> : null}
                            </label>
                          );
                        })}
                        <p className="text-muted-foreground">Pose is guided by the prompt and may drift.</p>
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          <p className="text-[11px] text-muted-foreground">Paste a screenshot, or choose up to 4 JPEG, PNG, WebP, or GIF files. Only palette, line weight, layout, texture, and finish are kept.</p>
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

          {tasteOpen ? (
            <div className="rounded-md border bg-muted/40 p-2 space-y-2" data-testid="concept-board-taste">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium">Taste file</span>
                <span className="text-muted-foreground">Approved rules go into every brief. The board only proposes a rule when three or more signals agree; you approve it.</span>
                <Button type="button" size="sm" variant="outline" disabled={proposeRules.isPending} onClick={() => proposeRules.mutate()}>
                  {proposeRules.isPending ? "Reading the session…" : "Propose rules from this board"}
                </Button>
              </div>
              <form
                className="flex gap-2"
                onSubmit={(event) => { event.preventDefault(); if (ruleText.trim()) addRule.mutate(); }}
              >
                <Input value={ruleText} onChange={(event) => setRuleText(event.target.value)} placeholder="Write a rule yourself (approved immediately)" className="text-xs" maxLength={200} />
                <Button type="submit" size="sm" variant="outline" disabled={!ruleText.trim() || addRule.isPending}>Add</Button>
              </form>
              {taste.isLoading ? <p className="text-xs">Loading…</p> : null}
              {(["proposed", "approved", "rejected"] as const).map((status) => {
                const rows = (taste.data?.rules ?? []).filter((rule) => rule.status === status);
                if (!rows.length) return null;
                return (
                  <div key={status}>
                    <p className="text-xs font-medium capitalize">{status} ({rows.length})</p>
                    <ul className="space-y-1">
                      {rows.map((rule) => (
                        <li key={rule.id} className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="flex-1">{rule.text}</span>
                          <span className="text-muted-foreground" title={rule.signals.join(", ")}>
                            {rule.source === "operator" ? "yours" : `${rule.signalCount} signals`}
                          </span>
                          {status !== "approved" ? <button type="button" className="underline" onClick={() => decideRule.mutate({ id: rule.id, status: "approved" })}>approve</button> : null}
                          {status !== "rejected" ? <button type="button" className="underline" onClick={() => decideRule.mutate({ id: rule.id, status: "rejected" })}>{status === "approved" ? "retire" : "reject"}</button> : null}
                          <button type="button" className="underline text-muted-foreground" onClick={() => decideRule.mutate({ id: rule.id, status: "deleted" })}>delete</button>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          ) : null}

          {researchOpen && data ? <ResearchPanel sources={data.sources} runs={data.researchRuns} onNotice={setNotice} /> : null}
          {formatsOpen && data ? <FormatsPanel formats={formats} onNotice={setNotice} /> : null}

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
          {(["board", "test", "progress", "approved", "duds", "sent"] as View[]).map((item) => {
            const count = item === "board" ? concepts.length : item === "test" ? testFirstCount : item === "progress" ? inProgress.length : item === "approved" ? approved.length : item === "duds" ? duds.length : sent.length;
            const label = item === "board" ? "Board" : item === "test" ? "Test these first" : item === "progress" ? "Still in progress" : item === "approved" ? "Approved" : item === "duds" ? "Duds" : "Sent";
            return (
              <Button key={item} type="button" size="sm" variant={view === item ? "default" : "outline"} onClick={() => setView(item)} data-testid={`concept-board-view-${item}`}>
                {label} ({count})
              </Button>
            );
          })}
          <span className="flex items-center gap-1">
            {(["all", "new", "untouched"] as Freshness[]).map((item) => (
              <Button key={item} type="button" size="sm" variant={freshness === item ? "secondary" : "ghost"} onClick={() => setFreshness(item)} data-testid={`concept-board-fresh-${item}`}>
                {item === "all" ? "All" : item === "new" ? "New" : "Untouched"}
              </Button>
            ))}
          </span>
          <span className="ml-auto flex items-center gap-1">
            {(["grid", "tree"] as Layout[]).map((item) => (
              <Button key={item} type="button" size="sm" variant={layout === item ? "default" : "outline"} onClick={() => setLayout(item)}>
                {item === "grid" ? "Grid" : "Tree"}
              </Button>
            ))}
            <span className="ml-2">Size</span>
            {(["s", "m", "l"] as GallerySize[]).map((size) => (
              <Button key={size} type="button" size="sm" variant={gallerySize === size ? "default" : "outline"} onClick={() => setGallerySize(size)}>
                {size.toUpperCase()}
              </Button>
            ))}
          </span>
        </div>

        {allTags.length ? (
          <div className="flex flex-wrap items-center gap-1 text-xs" data-testid="concept-board-tags">
            <button type="button" className={`rounded-full border px-2 py-0.5 ${!tagFilter ? "bg-foreground text-background" : ""}`} onClick={() => setTagFilter(null)}>all tags</button>
            {allTags.map(([tag, count]) => (
              <button key={tag} type="button" className={`rounded-full border px-2 py-0.5 ${tagFilter === tag ? "bg-foreground text-background" : ""}`} onClick={() => setTagFilter(tagFilter === tag ? null : tag)}>
                {tag} <span className="opacity-60">{count}</span>
              </button>
            ))}
          </div>
        ) : null}

        {families.length > 1 ? (
          <div className="flex gap-2 overflow-x-auto pb-2" data-testid="concept-board-families">
            {families.map((family) => {
              const rows = byFamily.get(family.id) || [];
              const cover = rows.find((row) => row.status === "approved" || row.status === "sent") || rows[0];
              const fresh = rows.filter((row) => !row.viewedAt).length;
              return (
                <button
                  key={family.id}
                  type="button"
                  className={`flex w-28 shrink-0 flex-col rounded border p-1 text-left text-xs ${focusFamily === family.id ? "ring-2 ring-primary" : ""}`}
                  onClick={() => jumpToFamily(family.id)}
                  title={`${family.name}: ${rows.length} concepts`}
                >
                  {cover && cachedThumb(cover) ? <img src={cachedThumb(cover) || ""} alt="" className="aspect-[3/4] w-full object-contain bg-neutral-100" loading="lazy" /> : <div className="aspect-[3/4] w-full bg-neutral-100" />}
                  <span className="truncate font-medium">{family.name}</span>
                  <span className="text-muted-foreground">
                    {rows.length} · {rows.filter((row) => row.status === "approved").length}✓ · {rows.filter((row) => row.status === "sent").length}↑{fresh ? ` · ${fresh} new` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {view === "board" || view === "progress" ? (
          families.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet. Type what you want above — ten ideas is a good first line.</p>
          ) : (
            <div className="space-y-4">
              {families.map((family) => {
                const rows = (byFamily.get(family.id) || [])
                  .filter((row) => (view === "progress" ? row.status === "working" : row.status !== "dud"))
                  .filter(matchesFilters);
                if (!rows.length) return null;
                const card = (row: Concept) => (
                  <ConceptCard
                    key={row.id}
                    concept={row}
                    width={thumbWidth}
                    onPreview={() => setPreview(row)}
                    onApprove={() => setStatus.mutate({ ids: [row.id], status: row.status === "approved" ? "working" : "approved" })}
                    onDud={() => setStatus.mutate({ ids: [row.id], status: "dud" })}
                    onUseNumber={() => setText((current) => (current.trim() ? `${current.trim()} ${row.number}` : `${row.number}, ten more like it`))}
                  />
                );
                const inSet = new Set(rows.map((row) => row.id));
                const roots = rows.filter((row) => !row.parentId || !inSet.has(row.parentId));
                const childrenOf = (id: string) => rows.filter((row) => row.parentId === id);
                const renderTree = (row: Concept, depth: number): JSX.Element => {
                  const kids = childrenOf(row.id);
                  return (
                    <div key={row.id} className="flex items-start gap-2">
                      {depth > 0 ? <span className="mt-6 h-px w-4 shrink-0 bg-border" /> : null}
                      {card(row)}
                      {kids.length ? <div className="flex flex-col gap-2 border-l pl-2">{kids.map((kid) => renderTree(kid, depth + 1))}</div> : null}
                    </div>
                  );
                };
                return (
                  <section
                    key={family.id}
                    ref={(el) => { if (el) familyRefs.current.set(family.id, el); else familyRefs.current.delete(family.id); }}
                    className={`space-y-2 ${focusFamily === family.id ? "rounded-md ring-1 ring-primary/40 p-2" : ""}`}
                    data-testid="concept-board-family"
                  >
                    <h2 className="text-sm font-medium">
                      {family.name} <span className="text-muted-foreground">· {conceptNumbersLabel(rows.map((row) => row.number))}</span>
                    </h2>
                    {layout === "tree" ? (
                      <div className="flex flex-wrap gap-4 overflow-x-auto">{roots.map((row) => renderTree(row, 0))}</div>
                    ) : (
                      <div className="flex flex-wrap gap-2">{rows.map(card)}</div>
                    )}
                  </section>
                );
              })}
            </div>
          )
        ) : null}

        {view === "test" ? (
          <TestFirstView
            concepts={concepts}
            formats={formats}
            thumbFor={cachedThumb}
            onPreview={setPreview}
            onApprove={(row) => setStatus.mutate({ ids: [row.id], status: row.status === "approved" ? "working" : "approved" })}
            onNotice={setNotice}
          />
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
              {approved.filter(matchesFilters).map((row) => (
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
            {duds.filter(matchesFilters).map((row) => (
              <ConceptCard key={row.id} concept={row} width={thumbWidth} onPreview={() => setPreview(row)} onApprove={() => setStatus.mutate({ ids: [row.id], status: "working" })} />
            ))}
          </section>
        ) : null}

        {view === "sent" ? (
          <section className="flex flex-wrap gap-2" data-testid="concept-board-sent">
            {sent.length === 0 ? <p className="text-sm text-muted-foreground">Nothing sent yet.</p> : null}
            {sent.filter(matchesFilters).map((row) => (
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
                <th className="p-1" title="Lettering checks + score pass">Checks</th>
              </tr>
            </thead>
            <tbody>
              {(data?.feedback ?? []).map((line) => (
                <tr key={line.id} className="border-t align-top">
                  <td className="p-1 whitespace-nowrap">{new Date(line.createdAt).toLocaleString()}</td>
                  <td className="p-1">{leverLabel(line.lever)}{line.targets.length ? ` ${conceptNumbersLabel(line.targets)}` : ""}</td>
                  <td className="p-1">
                    {line.text}
                    {line.referenceUrl ? <span className="block text-muted-foreground" title={line.styleTraits || "traits pending"}>ref: style traits only{line.styleTraits ? "" : " (pending)"}</span> : null}
                  </td>
                  <td className="p-1">
                    {line.producedNumbers.length ? (
                      <button type="button" className="underline" onClick={() => { if (line.familyId) jumpToFamily(line.familyId); }}>
                        {conceptNumbersLabel(line.producedNumbers)}
                      </button>
                    ) : "—"}
                  </td>
                  <td className="p-1">{line.status}{line.error ? ` — ${line.error}` : ""}</td>
                  <td className="p-1">{usd(line.writerCostUsd)}</td>
                  <td className="p-1">{usd(line.passesCostUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>

        {preview ? (
          <ConceptPreview
            concept={preview}
            formats={formats}
            crumbs={crumbs(preview)}
            parent={preview.parentId ? byId.get(preview.parentId) ?? null : null}
            siblings={(byFamily.get(preview.familyId) || []).filter((row) => row.id !== preview.id).slice(0, 12)}
            onPick={(row) => setPreview(row)}
            onClose={() => setPreview(null)}
          />
        ) : null}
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
        <ScoreBadge concept={concept} />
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

function ConceptPreview(props: {
  concept: Concept;
  formats: Format[];
  crumbs: string;
  parent: Concept | null;
  siblings: Concept[];
  onPick: (row: Concept) => void;
  onClose: () => void;
}) {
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
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={props.onClose} role="dialog">
      <div className="flex max-h-full max-w-4xl gap-4 overflow-auto rounded bg-background p-4" onClick={(event) => event.stopPropagation()}>
        <img
          src={full || cachedThumb(concept) || ""}
          alt={concept.brief.title}
          className="max-h-[80vh] w-auto bg-[repeating-conic-gradient(#e5e5e5_0_25%,#fafafa_0_50%)] bg-[length:16px_16px]"
        />
        <div className="w-72 space-y-2 text-sm">
          <p className="text-xs text-muted-foreground" data-testid="concept-board-crumbs">{props.crumbs}</p>
          <p className="font-medium">#{concept.number} · {concept.brief.title}</p>
          {props.parent ? (
            <button type="button" className="text-xs underline" onClick={() => props.onPick(props.parent!)}>↑ from #{props.parent.number}</button>
          ) : null}
          {props.siblings.length ? (
            <div className="flex flex-wrap gap-1">
              {props.siblings.map((row) => (
                <button key={row.id} type="button" className="rounded border px-1 font-mono text-xs" onClick={() => props.onPick(row)} title={row.brief.title}>#{row.number}</button>
              ))}
            </div>
          ) : null}
          <p>{concept.brief.concept}</p>
          {concept.brief.exactWords ? <p>Words: “{concept.brief.exactWords}”</p> : null}
          <p className="text-xs text-muted-foreground">
            {concept.brief.species} · {concept.brief.humor} · {concept.brief.look} · {concept.brief.garment} garment
          </p>
          {concept.tags.length ? <p className="text-xs text-muted-foreground">{concept.tags.join(" · ")}</p> : null}
          <ScoreDetail concept={concept} formats={props.formats} />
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
