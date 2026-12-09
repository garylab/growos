import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { api, type JobLog } from "@/lib/api";
import { Button } from "@/components/ui/button";

/** Live log tail for one job, shown in the pipeline diagram when a job box is opened. */
export function JobLogs({ jobId }: { jobId: string }) {
  const { data } = useQuery({ queryKey: ["job-logs", jobId], queryFn: () => api.get<JobLog[]>(`/jobs/${jobId}/logs`), refetchInterval: 3000 });
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const logText = (data ?? []).map((l) => `${new Date(l.ts).toLocaleTimeString()} [${l.level}] ${l.message}`).join("\n");
  const copyLogs = async () => {
    try {
      await navigator.clipboard.writeText(logText);
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 2000);
    } catch {
      setCopyState("failed");
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-end gap-2">
        {copyState === "failed" && <span className="text-xs text-red-600 dark:text-red-300">Could not copy</span>}
        <Button size="icon" variant="outline" onClick={copyLogs} disabled={!logText}
          className="h-8 w-8" aria-label={copyState === "copied" ? "Logs copied" : "Copy logs"}
          data-tooltip={copyState === "copied" ? "Copied" : "Copy logs"}>
          {copyState === "copied" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
      </div>
      <pre className="max-h-96 overflow-auto rounded bg-slate-950 dark:bg-black p-3 text-xs text-slate-100">
        {logText || "No logs yet"}
      </pre>
    </div>
  );
}
