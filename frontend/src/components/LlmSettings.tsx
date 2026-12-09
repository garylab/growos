import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import CreatableSelect from "react-select/creatable";
import { Plus, RefreshCw, Settings, X } from "lucide-react";
import { useAppStore } from "@/store/app";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Select } from "@/components/ui/input";
import { ErrorBox, Loading } from "@/components/ui/misc";

interface Choice { source: string; model: string }
interface Option {
  id: string; label: string; provider: string; available: boolean; can_analyze: boolean;
  model: string; analysis_model: string;
}
interface SettingsData { options: Option[]; analyst: Choice | null; chat: Choice | null; visibility: Choice[] }

function ModelPicker({ purpose, choice, data, onChange }: {
  purpose: "Analysis" | "Chat" | "Visibility"; choice: Choice | null; data: SettingsData; onChange: (value: Choice | null) => void;
}) {
  const qc = useQueryClient();
  const account = useAppStore(s => s.accountId);
  const visibility = purpose === "Visibility";
  const emptyLabel = { Analysis: "Automatic", Chat: "Use analysis model", Visibility: "Choose provider" }[purpose];
  const options = data.options.filter(o => visibility || o.can_analyze);
  const selected = options.find(o => o.id === choice?.source);
  const queryKey = ["llm-models", account, selected?.id];
  const path = "/integrations/llm-settings/models?" + new URLSearchParams({ source: selected?.id ?? "" });
  const catalog = useQuery({ queryKey, queryFn: () => api.get<string[]>(path), enabled: !!selected,
    staleTime: query => query.state.data?.length ? Infinity : 0, gcTime: Infinity, refetchOnWindowFocus: false, retry: false });
  const models = new Set([choice?.model, ...(catalog.data ?? []), selected?.model, selected?.analysis_model]
    .filter((model): model is string => !!model));
  const refresh = useMutation({
    mutationFn: (source: string) => api.get<string[]>("/integrations/llm-settings/models?" + new URLSearchParams({ source, refresh: "true" })),
    onSuccess: (models, source) => qc.setQueryData(["llm-models", account, source], models),
  });
  const refreshing = refresh.isPending && refresh.variables === selected?.id;
  return <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-2">
    <Select aria-label={`${purpose} provider`} required={visibility}
      value={choice?.source ?? ""} onChange={e => {
        const option = options.find(o => o.id === e.target.value);
        onChange(option ? { source: option.id, model: visibility ? option.model : option.analysis_model } : null);
      }}>
      <option value="">{emptyLabel}</option>
      {options.map(o => <option key={o.id} value={o.id} disabled={!o.available}>
        {o.label}{o.available ? "" : " (add credentials)"}
      </option>)}
    </Select>
    {selected && choice && <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 items-center gap-1">
        <CreatableSelect key={selected.id} aria-label={`${purpose} model`} required isSearchable unstyled
          className="min-w-0 flex-1" menuPlacement="auto" placeholder="Search models…"
          options={[...models].map(value => ({ value, label: value }))}
          value={choice.model ? { value: choice.model, label: choice.model } : null}
          onChange={option => { if (option) onChange({ ...choice, model: option.value.trim() }); }}
          isValidNewOption={input => !!input.trim() && input.trim().length <= 120 && !models.has(input.trim())}
          formatCreateLabel={input => `Use “${input.trim()}”`}
          classNames={{
            control: ({ isFocused }) => `min-h-9 rounded-md border border-input bg-white px-2 text-sm shadow-sm dark:bg-slate-900 ${isFocused ? "ring-2 ring-ring" : ""}`,
            dropdownIndicator: () => "text-muted-foreground",
            placeholder: () => "truncate text-muted-foreground",
            menu: () => "my-1 rounded-md border bg-white p-1 text-sm shadow-md dark:bg-slate-900",
            option: ({ isFocused, isSelected }) => `break-all rounded px-2 py-1.5 ${isFocused ? "bg-accent" : ""} ${isSelected ? "font-semibold" : ""}`,
          }}
        />
        <Button type="button" size="icon" variant="ghost" className="h-9 w-8 shrink-0" disabled={catalog.isFetching || refreshing}
          title="Refresh models" aria-label={`Refresh ${purpose.toLowerCase()} models`} onClick={() => refresh.mutate(selected.id)}>
          <RefreshCw className={`h-4 w-4 ${catalog.isFetching || refreshing ? "animate-spin" : ""}`} />
        </Button>
      </div>
      <ErrorBox error={catalog.error || (refresh.variables === selected.id && refresh.error)} />
    </div>}
  </div>;
}

