import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const calls: { url: string; body: { batchId?: string; filenames?: string[]; filename?: string; rows?: { filename: string; exactWording?: string; acknowledgedWarnings?: boolean; importStatus?: string }[]; row?: { filename?: string; exactWording?: string; acknowledgedWarnings?: boolean; importStatus?: string } } }[] = [];
const commitFailures = vi.hoisted(() => ({ current: [] as string[] }));
const draftFailure = vi.hoisted(() => ({ current: "" }));
const draftFailuresFor = vi.hoisted(() => ({ current: [] as string[] }));
const draftWording = vi.hoisted(() => ({ current: "" }));
const fileStatuses = vi.hoisted(() => ({ current: new Map<string, number[]>() }));
const openBatch = vi.hoisted(() => ({ current: null as { batchId: string; rows: unknown[] } | null }));
const conceptGet = vi.hoisted(() => ({ current: { enabled: false } as { enabled: boolean; model?: string; humors?: Array<{ id: string; label: string }>; looks?: Array<{ id: string; label: string }>; aspects?: string[]; maxReferenceImages?: number } }));

vi.mock("@/components/admin-layout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/lib/queryClient", () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url: String(url), body });
    if (String(url).endsWith("/plan")) {
      const rows = (body.filenames || []).map((filename: string, index: number) => ({
        rowNumber: index + 1,
        filename,
        style: "",
        species: "",
        humourOperator: "",
        truth: "",
        device: "",
        exactWording: "",
        source: "draft",
        lowConfidence: { style: false, humourOperator: false },
      }));
      return { ok: true, json: async () => ({ rows, failures: [] }) };
    }
    if (String(url).endsWith("/concept")) {
      if (init?.method === "POST") {
        return {
          ok: true,
          json: async () => ({
            model: "gpt-image-2.5-flare",
            error: "",
            studioPath: "/admin/catalogue-studio?candidate=concept-1",
            created: [{
              id: "concept-1",
              studioPath: "/admin/catalogue-studio?candidate=concept-1",
              estimatedCostUsd: 0.01,
              actualCostUsd: 0.04,
              prompt: "prompt",
              artworkUrl: "https://cdn.example/draw.png",
              referenceUrls: body.referenceImages?.length ? ["https://cdn.example/ref.png"] : [],
              backgroundMethod: body.referenceImages?.length ? "model" : undefined,
              removalCostUsd: body.referenceImages?.length ? 0 : null,
            }],
          }),
        };
      }
      return { ok: true, json: async () => conceptGet.current };
    }
    if (String(url).endsWith("/open")) {
      return { ok: true, json: async () => ({ batch: openBatch.current }) };
    }
    if (String(url).endsWith("/clear-created")) {
      return { ok: true, json: async () => ({ ok: true, removed: ["kept.png"] }) };
    }
    if (String(url).endsWith("/commit") && commitFailures.current.length) {
      return { ok: false, status: 400, json: async () => ({ created: 0, reused: 0, firstId: "", studioPath: "", failures: commitFailures.current }) };
    }
    if (String(url).endsWith("/commit")) {
      return { ok: true, json: async () => ({ created: body.rows?.length || 0, reused: 0, firstId: "candidate-1", studioPath: "/admin/catalogue-studio?candidate=candidate-1", failures: [] }) };
    }
    if (String(url).endsWith("/file")) {
      const queued = fileStatuses.current.get(String(body.filename || ""));
      const status = queued && queued.length ? queued.shift() : 200;
      if (status === 401) return { ok: false, status: 401, json: async () => ({ message: "Unauthorized: invalid token" }) };
      return { ok: true, json: async () => ({ ok: true, hash: `hash-${body.filename}` }) };
    }
    if (String(url).endsWith("/draft")) {
      if (draftFailure.current || draftFailuresFor.current.includes(String(body.filename || ""))) {
        return { ok: false, status: 502, json: async () => ({ error: draftFailure.current || "The draft failed" }) };
      }
      return {
        ok: true,
        json: async () => ({
          style: "woodcut",
          species: "dog",
          humourOperator: "pp-sleep-warfare",
          truth: "The dog is asleep.",
          device: "The dog is drawn flat.",
          exactWording: draftWording.current || `Nap ${body.filename}`,
          lowConfidence: { style: false, humourOperator: false },
          costUsd: 0.01,
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  }),
}));

import CatalogueBulkImportPage from "./CatalogueBulkImport";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "catalogue-import-"));

