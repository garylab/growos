import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { BatchActions } from "@/components/ui/batch-actions";
import { AddPlanTask } from "@/components/AddPlanTask";
import { completionEvidence, PlanItemResults } from "@/components/PlanItemResults";
import { useBrandAccess } from "@/hooks/useBrandAccess";
import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BrandLink as Link } from "@/components/BrandLink";
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsUpDown, Clock, ExternalLink, Maximize2, Minus, RefreshCw, Target, Undo2 } from "lucide-react";
import { api, type ContentDraft, type Job, type Writer } from "@/lib/api";
import { useBrandId, useBrandPath } from "@/hooks/useBrand";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { HeaderFilter, useColumnFilters } from "@/components/ui/header-filter";
import { SearchBox } from "@/components/ui/search-box";
import { useAppStore } from "@/store/app";
import { PenLine, Sparkles as SparkIcon } from "lucide-react";
import { EmptyState, ErrorBox, InfoHint, Loading, PageHeader } from "@/components/ui/misc";
import { cn, fmtPct } from "@/lib/utils";
import { TimeAgo } from "@/components/ui/time";

export interface PlanItem {
  id: string; seq: number | null; key: string; section: "setup" | "business" | "strategy" | "fix" | "routine" | "manual"; cadence: keyof typeof FREQUENCY_LABEL; category: string; title: string; why: string;
  steps: string[]; suggestions: Record<string, any>; evidence: any[]; impact: number; effort: number; priority: number;
  status: string; completions: { at: string; note: string | null }[]; next_due_at: string | null; last_done_at: string | null;
  resolved_at: string | null; source: string; note: string | null; due: boolean;
  assignee_id: string | null; assignee: { id: string; email: string; name: string | null } | null; due_date: string | null;
  confidence: number; score_breakdown: Record<string, any>; origin: string; target_urls: string[]; target_keywords: string[];
  history: { at: string; event: string; actor?: string; from?: number; to?: number; source?: string; evidence?: string; observed_at?: string; record_id?: string }[];
  affects: { key: string; label: string }[];
  /** True when a developer can close it by changing the site's code, templates, headers or server config. */
  developer: boolean;
  auto_measurable?: boolean;
  result_mode?: "auto" | "manual";
  verification_source?: string | null;
}

interface ResultSchedule {
  status: "enabled" | "disabled" | "missing";
  task_type: string | null;
  next_run_at: string | null;
  interval_minutes: number | null;
}
export interface ResultSchedules { verification: ResultSchedule; measurement: ResultSchedule }

interface Plan { result_schedules?: ResultSchedules; summary: { open_fixes: number; setup_open: number; business_open: number; fix_open: number; routines_due: number; routines_total: number; done_total: number; last_generated_at: string | null; total: number }; setup: PlanItem[]; business: PlanItem[]; strategy?: PlanItem[]; fix: PlanItem[]; routine: PlanItem[]; manual?: PlanItem[]; members: { id: string; email: string; name: string | null }[] }

function allPlanItems(plan: Plan) {
  return [...plan.setup, ...(plan.business ?? []), ...(plan.strategy ?? []), ...plan.fix, ...plan.routine, ...(plan.manual ?? [])];
}

function refreshPlan(qc: QueryClient, pid: string) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ["plan", pid] }),
    qc.invalidateQueries({ queryKey: ["linked-actions", pid] }),
    qc.invalidateQueries({ queryKey: ["outcomes", pid] }),
    qc.invalidateQueries({ queryKey: ["overview", pid] }),
  ]);
}

const CATEGORY_LABEL: Record<string, string> = {
  website: "Website", content: "Content", video: "Video", community: "Community", backlinks: "Backlinks & mentions",
  conversion: "Turn visitors into customers", competitors: "Competitors", ai_visibility: "AI assistants", brand: "Brand",
  business: "Business basics", setup: "Start here", strategy: "Growth initiatives", general: "General",
};
const FREQUENCY_LABEL = { once: "One-time", daily: "Every day", weekly: "Every week", monthly: "Every month" };
const FREQUENCY_ORDER = Object.keys(FREQUENCY_LABEL);
const frequencyKey = (item: PlanItem) => FREQUENCY_LABEL[item.cadence] ? item.cadence : "once";
const frequencyLabel = (item: PlanItem) => FREQUENCY_LABEL[frequencyKey(item)];
function categoryKey(item: PlanItem) {
  if (item.section === "setup" || item.section === "strategy" || item.section === "business") return item.section;
  return item.category || "general";
}
function categoryLabel(item: PlanItem) {
  const key = categoryKey(item);
  return CATEGORY_LABEL[key] ?? key;
}
type SortKey = "id" | "frequency" | "category" | "status" | "impact";
const TASK_STATUS: Record<string, { label: string; variant: "muted" | "info" | "success"; order: number }> = {
  todo: { label: "To do", variant: "muted", order: 0 },
  in_progress: { label: "In progress", variant: "info", order: 1 },
  done: { label: "Done", variant: "success", order: 2 },
  verified: { label: "Verified", variant: "success", order: 3 },
  skipped: { label: "Skipped", variant: "muted", order: 4 },
};

function taskStatus(item: PlanItem) {
  if (completionEvidence(item)) return TASK_STATUS.verified;
  return TASK_STATUS[item.status] ?? { label: item.status, variant: "muted" as const, order: 5 };
}

function TaskStatusBadge({ item }: { item: PlanItem }) {
  const status = taskStatus(item);
  return <Badge variant={status.variant}>{status.label}</Badge>;
}

const resultMode = (item: PlanItem) => item.result_mode ?? (item.auto_measurable || item.verification_source ? "auto" : "manual");
const modeLabel = (item: PlanItem) => resultMode(item) === "auto" ? "Auto" : "Manual";
const hasImpactEstimate = (i: PlanItem) => i.section !== "manual" || Boolean(i.score_breakdown?.formula);

function affectedUrls(item: PlanItem): string {
  const suggestions = item.suggestions ?? {};
  const pages = Array.isArray(suggestions.pages) ? suggestions.pages : [];
  const verifiedPages = Array.isArray(suggestions.verification_urls) ? suggestions.verification_urls : [];
  const urls = [...(item.target_urls ?? []), ...verifiedPages, suggestions.page, ...pages.map(p => typeof p === "string" ? p : p?.url ?? p?.page)];
  return [...new Set(urls.filter((url): url is string => typeof url === "string" && url.length > 0))].join("\n");
}

const PLAN_COLUMNS: CsvColumn<PlanItem>[] = [
  { key: "id", label: "ID", value: i => i.seq },
  { key: "title", label: "Title", value: i => i.title },
  { key: "frequency", label: "Frequency", value: frequencyLabel },
  { key: "category", label: "Category", value: categoryLabel },
  { key: "status", label: "Status", value: i => taskStatus(i).label },
  { key: "mode", label: "Result mode", value: modeLabel },
  { key: "verified", label: "Verified at", value: i => completionEvidence(i)?.at },
  { key: "evidence", label: "Verification evidence", value: i => completionEvidence(i)?.evidence },
  { key: "developer", label: "Website code fix", value: i => i.developer ? "Yes" : "No" },
  { key: "assignee", label: "Assignee", value: i => i.assignee?.name || i.assignee?.email },
  { key: "impact", label: "Impact", value: i => hasImpactEstimate(i) ? i.impact : null },
  { key: "why", label: "Description", value: i => i.why },
  { key: "steps", label: "Steps", value: i => i.steps?.join("\n") },
  { key: "urls", label: "Affected URLs", value: affectedUrls },
  { key: "keywords", label: "Target keywords", value: i => i.target_keywords?.join("\n") },
  { key: "note", label: "Note", value: i => i.note },
];

function CodeFixesRedirect() {
  const brandPath = useBrandPath();
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.delete("item");
  next.set("codeFixes", "1");
  return <Navigate replace to={{ pathname: brandPath("/plan"), search: next.toString() }} />;
}

/** The task's stable per-brand number ("NO"), shown where the category icon used to be. */
function ItemNo({ n }: { n: number | null }) {
  return <span className="flex h-7 min-w-[1.75rem] shrink-0 items-center justify-center rounded-md bg-muted px-1 text-sm font-semibold tabular-nums text-muted-foreground">{n ?? "—"}</span>;
}


