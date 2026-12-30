import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import AdminLayout from "@/components/admin-layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

type SourceDesignRow = {
  sourceDesignHandle: string;
  sourceDesignProductId: string;
  title: string | null;
  tries: number;
  purchased: number;
};

type SortKey = "sourceDesignHandle" | "tries" | "purchased";

type BackfillReport = {
  tagged: number;
  skipped: number;
  failed: number;
  skippedProducts: Array<{ shopifyProductId: string; designId: string; reason: string }>;
};

export default function MyPetSourceDesignsPage() {
  const { toast } = useToast();
  const [sortKey, setSortKey] = useState<SortKey>("tries");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [report, setReport] = useState<BackfillReport | null>(null);
  const designs = useQuery<{ designs: SourceDesignRow[] }>({
    queryKey: ["/api/admin/my-pet-source-designs"],
  });
  const backfill = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/my-pet-source-designs/backfill");
      return res.json() as Promise<BackfillReport>;
    },
    onSuccess: (data) => {
      setReport(data);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/my-pet-source-designs"] });
      toast({
        title: "Backfill finished",
        description: `${data.tagged} tagged, ${data.skipped} skipped, ${data.failed} failed.`,
      });
    },
    onError: (err: Error) => toast({ title: "Backfill failed", description: err.message, variant: "destructive" }),
  });

  const rows = useMemo(() => {
    const list = [...(designs.data?.designs || [])];
    list.sort((a, b) => {
      const left = a[sortKey];
      const right = b[sortKey];
      const cmp = typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return list;
  }, [designs.data?.designs, sortKey, sortDir]);

  function toggleSort(next: SortKey) {
    if (sortKey === next) setSortDir(sortDir === "asc" ? "desc" : "asc");
    else {
      setSortKey(next);
      setSortDir(next === "sourceDesignHandle" ? "asc" : "desc");
    }
  }

  if (designs.isError) {
    return (
      <AdminLayout>
        <div className="p-6">
          <p className="text-muted-foreground">My Pet source designs are not available for this store.</p>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="max-w-5xl mx-auto p-6 space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">My Pet tries per source design</h1>
          <p className="text-muted-foreground text-sm mt-1">
            How many My Pet generations each catalogue listing drove, and how many of those became purchases.
          </p>
          <p className="text-sm mt-2">
            <Link href="/admin/my-pet-settings" className="text-primary hover:underline">My Pet Settings</Link>
            {" · "}
            <Link href="/admin/my-pet-runs" className="text-primary hover:underline">My Pet Runs</Link>
          </p>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Source designs</CardTitle>
            <CardDescription>Click a column heading to sort. Tries count every generation run.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => backfill.mutate()}
              disabled={backfill.isPending}
            >
              {backfill.isPending ? "Backfilling…" : "Backfill source tags on existing Custom Design products"}
            </Button>
            {report ? (
              <div className="text-sm space-y-2">
                <p>
                  Tagged {report.tagged}. Skipped {report.skipped}. Failed {report.failed}.
                </p>
                {report.skippedProducts.length ? (
                  <ul className="list-disc pl-5 text-muted-foreground">
                    {report.skippedProducts.map((row) => (
                      <li key={`${row.shopifyProductId}-${row.designId}`}>
                        {row.shopifyProductId || "unknown"} — {row.reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {designs.isLoading ? (
              <Skeleton className="h-40 w-full" />
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="py-2 pr-3">
                      <button type="button" onClick={() => toggleSort("sourceDesignHandle")}>Source design</button>
                    </th>
                    <th className="py-2 pr-3">Title</th>
                    <th className="py-2 pr-3">
                      <button type="button" onClick={() => toggleSort("tries")}>Tries</button>
                    </th>
                    <th className="py-2 pr-3">
                      <button type="button" onClick={() => toggleSort("purchased")}>Purchased</button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={`${row.sourceDesignHandle}-${row.sourceDesignProductId}`} className="border-b">
                      <td className="py-2 pr-3">{row.sourceDesignHandle}</td>
                      <td className="py-2 pr-3">{row.title || row.sourceDesignProductId}</td>
                      <td className="py-2 pr-3">{row.tries}</td>
                      <td className="py-2 pr-3">{row.purchased}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!designs.isLoading && !rows.length ? (
              <p className="text-sm text-muted-foreground">No My Pet tries recorded for this store yet.</p>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
