import { useColumnFilters } from "@/components/ui/header-filter";
import { fmtRelative } from "@/lib/time";
import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Domain } from "@/lib/api";
import { useBrandId, useDomains } from "@/hooks/useBrand";
import { ErrorBox, InfoHint, Loading } from "@/components/ui/misc";
import { Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TimeAgo } from "@/components/ui/time";
import { CsvExportButton, type CsvColumn } from "@/components/ui/csv-export";

interface Schedule { id: string; task_type: string; params: Record<string, unknown>; interval_minutes: number; is_enabled: boolean; next_run_at: string; last_enqueued_at: string | null; label: string | null }
const SCHEDULE_COLUMNS: CsvColumn<Schedule>[] = [
  { key: "task", label: "Task", value: (r) => r.task_type }, { key: "params", label: "Parameters", value: (r) => JSON.stringify(r.params) },
  { key: "interval", label: "Interval minutes", value: (r) => r.interval_minutes }, { key: "enabled", label: "Enabled", value: (r) => r.is_enabled },
  { key: "next", label: "Next run", value: (r) => r.next_run_at }, { key: "last", label: "Last run", value: (r) => r.last_enqueued_at },
];
const DOMAIN_TASKS = new Set(["crawl_domain", "measure_performance", "sync_search_console", "sync_bing_webmaster", "sync_analytics", "sync_backlinks"]);
const FREQUENCIES = [
  { value: 0, label: "Never" },
  { value: 360, label: "Every 6 hours" },
  { value: 1440, label: "Daily" },
  { value: 10080, label: "Weekly" },
  { value: 43200, label: "Monthly" },
];

interface ScheduleRow { key: string; taskType: string; description: string; domain?: Domain; schedule?: Schedule }

const scheduleKey = (taskType: string, domainId?: string) => `${taskType}:${domainId ?? ""}`;
const taskLabel = (taskType: string) => taskType.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());

