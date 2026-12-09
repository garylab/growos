import { CsvExportButton } from "@/components/ui/csv-export";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { BatchActions } from "@/components/ui/batch-actions";
import { useBrandAccess } from "@/hooks/useBrandAccess";
import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BrandLink as Link } from "@/components/BrandLink";
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsUpDown, Clock, Code2, Download, ExternalLink, Maximize2, Minus, RefreshCw, Target, Undo2, X } from "lucide-react";
import { api, type ContentDraft, type Job, type Writer } from "@/lib/api";
import { useBrand, useBrandId, useBrandPath } from "@/hooks/useBrand";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { SearchBox } from "@/components/ui/search-box";
import { useAppStore } from "@/store/app";
import { PenLine, Sparkles as SparkIcon } from "lucide-react";
import { EmptyState, ErrorBox, InfoHint, Loading, PageHeader } from "@/components/ui/misc";
import { cn, fmtPct } from "@/lib/utils";
import { TimeAgo } from "@/components/ui/time";

export interface PlanItem {
  id: string; seq: number | null; key: string; section: "setup" | "business" | "strategy" | "fix" | "routine"; cadence: string; category: string; title: string; why: string;
  steps: string[]; suggestions: Record<string, any>; evidence: any[]; impact: number; effort: number; priority: number;
  status: string; completions: { at: string; note: string | null }[]; next_due_at: string | null; last_done_at: string | null;
  resolved_at: string | null; source: string; note: string | null; due: boolean;
  assignee_id: string | null; assignee: { id: string; email: string; name: string | null } | null; due_date: string | null;
  confidence: number; score_breakdown: Record<string, any>; origin: string; target_urls: string[]; target_keywords: string[];
  history: { at: string; event: string; actor?: string; from?: number; to?: number }[];
  affects: { key: string; label: string }[];
  /** True when a developer can close it by changing the site's code, templates, headers or server config. */
  developer: boolean;
}
interface Plan { summary: { open_fixes: number; setup_open: number; business_open: number; fix_open: number; routines_due: number; routines_total: number; done_total: number; last_generated_at: string | null; total: number }; setup: PlanItem[]; business: PlanItem[]; strategy?: PlanItem[]; fix: PlanItem[]; routine: PlanItem[]; members: { id: string; email: string; name: string | null }[] }

const CATEGORY_LABEL: Record<string, string> = {
  website: "Website", content: "Content", video: "Video", community: "Community", backlinks: "Backlinks & mentions",
  conversion: "Turn visitors into customers", competitors: "Competitors", ai_visibility: "AI assistants", brand: "Brand",
  business: "Business basics", setup: "Setup",
};
const CADENCE_LABEL: Record<string, string> = { daily: "Every day", weekly: "Every week", monthly: "Every month", once: "One time" };
const GROUP_LABEL: Record<string, string> = { setup: "Start here", business: "Business basics", strategy: "Growth initiatives", fix: "Fix once", routine: "Keep doing" };
const GROUP_ORDER: Record<string, number> = { setup: 0, strategy: 1, business: 2, fix: 3, routine: 4 };
type SortKey = "id" | "group" | "category" | "status" | "impact";
const STATUS_ORDER: Record<string, number> = { todo: 0, in_progress: 1, done: 2, skipped: 3 };
const STATUS_LABEL: Record<string, string> = { todo: "to do", in_progress: "in progress", done: "done", skipped: "skipped" };

/** The synthetic plan row that bundles every developer-fixable task into one to-do list. Not a real item on the
 *  server; its members are the items flagged `developer`. Addressable as ?item=developer-fixes and /plan/developer-fixes. */
export const DEV_BUNDLE_ID = "developer-fixes";
const isBundle = (i: PlanItem) => i.id === DEV_BUNDLE_ID;

