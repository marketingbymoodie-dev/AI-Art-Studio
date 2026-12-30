import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import AdminLayout from "@/components/admin-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Copy, Loader2 } from "lucide-react";
import type { MyPetPromptPart } from "@shared/myPetSettings";

type RunRow = {
  id: string;
  createdAt: string;
  finishedAt: string | null;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  shopifyProductId: string;
  sourceDesignHandle: string | null;
  sourceDesignProductId: string | null;
  sourceDesignTitle: string | null;
  renderModel: string | null;
  renderQuality: string | null;
  hasPrompt: boolean;
  purchased: boolean;
};

type RunDetail = RunRow & {
  finalPrompt: string | null;
  promptUnavailableReason: string | null;
  promptBreakdown: MyPetPromptPart[] | null;
  promptExact: boolean;
};

function PromptPanel({ runId }: { runId: string }) {
  const { toast } = useToast();
  const detail = useQuery<{ run: RunDetail }>({
    queryKey: ["/api/admin/my-pet-runs", runId],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/admin/my-pet-runs/${runId}`);
      return res.json();
    },
  });
  const run = detail.data?.run;
  if (detail.isLoading) {
    return <Skeleton className="h-32 w-full" />;
  }
  if (detail.isError || !run) {
    return <p className="text-sm text-muted-foreground">Could not load this run's prompt.</p>;
  }
  if (!run.finalPrompt) {
    return (
      <p className="text-sm text-muted-foreground">
        {run.promptUnavailableReason || "Not available — this run predates prompt logging"}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>
          Model: <code>{run.renderModel || "—"}</code>
        </span>
        <span>
          Quality: <code>{run.renderQuality || "—"}</code>
        </span>
        <span className="text-muted-foreground">
          {run.promptExact ? "Exact prompt sent to the model" : "Prompt that would have been sent"}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={async () => {
            await navigator.clipboard.writeText(run.finalPrompt || "");
            toast({ title: "Copied final prompt" });
          }}
        >
          <Copy className="h-3 w-3 mr-1" />
          Copy
        </Button>
      </div>
      <pre className="whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-xs">
        {run.finalPrompt}
      </pre>
      {run.promptBreakdown?.length ? (
        <ol className="space-y-2">
          {run.promptBreakdown.map((part) => (
            <li key={`${part.order}-${part.key}`} className="rounded-md border p-3 text-sm">
              <div className="font-medium">
                {part.order}. {part.label}
              </div>
              <div className="text-xs text-muted-foreground">{part.source}</div>
              <p className="mt-1 whitespace-pre-wrap">{part.text}</p>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export default function MyPetRunsPage() {
  const [openId, setOpenId] = useState<string | null>(null);
  const runs = useQuery<{ runs: RunRow[] }>({
    queryKey: ["/api/admin/my-pet-runs"],
  });

  if (runs.isError) {
    return (
      <AdminLayout>
        <div className="p-6">
          <p className="text-muted-foreground">My Pet runs are not available for this store.</p>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="max-w-6xl mx-auto p-6 space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">My Pet Runs</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Generation log for this store. Show final prompt is admin-only and does not change what the model receives.
          </p>
          <p className="text-sm mt-2">
            <Link href="/admin/my-pet-settings" className="text-primary hover:underline">My Pet Settings</Link>
            {" · "}
            <Link href="/admin/my-pet-source-designs" className="text-primary hover:underline">My Pet tries per source design</Link>
          </p>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Generation log</CardTitle>
            <CardDescription>Newest runs first. Historical runs from before prompt logging show as unavailable.</CardDescription>
          </CardHeader>
          <CardContent>
            {runs.isLoading ? (
              <Skeleton className="h-40 w-full" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="py-2 pr-3">When</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Source design</th>
                      <th className="py-2 pr-3">Model</th>
                      <th className="py-2 pr-3">Prompt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(runs.data?.runs || []).map((run) => (
                      <tr key={run.id} className="border-b align-top">
                        <td className="py-2 pr-3 whitespace-nowrap">{new Date(run.createdAt).toLocaleString()}</td>
                        <td className="py-2 pr-3">
                          {run.status}
                          {run.purchased ? " · purchased" : ""}
                          {run.errorMessage ? <div className="text-xs text-muted-foreground">{run.errorMessage}</div> : null}
                        </td>
                        <td className="py-2 pr-3">
                          {run.sourceDesignHandle ? (
                            <>
                              <div>{run.sourceDesignHandle}</div>
                              <div className="text-xs text-muted-foreground">{run.sourceDesignTitle || run.sourceDesignProductId}</div>
                            </>
                          ) : (
                            run.sourceDesignProductId || run.shopifyProductId
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <div>{run.renderModel || "—"}</div>
                          <div className="text-xs text-muted-foreground">{run.renderQuality || ""}</div>
                        </td>
                        <td className="py-2 pr-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setOpenId(openId === run.id ? null : run.id)}
                          >
                            {openId === run.id ? "Hide final prompt" : "Show final prompt"}
                          </Button>
                          {openId === run.id ? (
                            <div className="mt-3 max-w-3xl">
                              <PromptPanel runId={run.id} />
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!runs.data?.runs?.length ? (
                  <p className="text-sm text-muted-foreground py-4">No My Pet runs recorded for this store yet.</p>
                ) : null}
              </div>
            )}
            {runs.isFetching && !runs.isLoading ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground mt-3">
                <Loader2 className="h-3 w-3 animate-spin" />
                Refreshing
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
