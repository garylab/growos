import { useColumnFilters } from "@/components/ui/header-filter";
import { useNumericSort } from "@/components/ui/numeric-sort";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Outcome } from "@/lib/api";
import type { PlanItem, ResultSchedules } from "@/pages/Plan";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CsvExportButton } from "@/components/ui/csv-export";
import { ErrorBox } from "@/components/ui/misc";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TimeAgo } from "@/components/ui/time";
import { fmtDateTime, parseUtc } from "@/lib/time";
import { fmtPct } from "@/lib/utils";

interface LinkedAction {
  action_id: string;
  status: string;
  target_urls: string[];
  target_keywords: string[];
  target_prompt_ids: string[];
  started_at: string | null;
  completed_at: string | null;
  created_at?: string;
  owner?: string | null;
  notes?: string | null;
}

export type Measurement = Outcome & { details?: { target_urls?: string[]; target_keywords?: string[]; target_prompt_ids?: string[]; matched_keywords?: string[]; trigger?: string } };

function useLinkedPlanActions(pid: string) {
  return useQuery({
    queryKey: ["linked-actions", pid],
    queryFn: () => api.get<Record<string, LinkedAction>>(`/brands/${pid}/actions/linked`),
    enabled: !!pid,
    refetchInterval: 20000,
  });
}

export function completionEvidence(item: PlanItem) {
  const checkedAt = parseUtc(item.resolved_at)?.getTime();
  if (checkedAt == null || item.status !== "done") return undefined;
  return item.history?.find(event => event.event === "auto_resolved" && event.evidence && parseUtc(event.at)?.getTime() === checkedAt);
}

function isMeasuring(item: PlanItem, action?: LinkedAction) {
  return Boolean(action && (action.status === "done" || action.status === "in_progress") &&
    (action.target_urls?.length || action.target_keywords?.length || action.target_prompt_ids?.length || item.key.startsWith("legacy-action:")));
}

export const metricNames: Record<string, string> = {
  gsc_clicks: "Search clicks", gsc_impressions: "Search impressions", gsc_ctr: "Search click-through rate",
  gsc_position: "Average search position", ga_sessions: "Sessions", ga_conversions: "Conversions",
  ga_conversion_rate: "Conversion rate", ga_revenue: "Revenue", ai_brand_mention_rate: "AI brand mention rate",
};
export const sourceNames: Record<string, string> = { google_search_console: "Search Console", analytics: "Website analytics", ai_visibility: "AI visibility" };
const triggerNames: Record<string, string> = { schedule: "Scheduled check", user: "On-demand check", system: "System check" };
const rates = new Set(["gsc_ctr", "ga_conversion_rate", "ai_brand_mention_rate"]);
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export const formatValue = (key: string, v: number | null) => v == null ? "—" : rates.has(key) ? fmtPct(v, 2) : number.format(v);

function comparable(m: Measurement) {
  return m.baseline_value != null && m.current_value != null &&
    Date.parse(m.baseline_period.end) - Date.parse(m.baseline_period.start) ===
      Date.parse(m.comparison_period.end) - Date.parse(m.comparison_period.start);
}

export function measurementScope(m: Pick<Measurement, "source" | "details">, compact = false) {
  if (!m.details) return "Scope unavailable";
  const { target_urls = [], target_keywords = [], target_prompt_ids = [] } = m.details;
  if (m.source === "ai_visibility") return target_prompt_ids.length ? `${target_prompt_ids.length} selected prompt${target_prompt_ids.length === 1 ? "" : "s"}` : "All brand prompts";
  // Earlier search measurements used URL totals when both pages and keywords were present.
  const keywords = m.details.matched_keywords ?? (target_urls.length ? [] : target_keywords);
  const parts = [];
  if (target_urls.length) parts.push(compact ? `${target_urls.length} page${target_urls.length === 1 ? "" : "s"}` : target_urls.join(", "));
  if (keywords.length) parts.push(compact ? `${keywords.length} quer${keywords.length === 1 ? "y" : "ies"}` : keywords.map(v => `“${v}”`).join(", "));
  return parts.join(" · ") || "Whole site";
}

function displayAmount(metric: string, value: number | null) {
  return value != null && rates.has(metric) ? value * 100 : value;
}

function measurementChange(m: Measurement) {
  if (m.delta == null || !comparable(m)) return null;
  const value = rates.has(m.metric_key) ? `${number.format(m.delta * 100)} pp` : number.format(m.delta);
  return m.delta > 0 ? `+${value}` : value;
}

