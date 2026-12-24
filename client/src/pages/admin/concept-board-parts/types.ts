import type {
  ConceptBoardBrief,
  ConceptBoardFeedbackStatus,
  ConceptBoardFormatStatus,
  ConceptBoardLever,
  ConceptBoardSendStatus,
  ConceptBoardSettingsView,
  ConceptBoardSourceKind,
  ConceptBoardSourceStatus,
  ConceptBoardStatus,
  ConceptCraft,
  ConceptRights,
  ConceptSaying,
  ConceptScoreParts,
  FormatHitRate,
} from "@shared/conceptBoard";
import { parseApiErrorMessage } from "@/lib/queryClient";

export type Family = { id: string; name: string; feedbackId: string | null; createdAt: string };

export type Concept = {
  id: string;
  number: number;
  familyId: string;
  parentId: string | null;
  feedbackId: string | null;
  status: ConceptBoardStatus;
  brief: ConceptBoardBrief;
  tags: string[];
  formatId: string | null;
  score: number | null;
  scoreBreakdown: (ConceptScoreParts & { storyPull?: number; tooClose?: boolean }) | null;
  scoreWhy: string | null;
  scoredAt: string | null;
  craft: ConceptCraft | null;
  saying: ConceptSaying | null;
  rights: ConceptRights | null;
  dropReason: string | null;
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

export type FeedbackLine = {
  id: string;
  text: string;
  lever: ConceptBoardLever;
  targets: number[];
  requestedCount: number;
  seedCandidateIds: string[];
  referenceUrl: string | null;
  styleTraits: string | null;
  status: ConceptBoardFeedbackStatus;
  cancelRequested: boolean;
  error: string;
  producedNumbers: number[];
  familyId: string | null;
  writerCostUsd: number | null;
  passesCostUsd: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
};

export type Format = {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: ConceptBoardFormatStatus;
  mergedInto: string | null;
  origin: "starter" | "board" | "operator";
  hitRate: FormatHitRate;
  points: number;
};

export type Source = {
  id: string;
  kind: ConceptBoardSourceKind;
  domain: string;
  label: string;
  reason: string;
  status: ConceptBoardSourceStatus;
  addedBy: "board" | "operator";
  decidedAt: string | null;
  createdAt: string;
};

export type ResearchRun = {
  id: string;
  kind: ConceptBoardSourceKind;
  sourceIds: string[];
  status: "queued" | "running" | "done" | "failed";
  summary: string;
  observed: number;
  searches: number;
  costUsd: number | null;
  error: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
};

export type BoardState = {
  settings: ConceptBoardSettingsView;
  spend: { thumbnailsUsd: number; writerUsd: number; passesUsd: number; researchUsd: number; count: number };
  queueActive: boolean;
  families: Family[];
  formats: Format[];
  sources: Source[];
  researchRuns: ResearchRun[];
  concepts: Concept[];
  feedback: FeedbackLine[];
};

export const STATE_KEY = ["/api/platform/concept-board/state"];

export async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!res.ok) throw new Error(parseApiErrorMessage(`${res.status}: ${text}`));
  return (text ? JSON.parse(text) : {}) as T;
}

export function usd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value < 0.1 ? `${(value * 100).toFixed(1)}c` : `$${value.toFixed(2)}`;
}

export function pct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value * 100)}%`;
}

export const KIND_LABEL: Record<ConceptBoardSourceKind, string> = {
  competitor: "Competitors",
  market: "Marketplaces",
  buyer_language: "Buyer language",
};
