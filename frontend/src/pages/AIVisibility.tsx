import { useNumericSort } from "@/components/ui/numeric-sort";
import { HeaderFilter, useColumnFilters } from "@/components/ui/header-filter";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BrandLink as Link } from "@/components/BrandLink";
import { Plus } from "lucide-react";
import { api, type Competitor, type Prompt } from "@/lib/api";
import { useCompetitors, useBrand, useBrandId } from "@/hooks/useBrand";
import { useActiveTab } from "@/hooks/useTabRoute";
import { useBrandAccess } from "@/hooks/useBrandAccess";
import { GEO_TABS } from "@/lib/nav";
import { EmptyState, ErrorBox, InfoHint, Loading, Metric, PageHeader } from "@/components/ui/misc";
import { Pagination, usePaged } from "@/components/ui/pagination";
import { TimeSeriesChart } from "@/components/ui/timeseries-chart";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { SearchBox } from "@/components/ui/search-box";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { delta, fmtInt, fmtPct } from "@/lib/utils";
import { fmtRelative } from "@/lib/time";
import { TimeAgo } from "@/components/ui/time";
import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";

interface PromptRow { prompt_id: string; prompt: string; intent: string | null; topic: string | null; provider: string; samples: number; grounded_samples: number; answer_shown: number; brand_mention_rate: number; brand_mention_rate_when_shown: number | null; brand_avg_position: number | null; own_domain_cited_rate: number; competitors: Record<string, { rate: number; avg_position: number | null }>; top_cited_domains: [string, number][]; models: string[] }
interface Summary { run_id: string | null; observed_at: string | null; samples: number; prompts?: number; providers: string[]; brand_mention_rate: number | null; answer_shown_rate?: number | null; own_domain_cited_rate: number | null; competitors: Record<string, number> }
interface Visibility { summary: Summary; previous: Summary | null; by_prompt: PromptRow[]; methodology: Record<string, string> }
interface Observation { id: string; prompt_id: string; run_id: string; sample_index: number; provider_key: string; model: string; model_version: string | null; grounded: boolean; grounding_type: string; answer_text: string | null; citations: { url: string; domain: string; title: string | null }[]; brand_mentioned: boolean; brand_position: number | null; sentiment: string | null; latency_ms: number | null; error: string | null; observed_at: string; request_config: Record<string, unknown>; mentions: { entity_type: string; entity_name: string; position: number | null; list_rank: number | null; sentiment: string; context_snippet: string | null }[] }
interface AITraffic {
  domains: { hostname: string; available: boolean; reason?: string; days: number; sessions: number; previous_sessions: number; conversions: number;
             total_sessions: number; share_of_sessions: number; by_assistant: { assistant: string; sessions: number; conversions: number; revenue: number; sources: string[] }[];
             daily: { date: string; sessions: number }[]; landing_pages: { landing_page: string; sessions: number; conversions: number }[];
             definitions: Record<string, string> }[];
  visibility: Summary | null;
  methodology: Record<string, string>;
}
type AssistantTraffic = AITraffic["domains"][number]["by_assistant"][number];
type AILandingPage = AITraffic["domains"][number]["landing_pages"][number];
const ASSISTANT_TRAFFIC_COLUMNS: CsvColumn<AssistantTraffic>[] = [
  { key: "assistant", label: "Assistant", value: (r) => r.assistant }, { key: "visits", label: "Visits", value: (r) => r.sessions },
  { key: "conversions", label: "Conversions", value: (r) => r.conversions }, { key: "revenue", label: "Revenue", value: (r) => r.revenue },
  { key: "referrers", label: "Referrers", value: (r) => r.sources.join(", ") },
];
const AI_LANDING_COLUMNS: CsvColumn<AILandingPage>[] = [
  { key: "page", label: "Landing page", value: (r) => r.landing_page }, { key: "visits", label: "Visits", value: (r) => r.sessions },
  { key: "conversions", label: "Conversions", value: (r) => r.conversions },
];
interface Citations { run_id: string | null; total_answers: number; domains: { domain: string; citations: number; answers: number; providers: string[]; sample_urls: string[] }[] }
type CitationDomain = Citations["domains"][number];
const PROMPT_ROW_COLUMNS: CsvColumn<PromptRow>[] = [
  { key: "prompt", label: "Prompt", value: (r) => r.prompt }, { key: "provider", label: "Provider", value: (r) => r.provider },
  { key: "intent", label: "Intent", value: (r) => r.intent }, { key: "topic", label: "Topic", value: (r) => r.topic },
  { key: "samples", label: "Samples", value: (r) => r.samples }, { key: "shown", label: "Answers shown", value: (r) => r.answer_shown },
  { key: "brand", label: "Brand mention rate", value: (r) => r.brand_mention_rate }, { key: "position", label: "Brand average position", value: (r) => r.brand_avg_position },
  { key: "cited", label: "Own domain cited rate", value: (r) => r.own_domain_cited_rate }, { key: "competitors", label: "Competitors", value: (r) => JSON.stringify(r.competitors) },
];
const ANSWER_COLUMNS: CsvColumn<Observation>[] = [
  { key: "observed", label: "Observed", value: (r) => r.observed_at }, { key: "provider", label: "Provider", value: (r) => r.provider_key },
  { key: "model", label: "Model", value: (r) => r.model_version ?? r.model }, { key: "prompt", label: "Prompt ID", value: (r) => r.prompt_id },
  { key: "grounded", label: "Grounded", value: (r) => r.grounded }, { key: "brand", label: "Brand mentioned", value: (r) => r.brand_mentioned },
  { key: "position", label: "Brand position", value: (r) => r.brand_position }, { key: "answer", label: "Answer", value: (r) => r.answer_text },
  { key: "mentions", label: "Mentions", value: (r) => JSON.stringify(r.mentions) }, { key: "citations", label: "Citations", value: (r) => JSON.stringify(r.citations) },
  { key: "error", label: "Error", value: (r) => r.error },
];
const SOURCE_COLUMNS: CsvColumn<CitationDomain>[] = [
  { key: "domain", label: "Domain", value: (r) => r.domain }, { key: "citations", label: "Citations", value: (r) => r.citations },
  { key: "answers", label: "Answers", value: (r) => r.answers }, { key: "providers", label: "Providers", value: (r) => r.providers.join(", ") },
  { key: "urls", label: "Example URLs", value: (r) => r.sample_urls.join("\n") },
];
const PROMPT_COLUMNS: CsvColumn<Prompt>[] = [
  { key: "prompt", label: "Prompt", value: (r) => r.text }, { key: "intent", label: "Intent", value: (r) => r.intent },
  { key: "topic", label: "Topic", value: (r) => r.topic }, { key: "language", label: "Language", value: (r) => r.language },
  { key: "country", label: "Country", value: (r) => r.country }, { key: "samples", label: "Samples per run", value: (r) => r.samples_per_run },
  { key: "active", label: "Active", value: (r) => r.is_active },
];
const RUN_COLUMNS: CsvColumn<Summary>[] = [
  { key: "run", label: "Run ID", value: (r) => r.run_id }, { key: "observed", label: "Observed", value: (r) => r.observed_at },
  { key: "samples", label: "Samples", value: (r) => r.samples }, { key: "prompts", label: "Prompts", value: (r) => r.prompts },
  { key: "providers", label: "Providers", value: (r) => r.providers.join(", ") }, { key: "brand", label: "Brand mention rate", value: (r) => r.brand_mention_rate },
  { key: "cited", label: "Own domain cited rate", value: (r) => r.own_domain_cited_rate }, { key: "competitors", label: "Competitors", value: (r) => JSON.stringify(r.competitors) },
];


