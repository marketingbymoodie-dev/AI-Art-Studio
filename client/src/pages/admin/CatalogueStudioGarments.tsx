import { useEffect, useRef, useState } from "react";
import { publishColourScene, resolvePublishPanelId } from "@shared/colourBlanks";
import {
  cataloguePreviewCacheKey,
  shownPreviewUrl,
  studioPreviewShirts,
  type StudioShirtRef,
} from "@shared/catalogueStudioShirts";
import { ProductMockup } from "@/components/designer/ProductMockup";
import { Button } from "@/components/ui/button";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Loader2 } from "lucide-react";
import { apiFetch } from "@/lib/queryClient";

const TRANSFORM = { scale: 1, x: 0, y: 0 };
const PREFETCH_WIDTH = 3;

type PreviewColour = {
  name: string;
  hex: string;
  hasProducedBlank?: boolean;
  photographs?: Array<{ panelId: string; label: string }>;
};

export type StudioPublishType = StudioShirtRef & {
  published: boolean;
  productUrl: string | null;
  providerId?: number | null;
  panelRows?: Array<{ panelId: string; isDefault: boolean }>;
  colors: PreviewColour[];
};

type LoadedPreview = { url: string; source: string };

function previewQuery(args: {
  color: string;
  panelId: string;
  productTypeId: number;
  candidateId: string;
  drawId: string;
  petArtwork: string;
}): string {
  const params = new URLSearchParams({
    color: args.color,
    panelId: args.panelId,
    productTypeId: String(args.productTypeId),
  });
  if (args.candidateId) params.set("candidate", args.candidateId);
  if (args.drawId) params.set("draw", args.drawId);
  if (args.petArtwork) params.set("petArtwork", args.petArtwork);
  return `/api/platform/catalogue-studio/pending-preview?${params}`;
}

function useGarmentPreview(args: {
  productTypeId: number;
  panelId: string;
  color: string;
  colours: string[];
  candidateId: string;
  drawId: string;
  petArtwork: string;
  nonce: number;
  prefetch: boolean;
}) {
  const cache = useRef(new Map<string, LoadedPreview>());
  const inflight = useRef(new Map<string, Promise<LoadedPreview | null>>());
  const [shown, setShown] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);

  function cacheKey(color: string): string {
    return cataloguePreviewCacheKey({
      productTypeId: args.productTypeId,
      panelId: args.panelId,
      color,
      drawId: args.drawId,
      petArtwork: args.petArtwork,
      nonce: args.nonce,
    });
  }

  useEffect(() => {
    const stored = cache.current;
    const pending = inflight.current;
    return () => {
      for (const row of Array.from(stored.values())) URL.revokeObjectURL(row.url);
      stored.clear();
      pending.clear();
    };
  }, [args.productTypeId, args.panelId, args.candidateId, args.drawId, args.petArtwork, args.nonce]);

  async function load(color: string): Promise<LoadedPreview | null> {
    if (!args.panelId || !color) return null;
    const key = cacheKey(color);
    const hit = cache.current.get(key);
    if (hit) return hit;
    const existing = inflight.current.get(key);
    if (existing) return existing;
    const job = (async () => {
      const res = await apiFetch(previewQuery({
        color,
        panelId: args.panelId,
        productTypeId: args.productTypeId,
        candidateId: args.candidateId,
        drawId: args.drawId,
        petArtwork: args.petArtwork,
      }), { transport: "xhr" });
      if (res.status === 204) return null;
      if (!res.ok) {
        const text = await res.text();
        let message = text;
        try {
          const body = JSON.parse(text) as { error?: string; message?: string };
          message = body.error || body.message || text;
        } catch { /* already text */ }
        throw new Error(message.slice(0, 500) || "The mockup preview did not load.");
      }
      const header = res.headers.get("X-Mockup-Source");
      const url = URL.createObjectURL(await res.blob());
      const row = { url, source: header === "produced" || header === "recolour" ? header : "" };
      cache.current.set(key, row);
      return row;
    })();
    inflight.current.set(key, job);
    try {
      return await job;
    } finally {
      inflight.current.delete(key);
    }
  }

  useEffect(() => {
    const hit = cache.current.get(cacheKey(args.color));
    if (hit) {
      setShown(hit.url);
      setSource(hit.source);
      setError(null);
      setWaiting(false);
      return;
    }
    let cancelled = false;
    setWaiting(true);
    setError(null);
    load(args.color).then((row) => {
      if (cancelled) return;
      setWaiting(false);
      if (!row) return;
      setShown((previous) => shownPreviewUrl(row.url, previous));
      setSource(row.source);
    }).catch((err: unknown) => {
      if (cancelled) return;
      setWaiting(false);
      setError(err instanceof Error ? err.message : String(err));
    });
    return () => {
      cancelled = true;
    };
  }, [args.color, args.panelId, args.productTypeId, args.candidateId, args.drawId, args.petArtwork, args.nonce]);

  useEffect(() => {
    if (!args.prefetch) return;
    let cancelled = false;
    const queue = args.colours.filter((color) => color !== args.color && !cache.current.has(cacheKey(color)));
    let cursor = 0;
    const worker = async () => {
      while (!cancelled && cursor < queue.length) {
        const color = queue[cursor];
        cursor += 1;
        try {
          await load(color);
        } catch {
          /* a later click reports the error */
        }
      }
    };
    void Promise.all(Array.from({ length: PREFETCH_WIDTH }, () => worker()));
    return () => {
      cancelled = true;
    };
  }, [args.prefetch, args.colours.join("|"), args.panelId, args.productTypeId, args.candidateId, args.drawId, args.petArtwork, args.nonce]);

  return { shown, source, error, waiting };
}