/** In-app destinations referenced in "how to do it" steps, e.g. "SEO Performance → Run crawl & audit".
 *  Tabs are URL-addressable, so each reference can point at the exact tab. */
const APP_PAGES: { label: string; route: (step: string) => string }[] = [
  { label: "GEO AI Visibility", route: (s) => (/prompt/i.test(s) ? "/geo/prompts" : "/geo/visibility") },
  { label: "Growth Opportunities", route: () => "/opportunities/opportunities" },
  { label: "Overview", route: () => "/overview" },
  { label: "Growth Plan", route: () => "/plan" },
  { label: "Brand Monitoring", route: () => "/brand/mentions" },
  { label: "Brand Intelligence", route: () => "/brand/mentions" },
  { label: "SEO Performance", route: (s) => (/search console|search performance|property|sync/i.test(s) ? "/seo/search-performance"
      : /lighthouse|page performance|core web vitals/i.test(s) ? "/seo/page-performance" : "/seo/audit-and-pages") },
  { label: "SEO Intelligence", route: (s) => (/search console|search performance|property|sync/i.test(s) ? "/seo/search-performance"
      : /lighthouse|page performance|core web vitals/i.test(s) ? "/seo/page-performance" : "/seo/audit-and-pages") },
  { label: "Connections", route: () => "/connections" },
  { label: "Providers", route: () => "/providers" },
  { label: "Integrations", route: s => /analytics|search console|bing/i.test(s) ? "/connections" : "/providers" },
  { label: "Competitors", route: (s) => (/change/i.test(s) ? "/competitors/page-changes" : "/competitors/competitors") },
  { label: "Settings", route: () => "/settings" },
];
const BARE_LINKS: Record<string, string> = {
  "business.google.com": "https://business.google.com",
  "opengraph.xyz": "https://www.opengraph.xyz",
  "search.google.com": "https://search.google.com/test/rich-results",
};
const URL_RE = new RegExp(`(https?://[^\\s)]+|${Object.keys(BARE_LINKS).join("|").replace(/\./g, "\\.")})`, "g");

/** Renders a step with its in-app destinations and any URLs as real links. */
function StepText({ text }: { text: string }) {
  const nodes: React.ReactNode[] = [];
  let key = 0;

  const pushWithAppLinks = (chunk: string) => {
    // Older saved plans reference the former page name.
    const oldResultsPage = /website analytics|import.*csv/i.test(text) ? "Overview" : "Growth Plan";
    chunk = chunk.replace(/\bConfigurations\b/g, "Providers").replace(/\bActions & Results\b/g, oldResultsPage)
      .replace(/^(Results)\b|\bResults(?=\s*(?:→|->))/g, oldResultsPage)
      .replace(/\b(in|under|open|see) Results\b/g, `$1 ${oldResultsPage}`);
    // Accept a page name only where it is used as a destination: "Page → …", at the start of the step,
    // or after a preposition ("under Settings"). Never inside ordinary prose.
    type Hit = { start: number; end: number; label: string; to: string };
    const hits: Hit[] = [];
    for (const page of APP_PAGES) {
      const re = new RegExp(`(^|\\b(?:under|from|in|on|at|to|via|open|see|the)\\s+)(${page.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(\\s*(?:→|->)|\\b)`, "gi");
      for (const m of chunk.matchAll(re)) {
        const at = (m.index ?? 0) + (m[1]?.length ?? 0);
        const isDestination = Boolean(m[3]?.trim()) || (m[1] ?? "").length > 0 || at === 0;
        if (isDestination) hits.push({ start: at, end: at + m[2].length, label: m[2], to: page.route(text) });
      }
    }
    hits.sort((a, b) => a.start - b.start);
    let cursor = 0;
    for (const hit of hits) {
      if (hit.start < cursor) continue; // skip overlapping matches
      if (hit.start > cursor) nodes.push(<span key={key++}>{chunk.slice(cursor, hit.start)}</span>);
      nodes.push(<Link key={key++} to={hit.to} className="text-primary font-medium hover:underline">{hit.label}</Link>);
      cursor = hit.end;
    }
    if (cursor < chunk.length) nodes.push(<span key={key++}>{chunk.slice(cursor)}</span>);
  };

  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const at = m.index ?? 0;
    if (at > last) pushWithAppLinks(text.slice(last, at));
    const raw = m[0];
    nodes.push(<a key={key++} href={BARE_LINKS[raw] ?? raw} target="_blank" rel="noreferrer" className="text-primary hover:underline break-all">{raw}</a>);
    last = at + raw.length;
  }
  if (last < text.length) pushWithAppLinks(text.slice(last));
  return <>{nodes}</>;
}