/** Per-tab page heading and its info tooltip, keyed by the tab id from GEO_TABS. */
const GEO_TAB_META: Record<string, { title: string; info: string }> = {
  "visibility": { title: "Visibility", info: "How often AI assistants mention your brand and competitors for the prompts your customers ask. Measured by repeated API sampling (OpenAI, Gemini, Perplexity…), not by scraping consumer apps." },
  "ai-traffic": { title: "AI traffic", info: "Visits your site received from AI assistants, read from your connected analytics." },
  "answers": { title: "Answers", info: "The individual AI answers collected, with their citations and grounding." },
  "influencing-sources": { title: "Influencing sources", info: "The domains most often cited in AI answers about your topics." },
  "prompts": { title: "Prompts", info: "The customer-style questions sampled against each AI provider." },
  "runs": { title: "Run History", info: "Each sampling run across all prompts and providers, over time." },
};

export function AIVisibilityPage() {
  const pid = useBrandId();
  const { data: prompts, isLoading } = useQuery({ queryKey: ["prompts", pid], queryFn: () => api.get<Prompt[]>(`/brands/${pid}/geo/prompts`) });
  const [adding, setAdding] = useState(false);
  const [trafficDays, setTrafficDays] = useState(90);
  const { canEdit } = useBrandAccess();
  const tab = useActiveTab(GEO_TABS, "visibility");
  if (isLoading) return <Loading />;
  return (
    <div>
      <PageHeader
        title={GEO_TAB_META[tab]?.title ?? "GEO AI Visibility"}
        info={GEO_TAB_META[tab]?.info ?? "How often AI assistants mention your brand and competitors for the prompts your customers ask."}
        actions={<>
          {tab === "ai-traffic" && <Select className="w-36" value={trafficDays} onChange={(e) => setTrafficDays(Number(e.target.value))}>{[28, 90, 180, 365].map((n) => <option key={n} value={n}>Last {n} days</option>)}</Select>}
          {canEdit && tab === "prompts" && <Button variant="outline" onClick={() => setAdding(true)}>Add</Button>}
        </>}
      />
      {tab === "visibility" && <VisibilityTab pid={pid} />}
      {tab === "ai-traffic" && <AITrafficTab pid={pid} days={trafficDays} />}
      {tab === "answers" && <AnswersTab pid={pid} prompts={prompts ?? []} />}
      {tab === "influencing-sources" && <SourcesTab pid={pid} />}
      {tab === "prompts" && <PromptsTab pid={pid} prompts={prompts ?? []} />}
      {tab === "runs" && <RunsTab pid={pid} />}
      <Dialog open={adding} onOpenChange={setAdding}><DialogContent title="Add prompts" description="Use questions your customers would ask an AI assistant."><AddPrompts pid={pid} onDone={() => setAdding(false)} /></DialogContent></Dialog>
    </div>
  );
}

