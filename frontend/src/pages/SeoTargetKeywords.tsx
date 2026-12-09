import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useBrandAccess } from "@/hooks/useBrandAccess";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Keyword } from "@/lib/api";
import { useBrand } from "@/hooks/useBrand";
import { useEnqueue } from "@/hooks/useJobs";
import { Button } from "@/components/ui/button";
import { CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select, Textarea } from "@/components/ui/input";
import { useColumnFilters } from "@/components/ui/header-filter";
import { useNumericSort } from "@/components/ui/numeric-sort";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Pagination, usePaged } from "@/components/ui/pagination";
import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";
import { fmtInt, fmtNum } from "@/lib/utils";

interface KeywordMetrics {
  available: boolean; provider?: string; observed_on?: string; reason?: string; connected_provider?: string | null;
  totals?: { keywords: number; total_volume: number; avg_difficulty: number | null; unpriced: number };
  keywords?: { id: string; text: string; importance: number; search_volume: number | null; difficulty: number | null; cpc: number | null; intent: string | null; volume_change: number | null }[];
}

export function TargetKeywordsTab({ pid }: { pid: string }) {
  const { canEdit } = useBrandAccess();
  const qc = useQueryClient();
  const { data: brand } = useBrand();
  const { data: keywords } = useQuery({ queryKey: ["keywords", pid], queryFn: () => api.get<Keyword[]>(`/brands/${pid}/keywords`) });
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ text: "", importance: 3 });
  const add = useMutation({
    mutationFn: () => api.post(`/brands/${pid}/keywords`, form.text.split("\n").map((text) => text.trim()).filter(Boolean)
      .map((text) => ({ text, importance: form.importance, country: brand?.default_country, language: brand?.default_language }))),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["keywords", pid] }); setForm({ text: "", importance: 3 }); setAddOpen(false); },
  });
  const remove = useMutation({ mutationFn: (id: string) => api.delete(`/brands/${pid}/keywords/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ["keywords", pid] }) });
  const promote = useMutation({ mutationFn: (id: string) => api.patch(`/brands/${pid}/keywords/${id}`, { is_target: true, importance: 3 }), onSuccess: () => qc.invalidateQueries({ queryKey: ["keywords", pid] }) });
  const enqueue = useEnqueue();
  const suggest = () => enqueue.mutate({ task_type: "suggest_keywords", params: {} });
  const targets = (keywords ?? []).filter((keyword) => keyword.is_target);
  const candidates = (keywords ?? []).filter((keyword) => !keyword.is_target);
  return (
    <div className="grid items-stretch gap-6 lg:grid-cols-2">
      <section className="flex h-full min-w-0 flex-col">
        <div className="mb-3 flex items-center justify-between gap-3">
        <CardTitle info="Keywords you want to be found for. Volume, difficulty and CPC come from the connected keyword provider and are estimates, not measurements. Only target keywords are priced and rank-checked.">Target</CardTitle>
        {canEdit && <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={suggest} disabled={enqueue.isPending}
                  data-tooltip="Read this brand's website — Search Console demand, the page copy, then an AI reading of the site — and propose keywords. The first run fills this list; later runs only add inspiration.">Suggest from website</Button>
          <Button size="sm" onClick={() => setAddOpen(true)}>Add</Button>
        </div>}
        </div>
        <div className="flex flex-1 flex-col space-y-3">
        {!targets.length && (
          <p className="text-sm text-muted-foreground">
            No target keywords yet. “Suggest from website” derives them from your own site — the queries Search Console
            already shows, the phrases your pages use, and an AI reading of the site when those are empty — and you can
            add or remove any of them afterwards.
          </p>
        )}
        <KeywordTable pid={pid} keywords={targets} onDelete={remove.mutateAsync} />
        </div>
      </section>
      <section className="flex h-full min-w-0 flex-col">
        <div className="mb-3 flex items-center justify-between gap-3">
        <CardTitle info="Ideas found through keyword discovery. They are not tracked or priced until promoted.">Inspiration</CardTitle>
        {canEdit && <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={suggest} disabled={enqueue.isPending} data-tooltip="Propose keywords from your own website: Search Console demand, your page copy, then an AI reading of the site.">Suggest from website</Button>
          <Button size="sm" variant="outline" onClick={() => enqueue.mutate({ task_type: "discover_keywords", params: {} })} disabled={enqueue.isPending} data-tooltip="Expand your target keywords into ideas using Google autocomplete, People Also Ask and Trends.">Discover</Button>
        </div>}
        </div>
        <div className="flex-1">
        {candidates.length ? <CandidateTable keywords={candidates} onPromote={promote.mutateAsync} onDelete={remove.mutateAsync} busy={promote.isPending} /> : <p className="text-sm text-muted-foreground">No keyword inspiration yet.</p>}
        </div>
      </section>
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent title="Add target keywords" className="max-w-lg">
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); add.mutate(); }}>
            <Textarea rows={5} autoFocus aria-label="Keywords" placeholder="One keyword per line" value={form.text} onChange={(event) => setForm({ ...form, text: event.target.value })} />
            <div className="flex items-center justify-between gap-3">
              <Select className="w-40" value={form.importance} onChange={(event) => setForm({ ...form, importance: Number(event.target.value) })}>{[1, 2, 3, 4, 5].map((importance) => <option key={importance} value={importance}>Priority {importance}</option>)}</Select>
              <Button type="submit" disabled={add.isPending || !form.text.trim()}>Add</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Where a candidate came from, in words: "suggested:search_console" is provenance, not a label. */
function sourceLabel(source: string | null): string {
  const value = source ?? "";
  if (value.startsWith("suggested:")) {
    const origin = value.slice("suggested:".length);
    if (origin === "search_console") return "Search Console demand";
    if (origin === "site_copy") return "your page copy";
    if (origin.startsWith("ai:")) return `AI reading the site (${origin.slice(3)})`;
    return origin.replace(/_/g, " ");
  }
  return value.replace(/^serpapi:/, "").replace(/\+/g, " + ");
}

function CandidateTable({ keywords, onPromote, onDelete, busy }: { keywords: Keyword[]; onPromote: (id: string) => Promise<unknown>; onDelete: (id: string) => Promise<unknown>; busy: boolean }) {
  const { canEdit } = useBrandAccess();
  const filters = useColumnFilters<Keyword>();
  const rows = filters.apply(keywords, {
    keyword: row => row.text,
    source: row => [sourceLabel(row.source), row.source],
    seed: row => row.tags,
  });
  const paged = usePaged(rows, 25);
  const columns: CsvColumn<Keyword>[] = [
    { key: "keyword", label: "Keyword", value: (row) => row.text }, { key: "source", label: "Found via", value: (row) => row.source },
    { key: "tags", label: "Tags", value: (row) => (row.tags ?? []).join(", ") }, { key: "country", label: "Country", value: (row) => row.country },
    { key: "language", label: "Language", value: (row) => row.language },
  ];
  return <RowSelection rows={rows} rowKey={r => r.id}>
    <div className="mb-3 flex gap-2"><div className="ml-auto"><CsvExportButton filename="keyword-inspiration.csv" actions={canEdit ? [{ label: "Make target", run: row => onPromote(row.id) }, { label: "Discard", confirm: true, run: row => onDelete(row.id) }] : []} rows={rows} columns={columns} /></div></div>
    <Table><THead><TR>
      <TH className="w-10"><SelectAllRows /></TH>
      <TH>Keyword{filters.control("keyword", "Keyword")}</TH>
      <TH>Found via{filters.control("source", "Found via")}</TH>
      <TH>From seed{filters.control("seed", "From seed")}</TH>
      <TH />
    </TR></THead><TBody>{paged.items.map((keyword) => <TR key={keyword.id}><TD><SelectRow row={keyword} label={keyword.text} /></TD>
      <TD className="text-sm">{keyword.text}</TD><TD className="text-xs text-muted-foreground">{sourceLabel(keyword.source)}</TD>
      <TD className="text-xs text-muted-foreground">{(keyword.tags ?? []).find((tag) => tag.startsWith("seed:"))?.slice(5)
        ?? (keyword.tags ?? []).find((tag) => tag.startsWith("why:"))?.slice(4)
        ?? (keyword.tags ?? []).find((tag) => tag.startsWith("intent:"))?.slice(7) ?? "—"}</TD>
      <TD className="text-right whitespace-nowrap">{canEdit && <><Button size="sm" variant="outline" disabled={busy} onClick={() => { void onPromote(keyword.id).catch(() => {}); }}>Make target</Button><Button size="sm" variant="ghost" onClick={() => { void onDelete(keyword.id).catch(() => {}); }}>Discard</Button></>}</TD>
    </TR>)}</TBody></Table><Pagination state={paged} label="candidates" />
  </RowSelection>;
}

type TargetKeyword = Keyword & { m?: NonNullable<KeywordMetrics["keywords"]>[number] };

function KeywordTable({ pid, keywords, onDelete }: { pid: string; keywords: Keyword[]; onDelete: (id: string) => Promise<unknown> }) {
  const { canEdit } = useBrandAccess();
  const filters = useColumnFilters<TargetKeyword>();
  const sort = useNumericSort<TargetKeyword>({
    volume: row => row.m?.search_volume, difficulty: row => row.m?.difficulty,
    cpc: row => row.m?.cpc, priority: row => row.importance,
  });
  const { data } = useQuery({ queryKey: ["keyword-metrics", pid], queryFn: () => api.get<KeywordMetrics>(`/brands/${pid}/seo/keyword-metrics`), enabled: !!pid });
  const priced = new Map((data?.keywords ?? []).map((keyword) => [keyword.id, keyword]));
  const rows = sort.apply(filters.apply(keywords.map(keyword => ({ ...keyword, m: priced.get(keyword.id) })), {
    keyword: row => [row.text, row.language, row.country, `${row.language}-${row.country}`],
    volume: row => [row.m?.search_volume, fmtInt(row.m?.search_volume), row.m?.volume_change],
    difficulty: row => [row.m?.difficulty, fmtNum(row.m?.difficulty, 0)],
    cpc: row => row.m?.cpc != null ? `$${row.m.cpc.toFixed(2)}` : "—",
    intent: row => row.m?.intent, priority: row => `${row.importance}/5`,
  }));
  const paged = usePaged(rows, 25);
  const columns: CsvColumn<(typeof rows)[number]>[] = [
    { key: "keyword", label: "Keyword", value: (row) => row.text }, { key: "volume", label: "Volume", value: (row) => row.m?.search_volume },
    { key: "difficulty", label: "Difficulty", value: (row) => row.m?.difficulty }, { key: "cpc", label: "CPC", value: (row) => row.m?.cpc },
    { key: "intent", label: "Intent", value: (row) => row.m?.intent }, { key: "priority", label: "Priority", value: (row) => row.importance },
  ];
  if (!keywords.length) return <p className="text-sm text-muted-foreground">No target keywords yet.</p>;
  return <RowSelection rows={rows} rowKey={r => r.id}>
    {data?.available ? <p className="text-xs text-muted-foreground">{data.provider} · {data.observed_on} · {fmtInt(data.totals!.total_volume)} searches/mo across {data.totals!.keywords} priced keyword(s){data.totals!.unpriced > 0 && ` · ${data.totals!.unpriced} not priced yet`}</p>
      : !data?.connected_provider && <p className="text-xs text-muted-foreground">Connect a provider under Providers → Keyword & SERP data to see volume, difficulty and CPC.</p>}
    <div className="mb-3 flex gap-2"><div className="ml-auto"><CsvExportButton filename="target-keywords.csv" actions={canEdit ? [{ label: "Remove", confirm: true, run: row => onDelete(row.id) }] : []} rows={rows} columns={columns} /></div></div>
    <Table><THead><TR>
      <TH className="w-10"><SelectAllRows /></TH>
      <TH>Keyword{filters.control("keyword", "Keyword")}</TH>
      {sort.header("volume", "Volume", filters.control("volume", "Volume"), "text-right")}
      {sort.header("difficulty", "Difficulty", filters.control("difficulty", "Difficulty"), "text-right")}
      {sort.header("cpc", "CPC", filters.control("cpc", "CPC"), "text-right")}
      <TH>Intent{filters.control("intent", "Intent")}</TH>
      {sort.header("priority", "Priority", filters.control("priority", "Priority"), "text-right")}
      <TH />
    </TR></THead><TBody>{paged.items.map((keyword) => <TR key={keyword.id}><TD><SelectRow row={keyword} label={keyword.text} /></TD>
      <TD className="text-sm">{keyword.text}<div className="text-xs text-muted-foreground">{keyword.language}-{keyword.country}</div></TD>
      <TD className="text-right tabular-nums">{keyword.m?.search_volume != null ? fmtInt(keyword.m.search_volume) : <span className="text-xs text-muted-foreground">—</span>}{!!keyword.m?.volume_change && <div className={`text-xs ${keyword.m.volume_change > 0 ? "text-emerald-600" : "text-red-600"}`}>{keyword.m.volume_change > 0 ? "+" : ""}{fmtInt(keyword.m.volume_change)}</div>}</TD>
      <TD className="text-right tabular-nums">{keyword.m?.difficulty != null ? fmtNum(keyword.m.difficulty, 0) : <span className="text-xs text-muted-foreground">—</span>}</TD>
      <TD className="text-right tabular-nums text-xs">{keyword.m?.cpc != null ? `$${keyword.m.cpc.toFixed(2)}` : <span className="text-muted-foreground">—</span>}</TD>
      <TD className="text-xs text-muted-foreground">{keyword.m?.intent ?? "—"}</TD><TD className="text-right text-xs text-muted-foreground">{keyword.importance}/5</TD>
      <TD className="text-right">{canEdit && <Button size="sm" variant="ghost" onClick={() => { void onDelete(keyword.id).catch(() => {}); }}>Remove</Button>}</TD>
    </TR>)}</TBody></Table><Pagination state={paged} label="keywords" />
  </RowSelection>;
}
