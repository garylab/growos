import { useState } from "react";
import { Button } from "./button";
import { useRowSelection } from "./row-selection";
import { Select } from "./input";

export interface BatchAction<T> {
  label: string;
  run: (row: T) => Promise<unknown>;
  allowed?: (row: T) => boolean;
  confirm?: boolean;
}

export function BatchActions<T>({ rows, actions = [], onExport, exportLabel = "Export selected" }: {
  rows: T[]; actions?: BatchAction<T>[]; onExport?: (rows: T[]) => void; exportLabel?: string;
}) {
  const selection = useRowSelection();
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");
  if (!selection) return null;
  const { keys, selected, setSelected, busy, setBusy } = selection;
  const items = rows.filter(row => selected.has(keys.get(row)!));
  const action = actions.find(a => a.label === choice) ?? actions[0];
  const eligible = action && items.every(row => !action.allowed || action.allowed(row));
  const apply = async () => {
    if (!eligible || busy || !items.length) return;
    if (action.confirm && !window.confirm(`${action.label} for ${items.length} selected items?`)) return;
    setBusy(true);
    setError("");
    const failed = new Set<string>();
    let message = "";
    for (const row of items) {
      try {
        await action.run(row);
      } catch (err) {
        failed.add(keys.get(row)!);
        message = err instanceof Error ? err.message : String(err);
      }
    }
    setSelected(failed);
    if (failed.size) setError(`${failed.size} failed. ${message}`);
    setBusy(false);
  };
  if (!items.length) return null;
  return <span className="inline-flex flex-wrap items-center gap-2">
    <span className="text-xs">{items.length} selected</span>
    {actions.length > 1 && <Select className="w-auto max-w-56" aria-label="Batch action" disabled={busy}
      value={action.label} onChange={e => setChoice(e.target.value)}>
      {actions.map(a => <option key={a.label}>{a.label}</option>)}
    </Select>}
    {action && <Button type="button" size="sm" variant={action.confirm ? "destructive" : "outline"} disabled={busy || !eligible}
      onClick={apply}>{busy ? "Applying…" : action.label}</Button>}
    {onExport && <Button type="button" size="sm" variant="outline" onClick={() => onExport(items)}>{exportLabel}</Button>}
    {error && <span role="alert" className="text-sm text-red-600">{error}</span>}
  </span>;
}