function VisibilityTab({ pid }: { pid: string }) {
  const filters = useColumnFilters<PromptRow>();
  const sort = useNumericSort<PromptRow>({
    samples: r => r.samples,
    shown: r => r.samples ? r.answer_shown / r.samples : null,
    grounded: r => r.samples ? r.grounded_samples / r.samples : null,
    brand: r => r.brand_mention_rate, position: r => r.brand_avg_position, cited: r => r.own_domain_cited_rate,
  });
  const { data: brand } = useBrand();
  const { data, isLoading } = useQuery({ queryKey: ["visibility", pid], queryFn: () => api.get<Visibility>(`/brands/${pid}/geo/visibility`), refetchInterval: 15000 });
  const { data: runs } = useQuery({ queryKey: ["geo-runs", pid], queryFn: () => api.get<Summary[]>(`/brands/${pid}/geo/runs`), refetchInterval: 15000 });
  // Every hook runs before the early returns below, or the hook count changes once data arrives.
  const promptRows = sort.apply(filters.apply(data?.by_prompt, {
    prompt: r => [r.prompt, r.intent, r.topic], provider: r => [r.provider, ...r.models], samples: r => r.samples,
    shown: r => `${r.answer_shown}/${r.samples}`, grounded: r => `${r.grounded_samples}/${r.samples}`,
    brand: r => fmtPct(r.brand_mention_rate, 0), position: r => r.brand_avg_position,
    cited: r => fmtPct(r.own_domain_cited_rate, 0),
    competitors: r => Object.entries(r.competitors).map(([name, v]) => `${name} ${fmtPct(v.rate, 0)} ${v.avg_position ?? ""}`),
    domains: r => r.top_cited_domains.map(([domain, count]) => `${domain} (${count})`),
  }));
  const pagedPrompts = usePaged(promptRows);
  if (isLoading) return <Loading />;
  if (!data?.summary.run_id) return <EmptyState title="No sampling run yet">Add prompts, configure an AI provider under <Link className="text-primary underline" to="/providers">Providers</Link>, then run them.</EmptyState>;
  const s = data.summary, p = data.previous;
  const comps = Object.entries(s.competitors);
  const competitorSeries = [
    { key: "brand", label: brand?.brand_name ?? "Your brand", color: "#7c3aed", width: 3 },
    ...comps.map(([name], index) => ({
      key: `competitor_${index}`,
      label: name,
      color: ["#f59e0b", "#0ea5e9", "#10b981", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#64748b"][index % 8],
    })),
  ];
  const competitorHistory = [...(runs ?? [])].reverse().map((run) => ({
    observed_at: run.observed_at ?? "",
    brand: Math.round((run.brand_mention_rate ?? 0) * 1000) / 10,
    ...Object.fromEntries(comps.map(([name], index) => [`competitor_${index}`, Math.round((run.competitors[name] ?? 0) * 1000) / 10])),
  }));
  return (
    <div className="space-y-6">
      <div className="flex justify-end -mb-3 text-xs text-muted-foreground items-center gap-1">
        Methodology
        <InfoHint width="w-80" className="align-middle">{Object.entries(data.methodology).map(([k, v]) => <p key={k} className="mt-1 first:mt-0"><span className="font-medium">{k.replace(/_/g, " ")}:</span> {v}</p>)}</InfoHint>
      </div>
      <div className="workspace-metrics grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Metric label="Brand mention rate" value={fmtPct(s.brand_mention_rate, 0)} change={delta(s.brand_mention_rate, p?.brand_mention_rate)} source={`${s.samples} samples, ${s.prompts} prompts`} hint={`Share of sampled answers mentioning the brand or an alias.${s.answer_shown_rate != null && s.answer_shown_rate < 1 ? ` An answer was shown in ${fmtPct(s.answer_shown_rate, 0)} of samples — scraped surfaces such as Google AI Overview do not appear for every query, and samples with no answer count as "not mentioned".` : ""}`} />
        <Metric label="Own domain cited" value={fmtPct(s.own_domain_cited_rate, 0)} change={delta(s.own_domain_cited_rate, p?.own_domain_cited_rate)} source="grounded answers" />
        <Metric label="Providers" value={s.providers.length} source={s.providers.join(", ")} />
        <Metric label="Run" value={<span className="text-base"><TimeAgo value={s.observed_at} /></span>} source={p?.observed_at ? `previous: ${fmtRelative(p.observed_at)}` : "first run"} />
      </div>
      {comps.length > 0 && (
        <Card><CardHeader><CardTitle info="Mention rate across all prompts and providers for each sampling run.">Competitors in AI answers</CardTitle></CardHeader>
          <CardContent>
            <TimeSeriesChart data={competitorHistory} xKey="observed_at" height={180} leftMaxCap={100}
              xTickFormatter={(value) => String(value).slice(5, 10)} leftTickFormatter={(value) => `${value}%`}
              tooltipLabelFormatter={(value) => String(value).slice(0, 10)} tooltipFormatter={(value) => [`${value}%`, undefined]}
              series={competitorSeries} />
          </CardContent></Card>
      )}
      <section className="w-full min-w-0">
        <CardHeader><CardTitle info="Rates are the share of repeated samples. “Pos.” is the average order of first appearance among tracked entities (1 = mentioned first). “Shown” is how often the surface produced an answer at all — Google runs no AI Overview for many queries, and a brand rate of 0% across answers that never appeared means something different from being left out of one.">By prompt and provider</CardTitle></CardHeader>
        <RowSelection rows={promptRows} rowKey={r => JSON.stringify([r.prompt_id,r.provider])}><CardContent className="w-full">
          <div className="mb-3 flex justify-end"><CsvExportButton filename="ai-visibility-by-prompt.csv" rows={promptRows} columns={PROMPT_ROW_COLUMNS} /></div>
          <Table>
            <THead><TR>
              <TH className="w-10"><SelectAllRows /></TH>
              <TH>Prompt{filters.control("prompt", "Prompt")}</TH>
              <TH>Provider{filters.control("provider", "Provider")}</TH>
              {sort.header("samples", "Samples", filters.control("samples", "Samples"))}
              {sort.header("shown", "Shown", filters.control("shown", "Shown"))}
              {sort.header("grounded", "Grounded", filters.control("grounded", "Grounded"))}
              {sort.header("brand", "Brand", filters.control("brand", "Brand"))}
              {sort.header("position", "Pos.", filters.control("position", "Pos."))}
              {sort.header("cited", "Own site cited", filters.control("cited", "Own site cited"))}
              <TH>Competitors{filters.control("competitors", "Competitors")}</TH>
              <TH>Top cited domains{filters.control("domains", "Top cited domains")}</TH>
            </TR></THead>
            <TBody>{pagedPrompts.items.map((r) => <TR key={r.prompt_id + r.provider}><TD><SelectRow row={r} /></TD><TD className="max-w-xs text-xs">{r.prompt}<div className="text-muted-foreground">{r.intent}{r.topic ? ` · ${r.topic}` : ""}</div></TD><TD className="text-xs">{r.provider}<div className="text-muted-foreground">{r.models.join(", ")}</div></TD><TD>{r.samples}</TD><TD className={r.answer_shown < r.samples ? "text-amber-700 dark:text-amber-300" : undefined}>{r.answer_shown}/{r.samples}</TD><TD>{r.grounded_samples}/{r.samples}</TD><TD><Badge variant={r.brand_mention_rate >= 0.5 ? "success" : r.brand_mention_rate > 0 ? "warning" : "danger"}>{fmtPct(r.brand_mention_rate, 0)}</Badge>{r.answer_shown < r.samples && r.brand_mention_rate_when_shown != null && <div className="text-xs text-muted-foreground">{fmtPct(r.brand_mention_rate_when_shown, 0)} of answers shown</div>}</TD><TD className="tabular-nums">{r.brand_avg_position ?? "—"}</TD><TD>{fmtPct(r.own_domain_cited_rate, 0)}</TD><TD className="text-xs">{Object.entries(r.competitors).sort((a, b) => b[1].rate - a[1].rate).map(([n, v]) => <div key={n}>{n} <span className="text-muted-foreground">{fmtPct(v.rate, 0)}{v.avg_position ? ` · pos ${v.avg_position}` : ""}</span></div>)}</TD><TD className="text-xs text-muted-foreground">{r.top_cited_domains.slice(0, 4).map(([d, n]) => `${d} (${n})`).join(", ")}</TD></TR>)}</TBody>
          </Table>
          <Pagination state={pagedPrompts} label="rows" />
        </CardContent></RowSelection>
      </section>
    </div>
  );
}

function AnswersTab({ pid, prompts }: { pid: string; prompts: Prompt[] }) {
  const [f, setF] = useState({ prompt_id: "", provider_key: "" });
  const qs = new URLSearchParams({ limit: "100" }); if (f.prompt_id) qs.set("prompt_id", f.prompt_id); if (f.provider_key) qs.set("provider_key", f.provider_key);
  const { data, isLoading } = useQuery({ queryKey: ["observations", pid, f], queryFn: () => api.get<Observation[]>(`/brands/${pid}/geo/observations?${qs}`) });
  const [open, setOpen] = useState<Observation | null>(null);
  const filters = useColumnFilters<Observation>();
  const sort = useNumericSort<Observation>({ citations: r => r.citations.length });
  const rows = sort.apply(filters.apply(data, {
    when: o => [o.observed_at, fmtRelative(o.observed_at)], model: o => o.model_version ?? o.model,
    grounded: o => o.grounding_type, brand: o => o.error ? "error" : o.brand_mentioned ? `yes #${o.brand_position ?? ""}` : "no",
    mentions: o => o.mentions.map(m => `${m.entity_name}${m.position ? `#${m.position}` : ""}`),
    citations: o => o.citations.length, citedDomain: o => o.citations.map(c => c.domain),
  }));
  const paged = usePaged(rows);
  return (
    <RowSelection rows={rows} rowKey={r => r.id}><div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox className="w-72" placeholder="Filter by cited domain…" value={filters.values.citedDomain ?? ""} onSearch={value => filters.set("citedDomain", value)} />
        <div className="ml-auto"><CsvExportButton filename="ai-answers.csv" rows={rows} columns={ANSWER_COLUMNS} /></div>
      </div>
      <Table>
          <THead><TR>
            <TH className="w-10"><SelectAllRows /></TH>
            <TH>When{filters.control("when", "When")}</TH>
            <TH>Provider / model<HeaderFilter column="Provider / model" active={!!f.provider_key || !!filters.values.model} onClear={() => { setF({ ...f, provider_key: "" }); filters.clear("model"); }}>
              <SearchBox placeholder="Search providers…" value={f.provider_key} onSearch={(provider_key) => setF({ ...f, provider_key })} />
              <SearchBox value={filters.values.model ?? ""} onSearch={value => filters.set("model", value)} placeholder="Filter models…" />
            </HeaderFilter></TH>
            <TH>Prompt<HeaderFilter column="Prompt" active={!!f.prompt_id} onClear={() => setF({ ...f, prompt_id: "" })}>
              <Select aria-label="Select prompt" value={f.prompt_id} onChange={(e) => setF({ ...f, prompt_id: e.target.value })}><option value="">All</option>{prompts.map((p) => <option key={p.id} value={p.id}>{p.text.slice(0, 80)}</option>)}</Select>
            </HeaderFilter></TH>
            <TH>Grounded{filters.control("grounded", "Grounded")}</TH>
            <TH>Brand{filters.control("brand", "Brand")}</TH>
            <TH>Mentions{filters.control("mentions", "Mentions")}</TH>
            {sort.header("citations", "Citations", filters.control("citations", "Citations"))}
            <TH /></TR></THead>
          <TBody>{paged.items.map((o) => <TR key={o.id}><TD><SelectRow row={o} /></TD><TD className="text-xs whitespace-nowrap"><TimeAgo value={o.observed_at} /></TD><TD className="text-xs">{o.provider_key}<div className="text-muted-foreground">{o.model_version ?? o.model}</div></TD><TD className="text-xs max-w-xs truncate">{prompts.find((p) => p.id === o.prompt_id)?.text}</TD><TD><Badge variant={o.grounded ? "info" : "muted"}>{o.grounding_type}</Badge></TD><TD>{o.error ? <Badge variant="danger">error</Badge> : <Badge variant={o.brand_mentioned ? "success" : "danger"}>{o.brand_mentioned ? `yes${o.brand_position ? ` · #${o.brand_position}` : ""}` : "no"}</Badge>}</TD><TD className="text-xs">{o.mentions.map((m) => <span key={m.entity_name} className={`mr-1 ${m.entity_type === "brand" ? "font-medium" : ""}`}>{m.entity_name}{m.position ? `#${m.position}` : ""}</span>)}</TD><TD className="text-xs">{o.citations.length}</TD><TD><Button size="sm" variant="ghost" onClick={() => setOpen(o)}>View</Button></TD></TR>)}</TBody>
      </Table>
      {isLoading ? <Loading /> : !rows.length && <EmptyState title={f.prompt_id || f.provider_key || filters.active ? "No matching answers" : "No answers collected yet"} />}
      <Pagination state={paged} label="answers" />
      <Dialog open={!!open} onOpenChange={(v) => !v && setOpen(null)}>{open && <DialogContent title={`${open.provider_key} · ${open.model_version ?? open.model}`} description={`${fmtRelative(open.observed_at)} · sample ${open.sample_index + 1} · ${open.grounding_type} · ${open.latency_ms} ms · locale ${JSON.stringify(open.request_config)}`}>
        {open.error ? <ErrorBox error={open.error} /> : <>
          <div className="text-sm whitespace-pre-wrap rounded bg-slate-50 dark:bg-slate-800/60 p-3 max-h-80 overflow-auto">{open.answer_text}</div>
          <div className="mt-3 text-sm"><span className="font-medium">Mentions:</span> {open.mentions.length ? open.mentions.map((m) => <div key={m.entity_name} className="text-xs mt-1"><Badge variant={m.entity_type === "brand" ? "default" : "warning"}>{m.entity_name}</Badge> position {m.position}{m.list_rank ? `, list rank ${m.list_rank}` : ""}, sentiment {m.sentiment} — <span className="text-muted-foreground">{m.context_snippet}</span></div>) : <span className="text-muted-foreground">none</span>}</div>
          <div className="mt-3 text-sm"><span className="font-medium">Citations:</span> {open.citations.length ? <ul className="text-xs list-disc pl-4">{open.citations.map((c) => <li key={c.url}><a className="text-primary hover:underline" href={c.url} target="_blank" rel="noreferrer">{c.title || c.url}</a> <span className="text-muted-foreground">({c.domain})</span></li>)}</ul> : <span className="text-muted-foreground">none (non-grounded or no citations returned)</span>}</div>
        </>}
      </DialogContent>}</Dialog>
    </div></RowSelection>
  );
}

function AITrafficTab({ pid, days }: { pid: string; days: number }) {
  const assistantFilters = useColumnFilters<AssistantTraffic>();
  const pageFilters = useColumnFilters<AILandingPage>();
  const assistantSort = useNumericSort<AssistantTraffic>({ visits: r => r.sessions, conversions: r => r.conversions });
  const pageSort = useNumericSort<AILandingPage>({ visits: r => r.sessions, conversions: r => r.conversions });
  const { data, isLoading } = useQuery({ queryKey: ["ai-traffic", pid, days], queryFn: () => api.get<AITraffic>(`/brands/${pid}/geo/ai-traffic?days=${days}`) });
  if (isLoading) return <Loading />;
  const d = data?.domains?.[0];
  if (!d?.available) return <EmptyState title="No analytics data yet">{d?.reason ?? "Connect Google Analytics 4 under Connections, then sync it."}</EmptyState>;
  const vis = data?.visibility;
  const assistants = assistantSort.apply(assistantFilters.apply(d.by_assistant, {
    assistant: r => r.assistant, visits: r => fmtInt(r.sessions), conversions: r => fmtInt(r.conversions), referrer: r => r.sources,
  }));
  const landingPages = pageSort.apply(pageFilters.apply(d.landing_pages, {
    page: r => r.landing_page, visits: r => fmtInt(r.sessions), conversions: r => fmtInt(r.conversions),
  }));
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-end gap-3 text-xs text-muted-foreground">
        How this is measured
        <InfoHint width="w-80" className="align-middle">
          {Object.entries(data?.methodology ?? {}).map(([k, v]) => <p key={k} className="mt-1 first:mt-0"><span className="font-medium">{k}:</span> {v}</p>)}
          {d.definitions?.caveat && <p className="mt-1">{d.definitions.caveat}</p>}
        </InfoHint>
      </div>
      <div className="workspace-metrics grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Metric label="Visits from AI assistants" value={fmtInt(d.sessions)} change={delta(d.sessions, d.previous_sessions)} source={`vs previous ${d.days} days`} hint="Sessions whose referrer is a known AI assistant." />
        <Metric label="Share of all visits" value={fmtPct(d.share_of_sessions)} source={`${fmtInt(d.sessions)} of ${fmtInt(d.total_sessions)} sessions`} />
        <Metric label="Conversions from AI" value={fmtInt(d.conversions)} source={d.conversions === 0 ? "no key events recorded in GA4" : "key events"} />
        <Metric label="Brand mention rate" value={vis?.brand_mention_rate != null ? fmtPct(vis.brand_mention_rate, 0) : "—"} source={vis ? `${vis.samples} sampled answers` : "no run yet"} hint="From the latest AI visibility run — the cause behind these visits." />
      </div>
      {vis && d.sessions > 0 && vis.brand_mention_rate === 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50/60 dark:border-amber-900 dark:bg-amber-950/30 px-3 py-2 text-sm">
          AI assistants sent <b>{fmtInt(d.sessions)}</b> visits, yet your tracked prompts show a <b>0%</b> mention rate — you are probably measuring the wrong prompts.
        </div>
      )}
      {d.daily.length > 1 && (
        <Card><CardHeader><CardTitle info="Source: your analytics, session source/medium.">AI assistant visits over time</CardTitle></CardHeader>
          <CardContent>
            <TimeSeriesChart data={d.daily} xKey="date" height={180} xTickFormatter={(v) => String(v).slice(5)}
              series={[{ key: "sessions", label: "Visits", color: "#7c3aed", fill: "#ddd6fe", area: true }]} />
          </CardContent></Card>
      )}
      <div className="grid lg:grid-cols-2 gap-4">
        <RowSelection rows={assistants} rowKey={r => r.assistant}><Card><CardHeader className="flex-row items-center justify-between space-y-0"><CardTitle>Which assistant sent them</CardTitle><CsvExportButton filename="ai-traffic-by-assistant.csv" rows={assistants} columns={ASSISTANT_TRAFFIC_COLUMNS} /></CardHeader><CardContent>
          <Table><THead><TR>
            <TH className="w-10"><SelectAllRows /></TH>
            <TH>Assistant{assistantFilters.control("assistant", "Assistant")}</TH>
            {assistantSort.header("visits", "Visits", assistantFilters.control("visits", "Visits"), "text-right")}
            {assistantSort.header("conversions", "Conversions", assistantFilters.control("conversions", "Conversions"), "text-right")}
            <TH>Referrer{assistantFilters.control("referrer", "Referrer")}</TH>
          </TR></THead>
            <TBody>{assistants.map((a) => <TR key={a.assistant}><TD><SelectRow row={a} /></TD><TD className="font-medium">{a.assistant}</TD><TD className="text-right tabular-nums">{fmtInt(a.sessions)}</TD><TD className="text-right tabular-nums">{fmtInt(a.conversions)}</TD><TD className="text-xs text-muted-foreground">{a.sources.join(", ")}</TD></TR>)}</TBody></Table>
        </CardContent></Card></RowSelection>
        <RowSelection rows={landingPages} rowKey={r => r.landing_page}><Card><CardHeader className="flex-row items-center justify-between space-y-0"><CardTitle info="The pages assistants point people to — keep these accurate and current.">Where they landed</CardTitle><CsvExportButton filename="ai-traffic-landing-pages.csv" rows={landingPages} columns={AI_LANDING_COLUMNS} /></CardHeader><CardContent>
          <Table><THead><TR>
            <TH className="w-10"><SelectAllRows /></TH>
            <TH>Landing page{pageFilters.control("page", "Landing page")}</TH>
            {pageSort.header("visits", "Visits", pageFilters.control("visits", "Visits"), "text-right")}
            {pageSort.header("conversions", "Conv.", pageFilters.control("conversions", "Conv."), "text-right")}
          </TR></THead>
            <TBody>{landingPages.map((p) => <TR key={p.landing_page}><TD><SelectRow row={p} /></TD><TD className="max-w-xs truncate text-xs"><a className="text-primary hover:underline" href={p.landing_page} target="_blank" rel="noreferrer">{p.landing_page.replace(/^https?:\/\/[^/]+/, "") || "/"}</a></TD><TD className="text-right tabular-nums">{fmtInt(p.sessions)}</TD><TD className="text-right tabular-nums">{fmtInt(p.conversions)}</TD></TR>)}</TBody></Table>
        </CardContent></Card></RowSelection>
      </div>
    </div>
  );
}

function SourcesTab({ pid }: { pid: string }) {
  const filters = useColumnFilters<CitationDomain>();
  const sort = useNumericSort<CitationDomain>({ citations: r => r.citations, answers: r => r.answers });
  const { data, isLoading } = useQuery({ queryKey: ["citations", pid], queryFn: () => api.get<Citations>(`/brands/${pid}/geo/citations`) });
  const { data: competitors } = useCompetitors();
  const domains = sort.apply(filters.apply(data?.domains, {
    domain: r => r.domain, citations: r => r.citations, answers: r => r.answers, providers: r => r.providers, urls: r => r.sample_urls,
  }));
  const pagedDomains = usePaged(domains);
  if (isLoading) return <Loading />;
  if (!data?.domains.length) return <EmptyState title="No citations yet">Citations come only from grounded answers (OpenAI web search, Gemini Google Search, Perplexity).</EmptyState>;
  return (
    <section><CardHeader><CardTitle info="Earning accurate coverage on these sites improves how AI describes you. If a domain is a rival product, add it as a competitor to track its share of voice.">Websites that influence AI answers</CardTitle></CardHeader>
      <RowSelection rows={domains} rowKey={r => r.domain}><CardContent><div className="mb-3 flex justify-end"><CsvExportButton filename="ai-influencing-sources.csv" rows={domains} columns={SOURCE_COLUMNS} /></div><Table><THead><TR>
        <TH className="w-10"><SelectAllRows /></TH>
        <TH>Domain{filters.control("domain", "Domain")}</TH>
        {sort.header("citations", "Citations", filters.control("citations", "Citations"))}
        {sort.header("answers", "Answers", filters.control("answers", "Answers"))}
        <TH>Providers{filters.control("providers", "Providers")}</TH>
        <TH>Example URLs{filters.control("urls", "Example URLs")}</TH>
        <TH /></TR></THead>
        <TBody>{pagedDomains.items.map((d) => <TR key={d.domain}><TD><SelectRow row={d} /></TD><TD className="font-medium">{d.domain}</TD><TD>{d.citations}</TD><TD>{d.answers}</TD><TD className="text-xs">{d.providers.join(", ")}</TD><TD className="text-xs">{d.sample_urls.map((u) => <div key={u}><a className="text-primary hover:underline truncate block max-w-md" href={u} target="_blank" rel="noreferrer">{u}</a></div>)}</TD><TD className="text-right whitespace-nowrap"><AddCompetitorButton pid={pid} domain={d.domain} competitors={competitors ?? []} /></TD></TR>)}</TBody></Table><Pagination state={pagedDomains} label="domains" /></CardContent></RowSelection></section>
  );
}

function competitorNameFromDomain(domain: string): string {
  const base = domain.replace(/^www\./, "").split(".")[0].replace(/[-_]+/g, " ");
  return base.replace(/\b\w/g, (c) => c.toUpperCase());
}

function AddCompetitorButton({ pid, domain, competitors }: { pid: string; domain: string; competitors: Competitor[] }) {
  const qc = useQueryClient();
  const existing = competitors.find((c) => c.aliases.some((a) => a.toLowerCase().includes(domain.toLowerCase())) || c.name.toLowerCase() === competitorNameFromDomain(domain).toLowerCase());
  const add = useMutation({
    mutationFn: () => api.post(`/brands/${pid}/competitors`, { name: competitorNameFromDomain(domain), aliases: [domain], website: `https://${domain}` }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["competitors", pid] }); qc.invalidateQueries({ queryKey: ["domains", pid] }); },
  });
  const { canEdit } = useBrandAccess();
  if (existing) return <Badge variant="muted">tracked as {existing.name}</Badge>;
  if (!canEdit) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => add.mutate()} disabled={add.isPending} data-tooltip={`Track ${domain} as a competitor (name, alias and website are filled in)`}>
        <Plus className="h-3 w-3" /> Add as competitor
      </Button>
      {add.error ? <div className="text-xs text-red-700 dark:text-red-300 mt-1">{(add.error as Error).message}</div> : null}
    </>
  );
}