function bundleOf(members: PlanItem[]): PlanItem {
  const open = members.filter((i) => i.status === "todo" || i.status === "in_progress");
  const status = members.length && open.length === 0 ? "done" : members.some((i) => i.status === "in_progress") || open.length < members.length ? "in_progress" : "todo";
  const top = members.reduce<PlanItem | null>((a, b) => (a == null || b.impact > a.impact ? b : a), null);
  return {
    id: DEV_BUNDLE_ID, seq: null, key: DEV_BUNDLE_ID, section: "fix", cadence: "once", category: "website",
    title: `Website code fixes — ${open.length} task${open.length === 1 ? "" : "s"} for a developer`,
    why: "Everything a developer can fix in the site's source code, templates, headers or server config, bundled into one to-do list. Download it as Markdown and hand it over — or paste it into an AI coding assistant to fix in one go.",
    steps: [], suggestions: {}, evidence: [], impact: top?.impact ?? 0, effort: 2, priority: top?.priority ?? 0, status,
    completions: [], next_due_at: null, last_done_at: null, resolved_at: null, source: "bundle", note: null, due: false,
    assignee_id: null, assignee: null, due_date: null, confidence: 1, score_breakdown: {}, origin: "rule", target_urls: [], target_keywords: [],
    history: [], affects: top?.affects ?? [], developer: false,
  };
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** The whole plan as Markdown, so it can be pasted into an AI assistant to work through or fix. Exports every
 *  item regardless of the on-screen filters. */
function planToMarkdown(data: Plan, brand: string): string {
  const item = (i: PlanItem, n: number): string => {
    const meta = [
      `status: ${i.status}`,
      `category: ${CATEGORY_LABEL[i.category] ?? i.category}`,
      i.cadence && i.cadence !== "once" ? `cadence: ${CADENCE_LABEL[i.cadence] ?? i.cadence}` : null,
      `impact: ${Math.round(i.impact)}`,
      `priority: ${i.priority}`,
    ].filter(Boolean);
    const L = [`### ${n}. ${i.title}`, `- ${meta.join(" · ")}`];
    if (i.affects?.length) L.push(`- Improves: ${i.affects.map((a) => a.label).join(", ")}`);
    if (i.why) L.push(`- Why: ${i.why}`);
    if (i.target_urls?.length) L.push(`- Target URLs: ${i.target_urls.join(", ")}`);
    if (i.target_keywords?.length) L.push(`- Target keywords: ${i.target_keywords.join(", ")}`);
    if (i.steps?.length) L.push(`- Steps:`, ...i.steps.map((st, k) => `  ${k + 1}. ${st}`));
    if (i.suggestions?.success_criteria?.length) L.push("- Completion criteria:", ...i.suggestions.success_criteria.map((v: string) => `  - ${v}`));
    if (i.suggestions?.measurement) L.push(`- Measurement: ${i.suggestions.measurement}`);
    return L.join("\n");
  };
  const section = (title: string, items: PlanItem[]): string[] =>
    items.length ? [`## ${title} (${items.length})`, "", ...items.map((i, idx) => item(i, idx + 1) + "\n")] : [];
  return [
    `# Growth Plan — ${brand}`, "", `Exported ${new Date().toISOString().slice(0, 10)}`, "",
    ...section("Start here", data.setup),
    ...section("Business basics", data.business ?? []),
    ...section("Growth initiatives", data.strategy ?? []),
    ...section("Fix once", data.fix),
    ...section("Keep doing (routines)", data.routine),
  ].join("\n");
}
/** Stands in for the number on the developer bundle row, which is not a numbered task itself. */
function BundleNo() {
  return <span className="flex h-7 min-w-[1.75rem] shrink-0 items-center justify-center rounded-md bg-primary/10 px-1 text-primary" title="Developer to-do list"><Code2 className="h-4 w-4" /></span>;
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
  { label: "Results", route: () => "/results" },
  { label: "Brand Monitoring", route: () => "/brand/mentions" },
  { label: "Brand Intelligence", route: () => "/brand/mentions" },
  { label: "SEO Performance", route: (s) => (/search console|search performance|property|sync/i.test(s) ? "/seo/search-performance"
      : /lighthouse|page performance|core web vitals/i.test(s) ? "/seo/page-performance" : "/seo/audit-and-pages") },
  { label: "SEO Intelligence", route: (s) => (/search console|search performance|property|sync/i.test(s) ? "/seo/search-performance"
      : /lighthouse|page performance|core web vitals/i.test(s) ? "/seo/page-performance" : "/seo/audit-and-pages") },
  { label: "Connections", route: () => "/connections" },
  { label: "Configurations", route: () => "/configurations" },
  { label: "Integrations", route: s => /analytics|search console|bing/i.test(s) ? "/connections" : "/configurations" },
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
  const { data: brand } = useBrand();
  const { data: linked } = useQuery({ queryKey: ["linked-actions", pid], queryFn: () => api.get<Record<string, { action_id: string; status: string }>>(`/brands/${pid}/actions/linked`), enabled: !!pid });
  const generate = useMutation({ mutationFn: () => api.post<Job>(`/brands/${pid}/plan/generate`), onSuccess: () => { qc.invalidateQueries({ queryKey: ["jobs"] }); setTimeout(() => qc.invalidateQueries({ queryKey: ["plan", pid] }), 6000); } });
  const downloadPlan = (selected?: PlanItem[]) => {
    if (!data) return;
    const name = brand?.name ?? "brand";
    const plan = selected ? {
      ...data, setup: selected.filter(i => i.section === "setup"), business: selected.filter(i => i.section === "business"),
      strategy: selected.filter(i => i.section === "strategy"), fix: selected.filter(i => i.section === "fix"),
      routine: selected.filter(i => i.section === "routine"),
    } : data;
    const blob = new Blob([planToMarkdown(plan, name)], { type: "text/markdown;charset=utf-8" });
    saveBlob(blob, `growth-plan-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.md`);
  };
  const [group, setGroup] = useState("");
  const [category, setCategory] = useState("");
  const [statusF, setStatusF] = useState<"open" | "done" | "all">("open");
  const [mineOnly, setMineOnly] = useState(false);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "id", dir: "asc" });
  // Selection lives in the URL (?item=<id>) so clicking a task navigates to it — shareable, and the back button
  // returns to the previous task or the list.
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("item");
  const setSelectedId = (id: string | null) => setSearchParams(id ? { item: id } : {});
  const navigate = useNavigate();
  const brandPath = useBrandPath();
  const me = useAppStore((st) => st.user);
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const s = data.summary;
  const all = [...data.setup, ...(data.business ?? []), ...(data.strategy ?? []), ...data.fix, ...data.routine];
  const empty = all.length === 0;
  // Developer-fixable tasks are collapsed into one bundle row; the bundle passes the filters when any member does.
  const devItems = all.filter((i) => i.developer && i.status !== "skipped");
  const bundle = devItems.length ? bundleOf(devItems) : null;
  const selectedItem = selectedId ? (selectedId === DEV_BUNDLE_ID ? bundle : all.find((i) => i.id === selectedId) ?? null) : null;
  const isOpen = (i: PlanItem) => i.section === "routine" ? i.status !== "skipped" : (i.status === "todo" || i.status === "in_progress");
  const isDone = (i: PlanItem) => i.section === "routine" ? (i.completions?.length ?? 0) > 0 : i.status === "done";
  const categories = Array.from(new Set(all.map((i) => i.category)));
  const passes = (i: PlanItem) => {
    if (group && i.section !== group && !(isBundle(i) && group === "fix")) return false;
    if (category && i.category !== category) return false;
    if (mineOnly && (!me?.id || i.assignee_id !== me.id)) return false;
    if (statusF === "open" && !isOpen(i)) return false;
    if (statusF === "done" && !isDone(i)) return false;
    if (q.trim() && !i.title.toLowerCase().includes(q.trim().toLowerCase())) return false;
    return true;
  };
  const filtered = all.filter((i) => !i.developer || i.status === "skipped").filter(passes);
  if (bundle && (!group || group === "fix") && devItems.some((i) => passes({ ...i, section: "fix" }))) filtered.push(bundle);
  const rows = [...filtered].sort((a, b) => {
    if (sort.key === "id" && (a.seq == null || b.seq == null)) {
      return a.seq == null ? (b.seq == null ? 0 : 1) : -1;
    }
    const base = sort.key === "id" ? (a.seq ?? 0) - (b.seq ?? 0)
      : sort.key === "impact" ? a.impact - b.impact
      : sort.key === "category" ? (CATEGORY_LABEL[a.category] ?? a.category).localeCompare(CATEGORY_LABEL[b.category] ?? b.category)
      : sort.key === "status" ? (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)
      : ((GROUP_ORDER[a.section] ?? 9) - (GROUP_ORDER[b.section] ?? 9)) || (b.priority - a.priority);
    return (sort.dir === "asc" ? base : -base) || (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER);
  });
  const sortBy = (key: SortKey) => setSort((st) => st.key === key ? { key, dir: st.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "impact" ? "desc" : "asc" });
  const sortIcon = (key: SortKey) => sort.key !== key ? <ChevronsUpDown className="h-3.5 w-3.5 opacity-60" /> : sort.dir === "asc" ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />;
  const sortDirection = (key: SortKey) => sort.key === key ? (sort.dir === "asc" ? "ascending" as const : "descending" as const) : "none" as const;
  const openCount = all.filter(isOpen).length;
  const doneCount = all.filter(isDone).length;
  const cards = [
    { show: true, label: "To be done", value: openCount, hint: "Open items: still to do or in progress, plus routines not skipped.", onSelect: () => { setGroup(""); setStatusF("open"); } },
    { show: true, label: "Completed", value: doneCount, hint: "Items finished and routines logged.", onSelect: () => { setGroup(""); setStatusF("done"); } },
    { show: true, label: "Total", value: all.length, hint: "Every item in the plan, across all groups.", onSelect: () => { setGroup(""); setCategory(""); setMineOnly(false); setQ(""); setStatusF("all"); } },
  ].filter((c) => c.show);

  return (
    <RowSelection rows={rows} rowKey={r => r.id}><div>
      <PageHeader
        title="Your growth plan"
        info="Everything to do to get found more often and turn that into sales. Choose a growth initiative, address the one-time fixes, then keep the weekly habits going."
      />
      <ErrorBox error={generate.error} />
      {generate.isSuccess && <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">Rebuilding your plan…</div>}

      <div className={cn("workspace-metrics grid grid-cols-2 gap-3 mb-6", STAT_COLS[cards.length] ?? "lg:grid-cols-5")}>
        {cards.map((c) => <Stat key={c.label} label={c.label} value={c.value} hint={c.hint} onSelect={c.onSelect} />)}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {!empty && <>
          <BatchActions rows={rows} exportLabel="Export Markdown" onExport={items => downloadPlan(items.flatMap(i => isBundle(i) ? devItems.filter(d => passes({ ...d, section: "fix" })) : [i]))} actions={canEdit ? [
            { label: "Mark complete", allowed: i => !isBundle(i) && (!isDone(i) || i.section === "routine"), run: async i => { await api.post(`/brands/${pid}/plan/items/${i.id}/complete`, {}); await qc.invalidateQueries({ queryKey: ["plan", pid] }); } },
            { label: "Skip", allowed: i => !isBundle(i) && i.status !== "skipped", run: async i => { await api.post(`/brands/${pid}/plan/items/${i.id}/status`, { status: "skipped" }); await qc.invalidateQueries({ queryKey: ["plan", pid] }); } },
          ] : []} />
          <Select className="w-40" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">All groups</option>
            <option value="setup">Start here</option>
            <option value="strategy">Growth initiatives</option>
            <option value="business">Business basics</option>
            <option value="fix">Fix once</option>
            <option value="routine">Keep doing</option>
          </Select>
          <Select className="w-44" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c] ?? c}</option>)}
          </Select>
          <Select className="w-36" value={statusF} onChange={(e) => setStatusF(e.target.value as "open" | "done" | "all")}>
            <option value="open">Open</option>
            <option value="done">Completed</option>
            <option value="all">All</option>
          </Select>
          {me && <label className="flex items-center gap-1 text-xs text-muted-foreground"><input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> only mine</label>}
          <SearchBox className="w-[20rem]" placeholder="Search tasks…" value={q} onSearch={setQ} />
        </>}
        <div className="ml-auto flex gap-1">
          {canEdit && <Button size="icon" onClick={() => generate.mutate()} disabled={generate.isPending} aria-label="Refresh plan" title="Refresh plan — rebuild it from your latest data"><RefreshCw className={cn("h-4 w-4", generate.isPending && "animate-spin")} /></Button>}
          <Button size="icon" variant="outline" onClick={() => downloadPlan()} disabled={!data} aria-label="Download the whole plan as Markdown" title="Download the whole plan as Markdown — paste it into an AI assistant to work through"><Download className="h-4 w-4" /></Button>
        </div>
      </div>
      {empty ? (
        <EmptyState title="No plan yet">{canEdit ? "Refresh the plan or start a website audit using Run in the sidebar." : "No growth plan has been generated for this brand."}</EmptyState>
      ) : selectedItem ? (
        // Master–detail: the list collapses into a compact column on the left, the task opens on the right.
        <div className="flex items-start gap-4">
          <div className="w-80 shrink-0 divide-y divide-border overflow-y-auto rounded-md border max-h-[calc(100vh-15rem)]">
            {rows.length === 0
              ? <p className="py-6 text-center text-sm text-muted-foreground">No tasks match these filters.</p>
              : rows.map((i) => <ItemCard key={i.id} item={i} tracked={!!linked?.[i.id]} selected={i.id === selectedId || (isBundle(i) && devItems.some((d) => d.id === selectedId))} onSelect={setSelectedId} />)}
          </div>
          <div className="min-w-0 flex-1 overflow-y-auto rounded-md border bg-white p-5 dark:bg-slate-900 max-h-[calc(100vh-15rem)]">
            <div className="mb-3 flex items-center justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => navigate(brandPath(`/plan/${selectedItem.id}`))} title="Open the full-width page"><Maximize2 className="h-3.5 w-3.5" /> Expand</Button>
              <Button size="icon" variant="ghost" aria-label="Close detail" onClick={() => setSelectedId(null)}><X className="h-4 w-4" /></Button>
            </div>
            {isBundle(selectedItem)
              ? <BundleDetail bundle={selectedItem} members={devItems} pid={pid} onOpen={setSelectedId} />
              : <ItemDetail item={selectedItem} pid={pid} members={data.members} />}
          </div>
        </div>
      ) : (
        <Table containerClassName="rounded-md border">
          <THead><TR><TH className="w-10"><SelectAllRows /></TH>
            <TH aria-sort={sortDirection("id")}>
              <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy("id")}>ID {sortIcon("id")}</button>
            </TH>
            <TH>Task</TH>
            <TH aria-sort={sortDirection("group")}>
              <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy("group")}>Group {sortIcon("group")}</button>
            </TH>
            <TH aria-sort={sortDirection("category")}>
              <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy("category")}>Category {sortIcon("category")}</button>
            </TH>
            <TH aria-sort={sortDirection("status")}>
              <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy("status")}>Status {sortIcon("status")}</button>
            </TH>
            <TH className="text-right" aria-sort={sortDirection("impact")}>
              <button type="button" className="ml-auto inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy("impact")}>Impact {sortIcon("impact")}</button>
            </TH>
          </TR></THead>
          <TBody>
            {rows.length === 0
              ? <TR><TD colSpan={7} className="py-6 text-center text-sm text-muted-foreground">No tasks match these filters.</TD></TR>
              : rows.map((i) => <Item key={i.id} item={i} tracked={!!linked?.[i.id]} onSelect={setSelectedId} />)}
          </TBody>
        </Table>
      )}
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

