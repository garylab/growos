import { ProviderLabel } from "@/components/ProviderLabel";
import { BugPlay, Link2, RefreshCw, Trash2 } from "lucide-react";
import { searchConsole, bing as bingProvider, websiteProviders } from "@/lib/websiteProviders";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Connection, type ProviderMeta } from "@/lib/api";
import { PropertyBindingsCard } from "@/components/PropertyBindings";
import { ErrorBox, Loading, PageHeader } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ConnectionForm, cleanProviderName, type TestResult } from "@/components/ConnectionForm";

interface Providers { providers: ProviderMeta[] }
interface GoogleStatus { configured: boolean; redirect_uri: string; client_id: string; api_key_configured: boolean }
const googleName = "Google GA4 & Search Console";
const GOOGLE = ["google_search_console", "google_analytics_4"];

const oauthChannel = "growos-website-connections";
const returnFlowKey = "growos-oauth-return";
const pendingFlowKey = (flow: string) => `growos-oauth-pending-${flow}`;

export function ConnectionsPage() {
  const qc = useQueryClient();
  const { data: providers, error: providerError, isLoading } = useQuery({ queryKey: ["providers"], queryFn: () => api.get<Providers>("/integrations/providers") });
  const { data: connections, error: connectionsError, isLoading: loadingConnections } = useQuery({ queryKey: ["connections"], queryFn: () => api.get<Connection[]>("/integrations/connections") });
  const [adding, setAdding] = useState<ProviderMeta | null>(null);
  const refresh = () => Promise.all(["connections", "analyst-options", "property-bindings"].map(key => qc.invalidateQueries({ queryKey: [key] })));
  const del = useMutation({ mutationFn: (id: string) => api.delete(`/integrations/connections/${id}`), onSuccess: refresh });
  const { data: google } = useQuery({ queryKey: ["google-status"], queryFn: () => api.get<GoogleStatus>("/integrations/google/status") });
  const { data: bing } = useQuery({ queryKey: ["bing-status"], queryFn: () => api.get<{ configured: boolean; redirect_uri: string }>("/integrations/bing/status") });
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const channel = new BroadcastChannel(oauthChannel);
    const flow = sessionStorage.getItem(returnFlowKey);
    channel.onmessage = ({ data }) => {
      if (data?.type === "received" && flow && data.flow === flow) {
        sessionStorage.removeItem(returnFlowKey);
        window.close();
      } else if (data?.type === "connected" && sessionStorage.getItem(pendingFlowKey(data.flow))) {
        sessionStorage.removeItem(pendingFlowKey(data.flow));
        qc.invalidateQueries({ queryKey: ["connections"] });
        qc.invalidateQueries({ queryKey: ["property-bindings"] });
        channel.postMessage({ type: "received", flow: data.flow });
        setParams(data.result, { replace: true });
        window.focus();
      }
    };
    if (flow && params.has("connected")) {
      const result = Object.fromEntries(["connected", "matched", "unmatched"]
        .filter(key => params.has(key)).map(key => [key, params.get(key)!]));
      channel.postMessage({ type: "connected", flow, result });
    }
    return () => channel.close();
  }, [qc, params, setParams]);
  if (connectionsError || providerError) return <ErrorBox error={connectionsError || providerError} />;
  if (isLoading || loadingConnections || !providers) return <Loading />;
  return (
    <div>
      <PageHeader title="Connections" />
      <ErrorBox error={del.error} />
      {params.get("connected") && <div className="mb-4 rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">Connected {params.get("connected") === "google" ? googleName : params.get("connected")?.replace(/_/g, " ")}.{params.get("matched") ? ` Property auto-filled for ${params.get("matched")} website(s).` : ""}</div>}
      {params.get("unmatched") && <div className="mb-4 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">{params.get("unmatched")} website(s) had no single obvious property — choose a property for the website below, otherwise nothing is collected for them.</div>}
      {params.get("error") && <div className="mb-4 rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-800 dark:text-red-200">Connection was not completed: {params.get("error")}</div>}
      {google && !google.configured && (
        <Card className="mb-6 border-amber-200 dark:border-amber-900 bg-amber-50/40 dark:bg-amber-950/30"><CardHeader><CardTitle info="Google only issues tokens to a registered OAuth client, so create one once for this deployment. After that, Search Console and Analytics connect with a single click.">One-time setup for Google connections</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-1">
            <ol className="list-decimal pl-5 space-y-1">
              <li>Google Cloud Console → APIs &amp; Services → enable <b>Search Console API</b>, <b>Google Analytics Data API</b> and <b>Google Analytics Admin API</b>.</li>
              <li>OAuth consent screen → add your Google account as a test user (or publish for your Workspace).</li>
              <li>Credentials → Create OAuth client ID → Web application → authorized redirect URI: <code className="rounded bg-white dark:bg-slate-900 border px-1">{google.redirect_uri}</code></li>
              <li>Put the client ID and secret in <code>.env</code> as <code>GOOGLE_OAUTH_CLIENT_ID</code> / <code>GOOGLE_OAUTH_CLIENT_SECRET</code> and restart (<code>docker compose up -d</code>).</li>
            </ol>
          </CardContent></Card>
      )}
      <div className="mb-5 grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
        {[searchConsole, bingProvider].map(provider => {
          const p = providers.providers.find(item => item.key === provider.key);
          if (!p) return null;
          const isGoogle = GOOGLE.includes(p.key);
          const name = isGoogle ? googleName : provider.name;
          const saved = (connections ?? []).filter(c => !c.google_grant_id && (isGoogle ? GOOGLE.includes(c.provider_key) : c.provider_key === p.key));
          return <div key={p.key} className="min-w-0 space-y-2 rounded-md border p-3">
            <h2 className="w-full font-medium"><ProviderLabel id={isGoogle ? "google" : p.key} name={name} fullName /></h2>
            {saved.length === 0 && <p className="text-sm text-muted-foreground">No connected accounts</p>}
            {saved.length > 0 && <ul aria-label={`${name} connections`} className="divide-y">
              {saved.map(conn => <ConnectionRow key={conn.id} conn={conn} peer={(connections ?? []).find(c => c.google_grant_id === conn.id)} provider={provider}
                onRemove={() => del.mutate(conn.id)} />)}
            </ul>}
            <div className="flex flex-wrap gap-2">
              <OAuthButton endpoint={isGoogle ? `/integrations/google/connect?provider_key=${p.key}` : "/integrations/bing/connect"}
                disabled={!(isGoogle ? google : bing)?.configured} />
              <Button size="sm" variant="outline" onClick={() => setAdding(isGoogle ? { ...p, display_name: googleName } : p)}>Add</Button>
            </div>
            {!isGoogle && bing && !bing.configured && <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">Set up Bing OAuth</summary>
              <p className="mt-1">Register an OAuth client in Bing Webmaster Tools → Settings → API Access with redirect URI <code>{bing.redirect_uri}</code>. Set <code>BING_OAUTH_CLIENT_ID</code> and <code>BING_OAUTH_CLIENT_SECRET</code> in the deployment environment.</p>
            </details>}
          </div>;
        })}
      </div>
      <PropertyBindingsCard />
      <Dialog open={!!adding} onOpenChange={v => !v && setAdding(null)}>{adding && <DialogContent
        title={`${GOOGLE.includes(adding.key) ? "Add" : "Configure"} ${cleanProviderName(adding.display_name)}`} description={GOOGLE.includes(adding.key) ? undefined : adding.description}>
        <ConnectionForm provider={adding} onDone={() => { setAdding(null); refresh(); }} />
      </DialogContent>}</Dialog>
    </div>
  );
}

