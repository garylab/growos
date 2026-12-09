import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Connection, type ProviderMeta } from "@/lib/api";
import { ErrorBox, Spinner } from "@/components/ui/misc";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, Input, PasswordInput, Select, Textarea } from "@/components/ui/input";
import { TimeAgo } from "@/components/ui/time";

export interface TestResult { ok: boolean; message: string }
export type ConfigField = ProviderMeta["config_fields"][number];

export const cleanProviderName = (name: string) => name === "Any OpenAI-compatible API" ? "OpenAI-compatible API" : name;

/**
 * Whether a field applies, given what the rest of the form currently says.
 *
 * A provider that is a blank slate — a custom JSON endpoint — needs different fields depending on what it was
 * pointed at, and showing every field for every job would be one long form in which most boxes are irrelevant and
 * nothing marks which. Hidden fields keep their values: switching back restores what was typed.
 */
export function visible(showIf: Record<string, unknown> | undefined, config: Record<string, unknown>): boolean {
  if (!showIf || !Object.keys(showIf).length) return true;
  return Object.entries(showIf).every(([key, want]) => {
    const current = String(config[key] ?? "");
    return Array.isArray(want) ? want.map(String).includes(current) : String(want) === current;
  });
}

/** The provider's non-secret settings as form fields. Shared by the connection form and a brand's overrides. */
export function ConfigFieldInputs({ fields, config, onChange }: { fields: ConfigField[]; config: Record<string, unknown>; onChange: (next: Record<string, unknown>) => void }) {
  return <>
    {fields.filter((f) => visible(f.show_if, config)).map((f) => (
      <Field key={f.key} label={f.label} help={f.help}>
        {f.type === "boolean" ? <input aria-label={f.label} type="checkbox" checked={!!config[f.key]} onChange={(e) => onChange({ ...config, [f.key]: e.target.checked })} />
          : f.type === "select" ? <Select aria-label={f.label} value={String(config[f.key] ?? "")} onChange={(e) => onChange({ ...config, [f.key]: e.target.value })}>{f.options.map((o) => <option key={o}>{o}</option>)}</Select>
          : f.type === "textarea" || f.key === "feeds" ? <Textarea aria-label={f.label} rows={4} value={String(config[f.key] ?? "")} onChange={(e) => onChange({ ...config, [f.key]: e.target.value })} placeholder={f.key === "feeds" ? "https://news.google.com/rss/search?q=%22Your+Brand%22\nhttps://example.com/blog/feed" : undefined} />
          : <Input aria-label={f.label} type={f.type === "number" ? "number" : "text"} step="any" value={String(config[f.key] ?? "")} onChange={(e) => onChange({ ...config, [f.key]: f.type === "number" ? Number(e.target.value) : e.target.value })} />}
      </Field>
    ))}
  </>;
}

export function ConnectionDiagnostics({ conn, result, pending }: { conn?: Connection; result?: TestResult; pending?: boolean }) {
  const creds = Object.entries(conn?.credential_preview ?? {}).filter(([, value]) => value);
  const config = Object.entries(conn?.config ?? {}).filter(([key]) => key !== "feeds");
  const detail = result?.message || conn?.last_error;
  const bad = result ? !result.ok : !!conn?.last_error;
  const tone = result?.ok ? "text-emerald-700 dark:text-emerald-300" : bad ? "text-red-700 dark:text-red-300" : "text-muted-foreground";
  return (
    <div className="space-y-2 rounded-md bg-slate-50 p-3 text-xs dark:bg-slate-800/60">
      <div className="font-medium">Connection log</div>
      {pending ? <div className="flex items-center gap-2 text-muted-foreground"><Spinner className="h-3.5 w-3.5" /> Testing connection…</div> : detail ? (
        <div><div className={cn("font-medium", tone)}>{result ? (result.ok ? "Test passed" : "Test failed") : "Last error"}</div><div className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-snug">{detail}</div></div>
      ) : <div className="text-muted-foreground">No test result yet.</div>}
      {conn && <>
        <div><span className="font-medium">Credentials:</span> <span className="break-words font-mono text-[11px] text-muted-foreground">{creds.map(([key, value]) => `${key}: ${value}`).join(" · ") || "none"}</span></div>
        {!!config.length && <div><span className="font-medium">Config:</span> <span className="break-words font-mono text-[11px] text-muted-foreground">{config.map(([key, value]) => `${key}=${String(value)}`).join(" · ")}</span></div>}
        {conn.last_checked_at && <div className="text-muted-foreground">Checked <TimeAgo value={conn.last_checked_at} />.</div>}
      </>}
    </div>
  );
}

