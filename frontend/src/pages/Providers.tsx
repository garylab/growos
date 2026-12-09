import { useColumnFilters } from "@/components/ui/header-filter";
import { LlmSettings } from "@/components/LlmSettings";
import { ProviderLabel } from "@/components/ProviderLabel";
import { Check, Settings, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { llmProviders } from "@/lib/llm-providers";
import { ConfigFieldInputs, cleanProviderName } from "@/components/ConnectionForm";
import { shortName } from "@/lib/provider-names";
import { api, type ProviderMeta, type Connection } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, PasswordInput } from "@/components/ui/input";
import { ErrorBox, Loading, PageHeader } from "@/components/ui/misc";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

interface TestResult { ok: boolean; checked_at: string }

const revealActions = "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";

interface CredentialList {
  id: string;
  name: string;
  entries: { id: string; preview: string; endpoint?: string; group?: string; last_test?: TestResult }[];
  needs_endpoint?: boolean;
  provider_keys: string[];
  connection_ids?: string[];
  default_endpoint?: string;
  fields: { key: string; label: string; secret: boolean }[];
  environment: string[];
  environment_variables: string[];
}

const credentialSections = [
  { title: "LLM", providers: [...llmProviders.values()] },
  { title: "Search and web data", providers: ["Google", "SerpApi", "DataForSEO", "Ahrefs", "Semrush", "Apify"] },
  { title: "Social platforms", providers: ["Bluesky", "Instagram", "Reddit", "X / Twitter"] },
];

function groupCredentialLists(lists: CredentialList[]) {
  const byProvider = new Map<string, CredentialList[]>();
  for (const list of lists) {
    const [provider] = list.name.split(" · ", 1);
    if (!byProvider.has(provider)) byProvider.set(provider, []);
    byProvider.get(provider)!.push(list);
  }
  const sections: [string, CredentialList[]][] = [];
  for (const { title, providers } of credentialSections) {
    const rows = providers.flatMap(provider => {
      const entries = byProvider.get(provider) ?? [];
      byProvider.delete(provider);
      return entries;
    });
    if (rows.length) sections.push([title, rows]);
  }
  const other = [...byProvider.values()].flat();
  if (other.length) sections.push(["Other providers", other]);
  return sections;
}

function CredentialTest({ group, id, result }: { group: string; id: string; result?: TestResult }) {
  const qc = useQueryClient();
  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean }>(`/integrations/credential-lists/${encodeURIComponent(group)}/${encodeURIComponent(id)}/test`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["credential-lists"] }),
  });
  let status = "Untested";
  if (test.isPending) status = "Testing…";
  else if (test.isError) status = "Could not run test";
  else if (result) status = result.ok ? "verified" : "failed";
  const color = test.isPending ? "text-muted-foreground" : result?.ok && !test.isError ? "text-emerald-600 dark:text-emerald-400"
    : test.isError || result ? "text-destructive" : "text-muted-foreground";
  return <>
    <span role="status" data-tooltip={result && new Date(result.checked_at).toLocaleString()} className={color}>{status}</span>
    <Button size="sm" variant="outline" className={revealActions} disabled={test.isPending} onClick={() => test.mutate()}>Test</Button>
  </>;
}