function shortenLoginId(id: string) {
  const visible = Math.min(5, Math.floor((id.length - 1) / 2));
  return visible ? `${id.slice(0, visible)}...${id.slice(-visible)}` : "...";
}

function ConnectionRow({ conn, peer, provider, onRemove }: {
  conn: Connection; peer?: Connection; provider: typeof websiteProviders[number]; onRemove: () => void;
}) {
  const qc = useQueryClient();
  const test = useMutation({
    mutationFn: () => api.post<TestResult>(`/integrations/connections/${conn.id}/check`),
    onSuccess: result => {
      qc.invalidateQueries({ queryKey: ["connections"] });
      if (result.ok && provider.key === "bing_webmaster") qc.invalidateQueries({ queryKey: ["property-bindings"] });
    },
  });
  const method = conn.config.auth_mode === "oauth" ? "OAuth" : provider.key === "bing_webmaster" ? "API key" : "Service Account";
  return <li className="flex flex-wrap items-center gap-2 py-1 text-sm">
    <div className="min-w-0 flex-1 basis-32 break-all">
      {conn.provider_account_id ? <span tabIndex={0} data-tooltip={conn.provider_account_id}>{shortenLoginId(conn.provider_account_id)}</span>
        : <span className="text-muted-foreground">{method === "OAuth" ? "Reconnect to identify login" : "Login ID unavailable"}</span>}
    </div>
    <Badge variant="outline">{method}</Badge>
    <StatusBadge status={!conn.is_enabled || peer?.is_enabled === false ? "disabled" : peer && peer.status !== "healthy" ? peer.status : conn.status} />
    <div className="ml-auto flex items-center">
      {method === "OAuth" && <OAuthButton iconOnly reconnect={provider.key === "bing_webmaster" || !!conn.credential_preview.refresh_token}
        endpoint={`/integrations/connections/${conn.id}/${provider.key === "bing_webmaster" ? "bing" : "google"}/oauth/start`} />}
      <Button size="icon" variant="ghost" className="h-8 w-8" data-tooltip="Test connection" aria-label="Test connection"
        onClick={() => test.mutate()} disabled={test.isPending}><BugPlay className="h-4 w-4" /></Button>
      <Button size="icon" variant="ghost" className="h-8 w-8" data-tooltip="Remove" aria-label="Remove" onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>
    </div>
    {test.isPending && <span role="status" className="w-full text-xs text-muted-foreground">Testing connection…</span>}
    {test.data && <span role="status" className={`w-full text-xs ${test.data.ok ? "text-muted-foreground" : "text-destructive"}`}>{test.data.message}</span>}
    <ErrorBox error={test.error} />
  </li>;
}