function SettingsForm({ data, close }: { data: SettingsData; close: () => void }) {
  const qc = useQueryClient();
  const [analyst, setAnalyst] = useState(data.analyst);
  const [chat, setChat] = useState(data.chat ?? null);
  const nextRow = useRef(data.visibility.length);
  const [visibility, setVisibility] = useState<{ id: number; choice: Choice | null }[]>(
    () => data.visibility.map((choice, id) => ({ id, choice })));
  const save = useMutation({
    mutationFn: () => api.put("/integrations/llm-settings", { analyst, chat, visibility: visibility.map(row => row.choice) }),
    onSuccess: async () => {
      await Promise.all(["llm-settings", "credential-lists", "connections", "analyst-options", "job-catalog"].map(key =>
        qc.invalidateQueries({ queryKey: [key] })));
      close();
    },
  });
  return <form onSubmit={e => { e.preventDefault(); save.mutate(); }}>
    <fieldset disabled={save.isPending} className="space-y-6">
      <section className="space-y-2">
        <h3 className="text-sm font-medium">Model for analysis (tool calling)</h3>
        <ModelPicker purpose="Analysis" data={data} choice={analyst} onChange={setAnalyst} />
      </section>
      <section className="space-y-2 border-t pt-4">
        <h3 className="text-sm font-medium">Model for chat</h3>
        <ModelPicker purpose="Chat" data={data} choice={chat} onChange={setChat} />
      </section>
      <section className="space-y-3 border-t pt-4">
        <h3 className="text-sm font-medium">Models for AI visibility</h3>
        {visibility.map(({ id, choice }, index) => <div key={id} className="flex items-start gap-2">
          <ModelPicker purpose="Visibility" data={data} choice={choice} onChange={value =>
            setVisibility(prev => prev.map(row => row.id === id ? { id, choice: value } : row))} />
          <Button type="button" size="icon" variant="ghost" aria-label={`Remove visibility model ${index + 1}`}
            onClick={() => setVisibility(prev => prev.filter(row => row.id !== id))}><X className="h-4 w-4" /></Button>
        </div>)}
        <Button type="button" size="sm" variant="outline" onClick={() => {
          const row = { id: nextRow.current++, choice: null };
          setVisibility(prev => [...prev, row]);
        }}>
          <Plus className="h-4 w-4" />Add model
        </Button>
      </section>
      <ErrorBox error={save.error} />
      <div className="flex justify-end gap-2 border-t pt-4">
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button><Button type="submit">Save</Button>
      </div>
    </fieldset>
  </form>;
}

export function LlmSettings() {
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ["llm-settings"], queryFn: () => api.get<SettingsData>("/integrations/llm-settings"), enabled: open });
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button variant="ghost" size="icon" aria-label="LLM settings" title="LLM settings">
      <Settings className="h-4 w-4" />
    </Button></DialogTrigger>
    <DialogContent title="LLM settings" className="left-auto right-0 top-0 h-dvh max-h-dvh max-w-xl translate-x-0 translate-y-0 rounded-none">
      {query.isLoading && <Loading />}
      <ErrorBox error={query.error} />
      {query.data && <SettingsForm data={query.data} close={() => setOpen(false)} />}
    </DialogContent>
  </Dialog>;
}
