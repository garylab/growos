import * as React from "react";
import { cn } from "@/lib/utils";

export const tableHeaderIconClass = "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded align-middle text-muted-foreground/80 hover:bg-accent hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[active=true]:text-muted-foreground";

export const Table = ({ className, containerClassName, ...p }: React.HTMLAttributes<HTMLTableElement> & { containerClassName?: string }) => (
  <div className={cn("workspace-table w-full overflow-auto bg-white dark:bg-slate-900 lg:contents", containerClassName)}>
    <table className={cn("w-full caption-bottom bg-white text-sm dark:bg-slate-900", className)} {...p} />
  </div>
);
export const THead = ({ className, ...p }: React.HTMLAttributes<HTMLTableSectionElement>) => (
  <thead className={cn("sticky top-0 z-20 bg-slate-50 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800 [&_tr]:border-b", className)} {...p} />
);
export const TBody = (p: React.HTMLAttributes<HTMLTableSectionElement>) => <tbody className="[&_tr:last-child]:border-0" {...p} />;
export const TR = ({ className, ...p }: React.HTMLAttributes<HTMLTableRowElement>) => (
  <tr className={cn("border-b transition-colors hover:bg-slate-50/60 dark:hover:bg-slate-800/60", className)} {...p} />
);
// scope="col" by default: it names the column for screen readers, and it keeps Chrome from treating a plain
// table as a layout table, which would drop the table, row and columnheader roles from the accessibility tree.
export const TH = ({ className, scope = "col", ...p }: React.ThHTMLAttributes<HTMLTableCellElement>) => (
  <th scope={scope} className={cn("h-9 px-3 text-left align-middle text-xs font-medium text-muted-foreground", className)} {...p} />
);
export const TD = ({ className, ...p }: React.TdHTMLAttributes<HTMLTableCellElement>) => (
  <td className={cn("px-3 py-2 align-middle", className)} {...p} />
);
