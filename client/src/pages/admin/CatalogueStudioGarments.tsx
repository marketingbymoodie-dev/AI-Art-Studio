import { useEffect, useRef, useState } from "react";
import { publishColourScene, resolvePublishPanelId } from "@shared/colourBlanks";
import { initialViewColour } from "@shared/cataloguePublish";
import {
  cataloguePreviewCacheKey,
  shownPreviewUrl,
  studioPreviewShirts,
  type StudioShirtRef,
} from "@shared/catalogueStudioShirts";
import { ProductMockup } from "@/components/designer/ProductMockup";
import { Button } from "@/components/ui/button";
import { Loader2, Star } from "lucide-react";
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
  publishSelected,
  heroName,
  publishOn,
  listingBusy,
  listingLabel,
  listingError,
  listingReady,
  featuredImageShop,
  featuredBusy,
  onPrintify,
  onTogglePublish,
  onToggleColour,
  onSetHero,
  onCreateListing,
  onUpdateFeatured,
}: {
  shirt: StudioPublishType;
  scenePanelId: string;
  candidateId: string;
  drawId: string;
  petArtwork: string;
  nonce: number;
  printifyBusy: boolean;
  publishSelected: string[];
  heroName: string;
  publishOn: boolean;
  listingBusy: boolean;
  listingLabel: string;
  listingError: string;
  listingReady: boolean;
  featuredImageShop: boolean;
  featuredBusy: boolean;
  onPrintify: (args: { productTypeId: number; panelId: string; color: string }) => void;
  onTogglePublish: () => void;
  onToggleColour: (name: string) => void;
  onSetHero: (name: string) => void;
  onCreateListing: () => void;
  onUpdateFeatured: () => void;
}) {
  const panelId = resolvePublishPanelId(
    shirt.id && scenePanelId ? scenePanelId : "",
    shirt.panelRows || [],
  );
  const colours = shirt.colors.filter((color) => color.hex && (color.photographs?.length || color.hasProducedBlank));
  const colourNames = colours.map((row) => row.name).join("|");
  const [color, setColor] = useState(() => initialViewColour(colours.map((row) => row.name), heroName));
  const shirtSeen = useRef<number | null>(null);
  const viewPick = useRef(false);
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
    prefetch: true,
  });

  useEffect(() => {
    if (shirtSeen.current !== shirt.id) {
      shirtSeen.current = shirt.id;
      viewPick.current = false;
    }
    if (viewPick.current && colours.some((row) => row.name === color)) return;
    setColor(initialViewColour(colours.map((row) => row.name), heroName));
  }, [shirt.id, heroName, colourNames]);

  return (
    <section data-testid={`catalogue-dual-preview-${shirt.id}`}>
      <h2 className="mb-2 text-sm font-medium">{shirt.name}</h2>
      <div className="relative mx-auto h-[calc(100svh-22rem)] w-full overflow-hidden rounded-md bg-white">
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
      <p className="mt-2 text-xs text-muted-foreground">View</p>
      <div className="mt-1 flex flex-wrap gap-2" data-testid={`catalogue-preview-swatch-strip-${shirt.id}`}>
        {colours.map((row) => (
          <button
            key={row.name}
            type="button"
            aria-label={row.name}
            title={row.name}
            aria-pressed={row.name === active?.name}
            onClick={() => {
              viewPick.current = true;
              setColor(row.name);
            }}
            className="h-8 w-8 rounded-full border"
            style={{
              background: `#${row.hex.replace(/^#/, "")}`,
              outline: row.name === active?.name ? "2px solid currentColor" : undefined,
              outlineOffset: 2,
            }}
          />
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Publish</p>
      <div className="mt-1 flex flex-wrap gap-2" data-testid={`catalogue-publish-swatch-strip-${shirt.id}`}>
        {shirt.colors.map((row) => {
          const resolved = resolvePublishPanelId(panelId, shirt.panelRows || []);
          const scene = publishColourScene(panelId || resolved, resolved, row.photographs || []);
          const blocked = !scene;
          const on = !blocked && publishSelected.includes(row.name);
          const hero = on && row.name.toLowerCase() === heroName.toLowerCase();
          const slug = row.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
          const reason = blocked
            ? `${row.name}. No photograph uploaded. This colour cannot be published.`
            : `${row.name}${scene?.fallback ? ` — ${scene.label} (fallback)` : ""}`;
          return (
            <span key={row.name} className="relative inline-flex">
              <button
                type="button"
                aria-label={reason}
                title={reason}
                aria-pressed={on}
                disabled={blocked}
                data-testid={`catalogue-publish-swatch-${shirt.id}-${slug}`}
                onClick={() => onToggleColour(row.name)}
                className="h-8 w-8 rounded-full border disabled:cursor-not-allowed"
                style={{
                  background: row.hex ? `#${row.hex.replace(/^#/, "")}` : "transparent",
                  opacity: on ? 1 : 0.35,
                  outline: on ? "2px solid currentColor" : undefined,
                  outlineOffset: 2,
                }}
              />
              <button
                type="button"
                aria-label={`Hero ${row.name}`}
                title={hero ? `${row.name} is the hero` : `Set ${row.name} as the hero`}
                aria-pressed={hero}
                disabled={blocked}
                data-testid={`catalogue-hero-swatch-${shirt.id}-${slug}`}
                onClick={() => onSetHero(row.name)}
                className="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border bg-white disabled:cursor-not-allowed"
              >
                <Star className={`h-2.5 w-2.5 ${hero ? "fill-current" : ""}`} />
              </button>
            </span>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={printifyBusy || !panelId || !active}
          onClick={() => onPrintify({ productTypeId: shirt.id, panelId, color: active?.name || "" })}
        >
          {printifyBusy ? "Asking Printify" : "Preview on Printify"}
        </Button>
        {shirt.published ? (
          <Button type="button" size="sm" disabled>
            Already published
          </Button>
        ) : (
          <>
            <label className="flex items-center text-sm">
              <input type="checkbox" className="mr-2" checked={publishOn} onChange={onTogglePublish} />
              Publish to {shirt.name}
            </label>
            <Button
              type="button"
              size="sm"
              disabled={!listingReady || listingBusy}
              onClick={onCreateListing}
            >
              {listingLabel}
            </Button>
            {listingError ? <p className="w-full text-xs" data-testid={`catalogue-listing-error-${shirt.id}`}>{listingError}</p> : null}
          </>
        )}
        {shirt.published && featuredImageShop ? (
          <Button type="button" size="sm" variant="outline" disabled={featuredBusy || !heroName} onClick={onUpdateFeatured}>
            {featuredBusy ? "Updating featured image" : "Update featured image"}
          </Button>
        ) : null}
      </div>
      {shirt.published && shirt.productUrl ? (
        <p className="mt-2 text-xs">
          <a className="underline" href={shirt.productUrl} target="_blank" rel="noreferrer">Open listing</a>
        </p>
      ) : null}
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
  publishColours,
  publishHeroes,
  publishTicks,
  listingBusyIds,
  listingLabels,
  listingErrors,
  listingReady,
  featuredImageShop,
  featuredBusyId,
  onPrintify,
  onTogglePublish,
  onToggleColour,
  onSetHero,
  onCreateListing,
  onUpdateFeatured,
}: {
  types: StudioPublishType[];
  scenePanelId: string;
  activeTypeId: number;
  candidateId: string;
  drawId: string;
  petArtwork: string;
  nonce: number;
  printifyBusy: boolean;
  publishColours: Record<number, string[]>;
  publishHeroes: Record<number, string>;
  publishTicks: Record<number, boolean>;
  listingBusyIds: Record<number, boolean>;
  listingLabels: Record<number, string>;
  listingErrors: Record<number, string>;
  listingReady: boolean;
  featuredImageShop: boolean;
  featuredBusyId: number | null;
  onPrintify: (args: { productTypeId: number; panelId: string; color: string }) => void;
  onTogglePublish: (productTypeId: number) => void;
  onToggleColour: (productTypeId: number, name: string) => void;
  onSetHero: (productTypeId: number, name: string) => void;
  onCreateListing: (productTypeId: number) => void;
  onUpdateFeatured: (productTypeId: number) => void;
}) {
  const shirts = studioPreviewShirts(types);
  if (!shirts.length) {
    return <p className="text-sm text-muted-foreground">No Softstyle or Comfort Colors product is on this shop.</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2" data-testid="catalogue-dual-preview">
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
          publishSelected={publishColours[shirt.id] || []}
          heroName={publishHeroes[shirt.id] || ""}
          publishOn={publishTicks[shirt.id] === true}
          listingBusy={Boolean(listingBusyIds[shirt.id])}
          listingReady={listingReady}
          listingLabel={listingLabels[shirt.id] || "Create listing"}
          listingError={listingErrors[shirt.id] || ""}
          featuredImageShop={featuredImageShop}
          featuredBusy={featuredBusyId === shirt.id}
          onPrintify={onPrintify}
          onTogglePublish={() => onTogglePublish(shirt.id)}
          onToggleColour={(name) => onToggleColour(shirt.id, name)}
          onSetHero={(name) => onSetHero(shirt.id, name)}
          onCreateListing={() => onCreateListing(shirt.id)}
          onUpdateFeatured={() => onUpdateFeatured(shirt.id)}
        />
      ))}
    </div>
  );
}
