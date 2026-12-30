import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { T } from "gt-react";
import { type CSSProperties, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { Sheet, SheetHeader, SheetPortal, SheetTitle } from "./ui/sheet";

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
}) {
  const instant = props.animationDurationMs === 0;
  const transitionStyle = {
    transitionDuration: `${props.animationDurationMs}ms`,
  } satisfies CSSProperties;

  return (
    <Sheet
      open={props.open}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        props.onClose();
      }}
    >
      <SheetPortal keepMounted>
        <SheetPrimitive.Backdrop
          data-slot="sheet-backdrop"
          className={cn(
            "fixed inset-0 z-(--z-sheet) bg-background/60 backdrop-blur-xs transition-all duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0",
            instant &&
              "transition-none! data-ending-style:opacity-100! data-starting-style:opacity-100!",
          )}
          style={transitionStyle}
        />
        <SheetPrimitive.Viewport
          data-slot="sheet-viewport"
          className="fixed inset-0 z-(--z-sheet) flex justify-end [-webkit-app-region:no-drag]"
        >
          <SheetPrimitive.Popup
            data-slot="sheet-popup"
            style={transitionStyle}
            className={cn(
              "relative col-start-2 flex max-h-full min-h-0 w-[min(42vw,28rem)] min-w-80 max-w-[28rem] flex-col border-s bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-lg/5 transition-[opacity,translate] duration-200 ease-in-out will-change-transform before:pointer-events-none before:absolute before:inset-0 before:border-t before:border-foreground/5 data-ending-style:translate-x-8 data-ending-style:opacity-0 data-starting-style:translate-x-8 data-starting-style:opacity-0 max-sm:before:hidden",
              "max-md:fixed max-md:inset-x-0 max-md:top-[calc(env(safe-area-inset-top)+0.5rem)] max-md:bottom-0 max-md:h-auto max-md:w-screen max-md:max-w-none max-md:min-w-0 max-md:overflow-hidden max-md:rounded-t-3xl max-md:border-x-0 max-md:border-t max-md:border-b-0 max-md:pb-safe max-md:data-ending-style:translate-x-0 max-md:data-ending-style:translate-y-8 max-md:data-starting-style:translate-x-0 max-md:data-starting-style:translate-y-8",
              "wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))]",
              instant &&
                "transition-none! will-change-auto! data-ending-style:translate-x-0! data-starting-style:translate-x-0! data-ending-style:translate-y-0! data-starting-style:translate-y-0! data-ending-style:opacity-100! data-starting-style:opacity-100!",
            )}
          >
            <div
              aria-hidden
              className="mx-auto mt-2 mb-1 hidden h-1 w-10 shrink-0 rounded-full bg-foreground/20 max-md:block"
            />
            <SheetHeader className="sr-only">
              <SheetTitle>
                <T>Workspace panel</T>
              </SheetTitle>
            </SheetHeader>
            {props.children}
          </SheetPrimitive.Popup>
        </SheetPrimitive.Viewport>
      </SheetPortal>
    </Sheet>
  );
}