export function PlanPage() {
  const { canEdit } = useBrandAccess();
  const pid = useBrandId();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["plan", pid], queryFn: () => api.get<Plan>(`/brands/${pid}/plan`), enabled: !!pid, refetchInterval: 20000 });
  const generate = useMutation({ mutationFn: () => api.post<Job>(`/brands/${pid}/plan/generate`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["jobs"] }); setTimeout(() => qc.invalidateQueries({ queryKey: ["plan", pid] }), 6000); } });
  const extraFilters = useColumnFilters<PlanItem>();
  const [frequency, setFrequency] = useState("");
  const [category, setCategory] = useState("");
  const [mode, setMode] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "id", dir: "asc" });
  // Selection lives in the URL (?item=<id>) so clicking a task navigates to it — shareable, and the back button
  // returns to the previous task or the list.
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("item");
  const location = useLocation();
  const codeFixesOnly = searchParams.get("codeFixes") === "1";
  const setCodeFixesOnly = (enabled: boolean) => setSearchParams(prev => {
    const next = new URLSearchParams(prev);
    next.delete("item");
    if (enabled) next.set("codeFixes", "1"); else next.delete("codeFixes");
    return next;
  }, { replace: true });
  const statusF = searchParams.get("status") ?? "open";
  const setStatusF = (status: string) => setSearchParams(prev => {
    const next = new URLSearchParams(prev);
    if (status === "open") next.delete("status"); else next.set("status", status);
    return next;
  }, { replace: true });
  const openItem = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("item", id);
    setSearchParams(next, { state: { fromTaskList: true }, preventScrollReset: true });
  };
  const closeItem = () => {
    if (location.state?.fromTaskList) {
      navigate(-1);
    } else {
      const next = new URLSearchParams(searchParams);
      next.delete("item");
      setSearchParams(next, { replace: true, preventScrollReset: true });
    }
  };
  const navigate = useNavigate();
  const brandPath = useBrandPath();
  const me = useAppStore((st) => st.user);
  if (selectedId === "developer-fixes") return <CodeFixesRedirect />;
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const s = data.summary;
  const all = allPlanItems(data);
  const empty = all.length === 0;
  const selectedItem = all.find(i => i.id === selectedId);
  const isOpen = (i: PlanItem) => i.section === "routine" ? i.status !== "skipped" : (i.status === "todo" || i.status === "in_progress");
  const isDone = (i: PlanItem) => i.section === "routine" ? (i.completions?.length ?? 0) > 0 : i.status === "done";
  const categories = Array.from(new Set(all.map(categoryKey)));
  const passes = (i: PlanItem) => {
    if (mode && resultMode(i) !== mode) return false;
    if (codeFixesOnly && !i.developer) return false;
    const cadence = frequencyKey(i);
    if (frequency && (frequency === "recurring" ? cadence === "once" : cadence !== frequency)) return false;
    if (category && categoryKey(i) !== category) return false;
    if (mineOnly && (!me?.id || i.assignee_id !== me.id)) return false;
    if (statusF === "open" && !isOpen(i)) return false;
    if (statusF === "done" && !isDone(i)) return false;
    if (q.trim() && !i.title.toLowerCase().includes(q.trim().toLowerCase())) return false;
    return true;
  };
  const rows = extraFilters.apply(all.filter(passes), {
    id: i => i.seq, impact: i => hasImpactEstimate(i) ? Math.round(i.impact) : "—",
  }).sort((a, b) => {
    if (sort.key === "id" && (a.seq == null || b.seq == null)) {
      return a.seq == null ? (b.seq == null ? 0 : 1) : -1;
    }
    if (sort.key === "impact" && (!hasImpactEstimate(a) || !hasImpactEstimate(b))) {
      return Number(hasImpactEstimate(b)) - Number(hasImpactEstimate(a));
    }
    const base = sort.key === "id" ? (a.seq ?? 0) - (b.seq ?? 0)
      : sort.key === "impact" ? a.impact - b.impact
      : sort.key === "category" ? categoryLabel(a).localeCompare(categoryLabel(b))
      : sort.key === "status" ? taskStatus(a).order - taskStatus(b).order
      : (FREQUENCY_ORDER.indexOf(frequencyKey(a)) - FREQUENCY_ORDER.indexOf(frequencyKey(b))) || (b.priority - a.priority);
    return (sort.dir === "asc" ? base : -base) || (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER);
  });
  const sortBy = (key: SortKey) => setSort((st) => st.key === key ? { key, dir: st.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "impact" ? "desc" : "asc" });
  const sortIcon = (key: SortKey) => sort.key !== key ? <ChevronsUpDown className="h-3.5 w-3.5 opacity-60" /> : sort.dir === "asc" ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />;
  const sortButton = (key: SortKey, label: string) => (
    <button type="button" aria-label={`Sort by ${label}`} className="inline-flex align-middle hover:text-foreground" onClick={() => sortBy(key)}>
      {sortIcon(key)}
    </button>
  );
  const sortDirection = (key: SortKey) => sort.key === key ? (sort.dir === "asc" ? "ascending" as const : "descending" as const) : "none" as const;
  const openCount = all.filter(isOpen).length;
  const doneCount = all.filter(isDone).length;
  const cards = [
    { show: true, label: "To do", value: openCount, hint: "Open tasks and active routines.", onSelect: () => { setFrequency(""); setStatusF("open"); } },
    { show: true, label: "Completed", value: doneCount, hint: "Items finished and routines logged.", onSelect: () => { setFrequency(""); setStatusF("done"); } },
    { show: true, label: "Total", value: all.length, hint: "Every item in the plan.", onSelect: () => { setFrequency(""); setCategory(""); setMode(""); setMineOnly(false); setQ(""); extraFilters.clear(); setSearchParams({ status: "all" }, { replace: true }); } },
  ].filter((c) => c.show);

  return (
    <RowSelection rows={rows} rowKey={r => r.id}><div>
      <PageHeader
        title="Your growth plan"
        info="Work through recommended tasks or add your own. Open a task to see its evidence, completion and measured results."
        actions={canEdit && <>
          <AddPlanTask key={pid} pid={pid} onCreated={openItem} />
          <Button type="button" size="sm" variant="outline" onClick={() => generate.mutate()} disabled={generate.isPending}
            data-tooltip="Rebuild the plan from your latest data">
            <RefreshCw aria-hidden="true" className={cn("h-4 w-4", generate.isPending && "animate-spin")} /> Refresh plan
          </Button>
        </>}
      />
      <ErrorBox error={generate.error} />
      {generate.isSuccess && <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">Rebuilding your plan…</div>}

      <div className={cn("workspace-metrics grid grid-cols-2 gap-3 mb-6", STAT_COLS[cards.length] ?? "lg:grid-cols-5")}>
        {cards.map((c) => <Stat key={c.label} label={c.label} value={c.value} hint={c.hint} onSelect={c.onSelect} />)}
      </div>

      {!empty && <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-1">
          <CsvExportButton filename={codeFixesOnly ? "website-code-fixes.csv" : "growth-plan.csv"} rows={rows} columns={PLAN_COLUMNS}
            actions={canEdit ? [
              { label: "Mark complete", allowed: i => !i.verification_source && (!isDone(i) || i.section === "routine"), run: async i => { await api.post(`/brands/${pid}/plan/items/${i.id}/complete`, {}); await refreshPlan(qc, pid); } },
              { label: "Skip", allowed: i => i.status !== "skipped", run: async i => { await api.post(`/brands/${pid}/plan/items/${i.id}/status`, { status: "skipped" }); await refreshPlan(qc, pid); } },
            ] : []} />
        </div>
      </div>}
      {empty ? (
        <EmptyState title="No plan yet">{canEdit ? "Add a task or refresh the plan to generate recommendations from your data." : "Tasks will appear here when your team creates or generates a plan."}</EmptyState>
      ) : (
        <Table containerClassName="rounded-md border">
          <THead><TR><TH className="w-10"><SelectAllRows /></TH>
            <TH aria-sort={sortDirection("id")}>
              <span className="inline-flex items-center gap-1">ID {extraFilters.control("id", "ID")}{sortButton("id", "ID")}</span>
            </TH>
            <TH>Task <HeaderFilter column="Task" active={Boolean(q || codeFixesOnly || mineOnly)}
              onClear={() => { setQ(""); setMineOnly(false); setCodeFixesOnly(false); }}>
              <SearchBox placeholder="Search tasks…" value={q} onSearch={setQ} />
              <label className="flex items-center gap-2"><input type="checkbox" checked={codeFixesOnly} onChange={e => setCodeFixesOnly(e.target.checked)} /> Website code fixes</label>
              {me && <label className="flex items-center gap-2"><input type="checkbox" checked={mineOnly} onChange={e => setMineOnly(e.target.checked)} /> only mine</label>}
            </HeaderFilter></TH>
            <TH aria-sort={sortDirection("frequency")}>
              <span className="inline-flex items-center gap-1">Frequency <HeaderFilter column="Frequency" active={!!frequency} onClear={() => setFrequency("")}>
                <Select aria-label="Frequency" value={frequency} onChange={e => setFrequency(e.target.value)}>
                  <option value="">All frequencies</option><option value="recurring">All recurring tasks</option>
                  {Object.entries(FREQUENCY_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </Select>
              </HeaderFilter>{sortButton("frequency", "Frequency")}</span>
            </TH>
            <TH aria-sort={sortDirection("category")}>
              <span className="inline-flex items-center gap-1">Category <HeaderFilter column="Category" active={!!category} onClear={() => setCategory("")}>
                <Select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)}>
                  <option value="">All categories</option>
                  {categories.map(c => <option key={c} value={c}>{CATEGORY_LABEL[c] ?? c}</option>)}
                </Select>
              </HeaderFilter>{sortButton("category", "Category")}</span>
            </TH>
            <TH aria-sort={sortDirection("status")}>
              <span className="inline-flex items-center gap-1">Status <HeaderFilter column="Status" active={statusF !== "all"} onClear={() => setStatusF("all")}>
                <Select aria-label="Status" value={statusF} onChange={e => setStatusF(e.target.value)}>
                  <option value="open">Open</option><option value="done">Completed</option><option value="all">All</option>
                </Select>
              </HeaderFilter>{sortButton("status", "Status")}</span>
            </TH>
            <TH>Result mode <HeaderFilter column="Result mode" active={!!mode} onClear={() => setMode("")}>
              <Select aria-label="Result mode" value={mode} onChange={e => setMode(e.target.value)}>
                <option value="">All result modes</option><option value="auto">Auto</option><option value="manual">Manual</option>
              </Select>
            </HeaderFilter></TH>
            <TH className="text-right" aria-sort={sortDirection("impact")}>
              <span className="inline-flex items-center gap-1">Impact {extraFilters.control("impact", "Impact")}{sortButton("impact", "Impact")}</span>
            </TH>
          </TR></THead>
          <TBody>
            {rows.length === 0
              ? <TR><TD colSpan={8} className="py-6 text-center text-sm text-muted-foreground">No tasks match these filters.</TD></TR>
              : rows.map((i) => <Item key={i.id} item={i} onSelect={openItem} />)}
          </TBody>
        </Table>
      )}
      <Dialog open={!!selectedItem} onOpenChange={open => { if (!open) closeItem(); }}>
        {selectedItem && <DialogContent drawer title={selectedItem.title}
          onCloseAutoFocus={e => {
            e.preventDefault();
            document.getElementById(`open-task-${selectedItem.id}`)?.focus({ preventScroll: true });
          }}
          headerAction={<Button size="icon" variant="outline" className="h-8 w-8 shrink-0" aria-label="Expand" data-tooltip="Expand" onClick={() => navigate(brandPath(`/plan/${selectedItem.id}`))}>
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>}>
          <ItemDetail key={selectedItem.id} drawer item={selectedItem} pid={pid} members={data.members} schedules={data.result_schedules} onDeleted={closeItem} />
        </DialogContent>}
      </Dialog>
      {s.last_generated_at && <p className="mt-8 text-xs text-muted-foreground">Plan last rebuilt <TimeAgo value={s.last_generated_at} />.</p>}
    </div></RowSelection>
  );
}