function png(name: string): File {
  const bytes = fs.readFileSync(path.join(folder, name));
  const file = new File([bytes], name, { type: "image/png" });
  Object.defineProperty(file, "webkitRelativePath", { value: `batch/${name}` });
  return file;
}

function choose(input: HTMLInputElement, files: File[]) {
  const list = Object.assign([...files], {
    item: (index: number) => files[index] ?? null,
  }) as unknown as FileList;
  Object.defineProperty(input, "files", { configurable: true, value: list });
  fireEvent.change(input);
}

function plans() {
  return calls.filter((call) => call.url.endsWith("/plan"));
}

function drafts() {
  return calls.filter((call) => call.url.endsWith("/draft"));
}

describe("catalogue import file inputs", () => {
  beforeAll(async () => {
    URL.createObjectURL = () => "blob:preview";
    URL.revokeObjectURL = () => undefined;
    for (const name of ["boxer-a.png", "boxer-b.png", "extra.png"]) {
      await sharp({
        create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
      }).png().toFile(path.join(folder, name));
    }
  });

  beforeEach(() => {
    calls.length = 0;
    commitFailures.current = [];
    draftFailure.current = "";
    draftFailuresFor.current = [];
    draftWording.current = "";
    fileStatuses.current = new Map();
    openBatch.current = null;
    conceptGet.current = { enabled: false };
  });

  it("replaces the batch from a folder, appends new files, and drops a row", async () => {
    render(<CatalogueBulkImportPage />);
    const [folderInput, addInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];

    choose(folderInput, [png("boxer-a.png"), png("boxer-b.png")]);
    await waitFor(() => expect(plans()).toHaveLength(1));
    expect(plans()[0].body.filenames).toEqual(["boxer-a.png", "boxer-b.png"]);
    expect(await screen.findByText("boxer-a.png")).toBeTruthy();
    expect(screen.getByText("boxer-b.png")).toBeTruthy();
    await waitFor(() => expect(drafts().map((call) => call.body.filename).sort()).toEqual(["boxer-a.png", "boxer-b.png"]));

    choose(folderInput, [png("extra.png")]);
    await waitFor(() => expect(plans()).toHaveLength(2));
    expect(plans()[1].body.filenames).toEqual(["extra.png"]);
    await waitFor(() => expect(screen.queryByText("boxer-a.png")).toBeNull());
    expect(screen.getByText("extra.png")).toBeTruthy();

    choose(addInput, [png("boxer-a.png")]);
    await waitFor(() => expect(plans()).toHaveLength(3));
    expect(plans()[2].body.filenames).toEqual(["boxer-a.png"]);
    expect(screen.getByText("extra.png")).toBeTruthy();
    expect(await screen.findByText("boxer-a.png")).toBeTruthy();
    await waitFor(() => expect(drafts().filter((call) => call.body.filename === "boxer-a.png").length).toBeGreaterThan(0));
    const boxerDrafts = drafts().filter((call) => call.body.filename === "boxer-a.png").length;

    choose(addInput, [png("boxer-a.png")]);
    expect(await screen.findByText(/already in the table and not redrafted/)).toBeTruthy();
    expect(plans()).toHaveLength(3);
    expect(drafts().filter((call) => call.body.filename === "boxer-a.png")).toHaveLength(boxerDrafts);

    fireEvent.click(screen.getByRole("button", { name: "Remove extra.png" }));
    expect(screen.queryByText("extra.png")).toBeNull();
    expect(screen.getByText("boxer-a.png")).toBeTruthy();
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/abort") && call.body.filenames?.includes("extra.png"))).toBe(true));
  });

  it("shows a vision failure on the row instead of leaving it drafting", async () => {
    draftFailure.current = "ANTHROPIC_API_KEY is not configured";
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png")]);
    expect(await screen.findByText("Draft failed")).toBeTruthy();
    expect(screen.getByText("ANTHROPIC_API_KEY is not configured")).toBeTruthy();
    expect(screen.queryByText("Drafting")).toBeNull();
    expect((screen.getByRole("button", { name: /Create 0 pending candidates/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a commit failure beside Create and leaves the drafted row in place", async () => {
    commitFailures.current = ["plan is not defined"];
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png")]);
    const create = await screen.findByRole("button", { name: /Create 1 pending candidate/ });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    expect((await screen.findByTestId("catalogue-bulk-import-error")).textContent).toContain("plan is not defined");
    expect(screen.getByText("boxer-a.png")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Create 1 pending candidate/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps a flagged punchline out of the queue until the edit is saved", async () => {
    draftWording.current = "the dog has collected every card today";
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png")]);
    expect((await screen.findAllByText(/long for a shirt/)).length).toBeGreaterThan(0);
    const wording = screen.getByLabelText("boxer-a.png wording") as HTMLTextAreaElement;
    expect(wording.className).toContain("border-amber-700");
    expect(screen.getByTestId("catalogue-bulk-import-summary").textContent).toBe("1 row: 0 ready, 1 need attention, 0 failed");
    const blocked = screen.getByRole("button", { name: /Create 0 pending candidates/ }) as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);

    fireEvent.change(wording, { target: { value: "Nap" } });
    const create = await screen.findByRole("button", { name: /Create 1 pending candidate/ });
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/commit"))).toBe(true));
    const rowSaves = calls.filter((call) => call.url.endsWith("/row") && call.body.row?.exactWording === "Nap");
    const commit = calls.filter((call) => call.url.endsWith("/commit")).at(-1);
    expect(rowSaves.length).toBeGreaterThan(0);
    expect(calls.findIndex((call) => call.url.endsWith("/row") && call.body.row?.exactWording === "Nap")).toBeLessThan(calls.findIndex((call) => call.url.endsWith("/commit")));
    expect(commit?.body.rows?.map((row) => row.exactWording)).toEqual(["Nap"]);
  });

  it("flags the same wording and signage on the wording field", async () => {
    draftWording.current = "I'm Hiring If You're Interested? BUS STOP";
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png"), png("boxer-b.png")]);
    await waitFor(() => expect(screen.getAllByText("contains text that may be background signage")).toHaveLength(2));
    expect(screen.getAllByText("possible duplicate — check")).toHaveLength(2);
    expect(screen.getByTestId("catalogue-bulk-import-summary").textContent).toBe("2 rows: 0 ready, 2 need attention, 0 failed");
    expect((screen.getByRole("button", { name: /Create 0 pending candidates/ }) as HTMLButtonElement).disabled).toBe(true);
    const wording = screen.getByLabelText("boxer-a.png wording") as HTMLTextAreaElement;
    expect(wording.className).toContain("border-amber-700");
    fireEvent.change(wording, { target: { value: "I'm Hiring If You're Interested?" } });
    expect(screen.queryByText("contains text that may be background signage")).toBeTruthy();
    expect(screen.getAllByText("contains text that may be background signage")).toHaveLength(1);
    expect(screen.getByTestId("catalogue-bulk-import-blockers").textContent).toContain("contains text that may be background signage");
  });

  it("lets a confirmed signage row join the queue and shows the block beside Create", async () => {
    draftWording.current = "BONE DUTY";
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png"), png("boxer-b.png")]);
    await waitFor(() => expect(screen.getAllByText("contains text that may be background signage")).toHaveLength(2));
    const blocked = screen.getByRole("button", { name: /Create 0 pending candidates/ });
    expect((blocked as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("catalogue-bulk-import-blockers").textContent).toContain("boxer-a.png: contains text that may be background signage");
    expect(screen.getByTestId("catalogue-bulk-import-blockers").textContent).toContain("possible duplicate — check");
    fireEvent.click(screen.getByRole("button", { name: "Confirm checks boxer-a.png" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm checks boxer-b.png" }));
    const create = await screen.findByRole("button", { name: /Create 2 pending candidates/ });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId("catalogue-bulk-import-blockers")).toBeNull();
  });

  it("retries a 401 on one file and still commits the next", async () => {
    fileStatuses.current.set("boxer-a.png", [401]);
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png"), png("boxer-b.png")]);
    const create = await screen.findByRole("button", { name: /Create 2 pending candidates/ });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/commit"))).toBe(true));
    const uploads = calls.filter((call) => call.url.endsWith("/file"));
    expect(uploads.filter((call) => call.body.filename === "boxer-a.png")).toHaveLength(2);
    expect(uploads.filter((call) => call.body.filename === "boxer-b.png")).toHaveLength(1);
    const commit = calls.filter((call) => call.url.endsWith("/commit")).at(-1);
    expect(commit?.body.rows?.map((row) => row.filename).sort()).toEqual(["boxer-a.png", "boxer-b.png"]);
    expect(calls.some((call) => call.url.endsWith("/abort"))).toBe(false);
  });

  it("reloads a failed row and retries only that row", async () => {
    openBatch.current = {
      batchId: "batch-1",
      rows: [
        {
          rowNumber: 1,
          filename: "kept.png",
          style: "woodcut",
          species: "dog",
          humourOperator: "pp-sleep-warfare",
          truth: "asleep",
          device: "on the bed",
          exactWording: "",
          source: "draft",
          lowConfidence: { style: false, humourOperator: false },
          importStatus: "queued",
          selected: true,
        },
        {
          rowNumber: 2,
          filename: "boxer-a.png",
          style: "",
          species: "",
          humourOperator: "",
          truth: "",
          device: "",
          exactWording: "",
          source: "draft",
          lowConfidence: { style: false, humourOperator: false },
          importStatus: "failed",
          failureReason: "The draft failed",
          selected: true,
        },
      ],
    };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByText("kept.png")).toBeTruthy();
    expect(screen.getByText("boxer-a.png")).toBeTruthy();
    expect(screen.getByText("The draft failed")).toBeTruthy();
    const before = drafts().length;
    fireEvent.click(screen.getByRole("button", { name: "Retry failed only" }));
    await waitFor(() => expect(screen.getByText("boxer-a.png is not in the folder.")).toBeTruthy());
    expect(drafts().length).toBe(before);
    expect(drafts().some((call) => call.body.filename === "kept.png")).toBe(false);
  });

  it("clears a created row and leaves the one that was not created", async () => {
    openBatch.current = {
      batchId: "batch-1",
      rows: [
        {
          rowNumber: 1,
          filename: "kept.png",
          style: "woodcut",
          species: "dog",
          humourOperator: "pp-sleep-warfare",
          truth: "asleep",
          device: "on the bed",
          exactWording: "",
          source: "draft",
          lowConfidence: { style: false, humourOperator: false },
          importStatus: "queued",
          candidateId: "c1",
          selected: true,
        },
        {
          rowNumber: 2,
          filename: "boxer-a.png",
          style: "woodcut",
          species: "dog",
          humourOperator: "pp-sleep-warfare",
          truth: "asleep",
          device: "on the bed",
          exactWording: "Nap",
          source: "draft",
          lowConfidence: { style: false, humourOperator: false },
          importStatus: "drafted",
          selected: true,
        },
      ],
    };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByText("kept.png")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear created rows" }));
    await waitFor(() => expect(screen.queryByText("kept.png")).toBeNull());
    expect(screen.getByText("boxer-a.png")).toBeTruthy();
    expect(calls.some((call) => call.url.endsWith("/clear-created") && call.body.batchId === "batch-1")).toBe(true);
  });

  function restoredRow(overrides: Record<string, unknown> = {}) {
    return {
      rowNumber: 1,
      filename: "boxer-a.png",
      style: "woodcut",
      species: "dog",
      humourOperator: "pp-sleep-warfare",
      truth: "The dog is asleep.",
      device: "The dog is drawn flat.",
      exactWording: "BONE DUTY",
      source: "draft",
      lowConfidence: { style: false, humourOperator: false },
      importStatus: "drafted",
      selected: true,
      ...overrides,
    };
  }

  it("keeps Confirm checks after a reload when the image is already stored", async () => {
    openBatch.current = { batchId: "batch-1", rows: [restoredRow({ acknowledgedWarnings: true, contentHash: "abc", previewUrl: "https://cdn.example/boxer-a.png" })] };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByRole("button", { name: "Checks confirmed boxer-a.png" })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('img[src="https://cdn.example/boxer-a.png"]')).toBeTruthy());
    expect(screen.queryByText("Image missing — drop the PNG again")).toBeNull();
    const create = screen.getByRole("button", { name: /Create 1 pending candidate/ }) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
  });

  it("stores a dropped PNG before Create", async () => {
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png"), png("boxer-b.png")]);
    await waitFor(() => expect(calls.filter((call) => call.url.endsWith("/file")).map((call) => call.body.filename).sort()).toEqual(["boxer-a.png", "boxer-b.png"]));
    expect(calls.some((call) => call.url.endsWith("/commit"))).toBe(false);
  });

  it("warns when a reloaded batch has two copies of the same PNG", async () => {
    openBatch.current = {
      batchId: "batch-1",
      rows: [
        restoredRow({ contentHash: "same", previewUrl: "https://cdn.example/boxer-a.png" }),
        restoredRow({
          rowNumber: 2,
          filename: "boxer-b.png",
          exactWording: "A different line",
          contentHash: "same",
          previewUrl: "https://cdn.example/boxer-b.png",
        }),
      ],
    };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByText("possible duplicate — check (boxer-b.png)")).toBeTruthy();
    expect(screen.getByText("possible duplicate — check (boxer-a.png)")).toBeTruthy();
    expect(screen.queryByText("Image missing — drop the PNG again")).toBeNull();
  });

  it("tells the operator to drop a PNG that a reload left behind", async () => {
    openBatch.current = { batchId: "batch-1", rows: [restoredRow({ acknowledgedWarnings: true })] };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByText("Image missing — drop the PNG again")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Create 0 pending candidates/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets Confirm checks clear a signage failure so Create counts the stored image", async () => {
    openBatch.current = {
      batchId: "batch-1",
      rows: [restoredRow({
        importStatus: "failed",
        failureReason: "boxer-a.png: contains text that may be background signage",
        contentHash: "abc",
      })],
    };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByText("boxer-a.png: contains text that may be background signage")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Create 0 pending candidates/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Confirm checks boxer-a.png" }));
    const create = await screen.findByRole("button", { name: /Create 1 pending candidate/ });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    const saved = calls.filter((call) => call.url.endsWith("/row")).at(-1);
    expect(saved?.body.row?.acknowledgedWarnings).toBe(true);
    expect(saved?.body.row?.importStatus).toBe("drafted");
  });

  it("shows the server failure on the row when create is refused", async () => {
    commitFailures.current = ["boxer-a.png: contains text that may be background signage"];
    render(<CatalogueBulkImportPage />);
    const [folderInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(folderInput, [png("boxer-a.png")]);
    const create = await screen.findByRole("button", { name: /Create 1 pending candidate/ });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    expect((await screen.findByTestId("catalogue-bulk-import-error")).textContent).toContain("boxer-a.png: contains text that may be background signage");
    expect(screen.getAllByText("boxer-a.png: contains text that may be background signage").length).toBeGreaterThan(0);
  });

  it("attaches a dropped PNG to the failed row instead of adding a second copy", async () => {
    openBatch.current = {
      batchId: "batch-1",
      rows: [restoredRow({
        exactWording: "Nap",
        importStatus: "failed",
        failureReason: "boxer-a.png is not in the folder.",
      })],
    };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByText("Image missing — drop the PNG again")).toBeTruthy();
    const [, addInput] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    choose(addInput, [png("boxer-a.png")]);
    await waitFor(() => expect(screen.queryByText("Image missing — drop the PNG again")).toBeNull());
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/file") && call.body.filename === "boxer-a.png")).toBe(true));
    expect(screen.getAllByText("boxer-a.png")).toHaveLength(1);
    expect(plans()).toHaveLength(0);
    const create = await screen.findByRole("button", { name: /Create 1 pending candidate/ });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
  });

  it("sends a reference image with the concept and shows it beside the pending draw", async () => {
    conceptGet.current = {
      enabled: true,
      model: "gpt-image-2.5-flare",
      humors: [{ id: "witty", label: "Witty" }],
      looks: [{ id: "editorial-deadpan", label: "Deadpan" }],
      aspects: ["3:4"],
      maxReferenceImages: 3,
    };
    render(<CatalogueBulkImportPage />);
    expect(await screen.findByText("New design from concept")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Concept"), { target: { value: "a dog who owns the sofa" } });
    fireEvent.change(screen.getByLabelText("Species"), { target: { value: "dog" } });
    choose(screen.getByTestId("catalogue-concept-reference") as HTMLInputElement, [png("boxer-a.png")]);
    expect(screen.getByRole("button", { name: "Remove reference image" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Generate 1 draw" }));
    expect(await screen.findByText(/background from the model/)).toBeTruthy();
    const posted = calls.filter((call) => call.url.endsWith("/concept") && call.body.requestId).at(-1);
    expect(posted?.body.referenceUse).toBe("style");
    expect(posted?.body.referenceImages).toHaveLength(1);
    expect(String(posted?.body.referenceImages[0])).toMatch(/^data:image\/png;base64,/);
    expect(screen.getByAltText("Draw 1")).toBeTruthy();
    expect(screen.getByAltText("Reference")).toBeTruthy();
  });
});
