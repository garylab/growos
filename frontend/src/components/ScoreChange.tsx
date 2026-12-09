import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { BrandLink as Link } from "@/components/BrandLink";
import { formatValue, measurementScope, metricNames, sourceNames, type Measurement } from "@/components/PlanItemResults";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Select } from "@/components/ui/input";
import { ErrorBox, Loading } from "@/components/ui/misc";
import { api } from "@/lib/api";
import { fmtDateTime } from "@/lib/time";
import { fmtPct } from "@/lib/utils";

interface ComponentChange {
  key: string;
  label: string;
  previous_score: number | null;
  score: number | null;
  previous_weight: number;
  weight: number;
  points: number | null;
  source: string;
  previous_raw: unknown;
  raw: unknown;
  unit: string;
}

interface TaskChange {
  id: string;
  plan_item_id: string | null;
  activity_item_id: string;
  title: string;
  at: string;
  event: string;
  basis: "formula" | "measured" | "timing";
  component_keys: string[];
  outcomes: Pick<Measurement, "metric_key" | "source" | "baseline_period" | "comparison_period" | "baseline_value" | "current_value" | "details">[];
}

interface IndexChange {
  key: string;
  score: number | null;
  previous_score: number | null;
  coverage: number | null;
  previous_coverage: number | null;
  components_available: boolean;
  components: ComponentChange[];
  tasks: TaskChange[];
}

interface ChangeReport {
  previous_day: string | null;
  day: string | null;
  indices: IndexChange[];
}

function observedValue(value: unknown, unit = ""): string {
  if (value == null) return "Unavailable";
  if (Array.isArray(value)) return value.map(v => observedValue(v)).join(", ") || "None";
  if (typeof value === "object") return Object.entries(value).map(([key, v]) =>
    `${key.replaceAll("_", " ")} · ${observedValue(v)}`).join("\n");
  if (typeof value === "number" && unit === "rate") return fmtPct(value, 2);
  return unit ? `${value} ${unit}` : String(value);
}

function ComponentRow({ change, scored }: { change: ComponentChange; scored: boolean }) {
  return <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
    <div>
      <div className="font-medium">{change.label}</div>
      <div className="text-xs text-muted-foreground">{change.source} · Score {change.previous_score ?? "unavailable"} → {change.score ?? "unavailable"}</div>
      {change.previous_weight !== change.weight && <div className="text-xs text-muted-foreground">
        Weight {fmtPct(change.previous_weight)} → {fmtPct(change.weight)}
      </div>}
    </div>
    {scored && change.points != null && <span className="text-sm tabular-nums">
      {change.points > 0 ? "+" : ""}{change.points} index pts
    </span>}
    {(change.previous_raw != null || change.raw != null) && <details className="w-full text-xs">
      <summary className="cursor-pointer text-muted-foreground">Recorded inputs</summary>
      <div className="mt-1 grid gap-3 rounded bg-muted/40 p-2 sm:grid-cols-2">
        <div><p className="font-medium">Before</p><p className="whitespace-pre-line">{observedValue(change.previous_raw, change.unit)}</p></div>
        <div><p className="font-medium">After</p><p className="whitespace-pre-line">{observedValue(change.raw, change.unit)}</p></div>
      </div>
    </details>}
  </li>;
}

function RelatedTask({ task, components }: { task: TaskChange; components: ComponentChange[] }) {
  const labels = task.component_keys.map(key => components.find(c => c.key === key)?.label ?? key.replaceAll("_", " "));
  const componentNames = labels.join(", ");
  const description = task.basis === "formula" ? "The Conversion setup calculation uses this task’s status."
    : task.basis === "measured" ? `Its measured results relate to ${componentNames || "a changed component"}.`
    : `Completed between snapshots. Its category is related to ${componentNames || "a component that changed"}.`;
  return <li className="space-y-1 py-3">
    <Link to={task.plan_item_id ? `/plan/${task.plan_item_id}` : `/plan/activity?item=${task.activity_item_id}`}
      className="font-medium text-primary hover:underline">{task.title}</Link>
    <p className="text-xs text-muted-foreground">
      {task.event.replaceAll("_", " ")} · <time dateTime={task.at}>{fmtDateTime(task.at)}</time>{!task.plan_item_id && " · Deleted task"}
    </p>
    <p>{description}</p>
    {!!task.outcomes.length && <details>
      <summary className="cursor-pointer text-xs text-primary">Before-and-after measurements ({task.outcomes.length})</summary>
      <ul className="mt-1 space-y-2 border-l pl-3 text-xs">{task.outcomes.map(m => <li key={m.metric_key}>
        <span className="font-medium">{metricNames[m.metric_key] ?? m.metric_key}</span> · {sourceNames[m.source] ?? m.source}
        <p className="text-muted-foreground">{measurementScope(m)}</p>
        <p>Before · {m.baseline_period.start} – {m.baseline_period.end} · {formatValue(m.metric_key, m.baseline_value)}</p>
        <p>After · {m.comparison_period.start} – {m.comparison_period.end} · {formatValue(m.metric_key, m.current_value)}</p>
      </li>)}</ul>
    </details>}
  </li>;
}