const STAT_COLS: Record<number, string> = { 1: "lg:grid-cols-1", 2: "lg:grid-cols-2", 3: "lg:grid-cols-3", 4: "lg:grid-cols-4", 5: "lg:grid-cols-5" };

function Stat({ label, value, hint, onSelect }: { label: string; value: number; hint: string; onSelect: () => void }) {
  return (
    <Card className="cursor-pointer transition-colors hover:border-primary/50 hover:bg-slate-50 dark:hover:bg-slate-800/50" onClick={onSelect}>
      <CardContent className="pt-5">
        <div className="text-xs font-medium text-muted-foreground flex items-center gap-1">{label}<InfoHint>{hint}</InfoHint></div>
        <div className="mt-1 text-3xl font-semibold tabular-nums">{value}</div>
      </CardContent>
    </Card>
  );
}

/** Each row opens its task in the drawer. The title also works as a keyboard trigger. */
function Item({ item, onSelect }: { item: PlanItem; onSelect: (id: string) => void }) {
  const routine = item.section === "routine";
  const done = item.status === "done";
  return (
    <TR className={cn("cursor-pointer align-top", done && "opacity-60", item.due && routine && "bg-primary/5")} onClick={() => onSelect(item.id)}><TD><SelectRow row={item} label={item.title} /></TD>
      <TD className="whitespace-nowrap"><ItemNo n={item.seq} /></TD>
      <TD>
        <button id={`open-task-${item.id}`} type="button" aria-haspopup="dialog" className="text-left font-medium hover:underline">{item.title}</button>
      </TD>
      <TD className="whitespace-nowrap text-xs text-muted-foreground">
        <Badge variant={routine && item.due ? "info" : "outline"}>{frequencyLabel(item)}</Badge>
      </TD>
      <TD className="whitespace-nowrap text-xs text-muted-foreground">{categoryLabel(item)}</TD>
      <TD><TaskStatusBadge item={item} /></TD>
      <TD><Badge variant={resultMode(item) === "auto" ? "info" : "muted"}>{modeLabel(item)}</Badge></TD>
      <TD className="whitespace-nowrap text-right align-middle text-lg font-semibold tabular-nums text-primary">{hasImpactEstimate(item) ? Math.round(item.impact) : <span className="text-muted-foreground" data-tooltip="Impact has not been estimated">—</span>}</TD>
    </TR>
  );
}

/** The dedicated page for one plan item — its full "working": why, steps, evidence and the controls to do it. */
export function PlanItemPage() {
  const pid = useBrandId();
  const { itemId } = useParams<{ itemId: string }>();
  const navigate = useNavigate();
  const brandPath = useBrandPath();
  const { data, isLoading, error } = useQuery({ queryKey: ["plan", pid], queryFn: () => api.get<Plan>(`/brands/${pid}/plan`), enabled: !!pid, refetchInterval: 20000 });
  if (itemId === "developer-fixes") return <CodeFixesRedirect />;
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const all = data ? allPlanItems(data) : [];
  const item = all.find(i => i.id === itemId);
  const back = <Link to="/plan" className="mb-4 inline-flex items-center gap-1 text-sm text-primary hover:underline"><ChevronLeft className="h-4 w-4" /> Back to plan</Link>;
  if (!item) return <div>{back}<EmptyState title="Task not found">It may have been completed or rebuilt. <Link className="text-primary underline" to="/plan">Open the plan</Link>.</EmptyState></div>;
  return (
    <div>
      {back}
      <ItemDetail key={item.id} item={item} pid={pid} members={data!.members} schedules={data?.result_schedules} onDeleted={() => navigate(brandPath("/plan"), { replace: true })} />
    </div>
  );
}

/** Task details are shared by the full page and the drawer. */
type ItemDetailProps = { item: PlanItem; pid: string; members: Plan["members"]; schedules?: ResultSchedules; onDeleted: () => void };

function ItemDetail({ item, pid, members, schedules, onDeleted, drawer = false }: ItemDetailProps & { drawer?: boolean }) {
  return (
    <div>
      <div className="mb-4 flex items-start gap-3">
        <ItemNo n={item.seq} />
        <div className="min-w-0 flex-1">
          {!drawer && <h1 className="text-xl font-semibold">{item.title}</h1>}
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="muted">{frequencyLabel(item)}</Badge>
            <Badge variant="muted">{categoryLabel(item)}</Badge>
            <TaskStatusBadge item={item} />
            {item.origin === "ai" && <span>Added by the AI analyst</span>}
            {item.section === "routine" && item.completions?.length > 0 && (
              <span>{item.completions.length} {item.completions.length === 1 ? "completion" : "completions"}</span>
            )}
            {item.affects?.length > 0 && <span className="flex items-center gap-1"><Target className="h-3 w-3" /> Improves {item.affects.map((a) => a.label).join(", ")}</span>}
          </div>
        </div>
        {hasImpactEstimate(item) && <div className="shrink-0 text-right">
          <div className="text-xs text-muted-foreground">impact</div>
          <div className="text-2xl font-semibold tabular-nums text-primary">{Math.round(item.impact)}</div>
        </div>}
      </div>
      <ItemWorking item={item} pid={pid} members={members} schedules={schedules} onDeleted={onDeleted} />
    </div>
  );
}

/** Everything you do for one item: the explanation, evidence, suggestions and action controls. Rendered on the
 *  item's dedicated page. */