function MeasurementTable({ measurements }: { measurements: Measurement[] }) {
  // The API returns newest first. Each metric may have a different most recent observation.
  const latest = new Map<string, Measurement>();
  for (const m of measurements) if (!latest.has(m.metric_key)) latest.set(m.metric_key, m);
  const filters = useColumnFilters<Measurement>();
  const sort = useNumericSort<Measurement>({
    before: m => displayAmount(m.metric_key, m.baseline_value),
    after: m => displayAmount(m.metric_key, m.current_value),
    change: m => comparable(m) ? displayAmount(m.metric_key, m.delta) : null,
  });
  const rows = sort.apply(filters.apply([...latest.values()], {
    metric: m => [metricNames[m.metric_key] ?? m.metric_key, sourceNames[m.source] ?? m.source, measurementScope(m)].join(" "),
    before: m => `${formatValue(m.metric_key, m.baseline_value)} ${m.baseline_period.start} ${m.baseline_period.end}`,
    after: m => `${formatValue(m.metric_key, m.current_value)} ${m.comparison_period.start} ${m.comparison_period.end}`,
    change: m => measurementChange(m) ?? "—",
  }));
  return (
    <RowSelection rows={rows} rowKey={m => m.id}>
      <div className="mb-1 flex justify-end">
        <CsvExportButton filename="task-results.csv" label="Export task results" rows={rows} columns={[
          { key: "metric", label: "Metric", value: m => m.metric_key }, { key: "source", label: "Source", value: m => m.source },
          { key: "scope", label: "Scope", value: measurementScope }, { key: "before", label: "Before", value: m => m.baseline_value },
          { key: "after", label: "After", value: m => m.current_value }, { key: "change", label: "Change", value: m => comparable(m) ? m.delta : null },
          { key: "baseline", label: "Before period", value: m => `${m.baseline_period.start} to ${m.baseline_period.end}` },
          { key: "comparison", label: "After period", value: m => `${m.comparison_period.start} to ${m.comparison_period.end}` },
          { key: "measured", label: "Measured", value: m => m.measured_at },
        ]} />
      </div>
      <div className="overflow-x-auto"><Table>
        <THead><TR>
          <TH><SelectAllRows /></TH><TH>Metric {filters.control("metric", "Metric")}</TH>
          {sort.header("before", "Before", filters.control("before", "Before"))}
          {sort.header("after", "After", filters.control("after", "After"))}
          {sort.header("change", "Change", filters.control("change", "Change"))}
        </TR></THead>
        <TBody>{!rows.length && <TR><TD colSpan={5} className="text-center text-muted-foreground">No matching measurements.</TD></TR>}
          {rows.map(m => {
          const change = measurementChange(m);
          return <TR key={m.id}>
            <TD><SelectRow row={m} label={metricNames[m.metric_key] ?? m.metric_key} /></TD>
            <TD className="min-w-32 text-xs">
              <div className="font-medium">{metricNames[m.metric_key] ?? m.metric_key}</div>
              <div className="text-muted-foreground">{sourceNames[m.source] ?? m.source}</div>
              <details className="mt-1 text-muted-foreground"><summary className="cursor-pointer">{measurementScope(m, true)}</summary>
                <div className="max-w-sm break-words">{measurementScope(m)}</div>{triggerNames[m.details?.trigger ?? ""] ?? "Measured"} · <TimeAgo value={m.measured_at} />
              </details>
            </TD>
            {([[m.baseline_value, m.baseline_period], [m.current_value, m.comparison_period]] as const).map(([v, period], index) =>
              <TD key={index} className="text-xs tabular-nums"><span className="font-medium">{formatValue(m.metric_key, v)}</span>
                <div className="text-muted-foreground">{period.start} – {period.end}</div></TD>)}
            <TD className="text-xs tabular-nums whitespace-nowrap">
              {change === null ? <span data-tooltip="A change needs comparable data in both periods">—</span>
                : <span data-tooltip={rates.has(m.metric_key) ? "Change in percentage points" : "Difference between after and before"}>{change}</span>}
            </TD>
          </TR>;
        })}</TBody>
      </Table></div>
    </RowSelection>
  );
}