function AddCredential({ group, refresh }: { group: CredentialList; refresh: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const needsEndpoint = group.id === "OpenAI-compatible API";
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const add = useMutation({
    mutationFn: (form: FormData) => api.post(`/integrations/credential-lists/${encodeURIComponent(group.id)}`, {
      credentials: Object.fromEntries(group.fields.map(field => [field.key, form.get(field.key)])),
      ...(needsEndpoint && { endpoint: form.get("endpoint") }),
    }),
    onSuccess: async () => { await refresh(); close(); },
  });
  if (!open) return <Button ref={trigger} size="sm" variant="link" className="flex w-fit px-0"
    onClick={() => { add.reset(); setOpen(true); }}>Add</Button>;
  return <form aria-label={`Add credential for ${group.name}`} className="space-y-1" onSubmit={event => {
    event.preventDefault();
    if (!add.isPending) add.mutate(new FormData(event.currentTarget));
  }} onKeyDown={event => { if (event.key === "Escape" && !add.isPending) close(); }}>
    <fieldset disabled={add.isPending} className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      {needsEndpoint && <Input type="url" name="endpoint" aria-label="Endpoint" placeholder="Endpoint URL"
        required autoFocus className="h-8 min-w-0 flex-[1_1_12rem]" />}
      {group.fields.map((field, index) => {
        const Control = field.secret ? PasswordInput : Input;
        return <div key={field.key} className="min-w-0 flex-[1_1_10rem]"><Control name={field.key} aria-label={field.label}
          placeholder={field.label} required autoFocus={!needsEndpoint && index === 0} autoComplete="off" className="h-8" /></div>;
      })}
      <Button size="sm" type="button" variant="ghost" onClick={close}>Cancel</Button>
      <Button size="sm" type="submit">Save</Button>
    </fieldset>
    <ErrorBox error={add.error} />
  </form>;
}

const surfaceLabels: Record<string, string> = {
  google_ai_overview: "AI Overview", google_ai_mode: "AI Mode", google_gemini: "Gemini", bing_copilot: "Copilot",
};

type Config = Record<string, unknown>;
interface ConfigurationChange { provider_key: string; connection_id?: string; config: Config }

function ProviderConfiguration({ group, refresh, close }: { group: CredentialList; refresh: () => Promise<unknown>; close: () => void }) {
  const providers = useQuery({ queryKey: ["providers"], queryFn: () => api.get<{ providers: ProviderMeta[] }>("/integrations/providers") });
  const connections = useQuery({ queryKey: ["connections"], queryFn: () => api.get<Connection[]>("/integrations/connections") });
  const [drafts, setDrafts] = useState<Record<string, Config>>({});
  const [addingSurface, setAddingSurface] = useState(false);
  const save = useMutation({
    mutationFn: (changes: ConfigurationChange[]) => api.put("/integrations/configurations", changes),
    onSuccess: async () => { await refresh(); close(); },
  });
  if (providers.error || connections.error) return <ErrorBox error={providers.error || connections.error} />;
  if (!providers.data || !connections.data) return <Loading />;
  const items = providers.data.providers.filter(p => group.provider_keys.includes(p.key))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
  const sections = items.flatMap(provider => {
    const existing = connections.data.filter(c => c.provider_key === provider.key && (!group.connection_ids || group.connection_ids.includes(c.id)));
    const forms: (Connection | undefined)[] = [...existing];
    const surfaces = provider.key === "serpapi_ai";
    if (!forms.length || (surfaces && addingSurface)) forms.push(undefined);
    return forms.map(conn => {
      const key = conn?.id ?? provider.key;
      const heading = surfaces ? "AI surfaces" : shortName(cleanProviderName(provider.display_name), provider.vendor, items.length);
      const fields = provider.config_fields;
      const initial = Object.fromEntries(fields.map(f => [f.key, conn?.config[f.key] ?? f.default]));
      const config = { ...initial, ...drafts[key] };
      const surface = String(config.surface || "google_ai_overview");
      const detail = (surfaces && conn && (surfaceLabels[surface] || surface)) || conn?.config.base_url || (forms.length > 1 && conn?.display_name);
      return { provider, conn, key, heading, fields, initial, config, detail,
        canAdd: surfaces && !!conn && conn === existing[existing.length - 1] && !addingSurface,
        canCancel: surfaces && !conn && addingSurface };
    });
  });
  return <form onSubmit={event => {
    event.preventDefault();
    const changes = sections.flatMap(({ key, provider, conn, config, canCancel }) => {
      const edits = drafts[key];
      if (conn ? !edits || !Object.keys(edits).length : !edits && sections.length > 1 && !canCancel) return [];
      return [{ provider_key: provider.key, connection_id: conn?.id, config: conn ? edits : config }];
    });
    if (changes.length) save.mutate(changes);
    else close();
  }}>
    <fieldset disabled={save.isPending}>
      {group.id === "Apify" && <p className="mb-3 text-sm text-muted-foreground">
        Apify runs only when a configured primary fails to fetch backlinks or LinkedIn posts.
      </p>}
      {sections.map(({ key, conn, heading, detail, fields, initial, config, canAdd, canCancel }) => <section key={key} className="min-w-0 space-y-3 border-t py-4">
        <h3 className="font-semibold">{heading}</h3>
        {detail && <p className="break-all text-xs text-muted-foreground">{String(detail)}</p>}
        {!conn && sections.length > 1 && !canCancel && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!drafts[key]} onChange={event => {
            const checked = event.target.checked;
            setDrafts(previous => {
              const next = { ...previous };
              if (checked) next[key] = {};
              else delete next[key];
              return next;
            });
          }} />Enable {heading}
        </label>}
        <ConfigFieldInputs fields={fields} config={config} onChange={next =>
          setDrafts(previous => ({ ...previous, [key]: Object.fromEntries(Object.entries(next).filter(([field, value]) => initial[field] !== value)) }))} />
        {canAdd && <Button type="button" size="sm" variant="link" className="px-0" onClick={() => setAddingSurface(true)}>Add surface</Button>}
        {canCancel && <Button type="button" size="sm" variant="ghost" onClick={() => {
          setAddingSurface(false);
          setDrafts(previous => { const next = { ...previous }; delete next[key]; return next; });
        }}>Cancel surface</Button>}
      </section>)}
      <ErrorBox error={save.error} />
      <div className="flex justify-end gap-2 border-t pt-4">
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button><Button type="submit">Save</Button>
      </div>
    </fieldset>
  </form>;
}