function ItemWorking({ item, pid, members, schedules, onDeleted }: ItemDetailProps) {
  const { canEdit } = useBrandAccess();
  const routine = item.section === "routine";
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [resultDraft, setResultDraft] = useState<string | null>(null);
  const refresh = () => refreshPlan(qc, pid);
  const complete = useMutation({ mutationFn: () => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/complete`, { note: note || null }), onSuccess: () => { setNote(""); refresh(); } });
  const status = useMutation({
    mutationFn: (st: string) => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/status`, { status: st, note: note.trim() || undefined }),
    onSuccess: () => { setNote(""); return refresh(); },
  });
  const assign = useMutation({ mutationFn: (userId: string | null) => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/assign`, { user_id: userId }), onSuccess: refresh });
  const uncomplete = useMutation({ mutationFn: () => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/uncomplete`, {}), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: () => api.delete(`/brands/${pid}/plan/items/${item.id}`),
    onSuccess: async () => { onDeleted(); await refresh(); },
  });
  const manualResult = resultMode(item) === "manual" && !routine;
  const saveResult = useMutation({
    mutationFn: (text: string) => api.put<PlanItem>(`/brands/${pid}/plan/items/${item.id}/manual-result`, { note: text }),
    onSuccess: () => { setResultDraft(null); return refresh(); },
  });
  const writable = ["content", "video", "community", "backlinks", "ai_visibility", "brand"].includes(item.category);
  const done = item.status === "done";
  const sugg = item.suggestions || {};
  return (
    <div className="space-y-4 text-sm">
      {item.why && <p className="whitespace-pre-line text-muted-foreground">{item.why}</p>}
      <PlanItemResults item={item} pid={pid} canEdit={canEdit} schedules={schedules} />
      {canEdit && done && manualResult && (
        resultDraft === null ? <Button variant="outline" size="sm" onClick={() => setResultDraft(item.note ?? "")}>{item.note ? "Edit result" : "Add result"}</Button> :
        <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (resultDraft.trim()) saveResult.mutate(resultDraft.trim()); }}>
          <Textarea aria-label="Result note" value={resultDraft} onChange={e => setResultDraft(e.target.value)} required />
          <div className="flex gap-2"><Button size="sm" type="submit" disabled={saveResult.isPending || !resultDraft.trim()}>Save result</Button>
            <Button size="sm" type="button" variant="ghost" disabled={saveResult.isPending} onClick={() => setResultDraft(null)}>Cancel</Button></div>
          <ErrorBox error={saveResult.error} />
        </form>
      )}
      {item.note && !(manualResult && done) && <p className="whitespace-pre-wrap break-words"><span className="font-medium">Note</span><br />{item.note}</p>}
      {item.section === "manual" && !done && (item.target_urls?.length > 0 || item.target_keywords?.length > 0) && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Targets · {[...item.target_urls, ...item.target_keywords].join(", ")}</p>
      )}
      {item.steps?.length > 0 && <ol className="list-decimal pl-5 space-y-1">{item.steps.map((st, n) => <li key={n}><StepText text={st} /></li>)}</ol>}
      {item.source === "business:listings" && <DestinationsPanel pid={pid} />}
      <ScorePanel item={item} />
      <Suggestions s={sugg} />
      <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
        <span className="text-muted-foreground">Assigned to</span>
        <Select disabled={!canEdit} className="w-56 h-8" value={item.assignee_id ?? ""} onChange={(e) => assign.mutate(e.target.value || null)}>
          <option value="">nobody yet</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.name || m.email}</option>)}
        </Select>
        {members.length === 0 && <span className="text-muted-foreground">Add people under Team to assign work.</span>}
        <ErrorBox error={assign.error} />
      </div>
      {writable && <ContentPanel pid={pid} item={item} />}
      {canEdit && <div className="flex flex-wrap items-end gap-2 pt-1">
        {!done && !item.verification_source && <Textarea rows={1} aria-label={manualResult ? "Result note (optional)" : "Task note"} className="min-h-[36px] flex-1 min-w-[min(100%,16rem)]" placeholder={routine ? "What did you do? (link, title…)" : manualResult ? "Result note (optional)" : "Note (optional)"} value={note} onChange={(e) => setNote(e.target.value)} />}
        {routine ? <Button size="sm" onClick={() => complete.mutate()} disabled={complete.isPending}>Mark done today</Button>
         : item.verification_source ? null
         : done ? <Button size="sm" variant="outline" onClick={() => uncomplete.mutate()} disabled={uncomplete.isPending}><Undo2 className="h-3.5 w-3.5" /> Undo</Button>
                : <Button size="sm" onClick={() => status.mutate("done")} disabled={status.isPending}>Mark done</Button>}
        {routine && item.completions?.length > 0 && <Button size="sm" variant="outline" onClick={() => uncomplete.mutate()} disabled={uncomplete.isPending} data-tooltip="Remove the most recent entry and restore the previous due date"><Undo2 className="h-3.5 w-3.5" /> Undo last</Button>}
        {!routine && item.status === "todo" && <Button size="sm" variant="outline" onClick={() => status.mutate("in_progress")} disabled={status.isPending}>Start task</Button>}
        {item.status === "skipped" ? <Button size="sm" variant="outline" onClick={() => status.mutate("todo")} disabled={status.isPending}>Reopen</Button>
          : !done && <Button size="sm" variant="ghost" onClick={() => status.mutate("skipped")} disabled={status.isPending}>Not relevant</Button>}
        {item.section === "manual" && <Button size="sm" variant="ghost" className="text-red-700 dark:text-red-300" disabled={remove.isPending}
          onClick={() => { if (window.confirm(`Remove “${item.title}” and its recorded results?`)) remove.mutate(); }}>Remove task</Button>}
        <ErrorBox error={complete.error || status.error || uncomplete.error || remove.error} />
      </div>}
      {routine && item.completions?.length > 1 && (
        <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Earlier completions</summary>
          {item.completions.slice(0, -1).reverse().map((c, n) => <div key={n}><TimeAgo value={c.at} />{c.note ? ` — ${c.note}` : ""}</div>)}
        </details>
      )}
    </div>
  );
}

interface Destination { slug: string; name: string; type: string; website_url: string | null; submission_url: string | null; logo_url: string | null; description: string | null; audience: string | null; pricing: string | null; pricing_note: string | null; link_type: string | null; domain_rating: number | null; monthly_traffic: number | null; categories: string[]; subreddit: any }
interface Listings { available: boolean; total: number; filtered?: boolean; matched_tags?: string[]; destinations: Destination[]; reddit: { count: number; subreddits: Destination[] }; audiences: string[] }

/** Recommended places to submit/claim a listing, synced from the awesome-submitlist dataset and matched to the
 *  brand by audience. Subreddits are collapsed into one expandable group. */
function DestinationsPanel({ pid }: { pid: string }) {
  const [audience, setAudience] = useState("");
  const [q, setQ] = useState("");
  const filters = useColumnFilters<Destination>();
  const [showReddit, setShowReddit] = useState(false);
  const params = new URLSearchParams();
  if (audience) params.set("audience", audience);
  if (q.trim()) params.set("q", q.trim());
  const { data, isLoading, isPlaceholderData } = useQuery({ queryKey: ["plan-listings", pid, audience, q], placeholderData: previous => previous, queryFn: () => api.get<Listings>(`/brands/${pid}/plan/listings?${params}`) });
  const fields = {
    type: (d: Destination) => d.type, rating: (d: Destination) => d.domain_rating ?? "—", pricing: (d: Destination) => d.pricing ?? "—",
  };
  const places = filters.apply(isPlaceholderData ? [] : data?.destinations ?? [], fields);
  const subreddits = filters.apply(isPlaceholderData ? [] : data?.reddit.subreddits ?? [], fields);
  const destinations = [...places, ...subreddits];
  const link = (d: Destination) => d.submission_url || d.website_url || undefined;
  return (
    <div className="rounded-md border bg-slate-50 p-3 dark:bg-slate-800/60">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Where to submit {data?.filtered ? "" : "(matched to your audience)"}</div>
      </div>
      {isLoading ? <Loading /> : !data?.available ? (
        <p className="text-xs text-muted-foreground">The submission list has not been synced yet. It refreshes automatically; check back shortly.</p>
      ) : (
        <RowSelection rows={destinations} rowKey={d => d.slug}>
        <CsvExportButton filename="submission-destinations.csv" rows={destinations} columns={[
          { key: "name", label: "Place", value: d => d.name }, { key: "type", label: "Type", value: d => d.type },
          { key: "audience", label: "Audience", value: d => d.audience }, { key: "rating", label: "DR", value: d => d.domain_rating },
          { key: "pricing", label: "Pricing", value: d => d.pricing }, { key: "url", label: "URL", value: link },
        ]} />
        <Table containerClassName="rounded-md border bg-white dark:bg-slate-900">
          <THead><TR><TH className="w-10"><SelectAllRows /></TH>
            <TH>Place <HeaderFilter column="Place" active={!!q} onClear={() => setQ("")}>
              <SearchBox placeholder="Search places…" value={q} onSearch={setQ} />
            </HeaderFilter></TH>
            <TH>Type {filters.control("type", "Type")}</TH>
            <TH>Audience <HeaderFilter column="Audience" active={!!audience} onClear={() => setAudience("")}>
              <Select aria-label="Audience" value={audience} onChange={e => setAudience(e.target.value)}>
                <option value="">{data.filtered ? "All audiences" : "Best matches for you"}</option>
                {data.audiences.map(a => <option key={a} value={a}>{a}</option>)}
              </Select>
            </HeaderFilter></TH>
            <TH className="text-right">DR {filters.control("rating", "DR")}</TH>
            <TH>Pricing {filters.control("pricing", "Pricing")}</TH><TH /></TR></THead>
          <TBody>
            {!destinations.length && !isPlaceholderData && <TR><TD colSpan={7} className="text-center text-muted-foreground">No matching places.</TD></TR>}
            {places.map((d) => (
              <TR key={d.slug}><TD><SelectRow row={d} label={d.name} /></TD>
                <TD><div className="font-medium">{d.name}</div>{d.description && <div className="max-w-md truncate text-xs text-muted-foreground" data-tooltip={d.description}>{d.description}</div>}</TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground">{d.type}</TD>
                <TD className="max-w-xs text-xs text-muted-foreground"><span className="line-clamp-2" data-tooltip={d.audience ?? ""}>{d.audience ?? "—"}</span></TD>
                <TD className="text-right tabular-nums text-xs">{d.domain_rating ?? "—"}</TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground">{d.pricing ?? "—"}</TD>
                <TD className="text-right">{link(d) && <a className="inline-flex items-center gap-1 text-xs text-primary hover:underline" href={link(d)} target="_blank" rel="noreferrer">Submit <ExternalLink className="h-3 w-3" /></a>}</TD>
              </TR>
            ))}
            {subreddits.length > 0 && (
              <Fragment>
                <TR className="cursor-pointer" onClick={() => setShowReddit((v) => !v)}>
                  <TD colSpan={7}>
                    <div className="flex items-center gap-1.5 font-medium">
                      {showReddit ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                      Reddit communities <span className="text-muted-foreground">({filters.active ? subreddits.length : data.reddit.count})</span>
                    </div>
                  </TD>
                </TR>
                {showReddit && subreddits.map((d) => (
                  <TR key={d.slug} className="bg-slate-50/60 dark:bg-slate-800/40"><TD><SelectRow row={d} label={d.name} /></TD>
                    <TD className="pl-9"><div className="font-medium">{d.name}</div>{d.description && <div className="max-w-md truncate text-xs text-muted-foreground" data-tooltip={d.description}>{d.description}</div>}</TD>
                    <TD className="text-xs text-muted-foreground">subreddit</TD>
                    <TD className="max-w-xs text-xs text-muted-foreground"><span className="line-clamp-2" data-tooltip={d.audience ?? ""}>{d.audience ?? "—"}</span></TD>
                    <TD className="text-right tabular-nums text-xs">{d.domain_rating ?? "—"}</TD>
                    <TD className="text-xs text-muted-foreground">—</TD>
                    <TD className="text-right">{link(d) && <a className="inline-flex items-center gap-1 text-xs text-primary hover:underline" href={link(d)} target="_blank" rel="noreferrer">Open <ExternalLink className="h-3 w-3" /></a>}</TD>
                  </TR>
                ))}
              </Fragment>
            )}
          </TBody>
        </Table></RowSelection>
      )}
    </div>
  );
}

function ScorePanel({ item }: { item: PlanItem }) {
  const b = item.score_breakdown || {};
  const ev = item.evidence || [];
  if (!ev.length && !b.formula) return null;
  return (
    <div className="rounded-md border bg-slate-50 dark:bg-slate-800/60 p-3 text-xs space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold uppercase tracking-wide text-muted-foreground">Why this ranks here</span>
        <span className="text-muted-foreground">
          priority <b className="text-foreground">{item.priority}</b> = impact {Math.round(item.impact)} × confidence {fmtPct(item.confidence, 0)} × effort factor {b.effort_factor ?? "—"}
          {b.effort_label ? ` (${b.effort_label})` : ""}
        </span>
      </div>
      {ev.length > 0 && (
        <div>
          <div className="font-medium mb-1">Evidence ({ev.length})</div>
          <ul className="space-y-1">{ev.map((e: any, i: number) => (
            <li key={i} className="rounded border bg-white dark:bg-slate-900 p-2">
              <div className="flex gap-2 items-center">
                <Badge variant={e.measurement_type === "first_party" ? "success" : "muted"}>{String(e.measurement_type || "observed").replace("_", " ")}</Badge>
                <span className="text-muted-foreground">{e.table} · {(e.record_ids || []).length} record(s)</span>
              </div>
              <div className="mt-1 break-words">{e.summary}</div>
            </li>))}</ul>
        </div>
      )}
      {(item.target_urls?.length > 0 || item.target_keywords?.length > 0) && (
        <div className="text-muted-foreground [overflow-wrap:anywhere]">Targets: {[...(item.target_urls || []), ...(item.target_keywords || []).map((k) => `“${k}”`)].slice(0, 8).join(", ")}</div>
      )}
      {item.history?.length > 0 && (
        <details><summary className="cursor-pointer text-muted-foreground">History</summary>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">{item.history.slice(-8).reverse().map((h, i) => (
            <li key={i}><TimeAgo value={h.at} /> · {h.event.replace(/_/g, " ")}{h.from != null ? ` ${h.from} → ${h.to}` : ""}{h.actor ? ` · ${h.actor}` : ""}</li>))}</ul>
        </details>
      )}
    </div>
  );
}

