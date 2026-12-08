import { ProviderLabel } from "@/components/ProviderLabel";
import { Fragment, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { llmProviders } from "@/lib/llm-providers";
import { api, type Connection, type ProviderMeta } from "@/lib/api";
import { PropertyBindingsCard } from "@/components/PropertyBindings";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ErrorBox, InfoHint, Loading, PageHeader } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { SearchBox } from "@/components/ui/search-box";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";
import { ConnectionForm, cleanProviderName } from "@/components/ConnectionForm";

interface Providers { configured_vendor_fields?: Record<string, string[]>; categories: Record<string, string>; providers: ProviderMeta[]; planned: PlannedMeta[] }
interface PlannedMeta { vendor?: string; key: string; category: string; display_name: string; status: string; note: string }
/** A vendor and everything it can do here — the unit the page is organised around. */
interface VendorGroup { vendor: string; vendor_url: string; providers: ProviderMeta[]; planned: PlannedMeta[]; features: string[] }
interface GoogleStatus { configured: boolean; redirect_uri: string; client_id: string; api_key_configured: boolean }
const GOOGLE = ["google_search_console", "google_analytics_4"];
const WEBSITE_PROVIDERS = new Set([...GOOGLE, "bing_webmaster"]);
// These services collect from separately configured sources, surfaces, models, or Google grants.
function supportsMultiple(p: ProviderMeta) {
  return GOOGLE.includes(p.key) || p.category === "ai" || ["custom_source", "custom_backlinks"].includes(p.key);
}

const RECOMMENDED = new Set([...GOOGLE, "openai"]);