function PromptsTab({ pid, prompts }: { pid: string; prompts: Prompt[] }) {
  const { canEdit } = useBrandAccess();
  const filters = useColumnFilters<Prompt>();
  const sort = useNumericSort<Prompt>({ samples: r => r.samples_per_run });
  const qc = useQueryClient();
  const upd = useMutation({ mutationFn: ({ id, ...body }: Partial<Prompt> & { id: string }) => api.patch(`/brands/${pid}/geo/prompts/${id}`, body), onSuccess: () => qc.invalidateQueries({ queryKey: ["prompts", pid] }) });
  const del = useMutation({ mutationFn: (id: string) => api.delete(`/brands/${pid}/geo/prompts/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ["prompts", pid] }) });
  const rows = sort.apply(filters.apply(prompts, {
    prompt: r => r.text, intent: r => r.intent, topic: r => r.topic, locale: r => `${r.language}-${r.country}`,
    samples: r => r.samples_per_run, active: r => r.is_active ? "yes" : "no",
  }));
  const paged = usePaged(rows);
  if (!prompts.length) return (
    <EmptyState title="No prompts yet">
      {canEdit && "Enter customer questions or use Run to generate suggestions."}
    </EmptyState>
  );
  return (
    <RowSelection rows={rows} rowKey={r => r.id}><div className="mb-3 flex justify-end"><CsvExportButton filename="ai-prompts.csv" actions={canEdit ? [{ label: "Activate", run: p => upd.mutateAsync({ id: p.id, is_active: true }) }, { label: "Deactivate", run: p => upd.mutateAsync({ id: p.id, is_active: false }) }, { label: "Remove", confirm: true, run: row => del.mutateAsync(row.id) }] : []} rows={rows} columns={PROMPT_COLUMNS} /></div><Table><THead><TR>
      <TH className="w-10"><SelectAllRows /></TH>
      <TH>Prompt{filters.control("prompt", "Prompt")}</TH>
      <TH>Intent{filters.control("intent", "Intent")}</TH>
      <TH>Topic{filters.control("topic", "Topic")}</TH>
      <TH>Locale{filters.control("locale", "Locale")}</TH>
      {sort.header("samples", "Samples/run", filters.control("samples", "Samples/run"))}
      <TH>Active{filters.control("active", "Active")}</TH>
      <TH /></TR></THead>
      <TBody>{paged.items.map((p) => <TR key={p.id}><TD><SelectRow row={p} /></TD><TD className="max-w-md text-sm">{p.text}</TD><TD><Select disabled={!canEdit} value={p.intent} onChange={(e) => upd.mutate({ id: p.id, intent: e.target.value })} className="w-36">{["informational", "commercial", "comparison", "transactional", "navigational"].map((i) => <option key={i}>{i}</option>)}</Select></TD><TD className="text-xs">{p.topic ?? "—"}</TD><TD className="text-xs">{p.language}-{p.country}</TD><TD><Input disabled={!canEdit} type="number" min={1} max={10} className="w-16" defaultValue={p.samples_per_run} onBlur={(e) => upd.mutate({ id: p.id, samples_per_run: Number(e.target.value) })} /></TD><TD><input disabled={!canEdit} type="checkbox" checked={p.is_active} onChange={(e) => upd.mutate({ id: p.id, is_active: e.target.checked })} /></TD><TD>{canEdit && <Button size="sm" variant="ghost" onClick={() => del.mutate(p.id)}>Delete</Button>}</TD></TR>)}</TBody></Table><Pagination state={paged} label="prompts" /></RowSelection>
  );
}

function AddPrompts({ pid, onDone }: { pid: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ text: "", intent: "commercial", topic: "", language: "en", country: "US", samples: 3 });
  const add = useMutation({
    mutationFn: () => api.post(`/brands/${pid}/geo/prompts`, form.text.split("\n").map((t) => t.trim()).filter(Boolean).map((text) => ({ text, intent: form.intent, topic: form.topic || null, language: form.language, country: form.country, samples_per_run: form.samples }))),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["prompts", pid] }); onDone(); },
  });
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
      <Field label="Prompts (one per line)"><Textarea rows={6} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} placeholder={"What is the best AI interview practice tool?\nTop platforms to hire developers in Singapore"} /></Field>
      <div className="workspace-metrics grid grid-cols-2 md:grid-cols-4 gap-3">
        <Field label="Intent"><Select value={form.intent} onChange={(e) => setForm({ ...form, intent: e.target.value })}>{["informational", "commercial", "comparison", "transactional", "navigational"].map((i) => <option key={i}>{i}</option>)}</Select></Field>
        <Field label="Topic"><Input value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} /></Field>
        <Field label="Language"><Input value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} /></Field>
        <Field label="Country"><Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} /></Field>
      </div>
      <Field label="Samples per provider per run"><Input type="number" min={1} max={10} value={form.samples} onChange={(e) => setForm({ ...form, samples: Number(e.target.value) })} /></Field>
      <ErrorBox error={add.error} />
      <Button type="submit" disabled={add.isPending}>Add</Button>
    </form>
  );
}

function RunsTab({ pid }: { pid: string }) {
  const filters = useColumnFilters<Summary>();
  const sort = useNumericSort<Summary>({
    samples: r => r.samples, prompts: r => r.prompts, brand: r => r.brand_mention_rate, cited: r => r.own_domain_cited_rate,
  });
  const { data, isLoading } = useQuery({ queryKey: ["geo-runs", pid], queryFn: () => api.get<Summary[]>(`/brands/${pid}/geo/runs`) });
  const rows = sort.apply(filters.apply(data, {
    run: r => [r.run_id, r.observed_at, fmtRelative(r.observed_at)], samples: r => r.samples, prompts: r => r.prompts,
    providers: r => r.providers, brand: r => fmtPct(r.brand_mention_rate, 0), cited: r => fmtPct(r.own_domain_cited_rate, 0),
    competitors: r => Object.entries(r.competitors).map(([name, rate]) => `${name} ${fmtPct(rate, 0)}`),
  }));
  const pagedRuns = usePaged(rows, 10);
  if (isLoading) return <Loading />;
  if (!data?.length) return <EmptyState title="No runs yet" />;
  return (
    <RowSelection rows={rows} rowKey={r => r.run_id ?? r.observed_at ?? "unknown-run"}><div className="mb-3 flex justify-end"><CsvExportButton filename="ai-visibility-runs.csv" rows={rows} columns={RUN_COLUMNS} /></div><Table><THead><TR>
      <TH className="w-10"><SelectAllRows /></TH>
      <TH>Run{filters.control("run", "Run")}</TH>
      {sort.header("samples", "Samples", filters.control("samples", "Samples"))}
      {sort.header("prompts", "Prompts", filters.control("prompts", "Prompts"))}
      <TH>Providers{filters.control("providers", "Providers")}</TH>
      {sort.header("brand", "Brand mention rate", filters.control("brand", "Brand mention rate"))}
      {sort.header("cited", "Own domain cited", filters.control("cited", "Own domain cited"))}
      <TH>Competitors{filters.control("competitors", "Competitors")}</TH>
    </TR></THead>
      <TBody>{pagedRuns.items.map((r) => <TR key={r.run_id}><TD><SelectRow row={r} /></TD><TD className="text-xs"><TimeAgo value={r.observed_at} /></TD><TD>{r.samples}</TD><TD>{r.prompts}</TD><TD className="text-xs">{r.providers.join(", ")}</TD><TD className="font-medium">{fmtPct(r.brand_mention_rate, 0)}</TD><TD>{fmtPct(r.own_domain_cited_rate, 0)}</TD><TD className="text-xs">{Object.entries(r.competitors).slice(0, 5).map(([n, v]) => `${n} ${fmtPct(v, 0)}`).join(" · ")}</TD></TR>)}</TBody></Table><Pagination state={pagedRuns} label="runs" /></RowSelection>
  );
}