export function ConnectionForm({ provider, conn, onDone }: {
  provider: ProviderMeta; conn?: Connection; onDone: () => void;
}) {
  const qc = useQueryClient();
  const [creds, setCreds] = useState<Record<string, string>>({});
  const serviceAccount = !conn && (provider.key === "google_search_console" || provider.key === "google_analytics_4");
  const fields = serviceAccount ? [] : provider.config_fields;
  const credentialFields = provider.credential_fields.filter(f => serviceAccount ? f.key === "service_account_json" : !provider.vendor_slots?.[f.key]);
  const [validation, setValidation] = useState("");
  const ready = !serviceAccount || !!creds.service_account_json?.trim();
  function validate() {
    if (!serviceAccount) return true;
    try {
      const key = JSON.parse(creds.service_account_json);
      if (key?.type === "service_account" && key.client_email && key.private_key && key.token_uri) return true;
    } catch { /* Display the same message for malformed and incomplete keys. */ }
    setValidation("Paste the complete service account key JSON downloaded from Google Cloud.");
    return false;
  }
  const [config, setConfig] = useState<Record<string, unknown>>(() => serviceAccount ? { auth_mode: "service_account" } : Object.fromEntries(fields.map(f => [f.key, conn?.config[f.key] ?? f.default])));
  const save = useMutation({
    mutationFn: () => conn
      ? api.patch(`/integrations/connections/${conn.id}`, { config, credentials: creds })
      : api.post("/integrations/connections", { provider_key: provider.key, credentials: creds, config }),
    onSuccess: onDone,
  });
  const remove = useMutation({
    mutationFn: (field: string) => api.delete(`/integrations/connections/${conn!.id}/credentials/${field}`),
    onSuccess: onDone,
  });
  const test = useMutation({
    mutationFn: async () => {
      if (serviceAccount) {
        const checks = await Promise.all(["google_search_console", "google_analytics_4"].map(key =>
          api.post<TestResult>(`/integrations/providers/${key}/test`, { connection_id: null, credentials: creds, config })));
        return { ok: checks.every(check => check.ok), message: checks.map(check => check.message).join(" ") };
      }
      return !provider.requires_connection && !conn
      ? api.post<TestResult>(`/integrations/providers/${provider.key}/check`)
      : api.post<TestResult>(`/integrations/providers/${provider.key}/test`, { connection_id: conn?.id ?? null, credentials: creds, config });
    },
    onSuccess: () => conn && qc.invalidateQueries({ queryKey: ["connections"] }),
  });
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready && validate()) save.mutate(); }}>
      {credentialFields.map((f) => {
        // A credential the deployment supplies from the environment is not something to demand here: drop the
        // required marker and name the variable, so a blank field reads as deliberate rather than unfinished.
        const envVar = provider.env_credentials?.[f.key];
        const help = f.help
          + (envVar ? ` This server sets ${envVar}, so leaving this blank uses that key.` : "")
          + (conn?.credential_preview[f.key] ? ` Current: ${conn.credential_preview[f.key]} (leave blank to keep)` : "");
        return (
        <Field key={f.key} label={`${f.label}${f.required && !envVar ? " *" : ""}`} help={help}>
          {f.key.endsWith("_json") ? <Textarea rows={4} aria-label={f.label} autoComplete="off" spellCheck={false} value={creds[f.key] ?? ""} onChange={(e) => { setValidation(""); test.reset(); setCreds({ ...creds, [f.key]: e.target.value }); }} /> : f.secret ? <PasswordInput autoComplete="off" value={creds[f.key] ?? ""} onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })} /> : <Input type="text" autoComplete="off" value={creds[f.key] ?? ""} onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })} />}
          {conn?.credential_preview[f.key] && !conn.credential_preview[f.key].startsWith("from ") &&
            <Button type="button" size="sm" variant="outline" disabled={remove.isPending}
              onClick={() => { if (window.confirm(`Remove the saved ${f.label} for this connection?`)) remove.mutate(f.key); }}>Remove override</Button>}
        </Field>);
      })}
      <ConfigFieldInputs fields={fields} config={config} onChange={setConfig} />
      {serviceAccount ? <>
        {validation && <p role="alert" className="text-sm text-destructive">{validation}</p>}
        {test.data && <p role="status" className={test.data.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>{test.data.message}</p>}
      </> : <ConnectionDiagnostics conn={conn} result={test.data} pending={test.isPending} />}
      <ErrorBox error={test.error} />
      <ErrorBox error={save.error || remove.error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={!ready || save.isPending || test.isPending}>Save</Button>
        <Button type="button" variant="outline" onClick={() => { if (validate()) test.mutate(); }} disabled={!ready || save.isPending || test.isPending}>{test.isPending ? "Testing…" : "Test"}</Button>
      </div>
    </form>
  );
}
