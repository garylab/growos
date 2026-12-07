import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useMemo, useState } from "react";
import { CalendarClock, ChevronDown, ChevronRight, X } from "lucide-react";
import type { JobRun } from "@/lib/api";
import { fmtDuration } from "@/lib/time";
import { jobDetails } from "@/lib/job-stages";
import { useJobRun, useJobRuns } from "@/hooks/useJobs";
import { JobPipeline } from "@/components/job-pipeline";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { SearchBox } from "@/components/ui/search-box";
import { StatusBadge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TimeAgo } from "@/components/ui/time";
import { EmptyState, Loading, PageHeader, Spinner } from "@/components/ui/misc";
import { Pagination, usePaged } from "@/components/ui/pagination";
import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { RecurringSchedules } from "@/components/RecurringSchedules";

const STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"];
const TRIGGERS: Record<string, string> = { user: "Manual", schedule: "Schedule", system: "Automatic" };
const RUN_COLUMNS: CsvColumn<JobRun>[] = [
  { key: "run", label: "Run", value: (row) => row.label },
  { key: "status", label: "Status", value: (row) => row.status },
  { key: "trigger", label: "Triggered by", value: (row) => TRIGGERS[row.triggered_by] ?? row.triggered_by },
  { key: "jobs", label: "Jobs", value: (row) => row.total },
  { key: "succeeded", label: "Succeeded", value: (row) => row.counts.succeeded ?? 0 },
  { key: "failed", label: "Failed", value: (row) => row.counts.failed ?? 0 },
  { key: "progress", label: "Progress", value: (row) => row.progress },
  { key: "created", label: "Started", value: (row) => row.created_at },
  { key: "duration", label: "Duration (s)", value: (row) => row.duration_seconds ?? "" },
];

/** The jobs in a run, as names, so the collapsed row still says what the pipeline does. */
function runSummary(run: JobRun) {
  return run.task_types.map((t) => jobDetails[t]?.title ?? t).join(" · ");
}

function RunProgress({ run }: { run: JobRun }) {
  const done = (run.counts.succeeded ?? 0) + (run.counts.failed ?? 0) + (run.counts.cancelled ?? 0);
  return (
    <div className="min-w-[8rem]">
      <div className="h-2 w-full overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
        <div className={run.counts.failed ? "h-2 bg-red-500 transition-all" : "h-2 bg-primary transition-all"}
          style={{ width: `${Math.max(2, run.progress)}%` }} />
      </div>
      <div className="mt-1 text-xs text-muted-foreground">
        {done}/{run.total} done{run.counts.failed ? ` · ${run.counts.failed} failed` : ""}
      </div>
    </div>
  );
}

/** One pipeline row. Expanding it fetches the run's jobs and draws the stage diagram underneath. */
function RunRow({ run, expanded, onToggle }: { run: JobRun; expanded: boolean; onToggle: () => void }) {
  const { data: jobs, isLoading } = useJobRun(expanded ? run.run_id : null);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <>
      <TR className={expanded ? "bg-slate-50 dark:bg-slate-800/60" : undefined}><TD><SelectRow row={run} label={run.label} /></TD>
        <TD className="align-top">
          <button type="button" onClick={onToggle} aria-expanded={expanded} aria-controls={`run-${run.run_id}`}
            className="flex items-start gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Chevron aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{run.label}</span>
              <span className="block max-w-xl truncate text-xs text-muted-foreground" title={runSummary(run)}>{runSummary(run)}</span>
            </span>
          </button>
        </TD>
        <TD className="align-top"><StatusBadge status={run.status} /></TD>
        <TD className="align-top text-xs text-muted-foreground">{TRIGGERS[run.triggered_by] ?? run.triggered_by}</TD>
        <TD className="align-top"><RunProgress run={run} /></TD>
        <TD className="align-top whitespace-nowrap text-xs text-muted-foreground"><TimeAgo value={run.created_at} /></TD>
        <TD className="align-top whitespace-nowrap text-xs text-muted-foreground">
          {run.duration_seconds == null ? "—" : fmtDuration(run.duration_seconds)}
        </TD>
      </TR>
      {expanded && (
        <TR className="bg-slate-50/60 hover:bg-slate-50/60 dark:bg-slate-800/40 dark:hover:bg-slate-800/40">
          <TD colSpan={7} className="p-4" id={`run-${run.run_id}`}>
            {/* On a phone the row is wider than the screen, so the diagram is pinned to the viewport instead. */}
            <div className="w-[calc(100vw-2.5rem)] lg:w-auto">
              {isLoading ? <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Spinner /> Loading pipeline…</p>
                : !jobs?.length ? <p className="py-6 text-sm text-muted-foreground">This run has no jobs left to show.</p>
                : <JobPipeline jobs={jobs} />}
            </div>
          </TD>
        </TR>
      )}
    </>
  );
}