function OAuthButton({ endpoint, disabled, iconOnly, reconnect }: {
  endpoint: string; disabled?: boolean; iconOnly?: boolean; reconnect?: boolean;
}) {
  const start = useMutation({ mutationFn: async (tab: Window | null) => {
    if (!tab) throw new Error("Allow pop-ups for this site to open authorization.");
    try {
      const { auth_url } = await api.get<{ auth_url: string }>(endpoint);
      const flow = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
      tab.sessionStorage.setItem(returnFlowKey, flow);
      sessionStorage.setItem(pendingFlowKey(flow), "1");
      tab.location.replace(auth_url);
    } catch (error) {
      tab.close();
      throw error;
    }
  } });
  const label = reconnect ? "Reconnect" : "Connect";
  const Icon = reconnect ? RefreshCw : Link2;
  return <>
    <Button size={iconOnly ? "icon" : "sm"} variant={iconOnly ? "ghost" : "outline"} className={iconOnly ? "h-8 w-8" : undefined}
      data-tooltip={`${label} (opens in a new tab)`} aria-label={label} disabled={disabled || start.isPending} onClick={() => {
        const tab = window.open("about:blank", "_blank");
        if (tab) tab.opener = null;
        start.mutate(tab);
      }}>{iconOnly ? <Icon className="h-4 w-4" /> : label}</Button>
    <ErrorBox error={start.error} />
  </>;
}