/** A summary row in the plan table. Clicking it opens that item in the side-by-side detail pane. */
function Item({ item, tracked, onSelect }: { item: PlanItem; tracked?: boolean; onSelect: (id: string) => void }) {
  const routine = item.section === "routine";
  const done = item.status === "done";
  return (
    <TR className={cn("cursor-pointer align-top", done && "opacity-60", item.due && routine && "bg-primary/5")} onClick={() => onSelect(item.id)}><TD><SelectRow row={item} label={item.title} /></TD>
      <TD className="whitespace-nowrap">{isBundle(item) ? <BundleNo /> : <ItemNo n={item.seq} />}</TD>
      <TD>
        <div className="flex items-start gap-2">
          <ChevronRight className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0"><div className="font-medium">{item.title}</div>
            {isBundle(item) && <div className="text-xs text-muted-foreground">To-do list for the developer · download as Markdown and feed it to an AI assistant</div>}</div>
        </div>
      </TD>
      <TD className="whitespace-nowrap text-xs text-muted-foreground">{GROUP_LABEL[item.section] ?? item.section}</TD>
      <TD className="whitespace-nowrap text-xs text-muted-foreground">{CATEGORY_LABEL[item.category] ?? item.category}</TD>
      <TD>
        <div className="flex flex-wrap items-center gap-1">
          {routine && <Badge variant={item.due ? "info" : "outline"}>{CADENCE_LABEL[item.cadence]}</Badge>}
          {routine && item.completions?.length > 0 && <span className="text-xs text-muted-foreground">{item.completions.length}×</span>}
          {item.resolved_at && <Badge variant="success">verified fixed</Badge>}
          {item.assignee && <Badge variant="info" title={item.assignee.email}>{item.assignee.name || item.assignee.email}</Badge>}
          {item.origin === "ai" && <Badge variant="info" title="Added by the AI analyst from your data">AI analyst</Badge>}
          {tracked && <Badge variant="success" title="A tracked result exists for this item">measuring</Badge>}
          {isBundle(item) && <Badge variant="info" title="Fixable in the website's source code">developer</Badge>}
          <Badge variant="muted">{STATUS_LABEL[item.status] ?? item.status}</Badge>
        </div>
      </TD>
      <TD className="whitespace-nowrap text-right align-middle text-lg font-semibold tabular-nums text-primary">{Math.round(item.impact)}</TD>
    </TR>
  );
}