/** Every background job for the brand, grouped into the pipelines that started them. */
export function JobsPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [trigger, setTrigger] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data: runs, isLoading } = useJobRuns(100);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (runs ?? []).filter((run) => {
      if (status && run.status !== status) return false;
      if (trigger && run.triggered_by !== trigger) return false;
      if (!needle) return true;
      // Search the run name and every task in it, by key and by display name.
      return [run.label, runSummary(run), ...run.task_types].some((f) => f.toLowerCase().includes(needle));
    });
  }, [runs, q, status, trigger]);

  const paged = usePaged(filtered);
  const filtering = !!(q || status || trigger);

  return (
    <RowSelection rows={filtered} rowKey={r => r.run_id}><div>
      <PageHeader title="Jobs" info="Each row is one pipeline: the jobs started together by a run, a schedule or a setup step. Open a row to see its stages, progress and logs. Running pipelines refresh automatically." actions={
        <Dialog>
          <DialogTrigger asChild><Button variant="outline"><CalendarClock className="h-4 w-4" /> Schedules</Button></DialogTrigger>
          <DialogContent title="Recurring schedules" description="Choose how often each task runs automatically. Select Never to turn a task off without removing its history." className="max-w-5xl">
            <RecurringSchedules />
          </DialogContent>
        </Dialog>
      } />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select aria-label="Filter by status" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
        <Select aria-label="Filter by trigger" className="w-40" value={trigger} onChange={(e) => setTrigger(e.target.value)}>
          <option value="">Any trigger</option>
          {Object.entries(TRIGGERS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <SearchBox className="w-[28rem]" placeholder="Search run or task name…" value={q} onSearch={setQ} />
        {filtering && <Button size="sm" variant="outline" onClick={() => { setQ(""); setStatus(""); setTrigger(""); }}><X className="h-3 w-3" /> Clear</Button>}
        <span className="text-xs text-muted-foreground">{filtered.length} of {runs?.length ?? 0}</span>
        <div className="ml-auto"><CsvExportButton filename="job-runs.csv" rows={filtered} columns={RUN_COLUMNS} /></div>
      </div>
      {isLoading ? <Loading />
        : !runs?.length ? <EmptyState title="No jobs yet">Pipelines appear here as soon as you run a crawl, a sync or an AI visibility run.</EmptyState>
        : !filtered.length ? <EmptyState title="Nothing matches those filters" />
        : <>
            <Table containerClassName="rounded-none border-0">
              <THead>
                <TR><TH className="w-10"><SelectAllRows /></TH>
                  <TH>Pipeline</TH>
                  <TH>Status</TH>
                  <TH>Trigger</TH>
                  <TH className="w-48">Jobs</TH>
                  <TH>Started</TH>
                  <TH>Duration</TH>
                </TR>
              </THead>
              <TBody>
                {(paged.items as JobRun[]).map((run) => (
                  <RunRow key={run.run_id} run={run} expanded={expanded === run.run_id}
                    onToggle={() => setExpanded((current) => (current === run.run_id ? null : run.run_id))} />
                ))}
              </TBody>
            </Table>
            <Pagination state={paged} label="pipelines" />
          </>}
    </div></RowSelection>
  );
}
