import { useColumnFilters } from "@/components/ui/header-filter";
import { analytics, bing, connectionLabel, searchConsole } from "@/lib/websiteProviders";
import PropertySelect from "react-select";
import { ExternalLink, RefreshCw } from "lucide-react";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { BatchActions } from "@/components/ui/batch-actions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ErrorBox, InfoHint } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

interface PropertyOption { account_id?: string | null; connection_id: string; connection_name: string; value: string; label: string; detail: string }
interface ProviderOptions { needs_refresh?: boolean; connected: boolean; error: string | null; options: PropertyOption[] }
export interface Bindings {
  domains: { brand_name: string; gsc_connection_id: string | null; ga4_connection_id: string | null; id: string; hostname: string; base_url: string; bing_connection_id: string | null; gsc_property: string | null; ga4_property: string | null; bing_site_url: string | null }[];
  providers: Record<string, ProviderOptions>;
}

/** The domain column each provider's choice is stored in, and what to call it in the UI. */
const COLUMNS = [
  { ...analytics, connectionField: "ga4_connection_id", field: "ga4_property", heading: "Analytics property",
    hint: "The GA4 property this website's sessions, engagement and conversions come from." },
  { ...searchConsole, connectionField: "gsc_connection_id", field: "gsc_property", heading: "Search Console property",
    hint: "The verified site this website's clicks, impressions and positions come from. A domain property (sc-domain:) covers every subdomain and protocol; a URL prefix covers only what it spells out." },
  { ...bing, connectionField: "bing_connection_id", field: "bing_site_url", heading: "Bing site",
    hint: "Choose a verified site from a connected Bing account." },
] as const;

function optionKey(option: PropertyOption) {
  return JSON.stringify([option.connection_id, option.value]);
}

