import type { ReactNode } from "react";

import { TriangleAlertIcon } from "~/classicIcons";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";

/** Matches the row under the panel's tabs that Diff and Files use. */
export function PaneHeader(props: { readonly children: ReactNode }) {
  return (
    <div
      data-surface-subheader
      className="mb-2 flex h-8 shrink-0 items-center gap-1.5 px-4 text-xs"
    >
      {props.children}
    </div>
  );
}

export function PaneBody(props: { readonly error: string | null; readonly children: ReactNode }) {
  return (
    <ScrollArea scrollFade focusRing={false} className="flex-1">
      <div className="flex min-h-full flex-col px-4 pb-6">
        {props.error === null ? null : (
          <p
            role="alert"
            className="mb-3 flex items-start gap-2 rounded-lg bg-warning-surface px-3 py-2 text-xs text-warning-foreground"
          >
            <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
            <span className="min-w-0 break-words">{props.error}</span>
          </p>
        )}
        {props.children}
      </div>
    </ScrollArea>
  );
}

export function PaneEmpty(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyMedia variant="icon">{props.icon}</EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
      {props.action}
    </Empty>
  );
}

export const PANE_ROW_CLASS =
  "group/pane-row relative -mx-2 flex min-h-9 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-fill-hover";

/** Buttons a row shows on hover, on focus, and while one of their menus is open. */
export function RowActions(props: { readonly children: ReactNode }) {
  return (
    <span className="z-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/pane-row:opacity-100 focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
      {props.children}
    </span>
  );
}
