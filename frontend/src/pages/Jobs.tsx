import { useNumericSort } from "@/components/ui/numeric-sort";
import { HeaderFilter, useColumnFilters } from "@/components/ui/header-filter";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useState } from "react";
import { CalendarClock, ChevronDown, ChevronRight } from "lucide-react";
import type { JobRun } from "@/lib/api";
import { fmtDuration, fmtRelative } from "@/lib/time";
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
              <span className="block max-w-xl truncate text-xs text-muted-foreground" data-tooltip={runSummary(run)}>{runSummary(run)}</span>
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
  const filters = useColumnFilters<JobRun>();
  const sort = useNumericSort<JobRun>({ jobs: run => run.total, duration: run => run.duration_seconds });
  const [status, setStatus] = useState("");
  const [trigger, setTrigger] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const { data: runs, isLoading } = useJobRuns(100);

  const filtered = sort.apply(filters.apply((runs ?? []).filter(run => (!status || run.status === status) && (!trigger || run.triggered_by === trigger)), {
    pipeline: run => [run.label, runSummary(run), ...run.task_types],
    jobs: run => {
      const done = (run.counts.succeeded ?? 0) + (run.counts.failed ?? 0) + (run.counts.cancelled ?? 0);
      return `${done}/${run.total} done ${run.counts.failed ?? 0} failed`;
    },
    started: run => [run.created_at, fmtRelative(run.created_at)],
    duration: run => run.duration_seconds == null ? "—" : fmtDuration(run.duration_seconds),
  }));
  const paged = usePaged(filtered);

  return (
    <RowSelection rows={filtered} rowKey={r => r.run_id}><div>
      <PageHeader title="Jobs" info="Jobs started together form a pipeline. Open one for stages and logs. Active pipelines refresh automatically." actions={
        <Dialog>
          <DialogTrigger asChild><Button variant="outline"><CalendarClock className="h-4 w-4" /> Schedules</Button></DialogTrigger>
          <DialogContent title="Recurring schedules" description="Select Never to pause a task and keep its history." className="max-w-5xl">
            <RecurringSchedules />
          </DialogContent>
        </Dialog>
      } />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{filtered.length} of {runs?.length ?? 0}</span>
        <div className="ml-auto"><CsvExportButton filename="job-runs.csv" rows={filtered} columns={RUN_COLUMNS} /></div>
      </div>
      {isLoading ? <Loading />
        : !runs?.length ? <EmptyState title="No jobs yet">Start a crawl, sync or AI visibility run.</EmptyState>
        : <>
            <Table containerClassName="rounded-none border-0">
              <THead>
                <TR><TH className="w-10"><SelectAllRows /></TH>
                  <TH>Pipeline<HeaderFilter column="Pipeline" active={!!filters.values.pipeline} onClear={() => filters.clear("pipeline")}>
                    <SearchBox placeholder="Search run or task name…" value={filters.values.pipeline ?? ""} onSearch={value => filters.set("pipeline", value)} />
                  </HeaderFilter></TH>
                  <TH>Status<HeaderFilter column="Status" active={!!status} onClear={() => setStatus("")}>
                    <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
                      <option value="">All</option>
                      {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </Select>
                  </HeaderFilter></TH>
                  <TH>Trigger<HeaderFilter column="Trigger" active={!!trigger} onClear={() => setTrigger("")}>
                    <Select aria-label="Filter by trigger" value={trigger} onChange={(e) => setTrigger(e.target.value)}>
                      <option value="">All</option>
                      {Object.entries(TRIGGERS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </Select>
                  </HeaderFilter></TH>
                  {sort.header("jobs", "Jobs", filters.control("jobs", "Jobs"), "w-48")}
                  <TH>Started{filters.control("started", "Started")}</TH>
                  {sort.header("duration", "Duration", filters.control("duration", "Duration"))}
                </TR>
              </THead>
              <TBody>
                {(paged.items as JobRun[]).map((run) => (
                  <RunRow key={run.run_id} run={run} expanded={expanded === run.run_id}
                    onToggle={() => setExpanded((current) => (current === run.run_id ? null : run.run_id))} />
                ))}
              </TBody>
            </Table>
            {!filtered.length && <EmptyState title="Nothing matches those filters" />}
            <Pagination state={paged} label="pipelines" />
          </>}
    </div></RowSelection>
  );
}
