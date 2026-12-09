import { ArrowDown, ArrowRight } from "lucide-react";
import { InfoHint } from "@/components/ui/info-hint";
import { jobDetails as details, jobStages as stages, stageOf } from "@/lib/job-stages";
import { cn } from "@/lib/utils";

export interface CatalogItem { task_type: string; label: string; cost: "free" | "paid"; scope: string; default: boolean }

interface WorkflowStageProps {
  stage: typeof stages[number]; index: number; jobs: CatalogItem[];
  checked: (job: CatalogItem) => boolean; disabled: boolean;
  onChange: (task: string, value: boolean) => void;
}

function WorkflowStage({ stage, index, jobs, checked, disabled, onChange }: WorkflowStageProps) {
  const Icon = stage.icon;
  return <li className="relative min-w-0">
    {index > 0 && <>
      <ArrowRight aria-hidden="true" className="absolute -left-6 top-2 hidden h-4 w-4 text-slate-400 lg:block" />
      <ArrowDown aria-hidden="true" className="absolute -top-7 left-2 h-4 w-4 text-slate-400 lg:hidden" />
    </>}
    <div className="relative z-10 mb-4">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border bg-white text-primary dark:bg-slate-900"><Icon aria-hidden="true" className="h-4 w-4" /></span>
        <h3 className="text-sm font-semibold"><span className="sr-only">Stage {index + 1}: </span>{stage.title}</h3>
      </div>
    </div>
    <ul className="ml-4 space-y-3 border-l border-slate-300 pl-4 dark:border-slate-700">
      {jobs.map((job) => {
        const info = details[job.task_type];
        const title = info?.title ?? job.label;
        const id = `workflow-${job.task_type}`;
        const description = `${info?.description ?? job.label}${job.scope === "domain" ? " Runs for each primary website." : ""}`;
        return <li key={job.task_type} className="relative h-16 before:absolute before:-left-[17px] before:top-6 before:w-4 before:border-t before:border-slate-300 dark:before:border-slate-700">
          <div className={cn("relative flex h-full items-center rounded-lg border bg-white shadow-sm transition-colors dark:bg-slate-900",
            checked(job) ? "border-primary/50 ring-1 ring-primary/10" : "border-border hover:border-slate-400")}>
            <label data-tooltip={description} className={cn("min-w-0 flex-1 cursor-pointer p-3", disabled && "pointer-events-none opacity-60")}>
              <span className="flex items-start gap-2">
                <input type="checkbox" aria-describedby={`${id}-description`} className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  checked={checked(job)} disabled={disabled} onChange={(event) => onChange(job.task_type, event.target.checked)} />
                <span className="text-sm font-medium leading-5">{title}</span>
              </span>
              <span id={`${id}-description`} className="sr-only">{description}</span>
              <span className="sr-only">{job.cost === "paid" ? " (Paid)" : " (Free)"}</span>
            </label>
              {job.cost === "paid" && <InfoHint hover className="mr-3 shrink-0" label={`Cost details for ${title}`} width="w-72"
                tone="rounded-full text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
                icon={<span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium dark:bg-slate-800">Paid <span aria-hidden="true">ⓘ</span></span>}>
                <span className="mb-1 block font-semibold text-foreground">What this job pays for</span>
                {info?.payment ?? "May consume credits, API quota or AI tokens from the connected provider."}
                <span className="mt-2 block">Actual charges depend on your provider and plan.</span>
              </InfoHint>}
          </div>
        </li>;
      })}
      {!jobs.length && <li className="py-3 text-xs text-muted-foreground">No available jobs in this stage.</li>}
    </ul>
  </li>;
}

export function JobWorkflow({ items, checked, onChange, disabled }: {
  items: CatalogItem[]; checked: (job: CatalogItem) => boolean;
  onChange: (task: string, value: boolean) => void; disabled: boolean;
}) {
  return <div role="region" aria-label="Job workflow" className="p-1">
    <ol className="grid gap-10 lg:grid-cols-4 lg:gap-8">
      {stages.map((stage, index) => <WorkflowStage key={stage.key} stage={stage} index={index}
        jobs={items.filter((job) => stageOf(job.task_type) === stage.key)}
        checked={checked} onChange={onChange} disabled={disabled} />)}
    </ol>
  </div>;
}
