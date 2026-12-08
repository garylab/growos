import { ProviderLabel } from "@/components/ProviderLabel";
import { RefreshCw } from "lucide-react";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { BatchActions } from "@/components/ui/batch-actions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ErrorBox, InfoHint } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

interface PropertyOption { connection_id: string; connection_name: string; value: string; label: string; detail: string }
interface ProviderOptions { needs_refresh?: boolean; connected: boolean; error: string | null; options: PropertyOption[] }
export interface Bindings {
  domains: { brand_name: string; gsc_connection_id: string | null; ga4_connection_id: string | null; id: string; hostname: string; base_url: string; gsc_property: string | null; ga4_property: string | null; bing_site_url: string | null }[];
  providers: Record<string, ProviderOptions>;
}

/** The domain column each provider's choice is stored in, and what to call it in the UI. */
const COLUMNS = [
  { provider: "google_search_console", field: "gsc_property", heading: "Search Console property",
    hint: "The verified site this website's clicks, impressions and positions come from. A domain property (sc-domain:) covers every subdomain and protocol; a URL prefix covers only what it spells out." },
  { provider: "google_analytics_4", field: "ga4_property", heading: "Analytics property",
    hint: "The GA4 property this website's sessions, engagement and conversions come from. The account name and the property's own data-stream hosts are shown to tell near-identical properties apart." },
] as const;

function optionKey(option: PropertyOption) {
  return JSON.stringify([option.connection_id, option.value]);
}

export function PropertyBindingsCard() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["property-bindings"], queryFn: () => api.get<Bindings>("/integrations/property-bindings"),
    refetchOnWindowFocus: false,
  });
  const refresh = useMutation({
    mutationFn: () => api.post<{ errors: string[] }>("/integrations/property-bindings/refresh"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["property-bindings"] }),
  });
  const bind = useMutation({
    mutationFn: ({ domainId, field, value, connection_id }: { domainId: string; field: string; value: string; connection_id?: string }) =>
      api.patch(`/integrations/property-bindings/${domainId}`, { field, value: value || null, connection_id }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["property-bindings"] }); qc.invalidateQueries({ queryKey: ["domains"] }); },
  });
  if (isLoading) return <p role="status" className="py-3 text-sm">Loading website properties…</p>;
  if (error || !data) return <ErrorBox error={error} />;
  return (
    <div className="space-y-3 pt-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" className="px-2" aria-label="Reload properties" title="Reload properties"
          onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          <RefreshCw className={`h-3.5 w-3.5 ${refresh.isPending ? "animate-spin" : ""}`} />
        </Button>
      </div>
      <ErrorBox error={refresh.error} />
      {refresh.data?.errors.map(message => <p key={message} role="alert" className="text-sm text-destructive">{message}</p>)}
      <RowSelection rows={data.domains} rowKey={r => r.id}><div className="space-y-3">
        <BatchActions rows={data.domains} actions={[
          ...COLUMNS.flatMap(c => {
            const provider = data.providers[c.provider];
            if (!provider?.connected) return [];
            return [{ value: "", label: "Clear binding", connection_id: "", connection_name: "" }, ...provider.options].map(option => ({
              label: `${c.heading} · ${option.label} ${option.connection_name} ${option.connection_id.slice(0, 8)}`.trim(),
              run: (d: Bindings["domains"][number]) => bind.mutateAsync({ domainId: d.id, field: c.field, value: option.value, connection_id: option.connection_id || undefined }),
            }));
          }),
          { label: "Clear Bing site URL", allowed: d => !!d.bing_site_url, confirm: true,
            run: d => bind.mutateAsync({ domainId: d.id, field: "bing_site_url", value: "" }) },
        ]} />
        <Table>
          <THead><TR><TH className="w-10"><SelectAllRows /></TH>
            <TH>Brand</TH>
            {COLUMNS.map((c) => <TH key={c.provider}><div className="flex items-center gap-1.5"><ProviderLabel id={c.provider} name={c.heading} /><InfoHint label={`${c.heading} explanation`} width="w-80" hover>{c.hint}</InfoHint></div></TH>)}
            <TH><div className="flex items-center gap-1.5"><ProviderLabel id="bing_webmaster" name="Bing site URL" /><InfoHint label="Bing site URL explanation" width="w-80" hover>Left blank this is the website's own URL, which is the form Bing verifies and reports. Only fill it in where the verified site differs — http, a www host, or a path.</InfoHint></div></TH>
          </TR></THead>
          <TBody>
            {data.domains.map((d) => (
              <TR key={d.id}><TD><SelectRow row={d} label={d.hostname} /></TD>
                <TD>
                  <div className="font-medium">{d.brand_name}</div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{d.base_url || d.hostname}</p>
                </TD>
                {COLUMNS.map((c) => {
                  const p = data.providers[c.provider];
                  const current = (d[c.field] ?? "") as string;
                  // A property that was bound and has since become inaccessible (access revoked, property deleted)
                  // is kept as an option: dropping it would silently rewrite the binding to "not set" on save.
                  const connectionId = c.field === "gsc_property" ? d.gsc_connection_id : d.ga4_connection_id;
                  const selected = p?.options.find(o => o.value === current && o.connection_id === connectionId);
                  const selection = current ? JSON.stringify([connectionId, current]) : "";
                  return (
                    <TD key={c.provider} className="align-top">
                      <Select className="w-full min-w-[14rem]" aria-label={`${c.heading} for ${d.hostname}`} value={selection} disabled={bind.isPending}
                              onChange={e => {
                                const option = p?.options.find(o => optionKey(o) === e.target.value);
                                bind.mutate({ domainId: d.id, field: c.field, value: option?.value ?? "", connection_id: option?.connection_id });
                              }}>
                        <option value="">{p?.connected ? "Not set — no data collected" : "Not connected"}</option>
                        {current && !selected && <option value={selection}>{current} (saved property)</option>}
                        {p?.options.map((o) => <option key={optionKey(o)} value={optionKey(o)}>{o.label} · {o.connection_name} ({o.connection_id.slice(0, 8)})</option>)}
                      </Select>
                      {c.field === "ga4_property" && selected?.detail && <div className="mt-1 text-xs text-muted-foreground">{selected.detail}</div>}
                      {!current && p?.connected && !p.needs_refresh && !p.error && <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">Pick a property to start collecting.</div>}
                    </TD>
                  );
                })}
                <TD><Input key={d.bing_site_url ?? ""} aria-label={`Bing site URL for ${d.hostname}`} defaultValue={d.bing_site_url ?? ""} placeholder={`${d.base_url} (default)`}
                  disabled={bind.isPending} onBlur={(e) => { if (e.target.value !== (d.bing_site_url ?? "")) bind.mutate({ domainId: d.id, field: "bing_site_url", value: e.target.value }); }} /></TD>
              </TR>
            ))}
            {!data.domains.length && <TR><TD colSpan={COLUMNS.length + 3} className="py-4 text-center text-sm text-muted-foreground">Add a website under Settings first.</TD></TR>}
          </TBody>
        </Table>
        {COLUMNS.map((c) => {
          const p = data.providers[c.provider];
          if (!p?.error) return null;
          return <p key={c.provider} className="text-xs text-red-700 dark:text-red-300">Could not list {c.heading.toLowerCase()} options: {p.error}</p>;
        })}
        <ErrorBox error={bind.error} />
      </div></RowSelection>
    </div>
  );
}
