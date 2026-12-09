import { forwardRef, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { PanelResizeHandle, usePanelWidth, useViewportWidth } from "./panel-resize";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;

const DrawerContent = forwardRef<HTMLDivElement, DialogPrimitive.DialogContentProps>(function DrawerContent(
  { children, className, style, ...props }, ref,
) {
  const viewport = useViewportWidth();
  const panel = usePanelWidth("drawer", { defaultWidth: 576, minWidth: 280, maxWidth: viewport });
  return (
    <DialogPrimitive.Content {...props} ref={ref} style={{ ...style, width: panel.width }}
      className={cn("fixed inset-y-0 right-0 z-50 h-dvh max-w-full border bg-white shadow-lg dark:bg-slate-900", className)}>
      <div className="relative h-full overflow-y-auto p-6">{children}</div>
      <PanelResizeHandle panel={panel} edge="left" label="Resize drawer" />
    </DialogPrimitive.Content>
  );
});

export function DialogContent({ className, bodyClassName, inlineDescription = false, drawer = false, headerAction, children, title, description, ...props }: DialogPrimitive.DialogContentProps & { title: string; description?: string; bodyClassName?: string; inlineDescription?: boolean; drawer?: boolean; headerAction?: ReactNode }) {
  const Content = drawer ? DrawerContent : DialogPrimitive.Content;
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <Content
        className={cn(!drawer && "fixed left-1/2 top-1/2 z-50 w-full max-w-2xl max-h-[90vh] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-white dark:bg-slate-900 p-6 shadow-lg", className)}
        {...props}
      >
        <div className={cn(drawer && "pr-6", headerAction && "flex items-start justify-between gap-3", inlineDescription && "flex flex-wrap items-baseline gap-x-3 gap-y-1 pr-6")}>
          <DialogPrimitive.Title className="min-w-0 break-words text-lg font-semibold">{title}</DialogPrimitive.Title>
          {headerAction}
          {description ? <DialogPrimitive.Description className={cn("text-sm text-muted-foreground", !inlineDescription && "mt-1")}>{description}</DialogPrimitive.Description> : <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>}
        </div>
        <div className={cn("mt-4", bodyClassName)}>{children}</div>
        <DialogPrimitive.Close aria-label="Close" className="absolute right-4 top-4 rounded-sm opacity-70 hover:opacity-100">
          <X className="h-4 w-4" />
        </DialogPrimitive.Close>
      </Content>
    </DialogPrimitive.Portal>
  );
}