export function ProvidersPage() {
  const qc = useQueryClient();
  const lists = useQuery({ queryKey: ["credential-lists"], queryFn: () => api.get<CredentialList[]>("/integrations/credential-lists") });
  const providers = useQuery({ queryKey: ["providers"], queryFn: () => api.get<{ providers: ProviderMeta[] }>("/integrations/providers") });
  const listedKeys = new Set(lists.data?.flatMap(group => group.provider_keys));
  const bundled: CredentialList[] = (providers.data?.providers ?? [])
    .filter(p => !listedKeys.has(p.key) && !p.credential_fields.length && p.config_fields.length
      && !["google_search_console", "google_analytics_4", "bing_webmaster"].includes(p.key) && p.vendor !== "Custom JSON API")
    .map(p => ({ id: p.key, name: p.display_name, provider_keys: [p.key], entries: [], fields: [], environment: [], environment_variables: [] }));
  const groups = [...(lists.data ?? []), ...bundled];
  const filters = useColumnFilters<CredentialList>();
  const filteredGroups = filters.apply(groups, {
    provider: row => row.name,
    environment: row => (row.environment_variables ?? row.environment).join(" "),
    credentials: row => row.entries.map(e => [e.endpoint, e.preview, e.last_test ? e.last_test.ok ? "verified" : "failed" : "untested"].join(" ")).join(" "),
  });
  const [configuring, setConfiguring] = useState<string | null>(null);
  const activeGroup = groups.find(group => group.id === configuring);
  const [deleting, setDeleting] = useState<{ group: string; id: string; name: string; preview: string } | null>(null);
  const refresh = () => Promise.all(["credential-lists", "providers", "connections", "llm-settings", "llm-models", "analyst-options", "job-catalog"].map(key => qc.invalidateQueries({ queryKey: [key] })));
  const remove = useMutation({
    mutationFn: ({ group, id }: { group: string; id: string }) => api.delete(`/integrations/credential-lists/${encodeURIComponent(group)}/${id}`),
    onSuccess: () => { setDeleting(null); return refresh(); },
  });
  return <>
    <PageHeader title="Providers" info="Saved credentials override environment variables and rotate with each use." />
    <ErrorBox error={lists.error || providers.error} />
    {lists.isLoading && <Loading />}
    {lists.data && <Table><THead><TR><TH>Provider {filters.control("provider", "Provider")}</TH>
      <TH>Environment variables {filters.control("environment", "Environment variables")}</TH>
      <TH>Credentials {filters.control("credentials", "Credentials")}</TH><TH className="w-px text-right">Configuration</TH></TR></THead>
      {groupCredentialLists(filteredGroups).map(([title, rows]) => <TBody key={title} aria-label={title}>
        <TR><TH scope="rowgroup" colSpan={4} className="h-12 border-y border-border bg-muted font-semibold text-foreground dark:bg-card">
          <div className="flex min-h-12 items-center justify-between gap-2">{title}{title === "LLM" && <LlmSettings />}</div>
        </TH></TR>
        {rows.map(group => <TR key={group.id} className={!group.environment.length && !group.entries.length ? "opacity-60" : undefined}>
          <TD className="align-top font-medium"><ProviderLabel id={group.id} name={group.name} brand={group.name.split(" · ", 1)[0]} /></TD>
          <TD className="align-top">
            {(group.environment_variables ?? group.environment).map(name => {
              const set = group.environment.includes(name);
              return <div key={name} data-tooltip={set ? "Environment variable set" : "Environment variable unset"}
                className="flex items-center gap-1.5 text-xs">
                <code className={set ? "break-all" : "break-all text-muted-foreground"}>{name}</code>
                {set && <Check aria-label="Environment variable set" role="img" className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />}
              </div>;
            })}
            {!group.environment_variables?.length && !group.environment.length && <span className="text-muted-foreground">—</span>}
          </TD>
          <TD className="space-y-2">
            {!!group.entries.length && <ol className="list-decimal space-y-1 pl-5 text-xs tabular-nums">
              {group.entries.map(entry => <li key={`${entry.group ?? group.id}/${entry.id}`} className="group">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-0">{entry.endpoint && <div className="break-all text-muted-foreground">{entry.endpoint}</div>}
                    <code className="break-all">{entry.preview}</code>
                  </div>
                  <CredentialTest group={entry.group ?? group.id} id={entry.id} result={entry.last_test} />
                  <Button size="icon" variant="ghost" data-tooltip="Delete credential" aria-label="Delete credential"
                    className={`h-7 w-7 shrink-0 ${revealActions}`}
                    disabled={remove.isPending} onClick={() => {
                      remove.reset();
                      setDeleting({ group: entry.group ?? group.id, id: entry.id, name: group.name, preview: entry.preview });
                    }}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </li>)}
            </ol>}
            {group.needs_endpoint ? <Button size="sm" variant="link" className="px-0" onClick={() => setConfiguring(group.id)}>Configure endpoint</Button> :
             group.fields.length ? <AddCredential group={group} refresh={refresh} /> : <span className="text-muted-foreground">—</span>}
          </TD>
          <TD className="text-right align-top">{title !== "LLM" && <Button size="icon" variant="ghost" data-tooltip={`Configure ${group.name}`} aria-label={`Configure ${group.name}`}
            onClick={() => setConfiguring(group.id)}><Settings aria-hidden="true" className="h-4 w-4" /></Button>}</TD>
        </TR>)}
      </TBody>)}
      {!filteredGroups.length && <TBody><TR><TD colSpan={4} className="text-center text-muted-foreground">No matching providers.</TD></TR></TBody>}
    </Table>}
    <Dialog open={!!activeGroup} onOpenChange={open => { if (!open) setConfiguring(null); }}>
      {activeGroup && <DialogContent title={`Configure ${activeGroup.name}`}
        drawer>
        <ProviderConfiguration key={activeGroup.id} group={activeGroup} refresh={refresh} close={() => setConfiguring(null)} />
      </DialogContent>}
    </Dialog>
    <Dialog open={!!deleting} onOpenChange={open => { if (!open) setDeleting(null); }}>
      {deleting && <DialogContent title={`Delete credential for ${deleting.name}?`} description={`This will permanently remove ${deleting.preview}.`}
        onOpenAutoFocus={event => { event.preventDefault(); document.getElementById("cancel-delete-credential")?.focus(); }}>
        <ErrorBox error={remove.error} />
        <div className="flex justify-end gap-2">
          <Button id="cancel-delete-credential" variant="outline" onClick={() => setDeleting(null)}>Cancel</Button>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(deleting)}>Delete</Button>
        </div>
      </DialogContent>}
    </Dialog>
  </>;
}
