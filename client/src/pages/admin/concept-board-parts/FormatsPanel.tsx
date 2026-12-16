/**
 * Formats panel — the joke-format taxonomy with its hit rate by format.
 *
 * Niche share (from approved research), own designs, the blend weight the
 * board is currently giving its own data, and — kept separate on purpose —
 * your approval rate, which is taste, not sales.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, parseApiErrorMessage } from "@/lib/queryClient";
import { HIT_RATE_K } from "@shared/conceptBoard";
import { STATE_KEY, pct, readJson, type Format } from "./types";

export function FormatsPanel(props: { formats: Format[]; onNotice: (text: string) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string; description: string } | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: STATE_KEY });
  const fail = (err: unknown) => props.onNotice(parseApiErrorMessage(err));

  const add = useMutation({
    mutationFn: async () => readJson(await apiFetch("/api/platform/concept-board/formats", { method: "POST", body: JSON.stringify({ name }) })),
    onSuccess: () => { setName(""); void refresh(); },
    onError: fail,
  });
  const act = useMutation({
    mutationFn: async (args: { id: string; action: "approve" | "rename" | "merge"; name?: string; description?: string; into?: string }) =>
      readJson(await apiFetch(`/api/platform/concept-board/formats/${args.id}`, { method: "POST", body: JSON.stringify(args) })),
    onSuccess: () => { setRenaming(null); void refresh(); },
    onError: fail,
  });

  const live = props.formats.filter((row) => row.status !== "merged").sort((a, b) => b.points - a.points);
  const active = live.filter((row) => row.status === "active");
  const observed = live[0]?.hitRate.nicheObserved ?? 0;

  return (
    <div className="rounded-md border bg-muted/40 p-2 space-y-2 text-xs" data-testid="concept-board-formats">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Formats</span>
        <span className="text-muted-foreground">
          Hit rate starts from the niche ({observed} best-sellers observed) and blends in your own sent designs as they accumulate: weight = own ÷ (own + {HIT_RATE_K}). Approval rate is your taste, shown separately — it never feeds the score.
        </span>
        <form className="ml-auto flex items-center gap-1" onSubmit={(event) => { event.preventDefault(); if (name.trim()) add.mutate(); }}>
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="New format name" className="w-48 text-xs" maxLength={60} />
          <Button type="submit" size="sm" variant="outline" disabled={!name.trim() || add.isPending}>Add</Button>
        </form>
      </div>
      <table className="w-full">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="p-1">Format</th>
            <th className="p-1" title="Share of observed niche best-sellers in this format (smoothed)">Niche</th>
            <th className="p-1" title="Your sent designs in this format that have sold / sent">Own</th>
            <th className="p-1" title="How much the blend trusts your own data right now">Weight</th>
            <th className="p-1" title="Blended hit rate used for the score">Blended</th>
            <th className="p-1" title="Points out of 30 in the sales score">Pts</th>
            <th className="p-1" title="Approved+sent over approved+sent+dud — your taste, not sales">Your approval</th>
            <th className="p-1" />
          </tr>
        </thead>
        <tbody>
          {live.map((row) => (
            <tr key={row.id} className={`border-t ${row.status === "proposed" ? "italic" : ""}`} data-testid={`concept-board-format-${row.slug}`}>
              <td className="p-1">
                {renaming?.id === row.id ? (
                  <form className="flex gap-1" onSubmit={(event) => { event.preventDefault(); act.mutate({ id: row.id, action: "rename", name: renaming.name, description: renaming.description }); }}>
                    <Input value={renaming.name} onChange={(event) => setRenaming({ ...renaming, name: event.target.value })} className="h-6 w-40 text-xs" maxLength={60} />
                    <Input value={renaming.description} onChange={(event) => setRenaming({ ...renaming, description: event.target.value })} className="h-6 w-64 text-xs" maxLength={240} placeholder="one-line description" />
                    <Button type="submit" size="sm" variant="outline" className="h-6">Save</Button>
                    <button type="button" className="underline" onClick={() => setRenaming(null)}>cancel</button>
                  </form>
                ) : (
                  <>
                    <span className="font-medium">{row.name}</span>
                    {row.status === "proposed" ? <span className="ml-1 rounded bg-amber-200 px-1 not-italic text-black">proposed by {row.origin === "board" ? "the board" : "research"}</span> : null}
                    {row.description ? <span className="block text-muted-foreground">{row.description}</span> : null}
                  </>
                )}
              </td>
              <td className="p-1">{pct(row.hitRate.nicheRate)}{row.hitRate.nicheHits ? <span className="text-muted-foreground"> ({row.hitRate.nicheHits})</span> : null}</td>
              <td className="p-1">{row.hitRate.ownMade ? `${row.hitRate.ownHits}/${row.hitRate.ownMade}` : "—"}</td>
              <td className="p-1">{pct(row.hitRate.blendWeight)}</td>
              <td className="p-1">{pct(row.hitRate.blendedRate)}</td>
              <td className="p-1 font-mono">{row.points}</td>
              <td className="p-1">{row.hitRate.approvalCount ? `${pct(row.hitRate.approvalRate)} of ${row.hitRate.approvalCount}` : "—"}</td>
              <td className="p-1 whitespace-nowrap">
                {row.status === "proposed" ? <button type="button" className="underline mr-2" onClick={() => act.mutate({ id: row.id, action: "approve" })}>approve</button> : null}
                <button type="button" className="underline mr-2" onClick={() => setRenaming({ id: row.id, name: row.name, description: row.description })}>rename</button>
                {active.length > 1 ? (
                  <select
                    className="rounded border bg-background px-1"
                    value=""
                    onChange={(event) => { if (event.target.value && window.confirm(`Merge "${row.name}" into the chosen format? Its concepts and research move across.`)) act.mutate({ id: row.id, action: "merge", into: event.target.value }); }}
                    aria-label={`Merge ${row.name} into`}
                  >
                    <option value="">merge into…</option>
                    {active.filter((other) => other.id !== row.id).map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}
                  </select>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
