import { LocaleSelect } from "@/components/LocaleSelect";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Brand } from "@/lib/api";
import { useDomains, useBrand, useBrandId } from "@/hooks/useBrand";
import { ErrorBox, Loading, PageHeader } from "@/components/ui/misc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/input";
import { RevenueModelCard } from "@/components/RevenueModel";
import { BrandLogoEditor } from "@/components/BrandLogo";

export function SettingsPage() {
  const pid = useBrandId();
  const qc = useQueryClient();
  const { data: brand, isLoading } = useBrand();
  const { data: domains, error: domainsError } = useDomains();
  const primary = domains?.find(d => d.role === "primary");
  const [form, setForm] = useState<Partial<Brand> & { aliases?: string; website?: string } | null>(null);
  const f = form ?? { ...brand, website: primary?.base_url ?? "", aliases: brand?.brand_aliases.join(", ") };
  const save = useMutation({ mutationFn: () => api.patch<Brand>(`/brands/${pid}`, { website_url: f.website && f.website !== primary?.base_url ? f.website : undefined, name: f.brand_name, brand_name: f.brand_name, description: f.description, default_country: f.default_country, default_language: f.default_language, brand_aliases: (f.aliases ?? "").split(",").map((s) => s.trim()).filter(Boolean) }), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ["domains", pid] }); setForm(null); qc.invalidateQueries({ queryKey: ["brand", pid] }); qc.invalidateQueries({ queryKey: ["brands"] }); } });
  const delBrand = useMutation({ mutationFn: () => api.delete(`/brands/${pid}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["brands"] }); window.location.href = "/"; } });
  if (domainsError) return <ErrorBox error={domainsError} />;
  if (isLoading || !brand || !domains) return <Loading />;
  return (
    <div>
      <PageHeader title="Settings" />
      <div className="grid gap-8 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Brand</CardTitle></CardHeader><CardContent className="space-y-5">
          <Field label="Logo"><BrandLogoEditor brand={brand} /></Field>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Field label="Name"><Input required value={f.brand_name ?? ""} onChange={(e) => setForm({ ...f, brand_name: e.target.value })} /></Field>
            <Field label="Website URL"><Input type="url" required={!!primary} placeholder="https://example.com" value={f.website ?? ""} onChange={e => setForm({ ...f, website: e.target.value })} /></Field>
            <Field label="Aliases" help="Separate alternate names or spellings with commas."><Input value={f.aliases ?? ""} onChange={(e) => setForm({ ...f, aliases: e.target.value })} /></Field>
            <Field label="Description" help="Used by the AI analyst."><Textarea rows={3} value={f.description ?? ""} onChange={(e) => setForm({ ...f, description: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3"><LocaleSelect kind="country" value={f.default_country} onChange={value => setForm({ ...f, default_country: value })} /><LocaleSelect kind="language" value={f.default_language} onChange={value => setForm({ ...f, default_language: value })} /></div>
            <ErrorBox error={save.error} /><Button type="submit" disabled={save.isPending}>Save</Button>
          </form>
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
          <Button type="submit" disabled={saveBudget.isPending}>Save</Button>
        </form>
        <label className="flex items-center gap-2 pt-2 text-sm"><input type="checkbox" checked={digest} onChange={(e) => { setDigest(e.target.checked); saveDigest.mutate(e.target.checked); }} /> Email members a weekly summary (Mondays)</label>
      </CardContent>
    </Card>
  );
}
