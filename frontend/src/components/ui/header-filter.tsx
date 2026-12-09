import { useState, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Filter } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { SearchBox } from "./search-box";

interface HeaderFilterProps {
  column: string;
  active: boolean;
  onClear?: () => void;
  children: ReactNode;
}

/** A separate button keeps opening the filter independent of sorting the column. */
export function HeaderFilter({ column, active, onClear, children }: HeaderFilterProps) {
  const label = `Filter ${column}`;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" aria-label={label} aria-description={active ? "Filter applied" : undefined}
          data-tooltip={active ? `${label} (active)` : label}
          data-column-filter="" data-active={active} onClick={event => event.stopPropagation()}
          className={cn("ml-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded align-middle hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            active && "bg-primary/10 text-primary")}>
          <Filter aria-hidden="true" className={cn("h-3.5 w-3.5", active && "fill-current")} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label={label} align="start" sideOffset={4} collisionPadding={8}
          onClick={event => event.stopPropagation()}
          className="z-[70] flex w-64 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] flex-col gap-2 overflow-y-auto rounded-md border bg-card p-3 text-sm font-normal text-card-foreground shadow-md [&>*]:max-w-full">
          {children}
          <div className="flex items-center justify-end gap-2">
            {active && onClear && <Button type="button" variant="ghost" size="sm" onClick={onClear}>Clear filter</Button>}
            <Popover.Close asChild><Button type="button" variant="outline" size="sm">Close</Button></Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Apply the active column filters to the source rows before pagination, selection and export. */
export function useColumnFilters<Row>() {
  const [values, setValues] = useState<Record<string, string>>({});
  function set(key: string, value: string) {
    setValues(current => {
      const next = { ...current };
      if (value.trim()) next[key] = value.trim(); else delete next[key];
      return next;
    });
  }
  function clear(key?: string) {
    if (key === undefined) setValues({}); else set(key, "");
  }
  function apply<T extends Row>(rows: T[] | null | undefined, columns: Record<string, (row: T) => unknown>): T[] {
    const terms = Object.entries(values).filter(([key]) => Object.hasOwn(columns, key))
      .map(([key, value]) => ({ read: columns[key], term: value.toLowerCase() }));
    if (!rows || !terms.length) return rows ?? [];
    return rows.filter(row => terms.every(({ read, term }) => {
      const value = read(row);
      const text = Array.isArray(value) ? value.join(" ") : String(value ?? "");
      return text.toLowerCase().includes(term);
    }));
  }
  function control(key: string, column: string) {
    const value = values[key] ?? "";
    return <HeaderFilter column={column} active={!!value} onClear={() => clear(key)}>
      <SearchBox value={value} onSearch={text => set(key, text)} placeholder={`Filter ${column.toLowerCase()}…`} />
    </HeaderFilter>;
  }
  return { values, active: Object.keys(values).length > 0, set, clear, apply, control };
}
