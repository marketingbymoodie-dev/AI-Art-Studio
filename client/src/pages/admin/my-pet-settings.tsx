import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { apiRequest, parseApiErrorMessage, queryClient } from "@/lib/queryClient";
import {
  ADMIN_PRODUCTS_PAGE_SIZES,
  filterAdminProductListings,
  paginateAdminProductListings,
  parseAdminProductsQuery,
  searchAdminProductListings,
  type AdminProductsMyPetFilter,
  type AdminProductsPageSize,
} from "@shared/adminProductsList";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Save, Loader2, Search, ExternalLink, X } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import AdminLayout from "@/components/admin-layout";
import {
  MY_PET_ART_STYLES,
  MY_PET_DEFAULT_RENDER_PARAMS,
  MY_PET_LOCKED_EXPRESSION_RULE,
  MY_PET_LOCKED_IDENTITY_RULE,
  MY_PET_LOCKED_PRINT_RULES,
  type MyPetArtStyle,
  type MyPetRenderParams,
  type MyPetSettings,
} from "@shared/myPetSettings";
import {
  MY_PET_NB2_APPAREL_REASON,
  MY_PET_PLATFORM_RENDER_ROUTE,
  isMyPetApparelFamily,
  modelsForMyPetProvider,
  type MyPetRenderModel,
  type MyPetRenderProvider,
  type MyPetRenderRoute,
  type MyPetStyleRenderRoutes,
} from "@shared/myPetRenderRoute";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type MyPetProductRow = {
  id: string;
  title: string;
  handle?: string | null;
  shopifyProductId: string | null;
  myPetEnabled: boolean;
  status: string;
  myPetDesignNotes?: string;
  inkOnly?: boolean;
  jobId?: string;
  artStyle?: string;
  productFamily?: string;
  myPetRenderProvider?: string | null;
  myPetRenderModel?: string | null;
};

const PROVIDER_LABELS: Record<MyPetRenderProvider, string> = {
  openai: "OpenAI (direct)",
  replicate: "Replicate",
};

const MODEL_LABELS: Record<MyPetRenderModel, string> = {
  sunburst: "Sunburst",
  "nano-banana-2": "Nano Banana 2",
  ideogram: "Ideogram",
};