/** A divider-separated row in the left column while a task is open on the right (master–detail / "LinkedIn jobs"). */
function ItemCard({ item, tracked, selected, onSelect }: { item: PlanItem; tracked?: boolean; selected: boolean; onSelect: (id: string) => void }) {
  const routine = item.section === "routine";
  const done = item.status === "done";
  return (
    <button type="button" onClick={() => onSelect(item.id)}
      className={cn("block w-full border-l-2 p-3 text-left transition-colors",
        selected ? "border-l-primary bg-primary/5" : "border-l-transparent hover:bg-slate-50 dark:hover:bg-slate-800/50",
        done && "opacity-60")}>
      <div className="flex items-start gap-2">
        {isBundle(item) ? <BundleNo /> : <ItemNo n={item.seq} />}
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{item.title}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <span>{GROUP_LABEL[item.section] ?? item.section}</span>
            {routine && <Badge variant={item.due ? "info" : "outline"}>{CADENCE_LABEL[item.cadence]}</Badge>}
            {item.resolved_at && <Badge variant="success">fixed</Badge>}
            {tracked && <Badge variant="success">measuring</Badge>}
            {done && <Badge variant="muted">done</Badge>}
          </div>
        </div>
        <div className="shrink-0 text-sm font-semibold tabular-nums text-primary">{Math.round(item.impact)}</div>
      </div>
    </button>
  );
}

