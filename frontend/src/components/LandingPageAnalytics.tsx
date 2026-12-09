import { HeaderFilter, useColumnFilters } from "@/components/ui/header-filter";
import { useNumericSort } from "@/components/ui/numeric-sort";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useBrandAccess } from "@/hooks/useBrandAccess";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useDomains } from "@/hooks/useBrand";
import { ErrorBox, Loading } from "@/components/ui/misc";
import { Pagination, usePaged } from "@/components/ui/pagination";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { SearchBox } from "@/components/ui/search-box";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { fmtInt, fmtPct } from "@/lib/utils";
import { TimeAgo } from "@/components/ui/time";
import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";

interface LandingPage { landing_page: string; sessions: number; conversions: number; conversion_rate: number }
interface Analytics {
  available: boolean;
  reason?: string;
  last_sync?: string;
  data_range?: { start: string; end: string };
  providers?: string[];
  landing_pages?: LandingPage[];
}
const LANDING_COLUMNS: CsvColumn<LandingPage>[] = [
  { key: "page", label: "Landing page", value: (r) => r.landing_page }, { key: "sessions", label: "Sessions", value: (r) => r.sessions },
  { key: "conversions", label: "Conversions", value: (r) => r.conversions }, { key: "rate", label: "Conversion rate", value: (r) => r.conversion_rate },
];

export function LandingPageAnalytics({ pid }: { pid: string }) {
  const { canEdit } = useBrandAccess();
  const qc = useQueryClient();
  const { data: domains } = useDomains();
  const primary = (domains ?? []).filter((d) => d.role === "primary");
  const [expanded, setExpanded] = useState(false);
  const [domainId, setDomainId] = useState("");
  const domain = primary.find((d) => d.id === domainId) ?? primary[0];
  const [file, setFile] = useState<File | null>(null);
  const [filter, setFilter] = useState("");
  const { data, error, isLoading } = useQuery({ queryKey: ["analytics", pid, domain?.id], queryFn: () => api.get<Analytics>(`/brands/${pid}/domains/${domain!.id}/analytics`), enabled: expanded && !!domain });
  const filters = useColumnFilters<LandingPage>();
  const sort = useNumericSort<LandingPage>({ sessions: r => r.sessions, conversions: r => r.conversions, rate: r => r.conversion_rate });
  const matchingPages = (data?.landing_pages ?? []).filter((row) => !filter || row.landing_page.toLowerCase().includes(filter.toLowerCase()));
  const landingPages = sort.apply(filters.apply(matchingPages, {
    sessions: row => `${row.sessions} ${fmtInt(row.sessions)}`, conversions: row => `${row.conversions} ${fmtInt(row.conversions)}`, rate: row => fmtPct(row.conversion_rate),
  }));
  const pagedPages = usePaged(landingPages, 10);
  const imp = useMutation({ mutationFn: async () => { const fd = new FormData(); fd.append("file", file!); return api.post<{ imported: number }>(`/brands/${pid}/domains/${domain!.id}/analytics/import`, fd); }, onSuccess: () => {
    qc.invalidateQueries({ queryKey: ["analytics", pid] });
    qc.invalidateQueries({ queryKey: ["overview", pid] });
  } });
  if (!domain) return null;
  return (
    <details onToggle={event => setExpanded(event.currentTarget.open)} className="mb-6 rounded-lg border bg-card p-4">
      <summary className="cursor-pointer text-sm font-medium">Landing page analytics{canEdit && " and CSV import"}</summary>
      <div className="mt-3 min-w-0 space-y-3">
        <ErrorBox error={error} />
        {isLoading && <Loading />}
        {primary.length > 1 && <Select value={domain.id} onChange={(e) => { setDomainId(e.target.value); }}>{primary.map((d) => <option key={d.id} value={d.id}>{d.hostname}</option>)}</Select>}
        {data?.available ? (
          <RowSelection rows={landingPages} rowKey={r => r.landing_page}>
            <div className="text-xs text-muted-foreground">Sources: {data.providers?.join(", ")} · data {data.data_range?.start} → {data.data_range?.end} · last sync <TimeAgo value={data.last_sync} /></div>
            <div className="flex justify-end"><CsvExportButton filename="analytics-landing-pages.csv" rows={landingPages} columns={LANDING_COLUMNS} /></div>
            <Table><THead><TR><TH className="w-10"><SelectAllRows /></TH><TH>Landing page <HeaderFilter column="Landing page" active={!!filter} onClear={() => setFilter("")}>
              <SearchBox placeholder="Filter landing pages…" value={filter} onSearch={setFilter} />
            </HeaderFilter></TH>
              {sort.header("sessions", "Sessions", filters.control("sessions", "Sessions"), "text-right")}
              {sort.header("conversions", "Conv.", filters.control("conversions", "Conv."), "text-right")}
              {sort.header("rate", "Rate", filters.control("rate", "Rate"), "text-right")}
            </TR></THead>
              <TBody>{!landingPages.length && <TR><TD colSpan={5} className="text-center text-muted-foreground">No matching landing pages.</TD></TR>}
                {pagedPages.items.map((r) => <TR key={r.landing_page}><TD><SelectRow row={r} /></TD><TD className="text-xs max-w-xs truncate">{r.landing_page}</TD><TD className="text-right tabular-nums">{fmtInt(r.sessions)}</TD><TD className="text-right tabular-nums">{fmtInt(r.conversions)}</TD><TD className="text-right tabular-nums">{fmtPct(r.conversion_rate)}</TD></TR>)}</TBody></Table>
            <Pagination state={pagedPages} label="landing pages" />
          </RowSelection>
        ) : data ? <p className="text-xs text-muted-foreground">{data.reason}</p> : null}
        {canEdit && <details><summary className="text-xs text-muted-foreground cursor-pointer">Import a CSV (date, landing_page, sessions, conversions[, users, revenue, source, medium])</summary>
          <div className="mt-2 space-y-2"><Input type="file" accept=".csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /><Button size="sm" variant="outline" onClick={() => imp.mutate()} disabled={!file || imp.isPending}>Import</Button>{imp.data && <p className="text-xs text-emerald-700 dark:text-emerald-300">Imported {imp.data.imported} rows.</p>}<ErrorBox error={imp.error} /></div>
        </details>}
      </div>
    </details>
  );
}