function ContentPanel({ pid, item }: { pid: string; item: PlanItem }) {
  const { canEdit } = useBrandAccess();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const topics: string[] = (item.suggestions?.topics ?? []).map((t: any) => t.topic)
    .concat((item.suggestions?.prompts ?? []).map((p: any) => (typeof p === "string" ? p : p.prompt)))
    .filter(Boolean);
  const [form, setForm] = useState({ kind: item.category === "video" ? "video_script" : "article", channel: item.category === "video" ? "youtube_short" : "blog", topic: topics[0] ?? item.title, notes: "", provider_key: "" });
  const { data: writers } = useQuery({ queryKey: ["writers", pid], queryFn: () => api.get<{ writers: Writer[]; kinds: string[]; channels: string[] }>(`/brands/${pid}/content/writers`), enabled: open });
  const { data: drafts } = useQuery({ queryKey: ["drafts", pid, item.id], queryFn: () => api.get<ContentDraft[]>(`/brands/${pid}/content?plan_item_id=${item.id}`), refetchInterval: (q) => (q.state.data?.length ? false : 5000) });
  const generate = useMutation({
    mutationFn: () => api.post<Job>(`/brands/${pid}/content/generate`, { ...form, plan_item_id: item.id, provider_key: form.provider_key || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["jobs"] }); setTimeout(() => qc.invalidateQueries({ queryKey: ["drafts", pid, item.id] }), 8000); },
  });
  return (
    <RowSelection rows={drafts ?? []} rowKey={r => r.id}><div className="rounded-md border bg-slate-50 dark:bg-slate-800/60 p-3">
      <div className="flex items-center justify-between">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Write it with AI</div>
        {canEdit && <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}><PenLine className="h-3 w-3" /> {open ? "Hide" : "Draft something"}</Button>}
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          <div className="grid md:grid-cols-3 gap-2">
            <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, channel: e.target.value === "video_script" ? "youtube_short" : e.target.value === "social_post" ? "linkedin" : "blog" })}>
              <option value="article">Article</option><option value="social_post">Social post</option><option value="video_script">Video script</option>
            </Select>
            <Select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
              {(writers?.channels ?? ["blog"]).map((c) => <option key={c} value={c}>{c.replace(/_/g, " ")}</option>)}
            </Select>
            <Select value={form.provider_key} onChange={(e) => setForm({ ...form, provider_key: e.target.value })}>
              <option value="">best available writer</option>
              {(writers?.writers ?? []).map((w) => <option key={w.provider_key} value={w.provider_key}>{w.display_name}{w.local ? " (local, open source)" : ""}{w.model ? ` · ${w.model}` : ""}</option>)}
            </Select>
          </div>
          {topics.length > 0 && (
            <Select value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })}>
              {topics.map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
          )}
          <Textarea readOnly={!canEdit} rows={2} placeholder="Anything specific to include? (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          {writers && writers.writers.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300">No AI provider configured. Add one under Providers.</p>}
          <Button size="sm" onClick={() => generate.mutate()} disabled={generate.isPending || !form.topic}><SparkIcon className="h-3 w-3" /> {generate.isPending ? "Writing…" : "Generate draft"}</Button>
          {generate.isSuccess && <span className="ml-2 text-xs text-muted-foreground">Writing…</span>}
          <ErrorBox error={generate.error} />
        </div>
      )}
      {canEdit && !!drafts?.length && <><label className="inline-flex items-center gap-2 text-xs"><SelectAllRows />Select all</label> <BatchActions rows={drafts} actions={[
        { label: "Delete", confirm: true, run: async d => { await api.delete(`/brands/${pid}/content/${d.id}`); await qc.invalidateQueries({ queryKey: ["drafts", pid, item.id] }); } },
        { label: "Mark published", allowed: d => d.status !== "published", run: async d => { await api.patch(`/brands/${pid}/content/${d.id}`, { status: "published" }); await qc.invalidateQueries({ queryKey: ["drafts", pid, item.id] }); } },
      ]} /></>}
      {(drafts ?? []).length > 0 && <div className="mt-3 space-y-2">{drafts!.map((d) => <DraftCard key={d.id} pid={pid} draft={d} itemId={item.id} />)}</div>}
    </div></RowSelection>
  );
}