function GarmentPreview({
  shirt,
  scenePanelId,
  candidateId,
  drawId,
  petArtwork,
  nonce,
  printifyBusy,
  onPrintify,
}: {
  shirt: StudioPublishType;
  scenePanelId: string;
  candidateId: string;
  drawId: string;
  petArtwork: string;
  nonce: number;
  printifyBusy: boolean;
  onPrintify: (args: { productTypeId: number; panelId: string; color: string }) => void;
}) {
  const panelId = resolvePublishPanelId(
    shirt.id && scenePanelId ? scenePanelId : "",
    shirt.panelRows || [],
  );
  const colours = shirt.colors.filter((color) => color.hex && (color.photographs?.length || color.hasProducedBlank));
  const [color, setColor] = useState(colours[0]?.name || "");
  const [open, setOpen] = useState(false);
  const active = colours.find((row) => row.name === color) || colours[0];
  const preview = useGarmentPreview({
    productTypeId: shirt.id,
    panelId,
    color: active?.name || "",
    colours: colours.map((row) => row.name),
    candidateId,
    drawId,
    petArtwork,
    nonce,
    prefetch: open,
  });

  useEffect(() => {
    if (!colours.some((row) => row.name === color)) setColor(colours[0]?.name || "");
  }, [shirt.id, colours.map((row) => row.name).join("|")]);

  return (
    <section data-testid={`catalogue-dual-preview-${shirt.id}`}>
      <h2 className="mb-2 text-sm font-medium">{shirt.name}</h2>
      <div className="mx-auto aspect-square w-full max-w-[520px] overflow-hidden rounded-md bg-white">
        {preview.shown ? (
          <ProductMockup
            mockupUrl={preview.shown}
            mockupFit="contain"
            designerType="apparel"
            transform={TRANSFORM}
            onTransformChange={() => {}}
            enableDrag={false}
          />
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
            {preview.waiting ? <Loader2 className="h-5 w-5 animate-spin" /> : preview.error || (panelId ? "No preview yet." : "No panel is stored yet.")}
          </div>
        )}
      </div>
      {preview.error && preview.shown ? <p className="mt-2 text-center text-xs">{preview.error}</p> : null}
      {preview.source ? <p className="mt-2 text-center text-xs text-muted-foreground">{preview.source}</p> : null}
      <Accordion
        type="single"
        collapsible
        value={open ? "colours" : ""}
        onValueChange={(value) => setOpen(value === "colours")}
        className="mt-2"
      >
        <AccordionItem value="colours">
          <AccordionTrigger data-testid={`catalogue-preview-swatches-${shirt.id}`}>
            {active?.name || "Colours"}
          </AccordionTrigger>
          <AccordionContent>
            <div className="flex flex-wrap gap-2" data-testid={`catalogue-preview-swatch-strip-${shirt.id}`}>
              {colours.map((row) => (
                <button
                  key={row.name}
                  type="button"
                  aria-label={row.name}
                  title={row.name}
                  aria-pressed={row.name === active?.name}
                  onClick={() => setColor(row.name)}
                  className="h-8 w-8 rounded-full border"
                  style={{
                    background: `#${row.hex.replace(/^#/, "")}`,
                    outline: row.name === active?.name ? "2px solid currentColor" : undefined,
                    outlineOffset: 2,
                  }}
                />
              ))}
            </div>
            <div className="mt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={printifyBusy || !panelId || !active}
                onClick={() => onPrintify({ productTypeId: shirt.id, panelId, color: active?.name || "" })}
              >
                {printifyBusy ? "Asking Printify" : "Preview on Printify"}
              </Button>
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </section>
  );
}

