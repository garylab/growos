import { HeaderFilter, useColumnFilters } from "@/components/ui/header-filter";
import { useNumericSort } from "@/components/ui/numeric-sort";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useState } from "react";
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
const counts = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const compact = (n: number) => counts.format(n).toLowerCase();

function MetricCell({ value, change, lowerIsBetter = false, format = compact }: {
  value: string; change: number | null; lowerIsBetter?: boolean; format?: (n: number) => string;
}) {
  const Arrow = change != null && change < 0 ? ArrowDown : ArrowUp;
  return <TD className="whitespace-nowrap tabular-nums">
    <span className="font-medium">{value}</span>
    {change != null && change !== 0 && <span className={`ml-2 inline-flex items-center gap-0.5 text-xs ${(change < 0) === lowerIsBetter
      ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>
      <Arrow aria-hidden="true" className="h-3.5 w-3.5 self-center" />
      <span className="sr-only">{change > 0 ? "Increase" : "Decrease"} of </span>{format(Math.abs(change))}
    </span>}
  </TD>;
}

export function SearchChanges({ pid, domainId, days = 28 }: { pid: string; domainId: string; days?: number }) {
  const [dimension, setDimension] = useState("sections");
  const [changeMetric, setChangeMetric] = useState<"click_change" | "impression_change">("click_change");
  const sort = useNumericSort<Change>({
    clicks: row => row.current.clicks, impressions: row => row.current.impressions,
    ctr: row => row.current.ctr, position: row => row.current.position,
  });
  const filters = useColumnFilters<Change>();
  const [itemFilter, setItemFilter] = useState("");
  const [limit, setLimit] = useState(20);
  const { data, error, isLoading } = useQuery({ queryKey: ["search", pid, domainId, days], queryFn: () => api.get<{ changes?: Changes; totals?: Metrics; previous?: Metrics }>(`/brands/${pid}/seo/domains/${domainId}/search?days=${days}`) });
  useEffect(() => setLimit(20), [filters.values]);
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const c = data?.changes;
  if (!c) return null;
  const matching = filters.apply(c.dimensions[dimension], {
    clicks: r => [r.current.clicks, compact(r.current.clicks), signed(r.click_change)],
    impressions: r => [r.current.impressions, compact(r.current.impressions), signed(r.impression_change)],
    ctr: r => [fmtPct(r.current.ctr), `${((r.current.ctr - r.previous.ctr) * 100).toFixed(1)} pp`],
    position: r => r.current.position?.toFixed(1) ?? "—",
  }).filter(r => r.key.toLowerCase().includes(itemFilter.toLowerCase()));
  const rows = sort.active ? sort.apply(matching) : matching.sort((a, b) => Math.abs(b[changeMetric]) - Math.abs(a[changeMetric]));
  const top = [...(c.dimensions.sections ?? [])].sort((a, b) => Math.abs(b.click_change) - Math.abs(a.click_change))[0];
  const incomplete = c.observed_days.current < c.expected_days || c.observed_days.previous < c.expected_days;
  return <Card>
    <CardHeader><CardTitle>Why did search traffic change?</CardTitle></CardHeader>
    <RowSelection rows={rows} rowKey={r => r.key}><CardContent className="space-y-4">
      <p className="text-sm text-muted-foreground">{c.start} – {c.end} compared with {c.previous_start} – {c.previous_end}. {c.expected_days}-day windows with a three-day reporting lag.</p>
      {incomplete && <p role="status" className="text-sm text-amber-700">Partial coverage · {c.observed_days.current}/{c.expected_days} days observed this period, {c.observed_days.previous}/{c.expected_days} last period. Changes may be incomplete.</p>}
      <p className="text-sm">{top && <>Largest click change by section · <b>{top.key}</b> ({signed(top.click_change)} clicks, {signed(top.impression_change)} impressions). </>}Pages with impressions · <b>{fmtInt(c.visible_pages.current)}</b> ({signed(c.visible_pages.current - c.visible_pages.previous)}).</p>
      {data.totals && data.previous && data.totals.impressions > data.previous.impressions && data.totals.ctr < data.previous.ctr && <p className="text-sm">Impressions rose while CTR fell to {fmtPct(data.totals.ctr)}. Check which pages and queries gained visibility.</p>}
      <div className="flex flex-wrap items-center gap-2 pb-4">
        <Select aria-label="Traffic change breakdown" className="w-48 max-w-full" value={dimension} onChange={e => { setDimension(e.target.value); setLimit(20); }}>
          {Object.entries({ sections: "Site sections", pages: "Landing pages", queries: "Search terms", brand: "Branded / non-branded", countries: "Countries", devices: "Devices", hosts: "Hostnames" }).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <Select aria-label="Sort traffic changes" className="w-56 max-w-full" value={sort.active ? "column" : changeMetric} onChange={e => {
          setChangeMetric(e.target.value === "click_change" ? "click_change" : "impression_change");
          sort.clear();
        }}>
          {sort.active && <option value="column" disabled>Column order</option>}
          <option value="click_change">Largest click changes</option><option value="impression_change">Largest impression changes</option>
        </Select>
        <div className="ml-auto"><CsvExportButton filename={`search-changes-${dimension}-${c.start}.csv`} rows={rows} columns={[
          { key: "key", label: "Item", value: r => r.key },
          ...(["previous", "current"] as const).flatMap(period => (["clicks", "impressions", "ctr", "position"] as const).map(metric => ({ key: `${period}_${metric}`, label: `${period} ${metric}`, value: (r: Change) => r[period][metric] }))),
          { key: "click_change", label: "Click change", value: r => r.click_change }, { key: "impression_change", label: "Impression change", value: r => r.impression_change },
        ]} /></div>
      </div>
      <Table><THead><TR>
        <TH className="w-10"><SelectAllRows /></TH>
        <TH>Item<HeaderFilter column="Item" active={!!itemFilter} onClear={() => setItemFilter("")}>
        <Input aria-label="Filter traffic changes" placeholder="Filter traffic changes…" value={itemFilter} onChange={e => { setItemFilter(e.target.value); setLimit(20); }} />
      </HeaderFilter></TH>
        {sort.header("clicks", "Clicks", filters.control("clicks", "Clicks"))}
        {sort.header("impressions", "Impressions", filters.control("impressions", "Impressions"))}
        {sort.header("ctr", "CTR", filters.control("ctr", "CTR"))}
        {sort.header("position", "Position", filters.control("position", "Position"))}
      </TR></THead>
        <TBody>{rows.slice(0, limit).map(r => <TR key={r.key}>
          <TD><SelectRow row={r} /></TD>
          <TD className="max-w-xs break-words">{r.key}{r.status !== "existing" && <div className="text-xs text-muted-foreground">{r.status}</div>}</TD>
          <MetricCell value={compact(r.current.clicks)} change={r.click_change} />
          <MetricCell value={compact(r.current.impressions)} change={r.impression_change} />
          <MetricCell value={fmtPct(r.current.ctr)} change={r.current.ctr - r.previous.ctr} format={n => `${(n * 100).toFixed(1)} pp`} />
          <MetricCell value={r.current.position?.toFixed(1) ?? "—"} lowerIsBetter
            change={r.current.position != null && r.previous.position != null ? r.current.position - r.previous.position : null}
            format={n => n.toFixed(1)} />
        </TR>)}</TBody>
      </Table>
      {!rows.length && <p className="text-sm text-muted-foreground">No matching observations for this breakdown.</p>}
      {rows.length > limit && <button className="text-sm text-primary underline" onClick={() => setLimit(limit + 50)}>Show more ({rows.length - limit} remaining)</button>}
      <p className="text-xs text-muted-foreground">Arrows show change from the previous period. CTR changes use percentage points. Lower position is better. “Newly observed” means the item had no prior impressions.</p>
      {["queries", "countries", "devices"].includes(dimension) && <p className="text-xs text-muted-foreground">Anonymized searches are excluded, so totals may differ from page totals.</p>}
      {dimension === "brand" && <p className="text-xs text-muted-foreground">Brand matching uses the configured name and aliases.</p>}
      <p className="text-xs text-muted-foreground">Investigate changes using publication dates, crawl history and tracked actions. Check engagement and conversions in analytics.</p>
    </CardContent></RowSelection>
  </Card>;
}
