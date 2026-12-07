import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { BatchActions } from "@/components/ui/batch-actions";
import { LocaleSelect } from "@/components/LocaleSelect";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Domain, type Brand } from "@/lib/api";
import { useDomains, useBrand, useBrandId } from "@/hooks/useBrand";
import { ErrorBox, InfoHint, Loading, PageHeader } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Label, Textarea } from "@/components/ui/input";
import { RevenueModelCard } from "@/components/RevenueModel";
import { BrandLogoEditor } from "@/components/BrandLogo";

export function SettingsPage() {
  const pid = useBrandId();
  const qc = useQueryClient();
  const { data: brand, isLoading } = useBrand();
  const { data: domains } = useDomains();
  const [form, setForm] = useState<Partial<Brand> & { aliases?: string } | null>(null);
  const f = form ?? { ...brand, aliases: brand?.brand_aliases.join(", ") };
  const save = useMutation({ mutationFn: () => api.patch<Brand>(`/brands/${pid}`, { name: f.brand_name, brand_name: f.brand_name, description: f.description, default_country: f.default_country, default_language: f.default_language, brand_aliases: (f.aliases ?? "").split(",").map((s) => s.trim()).filter(Boolean) }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["brand", pid] }); qc.invalidateQueries({ queryKey: ["brands"] }); } });
  const [url, setUrl] = useState("");
  const addDomain = useMutation({ mutationFn: () => api.post<Domain>(`/brands/${pid}/domains`, { url, role: "primary" }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["domains", pid] }); setUrl(""); } });
  const delDomain = useMutation({ mutationFn: (id: string) => api.delete(`/brands/${pid}/domains/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ["domains", pid] }) });
  const delBrand = useMutation({ mutationFn: () => api.delete(`/brands/${pid}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["brands"] }); window.location.href = "/"; } });
  const primaryDomains = (domains ?? []).filter((domain) => domain.role === "primary");
  if (isLoading || !brand) return <Loading />;
  return (
    <div>
      <PageHeader title="Settings" />
      <div className="grid gap-8 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Brand</CardTitle></CardHeader><CardContent className="space-y-5">
          <Field label="Brand logo"><BrandLogoEditor brand={brand} /></Field>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Field label="Brand name"><Input required value={f.brand_name ?? ""} onChange={(e) => setForm({ ...f, brand_name: e.target.value })} /></Field>
            <Field label="Brand aliases (comma separated)"><Input value={f.aliases ?? ""} onChange={(e) => setForm({ ...f, aliases: e.target.value })} /></Field>
            <Field label="Description (used by the AI analyst)"><Textarea rows={3} value={f.description ?? ""} onChange={(e) => setForm({ ...f, description: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3"><LocaleSelect kind="country" value={f.default_country} onChange={value => setForm({ ...f, default_country: value })} /><LocaleSelect kind="language" value={f.default_language} onChange={value => setForm({ ...f, default_language: value })} /></div>
            <ErrorBox error={save.error} /><Button type="submit" disabled={save.isPending}>Save</Button>
          </form>
          <div className="border-t pt-4">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5"><Label>Website URLs</Label><InfoHint label="Website URLs explanation" hover>Add every website owned by this brand. Competitor websites are managed under Competitors.</InfoHint></div>
              <RowSelection rows={primaryDomains} rowKey={r => r.id}><div className="space-y-2">
                <><label className="inline-flex items-center gap-2 text-xs"><SelectAllRows />Select all</label> <BatchActions rows={primaryDomains} actions={[{ label: "Remove", confirm: true, run: row => delDomain.mutateAsync(row.id) }]} /></>
                {primaryDomains.map((domain) => (
                  <div key={domain.id} className="flex items-center gap-2"><SelectRow row={domain} label={domain.hostname} />
                    <Input value={domain.base_url} readOnly />
                    <Button type="button" size="sm" variant="ghost" onClick={() => delDomain.mutate(domain.id)}>Remove</Button>
                  </div>
                ))}
                <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); addDomain.mutate(); }}>
                  <Input type="url" required placeholder="https://www.example.com" value={url} onChange={(event) => setUrl(event.target.value)} />
                  <Button type="submit" disabled={addDomain.isPending}>Add</Button>
                </form>
              </div></RowSelection>
            </div>
            <ErrorBox error={addDomain.error || delDomain.error} />
          </div>
        </CardContent></Card>
        <RevenueModelCard pid={pid} />
        <UsageBudgetCard pid={pid} settings={brand.settings as Record<string, any>} />
        <Card>
          <CardHeader><CardTitle>Danger zone</CardTitle></CardHeader>
          <CardContent><Button variant="destructive" onClick={() => { if (confirm("Delete this brand and all its data?")) delBrand.mutate(); }}>Delete brand</Button></CardContent>
        </Card>
      </div>
    </div>
  );
}

interface Usage { tokens_this_month: number; budget: number; budget_used_pct: number | null; by_provider: { provider_key: string; tokens: number; calls: number }[]; by_operation: { operation: string; tokens: number }[]; monthly_tokens: { month: string; tokens: number }[] }

function UsageBudgetCard({ pid, settings }: { pid: string; settings: Record<string, any> }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["usage", pid], queryFn: () => api.get<Usage>(`/brands/${pid}/usage`) });
  const [budget, setBudget] = useState<string>("");
  const [digest, setDigest] = useState<boolean>(settings?.digest_enabled !== false);
  const saveBudget = useMutation({ mutationFn: () => api.put(`/brands/${pid}/usage/budget`, { monthly_token_budget: Number(budget || 0) }), onSuccess: () => qc.invalidateQueries({ queryKey: ["usage", pid] }) });
  const saveDigest = useMutation({ mutationFn: (on: boolean) => api.patch(`/brands/${pid}`, { settings: { ...settings, digest_enabled: on } }), onSuccess: () => qc.invalidateQueries({ queryKey: ["brand", pid] }) });
  const budgetValue = budget !== "" ? Number(budget) : (data?.budget ?? 0);
  const pct = data?.budget_used_pct;
  return (
    <Card>
      <CardHeader><CardTitle info="AI tokens spent this month on visibility sampling, the analyst and content writing. Set a monthly cap for this brand; 0 means unlimited.">AI usage & budget</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <div>
          <div className="flex items-baseline justify-center gap-1.5 p-3 text-center"><span className="text-2xl font-semibold tabular-nums">{(data?.tokens_this_month ?? 0).toLocaleString()}</span><span className="text-sm text-muted-foreground">tokens / this month</span></div>
        </div>
        {pct != null && <div className="h-2 w-full rounded bg-slate-100 dark:bg-slate-800 overflow-hidden"><div className={"h-2 " + (pct >= 1 ? "bg-red-500" : pct >= 0.8 ? "bg-amber-500" : "bg-primary")} style={{ width: `${Math.min(100, pct * 100)}%` }} /></div>}
        <form className="flex gap-2 items-end" onSubmit={(e) => { e.preventDefault(); saveBudget.mutate(); }}>
          <Field label="Monthly token budget (0 = unlimited)"><Input type="number" min={0} step={1000} value={budget} placeholder={String(budgetValue)} onChange={(e) => setBudget(e.target.value)} /></Field>
          <Button type="submit" disabled={saveBudget.isPending}>Save budget</Button>
        </form>
        <label className="flex items-center gap-2 pt-2 text-sm"><input type="checkbox" checked={digest} onChange={(e) => { setDigest(e.target.checked); saveDigest.mutate(e.target.checked); }} /> Email members a weekly summary (Mondays)</label>
      </CardContent>
    </Card>
  );
}