export function IntegrationsPage({ section }: { section: "settings" | "connections" }) {
  const qc = useQueryClient();
  const { data: providers, error: providerError, isLoading } = useQuery({ queryKey: ["providers"], queryFn: () => api.get<Providers>("/integrations/providers") });
  const { data: connections, error: connectionsError, isLoading: loadingConnections } = useQuery({ queryKey: ["connections"], queryFn: () => api.get<Connection[]>("/integrations/connections") });
  const [editing, setEditing] = useState<{ provider: ProviderMeta; conn?: Connection } | null>(null);
  const refresh = () => Promise.all(["connections", "analyst-options", "property-bindings"].map(key => qc.invalidateQueries({ queryKey: [key] })));
  const del = useMutation({ mutationFn: (id: string) => api.delete(`/integrations/connections/${id}`), onSuccess: refresh });
  const { data: google } = useQuery({ queryKey: ["google-status"], queryFn: () => api.get<GoogleStatus>("/integrations/google/status") });
  const [params] = useSearchParams();
  const connect = useMutation({ mutationFn: (key: string) => api.get<{ auth_url: string }>(`/integrations/google/connect?provider_key=${key}`), onSuccess: (r) => { window.location.href = r.auth_url; } });
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (v: string) => setExpanded((prev) => { const next = new Set(prev); next.has(v) ? next.delete(v) : next.add(v); return next; });

  // One row per vendor. A vendor sells across categories — one SerpApi key covers six providers in four of them —
  // so grouping by category showed the same vendor repeatedly with nothing to connect the rows.
  const groups = providers ? groupByVendor({ ...providers, providers: providers.providers.filter(p => !WEBSITE_PROVIDERS.has(p.key) && p.vendor !== "Custom JSON API") }) : [];
  const shown = groups.filter((g) => !query || `${g.vendor} ${g.features.join(" ")} ${g.providers.map((p) => p.display_name).join(" ")}`.toLowerCase().includes(query.toLowerCase()));
  const needsSetup = shown.filter((g) => g.providers.some((p) => p.requires_connection));
  const bundled = shown.filter((g) => !needsSetup.includes(g));
  const columns: CsvColumn<VendorGroup>[] = [
    { key: "vendor", label: "Provider", value: (r) => r.vendor }, { key: "capabilities", label: "Capabilities", value: (r) => r.features.join(", ") },
    { key: "services", label: "Services", value: (r) => r.providers.map((p) => p.display_name).join(", ") },
    { key: "planned", label: "Planned services", value: (r) => r.planned.map((p) => p.display_name).join(", ") }, { key: "docs", label: "Documentation", value: (r) => r.vendor_url },
  ];
  if (connectionsError || providerError) return <ErrorBox error={connectionsError || providerError} />;
  if (isLoading || loadingConnections || !providers) return <Loading />;
  return (
    <div>
      <PageHeader title={section === "connections" ? "Connections" : "Configurations"} />
      <ErrorBox error={del.error || connect.error} />
      {section === "connections" && <>
      {params.get("connected") && <div className="mb-4 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">Connected {params.get("connected")?.replace(/_/g, " ")}.{params.get("matched") ? ` Property auto-filled for ${params.get("matched")} website(s).` : ""}</div>}
      {params.get("unmatched") && <div className="mb-4 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">{params.get("unmatched")} website(s) had no single obvious property — choose a property for the website below, otherwise nothing is collected for them.</div>}
      {params.get("error") && <div className="mb-4 rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-800 dark:text-red-200">Google connection was not completed: {params.get("error")}</div>}
      {google && !google.configured && (
        <Card className="mb-6 border-amber-200 dark:border-amber-900 bg-amber-50/40 dark:bg-amber-950/30"><CardHeader><CardTitle info="Google only issues tokens to a registered OAuth client, so create one once for this deployment. After that, Search Console and Analytics connect with a single click.">One-time setup for “Connect with Google”</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <ol className="list-decimal pl-5 space-y-1">
              <li>Google Cloud Console → APIs &amp; Services → enable <b>Search Console API</b>, <b>Google Analytics Data API</b> and <b>Google Analytics Admin API</b>.</li>
              <li>OAuth consent screen → add your Google account as a test user (or publish for your Workspace).</li>
              <li>Credentials → Create OAuth client ID → Web application → authorized redirect URI: <code className="rounded bg-white dark:bg-slate-900 border px-1">{google.redirect_uri}</code></li>
              <li>Put the client ID and secret in <code>.env</code> as <code>GOOGLE_OAUTH_CLIENT_ID</code> / <code>GOOGLE_OAUTH_CLIENT_SECRET</code> and restart (<code>docker compose up -d</code>).</li>
            </ol>
            <p className="text-muted-foreground">No OAuth? Choose Add connection below to use a service account.</p>
          </CardContent></Card>
      )}
      <div className="mb-5 flex flex-wrap gap-4">
        {providers.providers.filter(p => WEBSITE_PROVIDERS.has(p.key)).map(p => {
          const saved = (connections ?? []).filter(c => c.provider_key === p.key);
          const isGoogle = GOOGLE.includes(p.key);
          return <div key={p.key} className="space-y-2 rounded-md border p-3">
            <h2 className="font-medium"><ProviderLabel id={p.key} name={p.display_name} /></h2>
            {saved.map(conn => <div key={conn.id} className="flex flex-wrap items-center gap-2 text-sm">
              {conn.display_name !== p.display_name && <span>{conn.display_name}</span>}<StatusBadge status={conn.is_enabled ? conn.status : "disabled"} />
              {isGoogle && <GoogleConnect conn={conn} />}
              <Button size="sm" variant="outline" onClick={() => setEditing({ provider: p, conn })}>Edit</Button>
              <Button size="sm" variant="ghost" onClick={() => del.mutate(conn.id)}>Remove</Button>
            </div>)}
            <div className="flex flex-wrap gap-2">
              {isGoogle && <Button size="sm" variant="outline" disabled={!google?.configured} onClick={() => connect.mutate(p.key)}>Connect with Google</Button>}
              {(isGoogle || !saved.length) && <Button size="sm" variant="outline" onClick={() => setEditing({ provider: p })}>Add connection</Button>}
            </div>
          </div>;
        })}
      </div>
      <PropertyBindingsCard />
      </>}
      {section === "settings" && <>
      <div className="mb-3 flex gap-2"><SearchBox className="w-[32rem]" placeholder="Filter providers…" value={query} onSearch={setQuery} /><div className="ml-auto"><CsvExportButton filename="integrations.csv" rows={shown} columns={columns} /></div></div>
      <Table className="table-fixed min-w-[64rem]">
        <THead><TR>
          <TH className="w-[28%]">Provider</TH><TH className="w-[34%]">Can do</TH>
          <TH className="w-[16%]">Status</TH><TH className="w-[22%]" />
        </TR></THead>
        <TBody>
          {[...needsSetup, ...bundled].map(g => (
            <VendorRows key={g.vendor} group={g} connections={connections ?? []} categories={providers.categories}
                        google={google} open={expanded.has(g.vendor)} onToggle={() => toggle(g.vendor)}
                        del={del} onEdit={setEditing} configured={providers.configured_vendor_fields?.[g.vendor] ?? []} />
          ))}
          {!shown.length && <TR><TD colSpan={4} className="py-6 text-center text-sm text-muted-foreground">No providers match “{query}”.</TD></TR>}
        </TBody>
      </Table>
      </>}
      <Dialog open={!!editing} onOpenChange={(v) => !v && setEditing(null)}>{editing && <DialogContent title={editing.conn ? `Edit ${cleanProviderName(editing.conn.display_name)}` : `${supportsMultiple(editing.provider) ? "Add" : "Configure"} ${cleanProviderName(editing.provider.display_name)}`} description={editing.provider.description}><ConnectionForm mode={section} provider={editing.provider} conn={editing.conn} onDone={() => { setEditing(null); refresh(); }} /></DialogContent>}</Dialog>
    </div>
  );
}

