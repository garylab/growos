import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ErrorBox } from "@/components/ui/misc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/input";
import { PropertyBindingsCard } from "@/components/PropertyBindings";
import { cleanProviderName } from "@/components/ConnectionForm";

interface AnalystOption { id: string; display_name: string; model: string | null; is_default: boolean }

export function DataSourcesSection() {
  const [open, setOpen] = useState(false);
  return <section className="mt-6 space-y-4">
    <Card><CardHeader><CardTitle>Website data sources</CardTitle></CardHeader>
      <CardContent>
        <button type="button" className="text-sm text-primary underline" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide website properties" : "Manage website properties"}
        </button>
        {open && <PropertyBindingsCard />}
      </CardContent>
    </Card>
    <AnalystCard />
  </section>;
}

function AnalystCard() {
  const qc = useQueryClient();
  const { data: options = [], isLoading, error } = useQuery({
    queryKey: ["analyst-options"], queryFn: () => api.get<AnalystOption[]>("/integrations/analyst-options"),
  });
  const current = options.find(c => c.is_default)?.id ?? "";
  const save = useMutation({
    mutationFn: (id: string) => api.put("/integrations/analyst", { connection_id: id || null }),
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: ["analyst-options"] }), qc.invalidateQueries({ queryKey: ["connections"] }),
    ]),
  });
  return (
    <Card className="mb-6">
      <CardHeader><CardTitle info="Choose the AI connection that analyzes every brand and writes its growth plan.">AI analyst</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {isLoading ? "Loading connections…" : error ? <ErrorBox error={error} /> : options.length ? <>
          <Select className="w-full max-w-md" aria-label="Account AI analyst" value={current} disabled={save.isPending} onChange={(e) => save.mutate(e.target.value)}>
            <option value="">Automatic ({cleanProviderName(options[0].display_name)})</option>
            {options.map((c) => <option key={c.id} value={c.id}>{cleanProviderName(c.display_name)}{c.model ? ` · ${c.model}` : ""}</option>)}
          </Select>
          <ErrorBox error={save.error} />
        </> : <p className="text-sm text-muted-foreground">No AI provider is connected. An administrator adds OpenAI, Gemini or Ollama under account Integrations.</p>}
      </CardContent>
    </Card>
  );
}