/** The dedicated page for one plan item — its full "working": why, steps, evidence and the controls to do it. */
export function PlanItemPage() {
  const pid = useBrandId();
  const { itemId } = useParams<{ itemId: string }>();
  const { data, isLoading, error } = useQuery({ queryKey: ["plan", pid], queryFn: () => api.get<Plan>(`/brands/${pid}/plan`), enabled: !!pid });
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const navigate = useNavigate();
  const brandPath = useBrandPath();
  const all = data ? [...data.setup, ...(data.business ?? []), ...(data.strategy ?? []), ...data.fix, ...data.routine] : [];
  const devItems = all.filter((i) => i.developer && i.status !== "skipped");
  const item = itemId === DEV_BUNDLE_ID ? (devItems.length ? bundleOf(devItems) : undefined) : all.find((i) => i.id === itemId);
  const back = <Link to="/plan" className="mb-4 inline-flex items-center gap-1 text-sm text-primary hover:underline"><ChevronLeft className="h-4 w-4" /> Back to plan</Link>;
  if (!item) return <div>{back}<EmptyState title="Task not found">It may have been completed or rebuilt. <Link className="text-primary underline" to="/plan">Open the plan</Link>.</EmptyState></div>;
  return (
    <div>
      {back}
      {isBundle(item)
        ? <BundleDetail bundle={item} members={devItems} pid={pid} onOpen={(id) => navigate(brandPath(`/plan/${id}`))} />
        : <ItemDetail item={item} pid={pid} members={data!.members} />}
    </div>
  );
}