export function RecurringSchedules() {
  const pid = useBrandId();
  const qc = useQueryClient();
  const { data: domains, isLoading: domainsLoading, error: domainsError } = useDomains();
  const { data: schedules, isLoading: schedulesLoading, error: schedulesError } = useQuery({ queryKey: ["schedules", pid], queryFn: () => api.get<Schedule[]>(`/brands/${pid}/schedules`), enabled: !!pid });
  const { data: tasks, isLoading: tasksLoading, error: tasksError } = useQuery({ queryKey: ["tasks"], queryFn: () => api.get<Record<string, string>>("/tasks") });
  const setSchedule = useMutation({
    mutationFn: ({ row, interval }: { row: ScheduleRow; interval: number }) => {
      if (!row.schedule && interval === 0) return Promise.resolve();
      const payload = {
        task_type: row.taskType,
        interval_minutes: interval || row.schedule?.interval_minutes || 1440,
        params: row.domain ? { domain_id: row.domain.id } : (row.schedule?.params ?? {}),
        label: row.domain ? `${row.taskType} · ${row.domain.hostname}` : row.taskType,
        is_enabled: interval > 0,
      };
      return row.schedule
        ? api.patch(`/brands/${pid}/schedules/${row.schedule.id}`, payload)
        : api.post(`/brands/${pid}/schedules`, payload);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["schedules", pid] }),
  });
  const primaryDomains = (domains ?? []).filter((domain) => domain.role === "primary");
  const scheduleMap = new Map((schedules ?? []).map((schedule) => [scheduleKey(schedule.task_type, schedule.params.domain_id as string | undefined), schedule]));
  const allSchedules: ScheduleRow[] = Object.entries(tasks ?? {}).flatMap(([taskType, description]) => {
    if (DOMAIN_TASKS.has(taskType)) {
      return primaryDomains.map((domain) => ({ key: scheduleKey(taskType, domain.id), taskType, description, domain, schedule: scheduleMap.get(scheduleKey(taskType, domain.id)) }));
    }
    return [{ key: scheduleKey(taskType), taskType, description, schedule: scheduleMap.get(scheduleKey(taskType)) }];
  });
  const filters = useColumnFilters<ScheduleRow>();
  const scheduleRows = filters.apply(allSchedules, {
    task: row => taskLabel(row.taskType),
    scope: row => row.domain?.hostname ?? "Brand all data",
    every: row => FREQUENCIES.find(f => f.value === (row.schedule?.is_enabled ? row.schedule.interval_minutes : 0))?.label,
    next: row => row.schedule?.is_enabled ? `${row.schedule.next_run_at} ${fmtRelative(row.schedule.next_run_at)}` : "—",
    last: row => row.schedule?.last_enqueued_at ? `${row.schedule.last_enqueued_at} ${fmtRelative(row.schedule.last_enqueued_at)}` : "Never",
  });
  if (domainsLoading || schedulesLoading || tasksLoading) return <Loading />;
  const error = domainsError || schedulesError || tasksError;
  if (error) return <ErrorBox error={error} />;
  return (
    <RowSelection rows={scheduleRows} rowKey={r => r.key}><div className="space-y-3">
      <div className="flex flex-wrap justify-end gap-2">
        <CsvExportButton filename="recurring-schedules.csv" rows={scheduleRows} defaultRows={scheduleRows.filter(row => row.schedule)}
          columns={SCHEDULE_COLUMNS.map(column => ({ ...column, value: (r: ScheduleRow) => r.schedule ? column.value(r.schedule) : column.key === "task" ? r.taskType : "" }))}
          actions={FREQUENCIES.map(f => ({ label: f.label, run: (row: ScheduleRow) => setSchedule.mutateAsync({ row, interval: f.value }) }))} /></div>
      <Table containerClassName="lg:block"><THead><TR><TH className="w-10"><SelectAllRows /></TH><TH>Task {filters.control("task", "Task")}</TH><TH>Scope {filters.control("scope", "Scope")}</TH><TH>Every {filters.control("every", "Every")}</TH><TH>Next run {filters.control("next", "Next run")}</TH><TH>Last run {filters.control("last", "Last run")}</TH></TR></THead><TBody>
        {!scheduleRows.length && filters.active && <TR><TD colSpan={6} className="text-center text-muted-foreground">No matching schedules.</TD></TR>}
        {scheduleRows.map((row) => (
        <TR key={row.key}><TD><SelectRow row={row} label={row.taskType} /></TD>
          <TD><div className="flex items-center gap-1.5 text-sm font-medium">{taskLabel(row.taskType)}<InfoHint label={`${taskLabel(row.taskType)} description`} hover>{row.description}</InfoHint></div></TD>
          <TD className="text-xs text-muted-foreground">{row.domain?.hostname ?? "Brand all data"}</TD>
          <TD><Select aria-label={`Frequency for ${taskLabel(row.taskType)}${row.domain ? ` on ${row.domain.hostname}` : ""}`} className="w-40" value={row.schedule?.is_enabled ? row.schedule.interval_minutes : 0} disabled={setSchedule.isPending} onChange={(event) => setSchedule.mutate({ row, interval: Number(event.target.value) })}>
            {FREQUENCIES.map((frequency) => <option key={frequency.value} value={frequency.value}>{frequency.label}</option>)}
          </Select></TD>
          <TD className="text-xs"><TimeAgo value={row.schedule?.is_enabled ? row.schedule.next_run_at : null} fallback="—" /></TD>
          <TD className="text-xs"><TimeAgo value={row.schedule?.last_enqueued_at} fallback="Never" /></TD>
        </TR>
      ))}</TBody></Table>
      {!primaryDomains.length && <p className="text-xs text-muted-foreground">Add a website in Settings to configure website-specific tasks.</p>}
      <ErrorBox error={setSchedule.error} />
    </div></RowSelection>
  );
}