/** A capability that is named here but not built yet: listed so it is not looked for, with nothing to act on. */
function PlannedRow({ planned: p, categories }: { planned: PlannedMeta; categories: Record<string, string> }) {
  return (
    <TR className="opacity-60">
      <TD className="align-top">
        <div className="flex items-start gap-1.5 text-sm font-medium">
          <span className="break-words">{p.display_name}</span>
          <InfoHint className="mt-0.5 shrink-0" width="w-80">
            <span className="block font-medium text-foreground">{categories[p.category] ?? p.category}</span>
            <span className="mt-1.5 block">{p.note || "Not implemented in this version."}</span>
          </InfoHint>
        </div>
      </TD>
      <TD />
      <TD className="align-top"><Badge variant="muted">planned</Badge></TD>
      <TD />
    </TR>
  );
}


function groupByVendor(providers: Providers): VendorGroup[] {
  const by = new Map<string, VendorGroup>();
  const get = (vendor: string, url = "") => {
    if (!by.has(vendor)) by.set(vendor, { vendor, vendor_url: url, providers: [], planned: [], features: [] });
    const g = by.get(vendor)!;
    if (url && !g.vendor_url) g.vendor_url = url;
    return g;
  };
  for (const p of providers.providers) {
    const llm = llmProviders.has(p.key);
    get(llm ? "LLM" : cleanProviderName(p.vendor), llm ? "" : p.vendor_url).providers.push(p);
  }
  const llmOrder = [...llmProviders.keys()];
  by.get("LLM")?.providers.sort((a, b) => llmOrder.indexOf(a.key) - llmOrder.indexOf(b.key));
  for (const p of providers.planned) get(cleanProviderName(p.vendor || p.display_name)).planned.push(p);
  for (const g of by.values()) g.features = [...new Set(g.providers.flatMap((p) => p.features))].sort();
  // Vendors that do more come first — they are the ones where one key unlocks several things.
  return [...by.values()].sort((a, b) => b.providers.length - a.providers.length || a.vendor.localeCompare(b.vendor));
}

const label = (f: string) => f.replace(/_/g, " ");

/** What a row can do, capped at three badges so one broad vendor cannot set the height of every row. */
function FeatureBadges({ features }: { features: string[] }) {
  const [all, setAll] = useState(false);
  if (!features.length) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {(all ? features : features.slice(0, 3)).map((f) => <Badge key={f} variant="muted" className="max-w-full break-words">{label(f)}</Badge>)}
      {features.length > 3 && (
        // The vendor row this sits in is itself a click target, so the toggle has to keep its click to itself.
        <button type="button" className="px-1 text-xs text-primary hover:underline"
                onClick={(event) => { event.stopPropagation(); setAll((value) => !value); }}>
          {all ? "Show less" : `+${features.length - 3} more`}
        </button>
      )}
    </div>
  );
}

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A provider's name with its vendor removed, for rows sitting under that vendor's heading.
 *
 * "SerpApi (Bing positions)" under a row already labelled SerpApi says the vendor twice; the useful half is what
 * this particular provider does. Only applied where the vendor genuinely repeats — a vendor with one provider
 * keeps its full name, because there the row carries the whole identity and trimming it would lose more than it
 * saves ("Reddit API" becoming "API"). Falls back to the full name whenever stripping leaves nothing meaningful.
 */
function shortName(name: string, vendor: string, siblings: number): string {
  const v = (vendor ?? "").trim();
  if (!v || (siblings < 2 && v !== "SerpApi")) return name;
  // Trailing attribution: "YouTube search (SerpApi)" / "TikTok Discover (SerpApi)".
  let out = name.replace(new RegExp(`\\s*\\(${escapeRe(v)}\\)\\s*$`, "i"), "").trim();
  if (out.toLowerCase().startsWith(v.toLowerCase())) {
    // Leading vendor: "SerpApi Extract (…)" -> "Extract (…)", "SerpApi (Bing positions)" -> "Bing positions".
    const rest = out.slice(v.length).trim().replace(/^[-–—:·]\s*/, "");
    const unwrapped = /^\(.*\)$/.test(rest) ? rest.slice(1, -1).trim() : rest;
    if (unwrapped.length >= 3) out = unwrapped;
  }
  if (!out) return name;
  return /^[a-z]/.test(out) ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}

