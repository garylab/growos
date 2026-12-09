import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown } from "lucide-react";
import { TH } from "./table";

type Direction = "ascending" | "descending";
type Sort = { key: string; direction: Direction };
type NumericValue<Row> = (row: Row) => number | null | undefined;

export function useNumericSort<Row>(columns: Record<string, NumericValue<Row>>, initial?: Sort) {
  const [sort, setSort] = useState<Sort | undefined>(initial);
  const active = !!sort && Object.hasOwn(columns, sort.key);

  function apply<T extends Row>(rows: T[] | null | undefined, tieBreak?: (left: T, right: T, order: 1 | -1) => number): T[] {
    if (!rows || !sort || !active) return rows ?? [];
    const value = columns[sort.key];
    const direction = sort.direction === "ascending" ? 1 : -1;
    return [...rows].sort((left, right) => {
      const a = value(left);
      const b = value(right);
      const hasA = typeof a === "number" && Number.isFinite(a);
      const hasB = typeof b === "number" && Number.isFinite(b);
      if (hasA !== hasB) return hasA ? -1 : 1;
      if (hasA && hasB && a !== b) return (a - b) * direction;
      return tieBreak?.(left, right, hasA ? direction : 1) ?? 0;
    });
  }

  function header(key: string, label: string, filter: ReactNode, className?: string, firstDirection: Direction = "ascending") {
    const direction = sort?.key === key ? sort.direction : "none";
    const Icon = direction === "ascending" ? ChevronUp : direction === "descending" ? ChevronDown : ChevronsUpDown;
    return (
      <TH key={key} className={className} aria-sort={direction}>
        {label}{filter}
        <button type="button" aria-label={`Sort by ${label}`} data-tooltip={`Sort by ${label}`}
          className="inline-flex h-6 w-6 items-center justify-center rounded align-middle hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setSort(current => ({
            key, direction: current?.key === key ? (current.direction === "ascending" ? "descending" : "ascending") : firstDirection,
          }))}>
          <Icon aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </TH>
    );
  }

  return { apply, header, active, clear: () => setSort(undefined) };
}