/** The developer bundle: one to-do list of every code-fixable task, with a Markdown download for hand-off to a
 *  developer or an AI coding assistant. Ticking a task marks the underlying plan item done (and back). */
function BundleDetail({ bundle, members, pid, onOpen }: { bundle: PlanItem; members: PlanItem[]; pid: string; onOpen: (id: string) => void }) {
  const { canEdit } = useBrandAccess();
  const qc = useQueryClient();
  const [includeDone, setIncludeDone] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["plan", pid] });
  const setStatus = useMutation({ mutationFn: ({ id, status }: { id: string; status: string }) => api.post<PlanItem>(`/brands/${pid}/plan/items/${id}/status`, { status }), onSuccess: refresh });
  const uncomplete = useMutation({ mutationFn: (id: string) => api.post<PlanItem>(`/brands/${pid}/plan/items/${id}/uncomplete`, {}), onSuccess: refresh });
  const download = useMutation({
    mutationFn: async () => {
      const blob = await api.blob(`/brands/${pid}/plan/developer-brief${includeDone ? "?include_done=true" : ""}`);
      saveBlob(blob, `website-fixes-${new Date().toISOString().slice(0, 10)}.md`);
    },
  });
  const sorted = [...members].sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || b.priority - a.priority);
  const open = members.filter((i) => i.status !== "done");
  const pageCount = (i: PlanItem) => i.suggestions?.count ?? (Array.isArray(i.suggestions?.pages) ? i.suggestions.pages.length : 0);
  return (
    <div>
      <div className="mb-4 flex items-start gap-3">
        <BundleNo />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">{bundle.title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="muted">Fix once</Badge>
            <Badge variant="info">developer</Badge>
            <span>{members.length - open.length} of {members.length} done</span>
          </div>
        </div>
      </div>
      <RowSelection rows={sorted} rowKey={r => r.id}><div className="space-y-4 text-sm">
        <p className="text-muted-foreground">{bundle.why}</p>
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-slate-50 p-3 dark:bg-slate-800/60">
          <Button size="sm" onClick={() => download.mutate()} disabled={download.isPending || members.length === 0} title="Markdown with every task's affected URLs, steps and done-when condition"><Download className="h-3.5 w-3.5" /> {download.isPending ? "Preparing…" : "Download for developer (.md)"}</Button>
          <label className="flex items-center gap-1 text-xs text-muted-foreground"><input type="checkbox" checked={includeDone} onChange={(e) => setIncludeDone(e.target.checked)} /> include completed tasks</label>
          <span className="text-xs text-muted-foreground">Paste the file into Claude Code, Cursor or Copilot and ask it to work through the checklist.</span>
          <ErrorBox error={download.error} />
        </div>
        {canEdit && <><label className="inline-flex items-center gap-2 text-xs"><SelectAllRows />Select all</label> <BatchActions rows={sorted} actions={[
          { label: "Mark done", allowed: i => i.status !== "done", run: i => setStatus.mutateAsync({ id: i.id, status: "done" }) },
          { label: "Reopen", allowed: i => i.status === "done", run: i => uncomplete.mutateAsync(i.id) },
        ]} /></>}
        <ul className="divide-y divide-border rounded-md border">
          {sorted.map((i) => {
            const done = i.status === "done";
            return (
              <li key={i.id} className={cn("flex items-start gap-3 p-3", done && "opacity-60")}><SelectRow row={i} label={i.title} />
                <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={done} disabled={!canEdit || setStatus.isPending || uncomplete.isPending}
                  aria-label={done ? `Reopen “${i.title}”` : `Mark “${i.title}” done`}
                  onChange={() => (done ? uncomplete.mutate(i.id) : setStatus.mutate({ id: i.id, status: "done" }))} />
                <ItemNo n={i.seq} />
                <div className="min-w-0 flex-1">
                  <button type="button" className={cn("text-left font-medium hover:underline", done && "line-through")} onClick={() => onOpen(i.id)}>{i.title}</button>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    <span>{CATEGORY_LABEL[i.category] ?? i.category}</span>
                    {pageCount(i) > 0 && <span>· {pageCount(i)} page{pageCount(i) === 1 ? "" : "s"}</span>}
                    {i.status === "in_progress" && <Badge variant="info">in progress</Badge>}
                    {i.resolved_at && <Badge variant="success">verified fixed</Badge>}
                    {i.assignee && <Badge variant="info" title={i.assignee.email}>{i.assignee.name || i.assignee.email}</Badge>}
                  </div>
                </div>
                <div className="shrink-0 text-sm font-semibold tabular-nums text-primary" title="impact">{Math.round(i.impact)}</div>
              </li>
            );
          })}
        </ul>
        <ErrorBox error={setStatus.error || uncomplete.error} />
        <p className="text-xs text-muted-foreground">After the fixes are deployed, re-run the site audit from Run in the sidebar — tasks whose findings disappear are verified and closed automatically.</p>
      </div></RowSelection>
    </div>
  );
}