const surfaceNames: Record<string, string> = {
  google_ai_overview: "AI Overview", google_ai_mode: "AI Mode", google_gemini: "Gemini", bing_copilot: "Copilot",
};

function connectionCaption(c: Connection, group: VendorGroup, service: string, count: number) {
  const name = shortName(cleanProviderName(c.display_name), group.vendor, group.providers.length);
  if (c.provider_key === "serpapi_ai") {
    const surface = surfaceNames[String(c.config.surface || "google_ai_overview")] ?? "AI Overview";
    const custom = name.replace(/^(Google|Bing) /i, "");
    const parts = [surface];
    if (!/^AI surfaces(?:\s*\([^)]*\))?$/i.test(name) && custom !== surface && name !== group.vendor) parts.push(name);
    if (c.config.location && surface !== "Gemini") parts.push(String(c.config.location));
    return parts.join(" · ");
  }
  if (name === group.vendor || name === service) {
    if (count === 1) return "";
    return [c.config.engine, c.config.location, c.config.gl, c.config.hl].filter(Boolean).join(" · ") || name;
  }
  return name;
}

/**
 * A vendor row, and its capabilities underneath when expanded.
 *
 * The vendor is the thing you have an account and a key for; the rows beneath it are the jobs that key can do,
 * each with its own connections because each is stored and billed separately. Collapsed, it answers "do I have
 * this set up"; expanded, it is the per-capability view the page used to show as unrelated rows.
 */