function RenderRouteFields(props: {
  provider: string;
  model: string;
  allowDefault?: boolean;
  apparel?: boolean;
  disabled?: boolean;
  testIdPrefix: string;
  onChange: (next: { provider: string; model: string }) => void;
}) {
  const providerValue = props.provider || (props.allowDefault ? "default" : "replicate");
  const models = providerValue === "openai" || providerValue === "replicate"
    ? modelsForMyPetProvider(providerValue)
    : [];
  const nb2Blocked = props.apparel === true;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label>Provider</Label>
        <Select
          value={providerValue}
          disabled={props.disabled}
          onValueChange={(provider) => {
            if (provider === "default") {
              props.onChange({ provider: "default", model: "default" });
              return;
            }
            const nextModels = modelsForMyPetProvider(provider as MyPetRenderProvider);
            const model = nextModels.includes(props.model as MyPetRenderModel) ? props.model : nextModels[0];
            props.onChange({ provider, model });
          }}
        >
          <SelectTrigger data-testid={`${props.testIdPrefix}-provider`}><SelectValue /></SelectTrigger>
          <SelectContent>
            {props.allowDefault ? <SelectItem value="default">Use default</SelectItem> : null}
            <SelectItem value="openai">{PROVIDER_LABELS.openai}</SelectItem>
            <SelectItem value="replicate">{PROVIDER_LABELS.replicate}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label>Model</Label>
        <Select
          value={providerValue === "default" ? "default" : (props.model || models[0] || "sunburst")}
          disabled={props.disabled || providerValue === "default"}
          onValueChange={(model) => props.onChange({ provider: providerValue, model })}
        >
          <SelectTrigger data-testid={`${props.testIdPrefix}-model`}><SelectValue /></SelectTrigger>
          <SelectContent>
            {providerValue === "default" ? <SelectItem value="default">Use default</SelectItem> : null}
            {models.map((model) => {
              const blocked = nb2Blocked && model === "nano-banana-2";
              return (
                <SelectItem key={model} value={model} disabled={blocked}>
                  {MODEL_LABELS[model]}{blocked ? " — no transparent background" : ""}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
        {nb2Blocked ? (
          <p className="text-xs text-muted-foreground">{MY_PET_NB2_APPAREL_REASON}</p>
        ) : null}
      </div>
    </div>
  );
}

type PressRedemptionRow = {
  email: string;
  granted: number;
  spent: number;
  createdAt: string;
  klaviyoStatus: string;
  deviceKeyShort: string;
  contextProductId: string | null;
};

function MyPetPerProduct({ canSelectRenderRoute }: { canSelectRenderRoute: boolean }) {
  const { toast } = useToast();
  const search = useSearch();
  const [, setLocation] = useLocation();
  const query = parseAdminProductsQuery(search);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const products = useQuery<{ products: MyPetProductRow[] }>({
    queryKey: ["/api/admin/my-pet-settings/products"],
  });
  const rows = products.data?.products || [];
  const key = ["/api/admin/my-pet-settings/products"];
  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(searchInput), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);
  const filtered = useMemo(
    () => searchAdminProductListings(filterAdminProductListings(rows, query.myPet), searchQuery),
    [rows, query.myPet, searchQuery],
  );
  const page = paginateAdminProductListings(filtered, query.page, query.size);

  function writeQuery(next: { page?: number; size?: AdminProductsPageSize; myPet?: AdminProductsMyPetFilter }) {
    const merged = {
      page: next.page ?? query.page,
      size: next.size ?? query.size,
      myPet: next.myPet ?? query.myPet,
    };
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    params.set("page", String(merged.page));
    params.set("size", String(merged.size));
    if (merged.myPet === "all") params.delete("myPet");
    else params.set("myPet", merged.myPet);
    setLocation(`/admin/my-pet-settings?${params.toString()}`);
  }

  async function setEnabled(row: MyPetProductRow, enabled: boolean) {
    const previous = queryClient.getQueryData<{ products: MyPetProductRow[] }>(key);
    queryClient.setQueryData(key, {
      products: (previous?.products || rows).map((item) => item.id === row.id ? { ...item, myPetEnabled: enabled } : item),
    });
    setBusyId(row.id);
    try {
      const res = await apiRequest("PATCH", `/api/admin/my-pet-settings/products/${row.id}`, { enabled });
      await res.json();
    } catch (err) {
      if (previous) queryClient.setQueryData(key, previous);
      toast({
        title: "Could not update My Pet",
        description: parseApiErrorMessage(err),
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function setInkOnly(row: MyPetProductRow, inkOnly: boolean) {
    const previous = queryClient.getQueryData<{ products: MyPetProductRow[] }>(key);
    queryClient.setQueryData(key, {
      products: (previous?.products || rows).map((item) =>
        item.id === row.id || (row.jobId && item.jobId === row.jobId)
          ? { ...item, inkOnly }
          : item,
      ),
    });
    setBusyId(row.id);
    try {
      const res = await apiRequest("PATCH", `/api/admin/my-pet-settings/products/${row.id}`, { inkOnly });
      const body = await res.json();
      const saved = body?.product?.inkOnly === true;
      queryClient.setQueryData(key, {
        products: ((queryClient.getQueryData<{ products: MyPetProductRow[] }>(key)?.products) || rows).map((item) =>
          item.id === row.id || (row.jobId && item.jobId === row.jobId)
            ? { ...item, inkOnly: saved }
            : item,
        ),
      });
    } catch (err) {
      if (previous) queryClient.setQueryData(key, previous);
      toast({
        title: "Could not update Ink only",
        description: parseApiErrorMessage(err),
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function setRenderRoute(row: MyPetProductRow, provider: string, model: string) {
    setBusyId(row.id);
    try {
      const renderRoute = provider === "default" ? null : { provider, model };
      const res = await apiRequest("PATCH", `/api/admin/my-pet-settings/products/${row.id}`, { renderRoute });
      const body = await res.json();
      const previous = queryClient.getQueryData<{ products: MyPetProductRow[] }>(key);
      queryClient.setQueryData(key, {
        products: (previous?.products || rows).map((item) =>
          item.id === row.id || (row.jobId && item.jobId === row.jobId)
            ? {
                ...item,
                myPetRenderProvider: body?.product?.myPetRenderProvider ?? null,
                myPetRenderModel: body?.product?.myPetRenderModel ?? null,
              }
            : item,
        ),
      });
    } catch (err) {
      toast({
        title: "Could not update render route",
        description: parseApiErrorMessage(err),
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function saveNotes(row: MyPetProductRow) {
    const next = (noteDrafts[row.id] ?? row.myPetDesignNotes ?? "").slice(0, 500);
    if (next === (row.myPetDesignNotes || "")) return;
    setBusyId(row.id);
    try {
      const res = await apiRequest("PATCH", `/api/admin/my-pet-settings/products/${row.id}`, { myPetDesignNotes: next });
      const body = await res.json();
      const saved = String(body?.product?.myPetDesignNotes || "");
      const previous = queryClient.getQueryData<{ products: MyPetProductRow[] }>(key);
      queryClient.setQueryData(key, {
        products: (previous?.products || rows).map((item) =>
          item.id === row.id || (row.jobId && item.jobId === row.jobId)
            ? { ...item, myPetDesignNotes: saved }
            : item,
        ),
      });
      setNoteDrafts((current) => {
        const copy = { ...current };
        delete copy[row.id];
        return copy;
      });
    } catch (err) {
      toast({
        title: "Could not save extra instructions",
        description: parseApiErrorMessage(err),
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card data-testid="my-pet-per-product">
      <CardHeader>
        <CardTitle>My Pet per product</CardTitle>
        <CardDescription>
          On or off for each design on this store. The switch writes the product record and the Shopify metafield.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(event) => {
              setSearchInput(event.target.value);
              if (query.page !== 1) writeQuery({ page: 1 });
            }}
            placeholder="Search designs by name…"
            className="pl-8 pr-8"
            data-testid="my-pet-product-search"
            aria-label="Search designs by name"
          />
          {searchInput ? (
            <button
              type="button"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
              data-testid="my-pet-product-search-clear"
              onClick={() => {
                setSearchInput("");
                setSearchQuery("");
                if (query.page !== 1) writeQuery({ page: 1 });
              }}
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            My Pet
            <Select
              value={query.myPet}
              onValueChange={(value) => writeQuery({ myPet: value as AdminProductsMyPetFilter, page: 1 })}
            >
              <SelectTrigger className="mt-1 w-44" data-testid="my-pet-product-filter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="enabled">My Pet enabled</SelectItem>
                <SelectItem value="disabled">My Pet disabled</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="text-sm">
            Show
            <Select
              value={String(query.size)}
              onValueChange={(value) => writeQuery({ size: Number(value) as AdminProductsPageSize, page: 1 })}
            >
              <SelectTrigger className="mt-1 w-28" data-testid="my-pet-product-page-size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ADMIN_PRODUCTS_PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>{size}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        </div>
        {products.isLoading ? <p className="text-sm text-muted-foreground">Loading products…</p> : null}
        {products.isError ? <p className="text-sm">Could not load design products.</p> : null}
        {!products.isLoading && !products.isError && rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No design products on this store.</p>
        ) : null}
        {!products.isLoading && !products.isError && rows.length > 0 ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground" data-testid="my-pet-product-page-indicator">
                Page {page.page} of {page.pages} • {page.total} total products
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page.page <= 1}
                  onClick={() => writeQuery({ page: page.page - 1 })}
                  data-testid="my-pet-product-page-prev"
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page.page >= page.pages}
                  onClick={() => writeQuery({ page: page.page + 1 })}
                  data-testid="my-pet-product-page-next"
                >
                  Next
                </Button>
              </div>
            </div>
            {page.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No products match this filter.</p>
            ) : (
              <ul className="divide-y">
                {page.rows.map((row) => (
                  <li key={row.id} className="space-y-2 py-3">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{row.title}</p>
                        {!row.shopifyProductId ? (
                          <p className="text-xs text-muted-foreground">Not on Shopify yet</p>
                        ) : null}
                      </div>
                      <Switch
                        checked={row.myPetEnabled !== false}
                        disabled={busyId === row.id || !row.shopifyProductId}
                        aria-label={`My Pet for ${row.title}`}
                        data-testid={`my-pet-product-${row.id}`}
                        onCheckedChange={(enabled) => { void setEnabled(row, enabled); }}
                      />
                    </div>
                    <label className="flex items-start gap-2 text-sm">
                      <Checkbox
                        checked={row.inkOnly === true}
                        disabled={busyId === row.id}
                        data-testid={`my-pet-ink-only-${row.id}`}
                        aria-label={`Ink only for ${row.title}`}
                        onCheckedChange={(checked) => { void setInkOnly(row, checked === true); }}
                        className="mt-0.5"
                      />
                      <span>
                        <span className="font-medium">Ink only — use the design's ink colour(s) instead of the pet's real coat colours</span>
                        <span className="mt-1 block text-xs text-muted-foreground">
                          For single-ink, lithograph, engraved, or limited-palette designs where the pet should render in the design's own colour palette rather than its real fur colour.
                        </span>
                      </span>
                    </label>
                    <label className="block space-y-1 text-sm">
                      <span>My Pet extra instructions (optional)</span>
                      <Textarea
                        value={noteDrafts[row.id] ?? row.myPetDesignNotes ?? ""}
                        maxLength={500}
                        disabled={busyId === row.id}
                        data-testid={`my-pet-design-notes-${row.id}`}
                        placeholder="Leave blank to use the base prompt"
                        onChange={(event) => setNoteDrafts((current) => ({ ...current, [row.id]: event.target.value }))}
                        onBlur={() => { void saveNotes(row); }}
                      />
                      <span className="block text-xs text-muted-foreground">
                        Added to the My Pet prompt for this design only. Leave blank to use the base prompt.
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        If this design needs the pet rendered in the design's own ink colour(s), tick 'Ink only' above instead of writing it as an extra instruction — the extra instructions can't override the base colour rules.
                      </span>
                    </label>
                    {canSelectRenderRoute ? (
                      <div className="space-y-1">
                        <p className="text-sm font-medium">Render route</p>
                        <RenderRouteFields
                          provider={row.myPetRenderProvider || "default"}
                          model={row.myPetRenderModel || "default"}
                          allowDefault
                          apparel={isMyPetApparelFamily(row.productFamily)}
                          disabled={busyId === row.id}
                          testIdPrefix={`my-pet-listing-route-${row.id}`}
                          onChange={({ provider, model }) => { void setRenderRoute(row, provider, model); }}
                        />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

const STYLE_LABELS: Record<MyPetArtStyle, string> = {
  woodcut: "Woodcut",
  "folk-graphic": "Folk Graphic",
  "bold-type": "Bold Type",
  "pen-ink": "Pen & Ink",
  "vintage-engraving": "Vintage Engraving",
  "retro-character": "Retro Character",
};

export default function MyPetSettingsPage() {
  const { toast } = useToast();
  const { data, isLoading, isError } = useQuery<{
    settings: MyPetSettings;
    pressCode?: string;
    artStyles?: string[];
    canSelectRenderRoute?: boolean;
  }>({
    queryKey: ["/api/admin/my-pet-settings"],
  });
  const { data: pressRedemptions } = useQuery<{ redemptions: PressRedemptionRow[] }>({
    queryKey: ["/api/admin/my-pet-settings/press-redemptions"],
  });

  const [basePrompt, setBasePrompt] = useState("");
  const [styleTweaks, setStyleTweaks] = useState<Record<string, string>>({});
  const [capPerListing, setCapPerListing] = useState("2");
  const [capPerDay, setCapPerDay] = useState("20");
  const [capEmailBonus, setCapEmailBonus] = useState("2");
  const [pressCode, setPressCode] = useState("");
  const [surcharge, setSurcharge] = useState("0.00");
  const [emailFromName, setEmailFromName] = useState("");
  const [emailFromAddress, setEmailFromAddress] = useState("");
  const [emailReplyTo, setEmailReplyTo] = useState("");
  const [renderParams, setRenderParams] = useState<MyPetRenderParams>({ ...MY_PET_DEFAULT_RENDER_PARAMS });
  const [renderRoute, setRenderRoute] = useState<MyPetRenderRoute>({ ...MY_PET_PLATFORM_RENDER_ROUTE });
  const [styleRenderRoutes, setStyleRenderRoutes] = useState<MyPetStyleRenderRoutes>({});

  useEffect(() => {
    if (!data?.settings) return;
    setBasePrompt(data.settings.basePrompt);
    setStyleTweaks(data.settings.styleTweaks || {});
    setCapPerListing(String(data.settings.caps.perListing));
    setCapPerDay(String(data.settings.caps.perDay));
    setCapEmailBonus(String(data.settings.caps.emailBonus));
    setPressCode(data.pressCode || "");
    setSurcharge(((data.settings.surchargeCents || 0) / 100).toFixed(2));
    setEmailFromName(data.settings.emailFromName || "");
    setEmailFromAddress(data.settings.emailFromAddress || "");
    setEmailReplyTo(data.settings.emailReplyTo || "");
    if (data.settings.renderParams) setRenderParams({ ...data.settings.renderParams });
    if (data.settings.renderRoute) setRenderRoute({ ...data.settings.renderRoute });
    setStyleRenderRoutes({ ...(data.settings.styleRenderRoutes || {}) });
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", "/api/admin/my-pet-settings", {
        basePrompt,
        styleTweaks,
        caps: {
          perListing: Number(capPerListing) || 0,
          perDay: Number(capPerDay) || 0,
          emailBonus: Number(capEmailBonus) || 0,
        },
        pressCode,
        renderParams,
        renderRoute,
        styleRenderRoutes,
        surchargeCents: Math.round(Number(surcharge) * 100) || 0,
        emailFromName,
        emailFromAddress,
        emailReplyTo,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Saved", description: "My Pet settings updated — takes effect immediately, no redeploy." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/my-pet-settings"] });
    },
    onError: (err: Error) => {
      toast({ title: "Could not save", description: err.message, variant: "destructive" });
    },
  });

  if (isError) {
    return (
      <AdminLayout>
        <div className="p-6">
          <p className="text-muted-foreground">My Pet settings are not available for this store.</p>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="max-w-3xl mx-auto p-6 space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">My Pet Settings</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Operator-only. One base prompt for every design, plus optional per-style tweaks. Changes take effect
            immediately — no redeploy.
          </p>
          <p className="text-sm mt-2">
            <a href="/admin/my-pet-runs" className="text-primary hover:underline">My Pet Runs</a>
            {" · "}
            <a href="/admin/my-pet-source-designs" className="text-primary hover:underline">My Pet tries per source design</a>
            {" · "}
            <a href="/admin/meta-pixel" className="text-primary hover:underline">Meta Pixel</a>
          </p>
        </div>

        {isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle>Render settings</CardTitle>
                <CardDescription>
                  Default route is Replicate Sunburst. Listing overrides win over the style choice, then this shop default.
                  Size, quality, background, format, compression and moderation stay the existing render parameters.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {data?.canSelectRenderRoute !== false ? (
                  <>
                    <RenderRouteFields
                      provider={renderRoute.provider}
                      model={renderRoute.model}
                      testIdPrefix="select-my-pet-shop-route"
                      onChange={({ provider, model }) => setRenderRoute({
                        provider: provider as MyPetRenderProvider,
                        model: model as MyPetRenderModel,
                      })}
                    />
                    {renderRoute.model === "nano-banana-2" ? (
                      <p className="text-xs text-muted-foreground">{MY_PET_NB2_APPAREL_REASON} Apparel generations using this default will fail.</p>
                    ) : null}
                    <div className="space-y-3">
                      <p className="text-sm font-medium">Per-style render route</p>
                      {(data?.artStyles || MY_PET_ART_STYLES).map((style) => {
                        const current = styleRenderRoutes[style];
                        return (
                          <div key={style} className="space-y-1">
                            <Label>{STYLE_LABELS[style as MyPetArtStyle] || style}</Label>
                            <RenderRouteFields
                              provider={current?.provider || "default"}
                              model={current?.model || "default"}
                              allowDefault
                              testIdPrefix={`select-my-pet-style-route-${style}`}
                              onChange={({ provider, model }) => {
                                setStyleRenderRoutes((prev) => {
                                  const next = { ...prev };
                                  if (provider === "default") delete next[style];
                                  else next[style] = { provider: provider as MyPetRenderProvider, model: model as MyPetRenderModel };
                                  return next;
                                });
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : null}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>Quality</Label>
                    <Select
                      value={renderParams.quality}
                      onValueChange={(v) => setRenderParams((prev) => ({ ...prev, quality: v as MyPetRenderParams["quality"] }))}
                    >
                      <SelectTrigger data-testid="select-my-pet-render-quality"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="low">low</SelectItem>
                        <SelectItem value="medium">medium (default)</SelectItem>
                        <SelectItem value="high">high</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Background</Label>
                    <Select
                      value={renderParams.background}
                      onValueChange={(v) => setRenderParams((prev) => ({ ...prev, background: v as MyPetRenderParams["background"] }))}
                    >
                      <SelectTrigger data-testid="select-my-pet-render-background"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="transparent">transparent (default)</SelectItem>
                        <SelectItem value="opaque">opaque</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Size</Label>
                    <Select
                      value={renderParams.size}
                      onValueChange={(v) => setRenderParams((prev) => ({ ...prev, size: v }))}
                    >
                      <SelectTrigger data-testid="select-my-pet-render-size"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1024x1024">1024x1024 (square)</SelectItem>
                        <SelectItem value="1024x1536">1024x1536 (portrait, default)</SelectItem>
                        <SelectItem value="1536x1024">1536x1024 (landscape)</SelectItem>
                        <SelectItem value="auto">auto</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Output format</Label>
                    <Select
                      value={renderParams.outputFormat}
                      onValueChange={(v) => setRenderParams((prev) => ({ ...prev, outputFormat: v as MyPetRenderParams["outputFormat"] }))}
                    >
                      <SelectTrigger data-testid="select-my-pet-render-format"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="png">png (default — keeps alpha)</SelectItem>
                        <SelectItem value="webp">webp</SelectItem>
                        <SelectItem value="jpeg">jpeg (no alpha)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Output compression (0–100)</Label>
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={String(renderParams.outputCompression)}
                      onChange={(e) =>
                        setRenderParams((prev) => ({
                          ...prev,
                          outputCompression: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                        }))
                      }
                      data-testid="input-my-pet-render-compression"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Moderation</Label>
                    <Select
                      value={renderParams.moderation}
                      onValueChange={(v) => setRenderParams((prev) => ({ ...prev, moderation: v as MyPetRenderParams["moderation"] }))}
                    >
                      <SelectTrigger data-testid="select-my-pet-render-moderation"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="low">low (default)</SelectItem>
                        <SelectItem value="auto">auto</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending} data-testid="button-save-my-pet-settings">
              {saveMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
              Save
            </Button>

            <MyPetPerProduct canSelectRenderRoute={data?.canSelectRenderRoute !== false} />

            <Card>
              <CardHeader>
                <CardTitle>Base prompt</CardTitle>
                <CardDescription>
                  Sent with every My Pet image edit, along with that design's own species, style and wording.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Textarea
                  value={basePrompt}
                  onChange={(e) => setBasePrompt(e.target.value)}
                  rows={5}
                  data-testid="input-my-pet-base-prompt"
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Per-style tweaks</CardTitle>
                <CardDescription>Blank by default. Only appended for a design in that style.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {MY_PET_ART_STYLES.map((style) => (
                  <div key={style} className="space-y-1.5">
                    <Label>{STYLE_LABELS[style]}</Label>
                    <Textarea
                      value={styleTweaks[style] || ""}
                      onChange={(e) => setStyleTweaks((prev) => ({ ...prev, [style]: e.target.value }))}
                      rows={2}
                      placeholder="(none)"
                      data-testid={`input-my-pet-tweak-${style}`}
                    />
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Expression</CardTitle>
                <CardDescription>Always sent. Locked — not editable. The photo supplies identity only.</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground bg-muted rounded-md p-3">{MY_PET_LOCKED_EXPRESSION_RULE}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Identity and anatomy</CardTitle>
                <CardDescription>Always sent. Locked — a saved base prompt cannot remove it.</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground bg-muted rounded-md p-3">{MY_PET_LOCKED_IDENTITY_RULE}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Print rules</CardTitle>
                <CardDescription>Always appended last. Locked — not editable.</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground bg-muted rounded-md p-3">{MY_PET_LOCKED_PRINT_RULES}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Custom price</CardTitle>
                <CardDescription>
                  Added to the catalogue price in the store currency when a new My Pet shadow is minted. Existing shadows keep the price they were created with. 0 hides the storefront “+” label.
                </CardDescription>
              </CardHeader>
              <CardContent className="max-w-xs space-y-1.5">
                <Label>Surcharge</Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={surcharge}
                  onChange={(e) => setSurcharge(e.target.value)}
                  data-testid="input-my-pet-surcharge"
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Press email</CardTitle>
                <CardDescription>
                  The save-link and Press sign-up email for this shop. Leave the address blank to use this shop’s default, then RESEND_FROM. Another shop is never sent as Petposterous.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <Label>From name</Label>
                  <Input value={emailFromName} onChange={(e) => setEmailFromName(e.target.value)} data-testid="input-my-pet-email-from-name" />
                </div>
                <div className="space-y-1.5">
                  <Label>From address</Label>
                  <Input value={emailFromAddress} onChange={(e) => setEmailFromAddress(e.target.value)} data-testid="input-my-pet-email-from-address" />
                </div>
                <div className="space-y-1.5">
                  <Label>Reply-to</Label>
                  <Input value={emailReplyTo} onChange={(e) => setEmailReplyTo(e.target.value)} data-testid="input-my-pet-email-reply-to" />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Caps</CardTitle>
                <CardDescription>No login — enforced by cookie and IP together. Hitting a cap shows a friendly message, never an error.</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <Label>Per listing (first go + retries)</Label>
                  <Input
                    type="number"
                    min={0}
                    value={capPerListing}
                    onChange={(e) => setCapPerListing(e.target.value)}
                    data-testid="input-my-pet-cap-listing"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Per day, store-wide</Label>
                  <Input
                    type="number"
                    min={0}
                    value={capPerDay}
                    onChange={(e) => setCapPerDay(e.target.value)}
                    data-testid="input-my-pet-cap-day"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Email bonus</Label>
                  <Input
                    type="number"
                    min={0}
                    value={capEmailBonus}
                    onChange={(e) => setCapEmailBonus(e.target.value)}
                    data-testid="input-my-pet-cap-email-bonus"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Press code</CardTitle>
                <CardDescription>
                  Shown only on this page. Put the same code in the Klaviyo welcome email — it is never sent to the storefront.
                  A redemption grants the Email bonus number once per email, as a balance on that browser. Spending it on any product is not switched on yet, and ticking the Press box still adds the bonus per product until that switch.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="max-w-xs space-y-1.5">
                  <Label htmlFor="my-pet-press-code">Code</Label>
                  <Input
                    id="my-pet-press-code"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={pressCode}
                    onChange={(e) => setPressCode(e.target.value)}
                    data-testid="input-my-pet-press-code"
                  />
                </div>
                <div className="space-y-2">
                  <p className="text-sm font-medium">Recent redemptions</p>
                  {(pressRedemptions?.redemptions || []).length === 0 ? (
                    <p className="text-sm text-muted-foreground">No redemptions yet.</p>
                  ) : (
                    <ul className="text-sm space-y-1">
                      {(pressRedemptions?.redemptions || []).map((row) => (
                        <li key={`${row.email}-${row.createdAt}`}>
                          {row.email} — {row.spent} of {row.granted} used — {row.klaviyoStatus} — {new Date(row.createdAt).toLocaleString()}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </CardContent>
            </Card>

            <OrderLookupCard />
          </>
        )}
      </div>
    </AdminLayout>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Order lookup (Issue 11) — audit a customer's order end-to-end.
// Given an order name (#1234) or Shopify order id, lists every My Pet
// render on that order with the preview, Replicate prediction link, and
// candidate style. Pairs with the Shopify order metafield written by
// server/my-pet.ts's recordMyPetSaleForOrder on orders/paid.
// ─────────────────────────────────────────────────────────────────────────
type MyPetOrderRender = {
  renderId: string;
  createdAt: string;
  previewUrl: string | null;
  previewPath: string;
  candidateId: string;
  artStyle: string | null;
  species: string | null;
  colorName: string | null;
  sizeId: string | null;
  replicatePredictionId: string | null;
  replicatePredictionUrl: string | null;
  petPhotoId: string | null;
  jobId: string | null;
  durationMs: number | null;
  estimatedCostUsd: string | null;
};
type MyPetOrderLookup = {
  found: boolean;
  orderId: string | null;
  orderName: string | null;
  renders: MyPetOrderRender[];
  submission: {
    status: string;
    attempts: number;
    lastError: string | null;
    nextAttemptAt: string | null;
    printifyOrderId: string | null;
    canResubmit: boolean;
    files: Array<{ key: string; path: string; previewUrl: string | null }>;
  } | null;
};

function OrderLookupCard() {
  const { toast } = useToast();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<MyPetOrderLookup | null>(null);
  const [searching, setSearching] = useState(false);
  const [resubmitting, setResubmitting] = useState(false);

  async function runLookup() {
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setResult(null);
    try {
      // Numeric-only input → treat as Shopify internal order id; anything with
      // # or non-digits → treat as order name (backend adds the # if missing).
      const isNumericId = /^\d+$/.test(trimmed);
      const url = isNumericId
        ? `/api/admin/my-pet-orders?orderId=${encodeURIComponent(trimmed)}`
        : `/api/admin/my-pet-orders?orderName=${encodeURIComponent(trimmed)}`;
      const res = await apiRequest("GET", url);
      const json = (await res.json()) as MyPetOrderLookup;
      setResult(json);
      if (!json.found) toast({ title: "No My Pet renders found on that order" });
    } catch (err: any) {
      toast({ title: "Lookup failed", description: err?.message, variant: "destructive" });
    } finally {
      setSearching(false);
    }
  }

  async function resubmit() {
    if (!result?.orderId) return;
    setResubmitting(true);
    try {
      await apiRequest("POST", "/api/admin/my-pet-orders/resubmit", { orderId: result.orderId });
      toast({ title: "Resubmit started", description: "A fresh print-file URL is being sent to Printify." });
      await runLookup();
    } catch (err: any) {
      toast({ title: "Resubmit failed", description: parseApiErrorMessage(err), variant: "destructive" });
    } finally {
      setResubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Order lookup</CardTitle>
        <CardDescription>
          Audit a customer's order end-to-end. Enter the order name (e.g. <code>#1234</code>) or Shopify order id and
          see every My Pet render on it with the preview, candidate style, and the Replicate prediction link.
          The same summary is written to the Shopify order's <code>ai_art_studio.my_pet_render_id</code> metafield
          when the order is paid.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex gap-2">
          <Input
            placeholder="#1234 or Shopify order id"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") runLookup(); }}
            data-testid="input-my-pet-order-lookup"
          />
          <Button onClick={runLookup} disabled={searching || !query.trim()} data-testid="button-my-pet-order-lookup">
            {searching ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Search className="h-4 w-4 mr-2" />}
            Look up
          </Button>
        </div>

        {result?.found && (
          <div className="space-y-4">
            <div className="border rounded-md p-3 space-y-2 text-sm">
              <div className="font-medium">Printify submission</div>
              {!result.submission ? (
                <p className="text-muted-foreground">No Printify submission yet.</p>
              ) : (
                <>
                  <div className="text-muted-foreground text-xs space-y-1">
                    <div>status: <code>{result.submission.status}</code> · attempts: {result.submission.attempts}</div>
                    {result.submission.printifyOrderId && <div>Printify order: <code>{result.submission.printifyOrderId}</code></div>}
                    {result.submission.nextAttemptAt && <div>next attempt: {new Date(result.submission.nextAttemptAt).toLocaleString()}</div>}
                    {result.submission.lastError && <div className="text-destructive break-all">last error: {result.submission.lastError}</div>}
                  </div>
                  {result.submission.files.length > 0 && (
                    <div className="flex flex-wrap gap-3">
                      {result.submission.files.map((file) => (
                        <a key={file.key} href={file.previewUrl || undefined} target="_blank" rel="noreferrer" className="block">
                          {file.previewUrl ? (
                            <img src={file.previewUrl} alt={file.key} className="w-24 h-24 object-contain bg-muted rounded" />
                          ) : (
                            <div className="w-24 h-24 bg-muted rounded flex items-center justify-center text-xs text-muted-foreground">No preview</div>
                          )}
                          <div className="text-[10px] text-muted-foreground mt-1 break-all max-w-24">{file.path}</div>
                        </a>
                      ))}
                    </div>
                  )}
                  {result.submission.canResubmit && result.orderId && (
                    <Button
                      variant="outline"
                      onClick={resubmit}
                      disabled={resubmitting}
                      data-testid="button-my-pet-resubmit-printify"
                    >
                      {resubmitting ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
                      Resubmit to Printify
                    </Button>
                  )}
                </>
              )}
            </div>
            {result.renders.length > 0 && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {result.renders.length} My Pet render{result.renders.length === 1 ? "" : "s"} on order{" "}
              <strong>{result.orderName || result.orderId}</strong>
            </p>
            {result.renders.map((r) => (
              <div key={r.renderId} className="border rounded-md p-3 flex gap-3">
                {r.previewUrl ? (
                  <a href={r.previewUrl} target="_blank" rel="noreferrer" className="flex-shrink-0">
                    <img src={r.previewUrl} alt="Preview" className="w-24 h-24 object-cover rounded" />
                  </a>
                ) : (
                  <div className="w-24 h-24 bg-muted rounded flex items-center justify-center text-xs text-muted-foreground">
                    No preview
                  </div>
                )}
                <div className="flex-1 min-w-0 text-sm space-y-1">
                  <div className="font-medium">
                    {r.artStyle || "(unknown style)"} · {r.species || "?"}
                    {r.colorName ? ` · ${r.colorName}` : ""}
                    {r.sizeId ? ` · ${r.sizeId}` : ""}
                  </div>
                  <div className="text-muted-foreground text-xs break-all">
                    <div>render: <code>{r.renderId}</code></div>
                    {r.jobId && <div>job: <code>{r.jobId}</code></div>}
                    {r.petPhotoId && <div>pet photo: <code>{r.petPhotoId}</code></div>}
                    <div>storage: <code>{r.previewPath}</code></div>
                    <div>
                      cost: {r.estimatedCostUsd ? `$${r.estimatedCostUsd}` : "—"}
                      {typeof r.durationMs === "number" ? ` · ${(r.durationMs / 1000).toFixed(1)}s` : ""}
                      {" · "}
                      {new Date(r.createdAt).toLocaleString()}
                    </div>
                  </div>
                  {r.replicatePredictionUrl && (
                    <a
                      href={r.replicatePredictionUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                      data-testid="link-replicate-prediction"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Replicate prediction
                      {r.replicatePredictionId ? ` (${r.replicatePredictionId.slice(0, 8)}…)` : ""}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
            )}
          </div>
        )}
        {result && !result.found && (
          <p className="text-sm text-muted-foreground">
            No My Pet renders found on that order. If the customer complaint references a product customised via the
            standard studio flow (not My Pet), check that order's metafields directly in Shopify instead.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