/** Title, badges, impact and the full working area for one item — shared by the full page and the split-view pane. */
function ItemDetail({ item, pid, members }: { item: PlanItem; pid: string; members: { id: string; email: string; name: string | null }[] }) {
  return (
    <div>
      <div className="mb-4 flex items-start gap-3">
        <ItemNo n={item.seq} />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">{item.title}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="muted">{GROUP_LABEL[item.section] ?? item.section}</Badge>
            <Badge variant="muted">{CATEGORY_LABEL[item.category] ?? item.category}</Badge>
            {item.affects?.length > 0 && <span className="flex items-center gap-1"><Target className="h-3 w-3" /> Improves {item.affects.map((a) => a.label).join(", ")}</span>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-xs text-muted-foreground">impact</div>
          <div className="text-2xl font-semibold tabular-nums text-primary">{Math.round(item.impact)}</div>
        </div>
      </div>
      <ItemWorking item={item} pid={pid} members={members} />
    </div>
  );
}

/** Everything you do for one item: the explanation, evidence, suggestions and action controls. Rendered on the
 *  item's dedicated page. */
function ItemWorking({ item, pid, members }: { item: PlanItem; pid: string; members: { id: string; email: string; name: string | null }[] }) {
  const { canEdit } = useBrandAccess();
  const routine = item.section === "routine";
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["plan", pid] });
  const complete = useMutation({ mutationFn: () => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/complete`, { note: note || null }), onSuccess: () => { setNote(""); refresh(); } });
  const status = useMutation({ mutationFn: (st: string) => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/status`, { status: st }), onSuccess: refresh });
  const assign = useMutation({ mutationFn: (userId: string | null) => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/assign`, { user_id: userId }), onSuccess: refresh });
  const uncomplete = useMutation({ mutationFn: () => api.post<PlanItem>(`/brands/${pid}/plan/items/${item.id}/uncomplete`, {}), onSuccess: refresh });
  const { data: linked } = useQuery({ queryKey: ["linked-actions", pid], queryFn: () => api.get<Record<string, { action_id: string; status: string }>>(`/brands/${pid}/actions/linked`) });
  const tracked = linked?.[item.id];
  const track = useMutation({
    mutationFn: () => api.post<{ id: string }>(`/brands/${pid}/plan/items/${item.id}/track`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["linked-actions", pid] }); qc.invalidateQueries({ queryKey: ["actions", pid] }); refresh(); },
  });
  const writable = ["content", "video", "community", "backlinks", "ai_visibility", "brand"].includes(item.category);
  const done = item.status === "done";
  const sugg = item.suggestions || {};
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">{item.why}</p>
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
        <Textarea readOnly={!canEdit} rows={1} className="min-h-[36px] flex-1 min-w-[min(100%,16rem)]" placeholder={routine ? "What did you do? (link, title…)" : "Note (optional)"} value={note} onChange={(e) => setNote(e.target.value)} />
        {routine ? <Button size="sm" onClick={() => complete.mutate()} disabled={complete.isPending}>Mark done today</Button>
         : done ? <Button size="sm" variant="outline" onClick={() => uncomplete.mutate()} disabled={uncomplete.isPending}><Undo2 className="h-3.5 w-3.5" /> Undo</Button>
                : <Button size="sm" onClick={() => status.mutate("done")} disabled={status.isPending}>Mark done</Button>}
        {routine && item.completions?.length > 0 && <Button size="sm" variant="outline" onClick={() => uncomplete.mutate()} disabled={uncomplete.isPending} title="Remove the most recent entry and restore the previous due date"><Undo2 className="h-3.5 w-3.5" /> Undo last</Button>}
        {!routine && (tracked
          ? <Link to="/results" className="flex items-center gap-1 text-xs text-primary hover:underline self-center">See the measured result <ArrowRight className="h-3 w-3" /></Link>
          : <Button size="sm" variant="outline" onClick={() => track.mutate()} disabled={track.isPending} title="Creates a tracked action so we can measure whether this worked">Track the result</Button>)}
        {!done && <Button size="sm" variant="ghost" onClick={() => status.mutate("skipped")}>Not relevant</Button>}
        <ErrorBox error={uncomplete.error} />
      </div>}
      {routine && item.completions?.length > 0 && (
        <div className="text-xs text-muted-foreground"><b>History:</b> {item.completions.slice(-5).reverse().map((c, n) => <div key={n}><TimeAgo value={c.at} />{c.note ? ` — ${c.note}` : ""}</div>)}</div>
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
  const [showReddit, setShowReddit] = useState(false);
  const params = new URLSearchParams();
  if (audience) params.set("audience", audience);
  if (q.trim()) params.set("q", q.trim());
  const { data, isLoading } = useQuery({ queryKey: ["plan-listings", pid, audience, q], queryFn: () => api.get<Listings>(`/brands/${pid}/plan/listings?${params}`) });
  const destinations = [...(data?.destinations ?? []), ...(data?.reddit.subreddits ?? [])];
  const link = (d: Destination) => d.submission_url || d.website_url || undefined;
  return (
    <div className="rounded-md border bg-slate-50 p-3 dark:bg-slate-800/60">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Where to submit {data?.filtered ? "" : "(matched to your audience)"}</div>
        <Select className="h-8 w-56" value={audience} onChange={(e) => setAudience(e.target.value)}>
          <option value="">{data?.filtered ? "All audiences" : "Best matches for you"}</option>
          {(data?.audiences ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
        </Select>
        <SearchBox className="w-[18rem]" placeholder="Search places…" value={q} onSearch={setQ} />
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
          <THead><TR><TH className="w-10"><SelectAllRows /></TH><TH>Place</TH><TH>Type</TH><TH>Audience</TH><TH className="text-right">DR</TH><TH>Pricing</TH><TH /></TR></THead>
          <TBody>
            {data.destinations.map((d) => (
              <TR key={d.slug}><TD><SelectRow row={d} label={d.name} /></TD>
                <TD><div className="font-medium">{d.name}</div>{d.description && <div className="max-w-md truncate text-xs text-muted-foreground" title={d.description}>{d.description}</div>}</TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground">{d.type}</TD>
                <TD className="max-w-xs text-xs text-muted-foreground"><span className="line-clamp-2" title={d.audience ?? ""}>{d.audience ?? "—"}</span></TD>
                <TD className="text-right tabular-nums text-xs">{d.domain_rating ?? "—"}</TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground">{d.pricing ?? "—"}</TD>
                <TD className="text-right">{link(d) && <a className="inline-flex items-center gap-1 text-xs text-primary hover:underline" href={link(d)} target="_blank" rel="noreferrer">Submit <ExternalLink className="h-3 w-3" /></a>}</TD>
              </TR>
            ))}
            {data.reddit.count > 0 && (
              <Fragment>
                <TR className="cursor-pointer" onClick={() => setShowReddit((v) => !v)}>
                  <TD colSpan={7}>
                    <div className="flex items-center gap-1.5 font-medium">
                      {showReddit ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                      Reddit communities <span className="text-muted-foreground">({data.reddit.count})</span>
                    </div>
                  </TD>
                </TR>
                {showReddit && data.reddit.subreddits.map((d) => (
                  <TR key={d.slug} className="bg-slate-50/60 dark:bg-slate-800/40"><TD><SelectRow row={d} label={d.name} /></TD>
                    <TD className="pl-9"><div className="font-medium">{d.name}</div>{d.description && <div className="max-w-md truncate text-xs text-muted-foreground" title={d.description}>{d.description}</div>}</TD>
                    <TD className="text-xs text-muted-foreground">subreddit</TD>
                    <TD className="max-w-xs text-xs text-muted-foreground"><span className="line-clamp-2" title={d.audience ?? ""}>{d.audience ?? "—"}</span></TD>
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
          {writers && writers.writers.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300">No AI provider configured. Add one under Configurations.</p>}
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
    <a className="inline-block max-w-full truncate align-bottom text-primary hover:underline" href={url} target="_blank" rel="noreferrer" title={url}>
      {shown}
    </a>
  );
}

function Suggestions({ s }: { s: Record<string, any> }) {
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
    const queries: { query: string; page?: string; impressions?: number; position?: number; title_placeholder?: string }[] = s.queries;
    blocks.push(panel("Searches to act on", <RowSelection rows={queries} rowKey={q => JSON.stringify([q.query, q.page])}>
      <CsvExportButton filename="plan-searches.csv" rows={queries} columns={[
        { key: "query", label: "Search", value: q => q.query }, { key: "page", label: "Page", value: q => q.page },
        { key: "impressions", label: "Impressions", value: q => q.impressions }, { key: "position", label: "Position", value: q => q.position },
        { key: "title", label: "New title idea", value: q => q.title_placeholder },
      ]} />
      <div className="overflow-auto"><table className="w-full text-xs"><thead className="sticky top-0 z-20 bg-white text-muted-foreground shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-900"><tr><th className="w-10"><SelectAllRows /></th><th className="text-left py-1">Search</th><th className="text-left">Page</th><th className="text-right">Impr.</th><th className="text-right">Pos.</th><th className="text-left pl-3">New title idea</th></tr></thead>
      <tbody>{queries.map((q, i) => <tr key={i} className="border-t"><td><SelectRow row={q} label={q.query} /></td><td className="py-1 pr-2">{q.query}</td><td className="max-w-[14rem] truncate"><a className="text-primary hover:underline" href={q.page} target="_blank" rel="noreferrer">{q.page?.replace(/^https?:\/\/[^/]+/, "")}</a></td><td className="text-right tabular-nums">{q.impressions}</td><td className="text-right tabular-nums">{q.position}</td><td className="pl-3 text-muted-foreground">{q.title_placeholder ?? "—"}</td></tr>)}</tbody></table></div></RowSelection>, "queries"));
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
              title={k?.importance != null ? `importance ${k.importance}` : undefined}>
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