function DraftCard({ pid, draft, itemId }: { pid: string; draft: ContentDraft; itemId: string }) {
  const { canEdit } = useBrandAccess();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState(draft.body);
  const refresh = () => qc.invalidateQueries({ queryKey: ["drafts", pid, itemId] });
  const save = useMutation({ mutationFn: (b: Record<string, unknown>) => api.patch<ContentDraft>(`/brands/${pid}/content/${draft.id}`, b), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => api.delete(`/brands/${pid}/content/${draft.id}`), onSuccess: refresh });
  const copy = (text: string) => navigator.clipboard?.writeText(text);
  const a = draft.assets || {};
  return (
    <div className="rounded border bg-white dark:bg-slate-900 p-2">
      <div className="flex flex-wrap items-center gap-2"><SelectRow row={draft} label={draft.title || draft.topic} />
        <Badge variant="muted">{draft.kind.replace("_", " ")}</Badge>
        <Badge variant="outline">{draft.channel.replace("_", " ")}</Badge>
        <button className="font-medium text-sm text-left hover:underline flex-1 min-w-0 truncate" onClick={() => setOpen(!open)}>{draft.title || draft.topic}</button>
        <span className="text-xs text-muted-foreground">{draft.model}</span>
        <StatusBadge status={draft.status} />
      </div>
      {open && (
        <div className="mt-2 space-y-2 text-xs">
          {draft.evidence?.length > 0 && <p className="text-muted-foreground">Why this topic: {draft.evidence.map((e) => e.summary).join(" · ")}</p>}
          <Textarea readOnly={!canEdit} rows={10} className="font-mono text-xs" value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant="outline" onClick={() => copy(body)}>Copy text</Button>
            {canEdit && <Button size="sm" variant="outline" onClick={() => save.mutate({ body })} disabled={body === draft.body}>Save</Button>}
            {a.srt && <Button size="sm" variant="outline" onClick={() => copy(a.srt)}>Copy captions (SRT)</Button>}
            {canEdit && draft.status !== "published" && <Button size="sm" variant="ghost" onClick={() => save.mutate({ status: "published" })}>Mark published</Button>}
            {canEdit && <Button size="sm" variant="ghost" onClick={() => del.mutate()}>Delete</Button>}
          </div>
          {a.meta_description && <p><b>Meta description:</b> {a.meta_description}</p>}
          {a.key_takeaway && <p><b>Key takeaway:</b> {a.key_takeaway}</p>}
          {Array.isArray(a.posts) && a.posts.length > 1 && <div><b>Variants:</b>{a.posts.map((p: any, i: number) => <div key={i} className="mt-1 rounded bg-slate-50 dark:bg-slate-800/60 p-2"><div className="text-muted-foreground">{p.channel}</div>{p.text}</div>)}</div>}
          {Array.isArray(a.beats) && <div><b>Shot-by-shot:</b><ul className="list-disc pl-4">{a.beats.map((b: any, i: number) => <li key={i}><span className="text-muted-foreground">{b.t}</span> — say: {b.say} · show: {b.show}</li>)}</ul></div>}
          {Array.isArray(a.shot_list) && <p><b>Shots:</b> {a.shot_list.join(" · ")}</p>}
          {Array.isArray(a.hashtags) && <p><b>Hashtags:</b> {a.hashtags.join(" ")}</p>}
          {a.render_hint && <p className="text-muted-foreground">{a.render_hint}</p>}
          {a.warning && <p className="text-amber-700 dark:text-amber-300">{a.warning}</p>}
          <ErrorBox error={save.error || del.error} />
        </div>
      )}
    </div>
  );
}

/** A link that never widens its container: one line, ellipsis, full URL on hover. */
function PathLink({ url, showHost = false }: { url: string; showHost?: boolean }) {
  const shown = (showHost ? url : url.replace(/^https?:\/\/[^/]+/, "")) || "/";
  return (
    <a className="inline-block max-w-full truncate align-bottom text-primary hover:underline" href={url} target="_blank" rel="noreferrer" data-tooltip={url}>
      {shown}
    </a>
  );
}

interface SearchSuggestion { query: string; page?: string; impressions?: number; position?: number; title_placeholder?: string }

