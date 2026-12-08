import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, Input } from "@/components/ui/input";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { CsvExportButton } from "@/components/ui/csv-export";
import { fmtInt, fmtPct } from "@/lib/utils";
import { ErrorBox, Loading } from "@/components/ui/misc";

type Metrics = { clicks: number; impressions: number; ctr: number; position: number | null };
type Change = { key: string; current: Metrics; previous: Metrics; click_change: number; impression_change: number; status: string };
type Changes = { start: string; end: string; previous_start: string; previous_end: string; expected_days: number; observed_days: { previous: number; current: number }; visible_pages: { previous: number; current: number }; dimensions: Record<string, Change[]> };
const signed = (n: number) => `${n > 0 ? "+" : ""}${fmtInt(n)}`;
const position = (n: number | null) => n == null ? "—" : n.toFixed(1);

export function SearchChanges({ pid, domainId, days = 28 }: { pid: string; domainId: string; days?: number }) {
  const [dimension, setDimension] = useState("sections");
  const [sort, setSort] = useState("click_change");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(20);
  const { data, error, isLoading } = useQuery({ queryKey: ["search", pid, domainId, days], queryFn: () => api.get<{ changes?: Changes; totals?: Metrics; previous?: Metrics }>(`/brands/${pid}/seo/domains/${domainId}/search?days=${days}`) });
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const c = data?.changes;
  if (!c) return null;
  const rows = (c.dimensions[dimension] ?? []).filter(r => r.key.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => Math.abs(b[sort as "click_change" | "impression_change"]) - Math.abs(a[sort as "click_change" | "impression_change"]));
  const top = [...(c.dimensions.sections ?? [])].sort((a, b) => Math.abs(b.click_change) - Math.abs(a.click_change))[0];
  const incomplete = c.observed_days.current < c.expected_days || c.observed_days.previous < c.expected_days;
  return <Card>
    <CardHeader><CardTitle>Why did search traffic change?</CardTitle></CardHeader>
    <RowSelection rows={rows} rowKey={r => r.key}><CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">{c.start} – {c.end} compared with {c.previous_start} – {c.previous_end}. Equal {c.expected_days}-day periods, ending three days ago to allow for reporting delay.</p>
      {incomplete && <p role="status" className="text-sm text-amber-700">Limited coverage: {c.observed_days.current}/{c.expected_days} days have page observations in the current period; {c.observed_days.previous}/{c.expected_days} in the previous period. Missing observations may mean no traffic or missing imports; changes may be incomplete.</p>}
      <p className="text-sm">{top && <>The largest absolute click change by site section is <b>{top.key}</b>: <b>{signed(top.click_change)} clicks</b> and <b>{signed(top.impression_change)} impressions</b>. </>}Pages receiving impressions: <b>{fmtInt(c.visible_pages.previous)} → {fmtInt(c.visible_pages.current)}</b>.</p>
      {data.totals && data.previous && data.totals.impressions > data.previous.impressions && data.totals.ctr < data.previous.ctr && <p className="text-sm">Visibility expanded while CTR fell ({fmtPct(data.previous.ctr)} → {fmtPct(data.totals.ctr)}). More appearances are not translating proportionally into clicks. Check the page and query mix before attributing this to ranking or title changes.</p>}
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Traffic change breakdown" className="w-48 max-w-full" value={dimension} onChange={e => { setDimension(e.target.value); setLimit(20); }}>
          {Object.entries({ sections: "Site sections", pages: "Landing pages", queries: "Search terms", brand: "Branded / non-branded", countries: "Countries", devices: "Devices", hosts: "Hostnames" }).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <Select aria-label="Sort traffic changes" className="w-56 max-w-full" value={sort} onChange={e => setSort(e.target.value)}><option value="click_change">Largest click changes</option><option value="impression_change">Largest impression changes</option></Select>
        <Input aria-label="Filter traffic changes" className="w-56 max-w-full" placeholder="Filter this breakdown…" value={filter} onChange={e => { setFilter(e.target.value); setLimit(20); }} />
        <CsvExportButton filename={`search-changes-${dimension}-${c.start}.csv`} rows={rows} columns={[
          { key: "key", label: "Item", value: r => r.key },
          ...(["previous", "current"] as const).flatMap(period => (["clicks", "impressions", "ctr", "position"] as const).map(metric => ({ key: `${period}_${metric}`, label: `${period} ${metric}`, value: (r: Change) => r[period][metric] }))),
          { key: "click_change", label: "Click change", value: r => r.click_change }, { key: "impression_change", label: "Impression change", value: r => r.impression_change },
        ]} />
      </div>
      <Table><THead><TR><TH className="w-10"><SelectAllRows /></TH><TH>Item</TH><TH>Clicks: before → now</TH><TH>Change</TH><TH>Impressions: before → now</TH><TH>Change</TH><TH>CTR: before → now</TH><TH>Position: before → now</TH></TR></THead>
        <TBody>{rows.slice(0, limit).map(r => <TR key={r.key}><TD><SelectRow row={r} /></TD><TD className="max-w-xs break-words">{r.key}{r.status !== "existing" && <div className="text-xs text-muted-foreground">{r.status}</div>}</TD><TD>{fmtInt(r.previous.clicks)} → {fmtInt(r.current.clicks)}</TD><TD>{signed(r.click_change)}</TD><TD>{fmtInt(r.previous.impressions)} → {fmtInt(r.current.impressions)}</TD><TD>{signed(r.impression_change)}</TD><TD>{fmtPct(r.previous.ctr)} → {fmtPct(r.current.ctr)}</TD><TD>{position(r.previous.position)} → {position(r.current.position)}</TD></TR>)}</TBody>
      </Table>
      {!rows.length && <p className="text-sm text-muted-foreground">No matching observations for this breakdown.</p>}
      {rows.length > limit && <button className="text-sm text-primary underline" onClick={() => setLimit(limit + 50)}>Show more ({rows.length - limit} remaining)</button>}
      <p className="text-xs text-muted-foreground">These are measured contributors, not proof of cause. “Newly observed” means no impressions in the previous period, not necessarily a new page. Search terms, countries and devices exclude anonymized queries and may not reconcile to page totals. Brand matching uses the configured brand name and aliases. Lower position is better.</p>
      <p className="text-xs text-muted-foreground">To investigate causes, compare these pages and searches with publication dates, crawl changes and tracked actions in Results. Use website analytics to check whether extra search traffic also produces engagement and conversions.</p>
    </CardContent></RowSelection>
  </Card>;
}