export function CatalogueDualPreview({
  types,
  scenePanelId,
  activeTypeId,
  candidateId,
  drawId,
  petArtwork,
  nonce,
  printifyBusy,
  onPrintify,
}: {
  types: StudioPublishType[];
  scenePanelId: string;
  activeTypeId: number;
  candidateId: string;
  drawId: string;
  petArtwork: string;
  nonce: number;
  printifyBusy: boolean;
  onPrintify: (args: { productTypeId: number; panelId: string; color: string }) => void;
}) {
  const shirts = studioPreviewShirts(types);
  if (!shirts.length) {
    return <p className="text-sm text-muted-foreground">No Softstyle or Comfort Colors product is on this shop.</p>;
  }
  return (
    <div className="space-y-8" data-testid="catalogue-dual-preview">
      {shirts.map((shirt) => (
        <GarmentPreview
          key={shirt.id}
          shirt={shirt}
          scenePanelId={shirt.id === activeTypeId ? scenePanelId : ""}
          candidateId={candidateId}
          drawId={drawId}
          petArtwork={petArtwork}
          nonce={nonce}
          printifyBusy={printifyBusy}
          onPrintify={onPrintify}
        />
      ))}
    </div>
  );
}

export function PublishColourSwatches({
  type,
  panelId,
  selected,
  publishOn,
  onTogglePublish,
  onToggleColour,
}: {
  type: StudioPublishType;
  panelId: string;
  selected: string[];
  publishOn: boolean;
  onTogglePublish: () => void;
  onToggleColour: (name: string) => void;
}) {
  return (
    <div className="space-y-2" data-testid={`catalogue-publish-swatches-${type.id}`}>
      {type.published ? (
        <p className="text-sm">
          {type.name}: Already published
          {type.productUrl ? (
            <>
              {" "}
              <a className="underline" href={type.productUrl} target="_blank" rel="noreferrer">Open</a>
            </>
          ) : null}
        </p>
      ) : (
        <>
          <label className="flex items-center text-sm">
            <input type="checkbox" className="mr-2" checked={publishOn} onChange={onTogglePublish} />
            Publish to {type.name}
          </label>
          <div className="flex flex-wrap gap-2">
            {type.colors.map((color) => {
              const resolved = resolvePublishPanelId(panelId, type.panelRows || []);
              const scene = publishColourScene(panelId || resolved, resolved, color.photographs || []);
              const blocked = !scene;
              const on = !blocked && selected.includes(color.name);
              const reason = blocked
                ? `${color.name}. No photograph uploaded. This colour cannot be published.`
                : `${color.name}${scene?.fallback ? ` — ${scene.label} (fallback)` : ""}`;
              return (
                <button
                  key={color.name}
                  type="button"
                  aria-label={reason}
                  title={reason}
                  aria-pressed={on}
                  disabled={blocked || !publishOn}
                  data-testid={`catalogue-publish-swatch-${type.id}-${color.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                  onClick={() => onToggleColour(color.name)}
                  className="h-8 w-8 rounded-full border disabled:cursor-not-allowed"
                  style={{
                    background: color.hex ? `#${color.hex.replace(/^#/, "")}` : "transparent",
                    opacity: on ? 1 : 0.35,
                    outline: on ? "2px solid currentColor" : undefined,
                    outlineOffset: 2,
                  }}
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