function ScheduleLine({ schedule, label }: { schedule: ResultSchedules["verification"]; label: string }) {
  if (schedule.status === "missing") return <p>No {label} schedule is configured for this brand.</p>;
  if (schedule.status === "disabled") return <p>The {label} schedule is disabled.</p>;
  if (!schedule.next_run_at) return <p>The {label} schedule is enabled.</p>;
  const due = parseUtc(schedule.next_run_at);
  return <p>{due && due.getTime() <= Date.now() ? `Scheduled ${label} check due` : `Next ${label} check`} · <time dateTime={schedule.next_run_at}>{fmtDateTime(schedule.next_run_at)}</time></p>;
}

export function PlanItemResults({ item, pid, canEdit, schedules }: { item: PlanItem; pid: string; canEdit: boolean; schedules?: ResultSchedules }) {
  const links = useLinkedPlanActions(pid);
  const action = links.data?.[item.id];
  const actionId = action?.action_id;
  const qc = useQueryClient();
  const outcomes = useQuery({
    queryKey: ["outcomes", pid, actionId],
    queryFn: () => api.get<Measurement[]>(`/brands/${pid}/actions/${actionId}/outcomes`),
    enabled: !!actionId,
    refetchInterval: 60000,
  });
  const measure = useMutation({
    mutationFn: () => api.post<Outcome[]>(`/brands/${pid}/actions/${actionId}/measure`),
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: ["outcomes", pid, actionId] }),
      qc.invalidateQueries({ queryKey: ["scorecard", pid] }),
    ]),
  });
  const pending = links.isLoading || (actionId && outcomes.isLoading);
  const dataError = links.error || outcomes.error;
  const open = item.status === "todo" || item.status === "in_progress";
  const startsOnCompletion = item.auto_measurable && open;
  const active = action?.status === "in_progress" || action?.status === "done";
  const anchor = action?.completed_at || action?.started_at || action?.created_at;
  // The baseline ends on the UTC day before the change. A reopened task can have an older completion's results.
  const dayMs = 86400000;
  const anchorDay = anchor ? Date.parse(anchor.slice(0, 10)) : NaN;
  const baselineEnd = Number.isFinite(anchorDay) ? new Date(anchorDay - dayMs).toISOString().slice(0, 10) : null;
  // Seven post-change days can first be measured after the three-day reporting lag.
  const firstComparison = new Date(anchorDay + 10 * dayMs);
  const current: Measurement[] = [], previous: Measurement[] = [];
  for (const m of outcomes.data ?? []) {
    if (active && (!baselineEnd || m.baseline_period.end === baselineEnd)) current.push(m);
    else previous.push(m);
  }
  const completed = item.resolved_at || item.last_done_at;
  const urls = action?.target_urls || [];
  const keywords = action?.target_keywords || [];
  const prompts = action?.target_prompt_ids || [];
  const hasTargets = urls.length + keywords.length + prompts.length > 0;
  const brandWide = action && item.key.startsWith("legacy-action:") && !hasTargets;
  const measuring = isMeasuring(item, action);
  const source = item.verification_source;
  const automatic = item.result_mode ? item.result_mode === "auto" : Boolean(source || item.auto_measurable || measuring);
  const routine = item.section === "routine";
  const latestLog = routine ? item.completions?.at(-1) : undefined;
  const proof = completionEvidence(item);
  const awaitingEnrollment = item.auto_measurable && item.status === "done" && !action && !pending && !dataError;
  const verificationSchedule = source && !proof && item.status !== "skipped" ? schedules?.verification : undefined;
  const measurementSchedule = measuring || (awaitingEnrollment && completed) || (startsOnCompletion && !verificationSchedule) ? schedules?.measurement : undefined;
  const sharedSchedule = verificationSchedule && measurementSchedule && verificationSchedule.task_type === measurementSchedule.task_type &&
    verificationSchedule.status === measurementSchedule.status && verificationSchedule.next_run_at === measurementSchedule.next_run_at;
  return (
    <section aria-label="Task results" className="space-y-2 rounded-md border bg-white p-4 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><h2 className="font-semibold">Results</h2><Badge variant={automatic ? "info" : "muted"}>{automatic ? "Auto" : "Manual"}</Badge></div>
        {measuring && canEdit && <Button size="sm" variant="outline" disabled={measure.isPending} onClick={() => measure.mutate()}>
          {measure.isPending ? "Checking…" : "Check for new data"}
        </Button>}
      </div>
      {proof ? <div>
        <p className="font-medium">Verified by {proof.source || source || "GrowOS"}</p>
        <p className="text-sm">{proof.evidence}</p>
        <p className="text-xs text-muted-foreground">Observed <TimeAgo value={proof.observed_at || proof.at} /></p>
      </div> : item.status === "done" && <p className="text-xs text-muted-foreground">Completion recorded{completed && <> · <TimeAgo value={completed} /></>}</p>}
      {source && !proof && item.status !== "skipped" && <p>GrowOS records completion when a check finds confirming evidence in <span className="font-medium">{source}</span>.</p>}
      {!automatic && !routine && item.status === "done" && item.note && (
        <p className="whitespace-pre-wrap break-words"><span className="font-medium">Recorded result</span><br />{item.note}</p>
      )}
      {!automatic && routine && latestLog && <div>
        <p className="text-xs text-muted-foreground">Last logged <TimeAgo value={latestLog.at} /></p>
        {latestLog.note && <p className="whitespace-pre-wrap break-words">{latestLog.note}</p>}
      </div>}
      {!automatic && item.status !== "skipped" && (routine || open || !item.note) && (
        <p className="text-sm text-muted-foreground">{routine
          ? (canEdit ? "Use Mark done today to log each completion and its result." : "Your team logs the result each time it completes this routine.")
          : item.status === "done" ? (canEdit ? "Use Add result to record what happened." : "A result note has yet to be recorded.")
          : (canEdit ? "Use Mark done to record completion. Include a result note to capture what happened." : "Your team records the result when it completes this task.")}</p>
      )}
      {item.status === "skipped" && !action && <p className="text-sm text-muted-foreground">This task was skipped.</p>}
      {action?.owner && ![item.assignee?.email, item.assignee?.name].includes(action.owner) && (
        <p className="text-xs text-muted-foreground">Recorded owner · {action.owner}</p>
      )}
      {action?.notes && action.notes !== item.note && <p className="whitespace-pre-wrap break-words"><span className="font-medium">Recorded note</span><br />{action.notes}</p>}
      {action && hasTargets && <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Measurement targets</summary>
        <ul className="mt-1 list-disc space-y-1 pl-4 [overflow-wrap:anywhere]">
          {urls.map(v => <li key={`url:${v}`}>{v}</li>)}
          {keywords.map(v => <li key={`kw:${v}`}>“{v}”</li>)}
          {prompts.length > 0 && <li>{prompts.length} selected AI prompt{prompts.length === 1 ? "" : "s"}</li>}
        </ul>
      </details>}
      {brandWide && <p className="text-xs text-muted-foreground">These measurements cover the whole brand.</p>}
      {!pending && !dataError && measuring && !current.some(comparable) && <div>
        <p className="text-sm">Waiting for comparable data from before and after this task.</p>
        {firstComparison.getTime() > Date.now() && <p className="mt-1 text-xs text-muted-foreground">The first comparison can appear from {firstComparison.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })} if both periods have data.</p>}
      </div>}
      {awaitingEnrollment && <p className="text-sm text-muted-foreground">{completed
        ? "This task is ready for its first scheduled measurement."
        : "A recorded completion date is needed to compare before and after."}</p>}
      {current.length > 0 && <MeasurementTable measurements={current} />}
      {!active && startsOnCompletion && (
        <p className="text-sm text-muted-foreground">{source ? "Once completion is recorded, GrowOS compares data for the task’s targets before and after that date."
          : "Marking this task done records the implementation date. GrowOS uses that date to compare results for the task’s targets."}</p>
      )}
      {action && automatic && !active && !startsOnCompletion && <p className="text-sm text-muted-foreground">Measurement is paused.</p>}
      {(verificationSchedule || measurementSchedule) && <div className="space-y-1 text-xs text-muted-foreground">
        {verificationSchedule && <ScheduleLine schedule={verificationSchedule} label={sharedSchedule ? "verification and measurement" : "verification"} />}
        {measurementSchedule && !sharedSchedule && <ScheduleLine schedule={measurementSchedule} label="measurement" />}
      </div>}
      {previous.length > 0 && <details><summary className="cursor-pointer text-xs font-medium">Previous measurements</summary><MeasurementTable measurements={previous} /></details>}
      {pending && <p className="text-xs text-muted-foreground">Loading results…</p>}
      <ErrorBox error={dataError || measure.error} />
    </section>
  );
}