function ScoreChangeDetails({ change, report }: { change: IndexChange; report: ChangeReport }) {
  if (!report.previous_day) return <p className="text-sm text-muted-foreground">This is the first saved scorecard. A comparison needs two snapshots.</p>;
  const scored = change.previous_score != null && change.score != null;
  return <div className="space-y-5 text-sm [overflow-wrap:anywhere]">
    <div className="rounded-md border bg-muted/40 px-3 py-2">
      <p className="text-xs text-muted-foreground">{report.previous_day} to {report.day}</p>
      <p className="my-0.5 text-xl font-semibold tabular-nums">{change.previous_score ?? "Unscored"} → {change.score ?? "Unscored"}</p>
      <p className="text-xs">Data coverage {fmtPct(change.previous_coverage, 0)} → {fmtPct(change.coverage, 0)}</p>
      {change.components_available && change.previous_coverage !== change.coverage && <p className="mt-1 text-xs text-muted-foreground">
        As coverage changes, GrowOS redistributes weight among components with data.
      </p>}
    </div>
    <section>
      <h3 className="font-semibold">Component changes</h3>
      {!change.components_available ? <p className="mt-1 text-muted-foreground">Component details are missing from an earlier snapshot. Only the saved index scores and coverage can be compared.</p>
        : change.components.length ? <ul className="mt-1 divide-y">{change.components.map(c => <ComponentRow key={c.key} change={c} scored={scored} />)}</ul>
        : <p className="mt-1 text-muted-foreground">Component scores and weights stayed the same.</p>}
    </section>
    {change.components_available && <section>
      <h3 className="font-semibold">Related plan activity</h3>
      {change.tasks.length ? <>
        {change.tasks.some(t => t.basis !== "formula") && <p className="mt-1 text-xs text-muted-foreground">Timing and measured results can suggest a contribution. Other work and external changes may also affect the score.</p>}
        <ul className="divide-y">{change.tasks.map(task => <RelatedTask key={task.id} task={task} components={change.components} />)}</ul>
      </> : <p className="mt-1 text-muted-foreground">No matching task activity for this comparison.</p>}
    </section>}
    <Link to="/plan/activity" className="inline-block text-sm text-primary hover:underline">View Growth Plan activity</Link>
  </div>;
}

export function ScoreChange({ brandId, indexKey, indexLabel, days }: {
  brandId: string; indexKey: string; indexLabel: string; days: string[];
}) {
  const [open, setOpen] = useState(false);
  const [chosenDay, setChosenDay] = useState("");
  const day = days.includes(chosenDay) ? chosenDay : days.at(-1);
  const report = useQuery({
    queryKey: ["scorecard", brandId, "changes", day],
    queryFn: () => api.get<ChangeReport>(`/brands/${brandId}/scorecard/changes?day=${day}`),
    enabled: open && !!day && !!brandId,
  });
  const change = report.data?.indices.find(index => index.key === indexKey);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" size="sm" variant="link" className="h-auto px-0 pt-3 pb-0"
      aria-label={`Explain changes to ${indexLabel}`}>Explain changes <ChevronRight aria-hidden="true" className="h-3 w-3" /></Button></DialogTrigger>
    <DialogContent title={`${indexLabel} changes`} className="w-[calc(100%-2rem)]">
      {!!days.length && <label className="mb-4 flex flex-wrap items-center gap-2 text-sm">Snapshot date
        <Select value={day} className="w-auto" onChange={e => setChosenDay(e.target.value)}>
          {[...days].reverse().map(d => <option key={d} value={d}>{d}</option>)}
        </Select>
      </label>}
      {report.isLoading && <Loading label="Loading comparison…" />}
      <ErrorBox error={report.error} />
      {report.data && change && <ScoreChangeDetails change={change} report={report.data} />}
      {(!day || (report.isSuccess && !change)) && <p className="text-sm text-muted-foreground">No saved comparison is available for this index.</p>}
    </DialogContent>
  </Dialog>;
}