function bingDomain(site: string) {
  try {
    return new URL(site.includes("://") ? site : `https://${site}`).hostname;
  } catch {
    return site;
  }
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
      api.patch(`/integrations/property-bindings/${domainId}`, { field, value: value || null, connection_id: field === "bing_site_url" ? connection_id ?? null : connection_id }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["property-bindings"] }); qc.invalidateQueries({ queryKey: ["domains"] }); },
  });
  const filters = useColumnFilters<Bindings["domains"][number]>();
  if (isLoading) return <p role="status" className="py-3 text-sm">Loading website properties…</p>;
  if (error || !data) return <ErrorBox error={error} />;
  const domains = filters.apply(data.domains, {
    brand: d => `${d.brand_name} ${d.hostname}`,
    ...Object.fromEntries(COLUMNS.map(c => [c.key, (d: Bindings["domains"][number]) => {
      const provider = data.providers[c.key];
      const current = d[c.field];
      if (!current) return provider?.connected ? "Not set" : "Not connected";
      const connectionId = d[c.connectionField];
      const option = provider?.options?.find(o => o.value === current && o.connection_id === connectionId);
      return [current, connectionId, option?.label, option?.connection_name, option?.account_id].filter(Boolean).join(" ");
    }])),
  });
  return (
    <div className="space-y-3 pt-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" className="px-2" aria-label="Reload properties" data-tooltip="Reload properties"
          onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          <RefreshCw className={`h-3.5 w-3.5 ${refresh.isPending ? "animate-spin" : ""}`} />
        </Button>
      </div>
      <ErrorBox error={refresh.error} />
      {refresh.data?.errors.map(message => <p key={message} role="alert" className="text-sm text-destructive">{message}</p>)}
      <RowSelection rows={domains} rowKey={r => r.id}><div className="space-y-3">
        <BatchActions rows={domains} actions={[
          ...COLUMNS.flatMap(c => {
            const provider = data.providers[c.key];
            if (!provider?.connected) return [];
            return [{ value: "", label: "Clear binding", connection_id: "", connection_name: "" }, ...provider.options].map(option => ({
              label: [c.shortName, c.key === bing.key && option.value ? bingDomain(option.value) : option.label, option.connection_id && connectionLabel(c, option.connection_name, option.connection_id)].filter(Boolean).join(" · "),
              run: (d: Bindings["domains"][number]) => bind.mutateAsync({ domainId: d.id, field: c.field, value: option.value, connection_id: option.connection_id || undefined }),
            }));
          }),
        ]} />
        <Table>
          <THead><TR><TH className="w-10"><SelectAllRows /></TH>
            <TH>Brand {filters.control("brand", "Brand")}</TH>
            {COLUMNS.map((c) => <TH key={c.key}><div className="flex items-center gap-1.5"><span data-tooltip={c.name}>{c.shortName}{c.key === bing.key ? "" : " name"}</span>{filters.control(c.key, c.heading)}<InfoHint label={`${c.heading} explanation`} width="w-80" hover>{c.hint}</InfoHint><span className="ml-auto text-right font-normal">{c.field === "ga4_property" ? "Account ID / Property ID" : "Connection ID"}</span></div></TH>)}
          </TR></THead>
          <TBody>
            {domains.map((d) => {
              const websiteUrl = /^https?:\/\//i.test(d.base_url) ? d.base_url : `https://${d.hostname}`;
              return (
              <TR key={d.id}><TD><SelectRow row={d} label={d.hostname} /></TD>
                <TD>
                  <a href={websiteUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:underline">
                    {d.brand_name}<ExternalLink aria-hidden="true" className="h-3 w-3 text-muted-foreground opacity-60" />
                  </a>
                </TD>
                {COLUMNS.map((c) => {
                  const p = data.providers[c.key];
                  const current = d[c.field] || "";
                  // A property that was bound and has since become inaccessible (access revoked, property deleted)
                  // is kept as an option: dropping it would silently rewrite the binding to "not set" on save.
                  const connectionId = d[c.connectionField];
                  const isAnalytics = c.field === "ga4_property";
                  const options = p?.options ?? [];
                  const propertyCounts = new Map<string, number>();
                  if (isAnalytics) {
                    for (const o of options) propertyCounts.set(o.value, (propertyCounts.get(o.value) ?? 0) + 1);
                  }
                  const choices = options.map(o => {
                    const suffix = ` (${o.value})`;
                    const label = isAnalytics && o.label.endsWith(suffix) ? o.label.slice(0, -suffix.length)
                      : c.key === bing.key ? bingDomain(o.value) : o.label;
                    const account = isAnalytics ? o.account_id || "—" : o.connection_id.slice(0, 8);
                    const name = (propertyCounts.get(o.value) ?? 0) > 1 ? `${label} · ${connectionLabel(c, o.connection_name, o.connection_id)}` : label;
                    return { value: optionKey(o), label: name, ids: isAnalytics ? `${account} / ${o.value}` : account, property: o };
                  });
                  const empty = { value: "", label: !p?.connected ? "Not connected" : "Not set", ids: "", property: undefined };
                  const selection = current ? JSON.stringify([connectionId, current]) : "";
                  const selected = choices.find(o => o.value === selection);
                  const saved = { value: selection, label: isAnalytics ? "Saved property" : c.key === bing.key ? bingDomain(current) : current.replace(/^sc-domain:/, ""), ids: isAnalytics ? current : connectionId?.slice(0, 8) ?? "", property: undefined };
                  const menuOptions = current && !selected ? [empty, saved, ...choices] : [empty, ...choices];
                  return (
                    <TD key={c.key} className="align-top">
                      <PropertySelect<(typeof menuOptions)[number]> unstyled className="min-w-[15rem]"
                        aria-label={`${c.heading} for ${d.hostname}`} isDisabled={bind.isPending}
                        value={selected ?? (current ? saved : empty)} menuPlacement="auto" menuPosition="fixed" menuPortalTarget={document.body}
                        options={menuOptions}
                        formatOptionLabel={o => <div className="flex items-center justify-between gap-3">
                          <span className="min-w-0 truncate" data-tooltip={o.property?.connection_name}>{o.label}</span>
                          {o.ids && <span className="min-w-0 truncate text-right text-xs tabular-nums text-muted-foreground" data-tooltip={o.ids}>{o.ids}</span>}
                        </div>}
                        getOptionLabel={o => [o.label, o.ids].filter(Boolean).join(" ")}
                        onChange={o => {
                          if (!o || o.value === selection) return;
                          bind.mutate({ domainId: d.id, field: c.field, value: o.property?.value ?? "", connection_id: o.property?.connection_id });
                        }}
                        styles={{ menuPortal: base => ({ ...base, zIndex: 50 }) }}
                        classNames={{
                          control: ({ isFocused }) => `min-h-9 rounded-md border border-input bg-background px-2 ${isFocused ? "ring-2 ring-ring" : ""}`,
                          valueContainer: () => "min-w-0", dropdownIndicator: () => "text-muted-foreground",
                          menu: () => "my-1 rounded-md border bg-background p-1 text-sm shadow-md",
                          option: ({ isFocused, isSelected }) => `rounded px-2 py-1.5 ${isFocused ? "bg-accent" : ""} ${isSelected ? "font-medium" : ""}`,
                        }}
                      />
                      {c.field === "gsc_property" && !current && p?.connected && !p.needs_refresh && !p.error && <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">Pick a property to start collecting.</div>}
                    </TD>
                  );
                })}
              </TR>
              );
            })}
            {!domains.length && <TR><TD colSpan={COLUMNS.length + 2} className="py-4 text-center text-sm text-muted-foreground">{data.domains.length ? "No matching websites." : "Add a website under Settings first."}</TD></TR>}
          </TBody>
        </Table>
        {COLUMNS.map((c) => {
          const p = data.providers[c.key];
          if (!p?.error) return null;
          return <p key={c.key} className="text-xs text-red-700 dark:text-red-300">Could not list {c.heading.toLowerCase()} options: {p.error}</p>;
        })}
        <ErrorBox error={bind.error} />
      </div></RowSelection>
    </div>
  );
}
