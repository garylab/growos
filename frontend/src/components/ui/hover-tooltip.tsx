import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

function tooltipTarget(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>("[data-tooltip]") : null;
}

/** One tooltip for the app, including controls rendered in dialog and menu portals. */
export function HoverTooltip() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    function enter(event: PointerEvent) {
      if (event.pointerType !== "touch") setAnchor(tooltipTarget(event.target));
    }
    function leave(event: PointerEvent) {
      if (event.pointerType !== "touch") setAnchor(tooltipTarget(event.relatedTarget));
    }
    function focus(event: FocusEvent) {
      setAnchor(tooltipTarget(event.target));
    }
    const close = () => setAnchor(null);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    document.addEventListener("pointerover", enter, options);
    document.addEventListener("pointerout", leave, options);
    document.addEventListener("focusin", focus, options);
    document.addEventListener("focusout", close, options);
    document.addEventListener("click", close, options);
    document.addEventListener("keydown", escape, options);
    window.addEventListener("blur", close, options);
    return () => listeners.abort();
  }, []);

  useLayoutEffect(() => {
    const tip = panel.current;
    if (!anchor || !tip) return;
    let active = true;
    const previous = anchor.getAttribute("aria-describedby");
    anchor.setAttribute("aria-describedby", [previous, id].filter(Boolean).join(" "));

    function update() {
      if (!anchor || !tip) return;
      if (!anchor.isConnected || !anchor.dataset.tooltip) {
        setAnchor(null);
        return;
      }
      tip.textContent = anchor.dataset.tooltip;
      void computePosition(anchor, tip, {
        strategy: "fixed", placement: "bottom",
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        if (active) Object.assign(tip.style, { left: x + "px", top: y + "px", visibility: "visible" });
      });
    }
    tip.style.visibility = "hidden";
    const stop = autoUpdate(anchor, tip, update);
    const changes = new MutationObserver(update);
    changes.observe(anchor, { attributes: true, attributeFilter: ["data-tooltip"] });
    const removal = new MutationObserver(() => { if (!anchor.isConnected) setAnchor(null); });
    removal.observe(document.body, { childList: true, subtree: true });
    return () => {
      active = false;
      stop();
      changes.disconnect();
      removal.disconnect();
      const remaining = (anchor.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(value => value && value !== id);
      if (remaining.length) anchor.setAttribute("aria-describedby", remaining.join(" "));
      else anchor.removeAttribute("aria-describedby");
    };
  }, [anchor, id]);

  return anchor && createPortal(
    <div ref={panel} id={id} role="tooltip"
      className="pointer-events-none fixed left-0 top-0 z-[100] w-max max-w-[min(20rem,calc(100vw-1rem))] break-words rounded-md bg-slate-900 px-2.5 py-1.5 text-xs leading-snug text-white shadow-md dark:bg-slate-100 dark:text-slate-900" />,
    document.body,
  );
}
