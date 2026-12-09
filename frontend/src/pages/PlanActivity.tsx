import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { BrandLink as Link } from "@/components/BrandLink";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorBox, Loading, PageHeader } from "@/components/ui/misc";
import { useBrandId } from "@/hooks/useBrand";
import { api } from "@/lib/api";
import { fmtDateTime } from "@/lib/time";

interface PlanEvent {
  id: string;
  event: string;
  occurred_at: string;
  title: string;
  actor: string | null;
  plan_item_id: string;
  seq: number | null;
  task_exists: boolean;
  details: Record<string, unknown>;
}

interface ActivityPage {
  events: PlanEvent[];
  next_cursor: string | null;
}

export function PlanActivityPage() {
  const brandId = useBrandId();
  const [search] = useSearchParams();
  const item = search.get("item");
  const activity = useInfiniteQuery({
    queryKey: ["plan", brandId, "activity", item],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "30" });
      if (item) params.set("item_id", item);
      if (pageParam) params.set("cursor", pageParam);
      return api.get<ActivityPage>(`/brands/${brandId}/plan/activity?${params}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: page => page.next_cursor,
    staleTime: 0,
    refetchInterval: 30_000,
    enabled: !!brandId,
  });
  const events = activity.data?.pages.flatMap(page => page.events) ?? [];

  return <div>
    <Link to="/plan" className="mb-4 inline-flex items-center gap-1 text-sm text-primary hover:underline">
      <ChevronLeft aria-hidden="true" className="h-4 w-4" /> Back to plan
    </Link>
    <PageHeader title={item ? "Task activity" : "Growth Plan activity"}
      actions={item && <Link to="/plan/activity" className="text-sm text-primary underline">All plan activity</Link>} />
    {item && events[0] && <p className="mb-4 text-sm">
      {events[0].task_exists
        ? <Link to={`/plan/${item}`} className="font-medium text-primary hover:underline">{events[0].title}</Link>
        : <span>{events[0].title} · Deleted task</span>}
    </p>}
    {activity.isLoading && <Loading label="Loading activity…" />}
    <ErrorBox error={activity.error} />
    {activity.isSuccess && !events.length && <EmptyState title="No recorded activity">
      {item ? "This task has no saved activity yet." : "Activity will appear here as tasks are created and updated."}
    </EmptyState>}
    {!!events.length && <ol className="divide-y rounded-md border bg-card px-4" aria-label="Activity, newest first">
      {events.map(event => <ActivityRow key={event.id} event={event} showTask={!item} />)}
    </ol>}
    {activity.hasNextPage && <Button type="button" className="mt-4" variant="outline" size="sm"
      disabled={activity.isFetchingNextPage} onClick={() => activity.fetchNextPage()}>
      {activity.isFetchingNextPage ? "Loading…" : "Load older activity"}
    </Button>}
  </div>;
}

const eventLabels: Record<string, string> = {
  created: "Task created", completed: "Completion recorded", reopened: "Task reopened",
  completion_undone: "Completion undone", auto_resolved: "Completion verified",
  legacy_resolution: "Resolution recorded", status_changed: "Status changed",
  assigned: "Assignment updated", result_updated: "Result updated", deleted: "Task deleted",
  tracking_started: "Result tracking started", tracking_updated: "Result tracking updated",
  tracking_removed: "Result tracking removed", rescored: "Priority recalculated",
  measurement_requested: "Checked for new data",
  draft_requested: "Content draft requested", draft_created: "Content draft created",
  draft_updated: "Content draft edited", draft_published: "Draft marked published", draft_deleted: "Content draft deleted",
};

const detailLabels: Record<string, string> = {
  note: "Note", previous_note: "Previous note", previous_due_date: "Previous due date", due_date: "Due date",
  observed_at: "Evidence observed", undone_at: "Completion date", from: "Before", to: "After",
  evidence: "Evidence", source: "Source", target_urls: "Target pages", target_keywords: "Target queries",
  target_prompt_ids: "Target prompts",
};

function ActivityRow({ event, showTask }: { event: PlanEvent; showTask: boolean }) {
  const details = event.details ?? {};
  const fields = Object.entries(details).filter(([key]) =>
    !["legacy", "at", "actor", "event", "note", "evidence"].includes(key));
  return <li className="space-y-1.5 py-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span className="font-medium">{eventLabels[event.event] ?? event.event.replaceAll("_", " ")}</span>
      <time dateTime={event.occurred_at} className="text-xs text-muted-foreground">{fmtDateTime(event.occurred_at)}</time>
    </div>
    {showTask && <p><Link to={`/plan/activity?item=${event.plan_item_id}`} className="text-primary hover:underline">
      {event.seq != null && `#${event.seq} · `}{event.title}</Link>{!event.task_exists && <span className="text-xs text-muted-foreground"> · Deleted task</span>}</p>}
    <p className="text-xs text-muted-foreground">
      {event.actor || "Actor unrecorded"}{details.legacy === true && " · From earlier task history"}
    </p>
    {typeof details.note === "string" && details.note && <p className="whitespace-pre-wrap">{details.note}</p>}
    {typeof details.evidence === "string" && details.evidence && <p>{details.evidence}</p>}
    {!!fields.length && <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground">Event details</summary>
      <dl className="mt-2 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1">
        {fields.map(([key, value]) => <div key={key} className="contents">
          <dt className="text-muted-foreground">{detailLabels[key] ?? key.replaceAll("_", " ")}</dt>
          <dd className="whitespace-pre-wrap">{detailValue(key, value)}</dd>
        </div>)}
      </dl>
    </details>}
  </li>;
}

function detailValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (Array.isArray(value)) return value.map(v => detailValue("", v)).join(", ") || "None";
  if (typeof value === "object") return Object.entries(value).map(([k, v]) =>
    `${detailLabels[k] ?? k.replaceAll("_", " ")} · ${detailValue(k, v)}`).join("\n");
  if (typeof value === "string" && (key.endsWith("_at") || key.endsWith("due_date"))) return fmtDateTime(value);
  if (value === "in_progress" && ["from", "to", "status"].includes(key)) return "in progress";
  return String(value);
}
