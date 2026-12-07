import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Job, type JobRun } from "@/lib/api";
import { useBrandId } from "./useBrand";

export function useWorkerActivity(enabled: boolean) {
  const id = useBrandId();
  return useQuery({
    queryKey: ["jobs", id, "activity"],
    queryFn: () => api.get<{ active: number }>(`/brands/${id}/jobs/activity`),
    enabled: !!id && enabled,
    refetchInterval: (q) => q.state.data?.active ? 3000 : 15000,
  });
}

/** Pipeline summaries for the Jobs page. Polls faster while any run is still moving. */
export function useJobRuns(limit = 50) {
  const id = useBrandId();
  return useQuery({
    queryKey: ["job-runs", id, limit],
    queryFn: () => api.get<JobRun[]>(`/brands/${id}/job-runs?limit=${limit}`),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "queued" || r.status === "running") ? 3000 : 20000),
  });
}

/** Every job in one pipeline, for the stage diagram. Only fetched while a run is expanded. */
export function useJobRun(runId: string | null) {
  const id = useBrandId();
  return useQuery({
    queryKey: ["job-runs", id, "detail", runId],
    queryFn: () => api.get<Job[]>(`/brands/${id}/job-runs/${runId}`),
    enabled: !!id && !!runId,
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === "queued" || j.status === "running") ? 3000 : 20000),
  });
}

export function useEnqueue() {
  const id = useBrandId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { task_type: string; params?: Record<string, unknown>; priority?: number }) => api.post<Job>(`/brands/${id}/jobs`, body),
    // The new job shows up on the Jobs page as its own one-job pipeline.
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["jobs", id] }); void qc.invalidateQueries({ queryKey: ["job-runs", id] }); },
  });
}

export function useJobActions() {
  const qc = useQueryClient();
  // A cancel or retry changes both the job list and the pipeline roll-up, so refresh both.
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["jobs"] }); void qc.invalidateQueries({ queryKey: ["job-runs"] }); };
  const cancel = useMutation({ mutationFn: (jobId: string) => api.post<Job>(`/jobs/${jobId}/cancel`), onSuccess: refresh });
  const retry = useMutation({ mutationFn: (jobId: string) => api.post<Job>(`/jobs/${jobId}/retry`), onSuccess: refresh });
  return { cancel, retry };
}