function Suggestions({ s }: { s: Record<string, any> }) {
  const filters = useColumnFilters<SearchSuggestion>();
  const blocks: JSX.Element[] = [];
  const panel = (title: string, body: JSX.Element, key: string) => (
    <div key={key} className="rounded-md border bg-slate-50 dark:bg-slate-800/60 p-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">{title}</div>{body}
    </div>
  );
  if (Array.isArray(s.success_criteria) && s.success_criteria.length) {
    blocks.push(panel("What completion looks like", <ul className="list-disc pl-4 text-sm">{s.success_criteria.map((v: string, i: number) => <li key={i}>{v}</li>)}</ul>, "success_criteria"));
  }
  if (s.measurement) blocks.push(panel("How to measure progress", <p className="text-sm">{s.measurement}</p>, "measurement"));
  if (Array.isArray(s.topics) && s.topics.length) {
    blocks.push(panel("Pick a topic", <div className="space-y-3">{s.topics.map((t: any, i: number) => (
      <div key={i} className="border-l-2 border-primary/40 pl-3">
        <div className="font-medium">{t.topic}</div>
        <div className="text-xs text-muted-foreground">{t.source}: {t.reason}</div>
        {(t.outline || t.script) && <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">{(t.outline || t.script).map((o: string, n: number) => <li key={n}>{o}</li>)}</ul>}
        {t.page && <a className="text-xs text-primary hover:underline" href={t.page} target="_blank" rel="noreferrer">{t.page}</a>}
      </div>))}</div>, "topics"));
  }
  if (Array.isArray(s.queries) && s.queries.length) {
    const queries = filters.apply(s.queries, {
      query: q => q.query, page: q => q.page, impressions: q => q.impressions, position: q => q.position, title: q => q.title_placeholder ?? "—",
    });
    blocks.push(panel("Searches to act on", <RowSelection rows={queries} rowKey={q => JSON.stringify([q.query, q.page])}>
      <CsvExportButton filename="plan-searches.csv" rows={queries} columns={[
        { key: "query", label: "Search", value: q => q.query }, { key: "page", label: "Page", value: q => q.page },
        { key: "impressions", label: "Impressions", value: q => q.impressions }, { key: "position", label: "Position", value: q => q.position },
        { key: "title", label: "New title idea", value: q => q.title_placeholder },
      ]} />
      <div className="overflow-auto"><table className="w-full text-xs"><thead className="sticky top-0 z-20 bg-white text-muted-foreground shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-900"><tr><th className="w-10"><SelectAllRows /></th><th className="text-left py-1">Search {filters.control("query", "Search")}</th><th className="text-left">Page {filters.control("page", "Page")}</th><th className="text-right">Impr. {filters.control("impressions", "Impr.")}</th><th className="text-right">Pos. {filters.control("position", "Pos.")}</th><th className="text-left pl-3">New title idea {filters.control("title", "New title idea")}</th></tr></thead>
      <tbody>{!queries.length && <tr><td colSpan={6} className="py-2 text-center text-muted-foreground">No matching searches.</td></tr>}
        {queries.map((q, i) => <tr key={i} className="border-t"><td><SelectRow row={q} label={q.query} /></td><td className="py-1 pr-2">{q.query}</td><td className="max-w-[14rem] truncate"><a className="text-primary hover:underline" href={q.page} target="_blank" rel="noreferrer">{q.page?.replace(/^https?:\/\/[^/]+/, "")}</a></td><td className="text-right tabular-nums">{q.impressions}</td><td className="text-right tabular-nums">{q.position}</td><td className="pl-3 text-muted-foreground">{q.title_placeholder ?? "—"}</td></tr>)}</tbody></table></div></RowSelection>, "queries"));
  }
  if (Array.isArray(s.prompts) && s.prompts.length) {
    blocks.push(panel("Questions where AI never mentions you", <div className="space-y-3">{s.prompts.map((p: any, i: number) => (
      <div key={i} className="border-l-2 border-amber-400 pl-3">
        <div className="font-medium">{p.prompt}</div>
        <div className="text-xs text-muted-foreground">{p.providers?.join(", ")}{p.competitors && Object.keys(p.competitors).length ? ` · recommends instead: ${Object.entries(p.competitors).map(([n, r]: any) => `${n} ${fmtPct(r, 0)}`).join(", ")}` : ""}</div>
        {p.outline && <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">{p.outline.map((o: string, n: number) => <li key={n}>{o}</li>)}</ul>}
      </div>))}</div>, "prompts"));
  }
  if (Array.isArray(s.pages) && s.pages.length) {
    blocks.push(panel(`Pages to change (${s.count ?? s.pages.length})`, <ul className="space-y-1 text-xs max-h-64 overflow-auto">{s.pages.map((p: any, i: number) => (
      <li key={i} className="flex gap-2 min-w-0"><PathLink url={String(p.url ?? p.page ?? "")} />
        <span className="text-muted-foreground truncate min-w-0">{p.detail ?? (p.score != null ? `score ${p.score}` : "")}{p.drop_pct ? ` — down ${p.drop_pct}% (${p.clicks_before} → ${p.clicks_now} clicks)` : ""}{p.audits ? ` — ${p.audits.join(", ")}` : ""}</span></li>))}</ul>, "pages"));
  }
  if (Array.isArray(s.threads) && s.threads.length) {
    blocks.push(panel("Conversations to join", <ul className="space-y-1 text-xs">{s.threads.map((t: any, i: number) => (
      <li key={i}><a className="text-primary hover:underline" href={t.url} target="_blank" rel="noreferrer">{t.title} <ExternalLink className="inline h-3 w-3" /></a> <span className="text-muted-foreground">· {t.source} · {String(t.intent).replace(/_/g, " ")}</span></li>))}</ul>, "threads"));
  }
  if (Array.isArray(s.search_phrases) && s.search_phrases.length) {
    blocks.push(panel("Or search these phrases", <div className="flex flex-wrap gap-1 text-xs">{s.search_phrases.map((p: string, i: number) => <code key={i} className="rounded border bg-white dark:bg-slate-900 px-1.5 py-0.5">{p}</code>)}</div>, "phrases"));
  }
  if (Array.isArray(s.ai_cited_domains) && s.ai_cited_domains.length) {
    blocks.push(panel("Sites AI assistants cite for your topics — get mentioned there", <ul className="space-y-1 text-xs">{s.ai_cited_domains.map((d: any, i: number) => (
      <li key={i}><b>{d.domain}</b> <span className="text-muted-foreground">· cited {d.cited}× · {d.why}</span>{d.example && <> · <a className="text-primary hover:underline" href={d.example} target="_blank" rel="noreferrer">example</a></>}</li>))}</ul>, "cited"));
  }
  if (Array.isArray(s.generic_targets) && s.generic_targets.length) {
    blocks.push(panel("Other places worth a link", <ul className="list-disc pl-4 space-y-1 text-xs">{s.generic_targets.map((t: any, i: number) => <li key={i}><b>{t.domain}</b> — <span className="text-muted-foreground">{t.why}</span></li>)}</ul>, "generic"));
  }
  if (Array.isArray(s.checks) && s.checks.length) {
    blocks.push(panel("Walk through these as a new customer", <ol className="space-y-1 text-xs list-none">{s.checks.map((c: any, i: number) => (
      <li key={i} className="flex gap-2"><span className="font-semibold shrink-0 w-24">{c.stage}</span><span>{c.question}</span></li>))}</ol>, "checks"));
  }
  if (Array.isArray(s.coverage) && s.coverage.length) {
    blocks.push(panel("What we found on your site", <ul className="space-y-1 text-xs">{s.coverage.map((c: any, i: number) => (
      <li key={i} className="flex gap-2 items-start min-w-0">
        <span className={cn("shrink-0", c.found ? "text-emerald-600" : "text-amber-600")}>{c.found ? <Check className="inline h-3.5 w-3.5" /> : <Minus className="inline h-3.5 w-3.5" />}</span>
        <span className="min-w-0"><b>{c.area}</b> <span className="text-muted-foreground">({c.stage})</span>{c.found && c.examples?.[0]
          ? <> · <PathLink url={String(c.examples[0])} /></>
          : <span className="text-muted-foreground"> · not found — {c.why}</span>}</span>
      </li>))}</ul>, "coverage"));
  }
  if (Array.isArray(s.missing) && s.missing.length) {
    blocks.push(panel("Pages to create", <ul className="space-y-1 text-xs">{s.missing.map((c: any, i: number) => (
      <li key={i}><b>{c.area}</b> <span className="text-muted-foreground">({c.stage}) — {c.why}</span></li>))}</ul>, "missing"));
  }
  if (Array.isArray(s.found) && s.found.length) {
    blocks.push(panel("Addresses found on your site", <div className="flex flex-wrap gap-1 text-xs">{s.found.map((e: string, i: number) => <code key={i} className="rounded border bg-white dark:bg-slate-900 px-1.5 py-0.5">{e}</code>)}</div>, "found"));
  }
  if (s.suggested) {
    blocks.push(panel("Suggested instead", <div className="flex flex-wrap gap-1 text-xs">{(Array.isArray(s.suggested) ? s.suggested : [s.suggested]).map((e: string, i: number) => <code key={i} className="rounded border bg-white dark:bg-slate-900 px-1.5 py-0.5">{e}</code>)}</div>, "suggested"));
  }
  if (s.detected) {
    blocks.push(panel("What we checked", <ul className="text-xs space-y-0.5">{Object.entries(s.detected).map(([k, v]: any) => (
      <li key={k}><span className={v ? "text-emerald-600" : "text-amber-600"}>{v ? <Check className="inline h-3.5 w-3.5" /> : <Minus className="inline h-3.5 w-3.5" />}</span> {k.replace(/_/g, " ")}{typeof v === "string" ? <span className="text-muted-foreground"> · {v}</span> : ""}</li>))}</ul>, "detected"));
  }
  if (s.outreach_template) blocks.push(panel("Outreach template", <p className="text-xs whitespace-pre-wrap text-muted-foreground">{s.outreach_template}</p>, "outreach"));
  if (Array.isArray(s.changes) && s.changes.length) {
    blocks.push(panel("Competitor changes detected", <ul className="space-y-1 text-xs">{s.changes.map((c: any, i: number) => (
      <li key={i} className="min-w-0"><b>{c.competitor ?? "Competitor"}</b> <PathLink url={String(c.url ?? "")} showHost /> <span className="text-muted-foreground">· <TimeAgo value={c.when} />{c.prices_added?.length ? ` · new prices: ${c.prices_added.join(", ")}` : ""}</span></li>))}</ul>, "changes"));
  }
  if (s.share_of_voice) {
    blocks.push(panel("Share of voice in AI answers", <ul className="text-xs space-y-0.5">{Object.entries(s.share_of_voice).map(([n, r]: any) => <li key={n} className={n === "you" ? "font-semibold" : ""}>{n === "you" ? "You" : n}: {fmtPct(r, 0)}</li>)}</ul>, "sov"));
  }
  // Two producers fill `keywords`: the setup rule sends plain phrases from search data, the content-gap rule sends
  // {keyword, importance} rows for the target keywords with no page yet.
  if (Array.isArray(s.keywords) && s.keywords.length) {
    const objects = typeof s.keywords[0] === "object";
    blocks.push(panel(objects ? "Keywords with no page yet" : "Suggested from your own search data",
      <div className="flex flex-wrap gap-1 text-xs">{s.keywords.map((k: any, i: number) => (
        <code key={i} className="rounded border bg-white dark:bg-slate-900 px-1.5 py-0.5"
              data-tooltip={k?.importance != null ? `importance ${k.importance}` : undefined}>
          {typeof k === "string" ? k : String(k?.keyword ?? "")}
        </code>))}</div>, "kw"));
  }
  if (Array.isArray(s.prompts) && typeof s.prompts[0] === "string") blocks.push(panel("Prompts to add", <ul className="list-disc pl-4 text-xs">{s.prompts.map((p: string, i: number) => <li key={i}>{p}</li>)}</ul>, "pr"));
  if (s.page && !s.pages) blocks.push(panel("Page", <div className="text-xs"><PathLink url={String(s.page)} showHost /></div>, "page"));
  if (s.new_in_last_24h != null) blocks.push(panel("New mentions", <p className="text-xs">{s.new_in_last_24h} new in the last 24 hours — <Link className="text-primary hover:underline" to="/brand">open Brand Monitoring</Link></p>, "nm"));
  if (s.note) blocks.push(panel("Note", <p className="text-xs text-muted-foreground">{s.note}</p>, "note"));
  if (s.watched_pages_hint) blocks.push(panel("Tip", <p className="text-xs text-muted-foreground">{s.watched_pages_hint}</p>, "hint"));
  if (s.last_run) blocks.push(panel("Last run", <p className="text-xs text-muted-foreground flex items-center gap-1"><Clock className="h-3 w-3" /> <TimeAgo value={s.last_run.observed_at} fallback="never" /> · {s.last_run.samples ?? 0} samples · you appear in {fmtPct(s.last_run.brand_mention_rate, 0)}</p>, "lr"));
  return blocks.length ? <div className="space-y-2">{blocks}</div> : null;
}