function VendorRows({ group, connections, categories, google, open, onToggle, del, onEdit, configured }: {
  group: VendorGroup; connections: Connection[]; categories: Record<string, string>; google?: GoogleStatus;
  configured: string[]; open: boolean; onToggle: () => void; del: any;
  onEdit: (v: { provider: ProviderMeta; conn?: Connection }) => void;
}) {
  const keys = new Set(group.providers.map((p) => p.key));
  const mine = connections.filter((c) => keys.has(c.provider_key));
  const connected = new Set(mine.map((c) => c.provider_key));
  const needsKey = group.providers.filter((p) => p.requires_connection);
  const bundled = group.providers.filter((p) => !p.requires_connection).length;
  const broken = mine.some((c) => c.is_enabled && c.status === "error");
  const envVars = [...new Set(group.providers.flatMap((p) => Object.values(p.env_credentials ?? {})))];
  const hasVendorKeys = group.providers.some(p => Object.keys(p.vendor_slots ?? {}).length > 0);
  const grouped = hasVendorKeys || group.vendor === "LLM" || needsKey.length > 0 && group.providers.length + group.planned.length > 1;
  return (
    <Fragment>
      {grouped && <TR className="cursor-pointer" onClick={onToggle}>
        <TD className="align-top">
          <div className="flex items-center gap-1.5 font-medium">
            <button type="button" className="flex items-center gap-1.5 text-left" aria-expanded={open}
              onClick={event => { event.stopPropagation(); onToggle(); }}>
            {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
            <span className="break-words">{group.vendor}</span></button>
            {group.providers.some((provider) => RECOMMENDED.has(provider.key)) && <span className="text-red-600" title="Recommended">*</span>}
            {group.providers.length > 1 && <span className="text-xs font-normal text-muted-foreground">({group.providers.length})</span>}
          </div>
        </TD>
        <TD className="align-top"><FeatureBadges features={group.features} /></TD>
        <TD className="align-top">
          {broken ? <Badge variant="danger">needs attention</Badge>
            : needsKey.length === 0 ? <Badge variant="success">bundled</Badge>
            : connected.size === 0 ? (configured.length || envVars.length
                ? <Badge variant="warning">key ready · not connected</Badge>
                : <Badge variant="muted">not set up</Badge>)
            : <Badge variant={connected.size >= needsKey.length ? "success" : "warning"}>
                {Math.min(connected.size, needsKey.length)} of {needsKey.length} connected{bundled ? ` · ${bundled} bundled` : ""}
              </Badge>}
          {!!envVars.length && (
            <div className="mt-1 flex items-start gap-1 text-xs text-muted-foreground">
              <span className="break-words">key in {envVars.join(", ")}</span>
              <InfoHint className="mt-0.5 shrink-0" width="w-80">
                This deployment supplies the key from its environment, so you never type it here. A connection is
                still needed for each configurable service you want to use — that is where its own settings live (which AI
                surface, which SERP engine) and it is what the collection jobs look for. Save the settings for each service you use.
              </InfoHint>
            </div>
          )}
        </TD>
        <TD className="align-top text-right text-xs text-muted-foreground">
          {open ? "" : group.planned.length ? `${group.planned.length} planned` : ""}
        </TD>
      </TR>}
      {(!grouped || open) && group.providers.map(p => {
        const conns = mine.filter(c => c.provider_key === p.key);
        const service = grouped
          ? (p.key === "serpapi_ai" ? "AI surfaces" : shortName(cleanProviderName(p.display_name), group.vendor, group.providers.length))
          : cleanProviderName(p.display_name);
        const multiple = supportsMultiple(p);
        const configurable = p.requires_connection || p.config_fields.length > 0 || p.credential_fields.length > 0;
        return (conns.length ? conns : [undefined]).map((conn, i) => {
          const caption = conn && connectionCaption(conn, group, service, conns.length);
          return <TR key={conn?.id ?? p.key} className={grouped ? "bg-slate-50/60 dark:bg-slate-800/30" : undefined}>
            {i === 0 && <>
              <TD rowSpan={conns.length || 1} className={grouped ? "align-top pl-10" : "align-top"}>
                <div className="flex items-start gap-1.5 text-sm font-medium">
                  <ProviderLabel id={p.key} name={service} />
                  {RECOMMENDED.has(p.key) && <span className="text-red-600" title="Recommended">*</span>}
                  <InfoHint className="mt-0.5 shrink-0" width="w-80">
                    <span className="block font-medium text-foreground">{categories[p.category] ?? p.category}</span>
                    <span className="mt-1.5 block">{p.description}</span>
                    {p.docs_url && <> <a className="text-primary underline" href={p.docs_url} target="_blank" rel="noreferrer">Docs</a></>}
                  </InfoHint>
                </div>
              </TD>
              <TD rowSpan={conns.length || 1} className="align-top"><FeatureBadges features={p.features} /></TD>
            </>}
            <TD className="align-top">
              {caption && <div className="mb-1 break-words text-xs font-medium">{caption}</div>}
              {conn ? <StatusBadge status={conn.is_enabled ? conn.status : "disabled"} />
                : <ProviderStatus provider={p} configured={configured} google={google} />}
            </TD>
            <TD className="align-top">
              <div className="flex flex-wrap items-center justify-end gap-1">
                {conn && <>
                  <Button size="sm" variant="ghost" onClick={() => onEdit({ provider: p, conn })}>{multiple ? "Edit" : "Configure"}</Button>
                  <Button size="sm" variant="ghost" onClick={() => del.mutate(conn.id)}>Remove</Button>
                </>}
                {i === 0 && configurable && (!conn || multiple) &&
                  <Button size="sm" variant="outline" onClick={() => onEdit({ provider: p })}>
                    {multiple ? "Add" : "Configure"}
                  </Button>}
              </div>
            </TD>
          </TR>;
        });
      })}
      {(!grouped || open) && group.planned.map(p => <PlannedRow key={p.key} planned={p} categories={categories} />)}
    </Fragment>
  );
}

/** One word on whether this provider is usable right now, and why. */
function ProviderStatus({ provider: p, configured, google }: { provider: ProviderMeta; configured: string[]; google?: GoogleStatus }) {
  if (Object.values(p.vendor_slots ?? {}).length && Object.values(p.vendor_slots ?? {}).every(slot => configured.includes(slot))) return <Badge variant="success">credentials ready</Badge>;
  if (["pagespeed_insights", "crux"].includes(p.key)) {
    return google?.api_key_configured
      ? <Badge variant="success">GOOGLE_API_KEY set</Badge>
      : <Badge variant={p.key === "crux" ? "danger" : "warning"}>{p.key === "crux" ? "needs GOOGLE_API_KEY" : "keyless: shared quota"}</Badge>;
  }
  if (!p.requires_connection) return <Badge variant="success">bundled</Badge>;
  const envVars = [...new Set(Object.values(p.env_credentials ?? {}))];
  return envVars.length ? <Badge variant="warning">key ready</Badge> : <Badge variant="muted">not set up</Badge>;
}

function GoogleConnect({ conn }: { conn: Connection }) {
  const start = useMutation({ mutationFn: () => api.get<{ auth_url: string; redirect_uri: string }>(`/integrations/connections/${conn.id}/google/oauth/start`), onSuccess: (r) => { window.location.href = r.auth_url; } });
  const connected = !!conn.credential_preview.refresh_token;
  return <Button size="sm" variant={connected ? "outline" : "default"} onClick={() => start.mutate()} title={connected ? "Re-run the Google consent flow (e.g. to grant access to more properties)" : "Opens Google consent and returns here"}>{connected ? "Reconnect" : "Connect with Google"}</Button>;
}
