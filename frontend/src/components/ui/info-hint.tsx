import { autoUpdate, computePosition, flip, hide, offset, shift } from "@floating-ui/dom";
import { ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A small info (ⓘ) icon that reveals an explanation when clicked. Closes on outside click or Escape.
 * `hover` additionally opens it on pointer-over (click still toggles, so touch devices keep working);
 * `icon` and `tone` let a caller swap in a status glyph, e.g. a pass/fail marker on a test result.
 *
 * The panel is rendered into document.body with fixed positioning: hints live inside tables, and `Table`
 * wraps its rows in `overflow-auto`, which would clip a panel opened from one of the last rows.
 */
export function InfoHint({ children, label = "More information", className, width = "w-64", icon, tone, hover = false }:
  { children: ReactNode; label?: string; className?: string; width?: string; icon?: ReactNode; tone?: string; hover?: boolean }) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();
  const ref = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const anchor = ref.current;
    const tip = panel.current;
    if (!open || !anchor || !tip) return;
    // Keyboard focus can scroll a dialog after the hint opens. Keep the portaled panel anchored.
    let active = true;
    const stop = autoUpdate(anchor, tip, () => {
      void computePosition(anchor, tip, {
        strategy: "fixed", placement: "bottom-start",
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 }), hide()],
      }).then(({ x, y, middlewareData }) => {
        if (active) Object.assign(tip.style, {
          left: `${x}px`, top: `${y}px`, visibility: middlewareData.hide?.referenceHidden ? "hidden" : "visible",
        });
      });
    });
    return () => { active = false; stop(); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    // The panel is portaled, so it is not a descendant of `ref`: check it separately or clicking the text closes it.
    const onDoc = (e: MouseEvent | PointerEvent | FocusEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onDoc);
    document.addEventListener("focusin", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDoc);
      document.removeEventListener("focusin", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <span ref={ref} className={cn("relative inline-flex align-middle", className)}
      onPointerEnter={hover ? (event) => { if (event.pointerType === "mouse") setOpen(true); } : undefined}
      onPointerLeave={hover ? (event) => { if (event.pointerType === "mouse") setOpen(false); } : undefined}>
      <button type="button" aria-label={label} aria-expanded={open} aria-describedby={open ? tooltipId : undefined} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}
        className={cn(tone ?? "text-muted-foreground hover:text-foreground focus-visible:text-foreground", "focus-visible:outline-none", open && !tone && "text-foreground")}>
        {icon ?? <Info className="h-3.5 w-3.5" />}
      </button>
      {open && createPortal(
        // Hidden until measured so it never paints at the wrong place; hovering the panel itself keeps it open so
        // long error text stays selectable.
        <span ref={panel} id={tooltipId} role="tooltip" style={{ top: 0, left: 0, visibility: "hidden" }}
          onPointerEnter={hover ? (event) => { if (event.pointerType === "mouse") setOpen(true); } : undefined}
          onPointerLeave={hover ? (event) => { if (event.pointerType === "mouse") setOpen(false); } : undefined}
          className={cn("pointer-events-auto fixed z-50 max-w-[calc(100vw-1rem)] rounded-md border bg-white dark:bg-slate-900 p-2.5 text-xs font-normal normal-case tracking-normal text-muted-foreground shadow-lg", width)}>
          {children}
        </span>, document.body)}
    </span>
  );
}
