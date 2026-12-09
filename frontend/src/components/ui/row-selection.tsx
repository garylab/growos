import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

interface Selection {
  keys: Map<unknown, string>;
  selected: Set<string>;
  setSelected: (keys: Set<string>) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}

const Context = createContext<Selection | null>(null);
export const useRowSelection = () => useContext(Context);

export function useSelectionState<T>(rows: readonly T[], rowKey: (row: T) => string): Selection {
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const keys = useMemo(() => {
    const counts = new Map<string, number>();
    return new Map(rows.map(row => {
      const key = rowKey(row);
      const count = counts.get(key) ?? 0;
      counts.set(key, count + 1);
      return [row, count ? JSON.stringify([key, count]) : key];
    }));
  }, [rows, rowKey]);
  const active = new Set([...keys.values()].filter(key => selected.has(key)));
  useEffect(() => {
    if (active.size < selected.size) setSelected(active);
  }, [active, selected]);
  return { keys, selected: active, setSelected, busy, setBusy };
}

export const SelectionProvider = Context.Provider;

export function RowSelection<T>({ rows, rowKey, children }: {
  rows: readonly T[]; rowKey: (row: T) => string; children: ReactNode;
}) {
  const state = useSelectionState(rows, rowKey);
  return <SelectionProvider value={state}>{children}</SelectionProvider>;
}

export function SelectAllRows({ rows }: { rows?: readonly unknown[] }) {
  const selection = useRowSelection();
  if (!selection) return null;
  const { keys, selected, setSelected, busy } = selection;
  const all = new Set(rows ? rows.flatMap(row => keys.has(row) ? [keys.get(row)!] : []) : keys.values());
  const checked = [...all].filter(key => selected.has(key)).length;
  return <input type="checkbox" aria-label="Select all matching rows" data-tooltip="Select all matching rows"
    disabled={busy || !all.size} checked={!!all.size && checked === all.size}
    ref={el => { if (el) el.indeterminate = checked > 0 && checked < all.size; }}
    onClick={e => e.stopPropagation()} onChange={e => {
      const next = new Set(selected);
      for (const key of all) {
        if (e.target.checked) next.add(key); else next.delete(key);
      }
      setSelected(next);
    }} />;
}

export function SelectRow({ row, label }: { row: unknown; label?: string }) {
  const selection = useRowSelection();
  const key = selection?.keys.get(row);
  if (!selection || key === undefined) return null;
  return <input type="checkbox" aria-label={`Select ${label || key}`} disabled={selection.busy}
    checked={selection.selected.has(key)} onClick={e => e.stopPropagation()} onChange={e => {
      const next = new Set(selection.selected);
      if (e.target.checked) next.add(key); else next.delete(key);
      selection.setSelected(next);
    }} />;
}
