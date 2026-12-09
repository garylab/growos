import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { useAppStore, type PanelKey } from "@/store/app";

function subscribeToViewport(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

export function useViewportWidth() {
  return useSyncExternalStore(subscribeToViewport, () => window.innerWidth);
}

interface WidthOptions {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
}

export function usePanelWidth(key: PanelKey, { defaultWidth, minWidth, maxWidth }: WidthOptions) {
  const preference = useAppStore(s => s.panelWidths[key]);
  const save = useAppStore(s => s.setPanelWidth);
  const [draft, setDraft] = useState<number | null>(null);
  const maximum = Math.max(0, Math.floor(maxWidth));
  const minimum = Math.min(maximum, Math.max(0, Math.ceil(minWidth)));
  const clamp = (value: number) => Math.max(minimum, Math.min(maximum, Math.round(value)));
  const preferred = typeof preference === "number" && Number.isFinite(preference) ? preference : defaultWidth;
  return {
    width: clamp(draft ?? preferred), minimum, maximum, setDraft,
    commit(value: number) {
      save(key, clamp(value));
      setDraft(null);
    },
  };
}

export type PanelWidth = ReturnType<typeof usePanelWidth>;

export function PanelResizeHandle({ panel, edge, label, className }: {
  panel: PanelWidth; edge: "left" | "right"; label: string; className?: string;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const { width, minimum, maximum, setDraft, commit } = panel;
  const direction = edge === "right" ? 1 : -1;

  // A responsive layout can replace the handle before pointerup (for example on rotation).
  useEffect(() => () => { if (drag.current) setDraft(null); }, [setDraft]);

  function draggedWidth(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.pointerId !== event.pointerId) return null;
    return start.width + direction * (event.clientX - start.x);
  }

  function cancelDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
  }

  return <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label} title={label}
    aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width} aria-valuetext={`${width} pixels`}
    className={cn("absolute inset-y-0 z-30 flex w-3 cursor-col-resize touch-none select-none items-center outline-none",
      "group [@media(pointer:coarse)]:w-5 hover:bg-primary/10 focus-visible:bg-primary/10 active:bg-primary/10",
      edge === "right" ? "right-0 justify-end" : "left-0 justify-start", className)}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || drag.current) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointerId: event.pointerId, x: event.clientX, width };
    }}
    onPointerMove={event => {
      const next = draggedWidth(event);
      if (next !== null) setDraft(next);
    }}
    onPointerUp={event => {
      const next = draggedWidth(event);
      if (next === null) return;
      if (next !== drag.current?.width) commit(next);
      else setDraft(null);
      drag.current = null;
    }}
    onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || drag.current) return;
      const step = 16 * direction;
      let next: number;
      switch (event.key) {
        case "ArrowLeft": next = width - step; break;
        case "ArrowRight": next = width + step; break;
        case "Home": next = minimum; break;
        case "End": next = maximum; break;
        default: return;
      }
      event.preventDefault();
      commit(next);
    }}>
    <span aria-hidden="true" className="pointer-events-none h-8 w-1 rounded-full bg-muted-foreground/40 group-hover:bg-primary group-focus-visible:bg-primary group-active:bg-primary" />
  </div>;
}
