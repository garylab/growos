import { useState } from "react";
import { ArrowDown, ArrowRight, Ban, CheckCircle2, Clock, Loader2, XCircle, type LucideIcon } from "lucide-react";
import type { Job } from "@/lib/api";
import { fmtDuration } from "@/lib/time";
import { jobDetails, jobStages, stageOf } from "@/lib/job-stages";
import { useJobActions } from "@/hooks/useJobs";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { TimeAgo } from "@/components/ui/time";
import { JobLogs } from "@/components/job-logs";

type JobStatus = Job["status"];

/** Box styling per status, so a pipeline can be read by shape and colour before any text. */
const look: Record<JobStatus, { icon: LucideIcon; iconClass: string; box: string; spin?: boolean }> = {
  succeeded: { icon: CheckCircle2, iconClass: "text-emerald-600 dark:text-emerald-400", box: "border-emerald-300 dark:border-emerald-800" },
  failed: { icon: XCircle, iconClass: "text-red-600 dark:text-red-400", box: "border-red-300 dark:border-red-800" },
  running: { icon: Loader2, iconClass: "text-sky-600 dark:text-sky-400", box: "border-sky-300 dark:border-sky-800", spin: true },
  queued: { icon: Clock, iconClass: "text-amber-600 dark:text-amber-400", box: "border-amber-300 dark:border-amber-800" },
  cancelled: { icon: Ban, iconClass: "text-slate-400", box: "border-border" },
};

/** Seconds a job took, or has been taking so far. */
function elapsed(job: Job): number | null {
  if (!job.started_at) return null;
  const end = job.finished_at ? Date.parse(job.finished_at) : Date.now();
  const seconds = (end - Date.parse(job.started_at)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/** The subtitle under a job name: what it last reported, or how long it took. */
function jobCaption(job: Job): string {
  if (job.status === "running") return job.progress_message || `${job.progress}%`;
  if (job.status === "queued") return "Waiting for a worker";
  if (job.status === "cancelled") return "Cancelled";
  if (job.status === "failed") return job.error ? job.error.slice(0, 80) : "Failed";
  const took = elapsed(job);
  return took == null ? "Done" : `Done in ${fmtDuration(took)}`;
}

function JobBox({ job, onOpen }: { job: Job; onOpen: () => void }) {
  const style = look[job.status] ?? look.queued;
  const Icon = style.icon;
  const title = jobDetails[job.task_type]?.title ?? job.task_type;
  const domain = typeof job.params?.domain_id === "string" ? String(job.params.domain_id).slice(0, 8) : null;
  return (
    <li className="relative before:absolute before:-left-4 before:top-7 before:w-4 before:border-t before:border-slate-300 dark:before:border-slate-700">
      <button type="button" onClick={onOpen} data-tooltip={`${title} — ${jobCaption(job)}`}
        className={cn("w-full rounded-lg border bg-white p-3 text-left shadow-sm transition-colors hover:border-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-slate-900", style.box)}>
        <span className="flex items-start gap-2">
          <Icon aria-hidden="true" className={cn("mt-0.5 h-4 w-4 shrink-0", style.iconClass, style.spin && "animate-spin")} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium leading-5">{title}</span>
            <span className="mt-0.5 block line-clamp-2 text-xs text-muted-foreground">{jobCaption(job)}</span>
          </span>
          <span className="sr-only">{job.status}</span>
        </span>
        {job.status === "running" && (
          <span className="mt-2 block h-1 w-full overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
            <span className="block h-1 bg-primary transition-all" style={{ width: `${job.progress}%` }} />
          </span>
        )}
        {(domain || job.attempts > 1) && (
          <span className="mt-1.5 block text-[11px] text-muted-foreground">
            {domain && <span className="font-mono">site {domain}</span>}
            {domain && job.attempts > 1 && " · "}
            {job.attempts > 1 && `attempt ${job.attempts}/${job.max_attempts}`}
          </span>
        )}
      </button>
    </li>
  );
}

function PipelineStage({ title, index, jobs, onOpen }: { title: string; index: number; jobs: Job[]; onOpen: (job: Job) => void }) {
  return (
    <li className="relative min-w-0 lg:w-64 lg:shrink-0">
      {/* The link from the previous stage: a line across the gutter ending in an arrowhead at this stage's spine. */}
      {index > 0 && (
        <>
          <span aria-hidden="true" className="absolute -left-14 top-[3.35rem] hidden w-11 border-t border-slate-300 lg:block dark:border-slate-700" />
          <ArrowRight aria-hidden="true" className="absolute -left-[0.95rem] top-[2.85rem] hidden h-4 w-4 text-slate-400 lg:block" />
          <ArrowDown aria-hidden="true" className="absolute -top-7 left-2 h-4 w-4 text-slate-400 lg:hidden" />
        </>
      )}
      <h4 className="mb-3 flex items-baseline gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <span className="sr-only">Stage {index + 1}: </span>{title}
        <span className="font-normal normal-case tracking-normal">{jobs.length}</span>
      </h4>
      <ul className="ml-2 space-y-3 border-l border-slate-300 pl-4 dark:border-slate-700">
        {jobs.map((job) => <JobBox key={job.id} job={job} onOpen={() => onOpen(job)} />)}
      </ul>
    </li>
  );
}

/** The run's jobs as a left-to-right stage graph: boxes joined by lines, like a CI/CD pipeline.
 * Stages with no job in this run are left out, so a one-job run stays a single box. */
export function JobPipeline({ jobs }: { jobs: Job[] }) {
  const [open, setOpen] = useState<Job | null>(null);
  const { cancel, retry } = useJobActions();
  const columns = jobStages
    .map((stage) => ({ stage, jobs: jobs.filter((job) => stageOf(job.task_type) === stage.key) }))
    .filter((column) => column.jobs.length > 0);
  // Keep the dialog on the freshest copy of the job while polling updates the run.
  const current = open ? jobs.find((j) => j.id === open.id) ?? open : null;

  return (
    <div role="region" aria-label="Job pipeline" className="overflow-x-auto px-1 pb-2">
      <ol className="flex min-w-0 flex-col gap-10 lg:flex-row lg:gap-14">
        {columns.map((column, index) => (
          <PipelineStage key={column.stage.key} title={column.stage.title} index={index} jobs={column.jobs} onOpen={setOpen} />
        ))}
      </ol>
      <Dialog open={!!open} onOpenChange={(next) => !next && setOpen(null)}>
        {current && (
          <DialogContent className="max-w-3xl" title={jobDetails[current.task_type]?.title ?? current.task_type} description={current.task_type}>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <StatusBadge status={current.status} />
                <span>Queued <TimeAgo value={current.created_at} /></span>
                <span>Attempt {current.attempts}/{current.max_attempts}</span>
                {elapsed(current) != null && <span>Took {fmtDuration(elapsed(current))}</span>}
                <span className="ml-auto flex gap-2">
                  {(current.status === "queued" || current.status === "running") && (
                    <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate(current.id)}>Cancel</Button>
                  )}
                  {(current.status === "failed" || current.status === "cancelled") && (
                    <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(current.id)}>Retry</Button>
                  )}
                </span>
              </div>
              {current.error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">{current.error}</p>}
              {current.result && Object.keys(current.result).length > 0 && (
                <pre className="max-h-40 overflow-auto rounded bg-slate-50 p-2 text-xs dark:bg-slate-800">{JSON.stringify(current.result, null, 2)}</pre>
              )}
              <JobLogs jobId={current.id} />
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
