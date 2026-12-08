import { Check, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { llmProviders } from "@/lib/llm-providers";
import { api } from "@/lib/api";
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
  fields: { key: string; label: string; secret: boolean }[];
  environment: string[];
  environment_variables: string[];
}

const credentialSections = [
  { title: "LLM", providers: [...llmProviders.values()] },
  { title: "Search and web data", providers: ["Ahrefs", "Apify", "DataForSEO", "Google", "Semrush", "SerpApi"] },
  { title: "Social platforms", providers: ["Bluesky", "X / Twitter"] },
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
    <span role="status" title={result && new Date(result.checked_at).toLocaleString()} className={color}>{status}</span>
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
  if (!open) return <Button ref={trigger} size="sm" variant="outline" className="ml-auto flex w-fit"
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

export function CredentialsPage() {
  const qc = useQueryClient();
  const lists = useQuery({ queryKey: ["credential-lists"], queryFn: () => api.get<CredentialList[]>("/integrations/credential-lists") });
  const [deleting, setDeleting] = useState<{ group: string; id: string; name: string; preview: string } | null>(null);
  const refresh = () => Promise.all(["credential-lists", "providers", "connections"].map(key => qc.invalidateQueries({ queryKey: [key] })));
  const remove = useMutation({
    mutationFn: ({ group, id }: { group: string; id: string }) => api.delete(`/integrations/credential-lists/${encodeURIComponent(group)}/${id}`),
    onSuccess: () => { setDeleting(null); return refresh(); },
  });
  return <>
    <PageHeader title="Credentials" info="Saved credentials take priority over environment variables. Multiple saved credentials rotate between provider uses." />
    <ErrorBox error={lists.error} />
    {lists.isLoading && <Loading />}
    {lists.data && <Table><THead><TR><TH>Provider</TH><TH>Environment variables</TH><TH>Credentials</TH></TR></THead>
      {groupCredentialLists(lists.data).map(([title, rows]) => <TBody key={title} aria-label={title}>
        <TR><TH scope="rowgroup" colSpan={3} className="h-8 border-y border-border bg-muted font-semibold text-foreground dark:bg-card">{title}</TH></TR>
        {rows.map(group => <TR key={group.id}>
          <TD className="align-top font-medium">{group.name}</TD>
          <TD className="align-top">
            {(group.environment_variables ?? group.environment).map(name => {
              const set = group.environment.includes(name);
              return <div key={name} title={set ? "Environment variable set" : "Environment variable unset"}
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
                  <Button size="icon" variant="ghost" title="Delete credential" aria-label="Delete credential"
                    className={`h-7 w-7 shrink-0 ${revealActions}`}
                    disabled={remove.isPending} onClick={() => {
                      remove.reset();
                      setDeleting({ group: entry.group ?? group.id, id: entry.id, name: group.name, preview: entry.preview });
                    }}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </li>)}
            </ol>}
            {group.needs_endpoint ? <Link className="text-sm text-primary underline" to="/integrations">Configure endpoint</Link> :
            <AddCredential group={group} refresh={refresh} />}
          </TD>
        </TR>)}
      </TBody>)}
    </Table>}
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
