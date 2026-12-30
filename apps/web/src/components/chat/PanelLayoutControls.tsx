import {
  CheckIcon,
  MoreHorizontalIcon,
  PanelBottomIcon,
  PanelRightIcon,
  RobotIcon,
  SquareMenuIcon,
  Maximize2Icon,
  Minimize2Icon,
} from "~/classicIcons";
import { useGT } from "gt-react";
import { memo, type ReactNode, useRef } from "react";

import { cn } from "~/lib/utils";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { requestWorkspaceContentFocus } from "~/lib/workspaceFocus";

import type { ThreadPanelPresentation } from "../../rightPanelLayout";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { PopoverCreateHandle } from "../ui/popover";
import { useMobileSidebarSheetMounted } from "../ui/sidebar";
import { Toggle } from "../ui/toggle";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { preloadThreadTerminalDrawer } from "../PersistentThreadTerminals";
import { useJ3Ui } from "../../j3/j3Store";

export interface PanelLayoutControlsProps {
  showThreadPanelControl?: boolean;
  showTerminalControl?: boolean;
  showRightPanelControl?: boolean;
  terminalAvailable: boolean;
  terminalOpen: boolean;
  terminalShortcutLabel: string | null;
  /** False while the panel covers the chat the details belong to. */
  threadPanelAvailable?: boolean;
  threadPanelOpen: boolean;
  threadPanelPresentation: ThreadPanelPresentation;
  threadPanelPopoverHandle?: ReturnType<typeof PopoverCreateHandle>;
  threadPanelShortcutLabel: string | null;
  rightPanelAvailable: boolean;
  rightPanelOpen: boolean;
  rightPanelShortcutLabel: string | null;
  rightPanelUnavailableLabel?: string;
  onToggleTerminal: () => void;
  onToggleThreadPanel: () => void;
  onToggleRightPanel: () => void;
}

export const PanelLayoutControls = memo(function PanelLayoutControls({
  showThreadPanelControl = true,
  showTerminalControl = true,
  showRightPanelControl = true,
  terminalAvailable,
  terminalOpen,
  terminalShortcutLabel,
  threadPanelAvailable = true,
  threadPanelOpen,
  threadPanelPresentation: _threadPanelPresentation,
  threadPanelPopoverHandle: _threadPanelPopoverHandle,
  threadPanelShortcutLabel,
  rightPanelAvailable,
  rightPanelOpen,
  rightPanelShortcutLabel,
  rightPanelUnavailableLabel,
  onToggleTerminal,
  onToggleThreadPanel,
  onToggleRightPanel,
}: PanelLayoutControlsProps) {
  const gt = useGT();
  const ownerDocument = useOwnerWindow().document;
  const closeFromPanelByPointer = useRef(false);
  const threadDetailsTab = useJ3Ui((state) => state.threadDetailsTab);
  const setThreadDetailsTab = useJ3Ui((state) => state.setThreadDetailsTab);

  const handleDetailsTabPress = (target: "details" | "agent") => {
    if (threadPanelOpen && threadDetailsTab !== target) {
      setThreadDetailsTab(target);
      return;
    }
    setThreadDetailsTab(target);
    onToggleThreadPanel();
  };

  const detailsPressed = threadPanelOpen && threadDetailsTab === "details";
  const agentPressed = threadPanelOpen && threadDetailsTab === "agent";

  const segmentedDetailsControls = (
    <div
      className="relative me-0.5 inline-flex h-8 items-center rounded-lg border border-border/60 bg-foreground/[0.04] p-0.5 max-sm:hidden sm:me-2 sm:h-7"
      role="group"
      aria-label={gt`Thread and agent panels`}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-foreground/[0.11] shadow-xs transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none",
          !threadPanelOpen
            ? "scale-95 opacity-0"
            : agentPressed
              ? "translate-x-full opacity-100"
              : "translate-x-0 opacity-100",
        )}
      />
      <SharedTooltipTrigger
        render={<span className="relative z-10 flex shrink-0" data-thread-panel-toggle />}
        label={
          threadPanelShortcutLabel
            ? gt`Toggle thread details (${{ shortcut: threadPanelShortcutLabel }})`
            : gt`Toggle thread details`
        }
        side="bottom"
      >
        <button
          type="button"
          aria-pressed={detailsPressed}
          onClick={() => handleDetailsTabPress("details")}
          aria-label={gt`Toggle thread details panel`}
          disabled={!threadPanelAvailable}
          className={cn(
            "relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors outline-none pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 sm:h-6 [-webkit-app-region:no-drag]",
            detailsPressed ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <SquareMenuIcon className="size-4" />
        </button>
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={<span className="relative z-10 flex shrink-0" data-j3-delegation="" />}
        // oxlint-disable-next-line t3code/no-untranslated-copy -- J3 copy stays English until its localization pass
        label="Agent configuration"
        side="bottom"
      >
        <button
          type="button"
          aria-pressed={agentPressed}
          onClick={() => handleDetailsTabPress("agent")}
          // oxlint-disable-next-line t3code/no-untranslated-copy -- J3 copy stays English until its localization pass
          aria-label="Toggle agent configuration panel"
          disabled={!threadPanelAvailable}
          className={cn(
            "relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors outline-none pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 sm:h-6 [-webkit-app-region:no-drag]",
            agentPressed ? "text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <RobotIcon className="size-4" />
        </button>
      </SharedTooltipTrigger>
    </div>
  );

  const mobileDetailsMenu = (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={gt`Thread and agent panels`}
            data-mobile-panel-menu-trigger
            disabled={!threadPanelAvailable}
            className={cn(
              "relative flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors outline-none pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 sm:hidden [-webkit-app-region:no-drag]",
              threadPanelOpen
                ? "bg-foreground/[0.11] text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          />
        }
      >
        <MoreHorizontalIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" sideOffset={8}>
        <MenuItem
          density="touch"
          disabled={!threadPanelAvailable}
          onClick={() => handleDetailsTabPress("details")}
        >
          <SquareMenuIcon className="size-4" />
          <span className="flex-1">{gt`Thread details`}</span>
          {detailsPressed ? <CheckIcon className="size-4 shrink-0 text-foreground" /> : null}
        </MenuItem>
        <MenuItem
          density="touch"
          disabled={!threadPanelAvailable}
          onClick={() => handleDetailsTabPress("agent")}
        >
          <RobotIcon className="size-4" />
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */}
          <span className="flex-1">Agent configuration</span>
          {agentPressed ? <CheckIcon className="size-4 shrink-0 text-foreground" /> : null}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );

  const hasMobileControls = showThreadPanelControl || showRightPanelControl;

  return (
    <div
      className={cn(
        "flex h-full shrink-0 items-center gap-0.5 sm:gap-1 [-webkit-app-region:no-drag]",
        hasMobileControls &&
          "max-sm:surface-glass max-sm:h-9 max-sm:rounded-full max-sm:border max-sm:border-border/60 max-sm:px-1 max-sm:shadow-sm",
      )}
      data-panel-layout-controls
    >
      {showThreadPanelControl ? (
        <>
          {segmentedDetailsControls}
          {mobileDetailsMenu}
        </>
      ) : null}
      {showThreadPanelControl && showRightPanelControl ? (
        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/60 sm:hidden" />
      ) : null}
      {showTerminalControl ? (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0 max-sm:hidden" />}
          label={
            terminalAvailable
              ? terminalShortcutLabel
                ? gt`Toggle terminal drawer (${{ shortcut: terminalShortcutLabel }})`
                : gt`Toggle terminal drawer`
              : gt`Terminal drawer is unavailable`
          }
          side="bottom"
        >
          <Toggle
            className="shrink-0 [-webkit-app-region:no-drag]"
            pressed={terminalOpen}
            onPointerEnter={terminalAvailable ? preloadThreadTerminalDrawer : undefined}
            onFocus={terminalAvailable ? preloadThreadTerminalDrawer : undefined}
            onPressedChange={onToggleTerminal}
            aria-label={gt`Toggle terminal drawer`}
            variant="ghost"
            size="sm"
            disabled={!terminalAvailable}
          >
            <PanelBottomIcon className="size-4" />
          </Toggle>
        </SharedTooltipTrigger>
      ) : null}
      {showRightPanelControl ? (
        <SharedTooltipTrigger
          render={<span className="flex shrink-0" />}
          label={
            rightPanelAvailable
              ? rightPanelShortcutLabel
                ? gt`Toggle right panel (${{ shortcut: rightPanelShortcutLabel }})`
                : gt`Toggle right panel`
              : (rightPanelUnavailableLabel ?? gt`Right panel is unavailable`)
          }
          side="bottom"
        >
          <Toggle
            className="shrink-0 [-webkit-app-region:no-drag]"
            pressed={rightPanelOpen}
            onPointerDown={() => {
              // The press moves focus onto this button, so read where it was first.
              closeFromPanelByPointer.current =
                rightPanelOpen &&
                ownerDocument.activeElement?.closest('[data-workspace-area="panel"]') != null;
            }}
            onPressedChange={(_pressed, { event }) => {
              // Not `instanceof MouseEvent`: a click in a thread pop-out is that window's event.
              const isPointerClick =
                "detail" in event && typeof event.detail === "number" && event.detail > 0;
              const shouldFocusChat = isPointerClick && closeFromPanelByPointer.current;
              closeFromPanelByPointer.current = false;
              onToggleRightPanel();
              if (shouldFocusChat) requestWorkspaceContentFocus(ownerDocument);
            }}
            aria-label={gt`Toggle right panel`}
            data-right-panel-toggle
            variant="ghost"
            size="sm"
            disabled={!rightPanelAvailable}
          >
            <PanelRightIcon className="size-4" />
          </Toggle>
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
});

export const RightPanelMaximizeControl = memo(function RightPanelMaximizeControl({
  maximized,
  onToggle,
  shortcutLabel,
}: {
  maximized: boolean;
  onToggle: () => void;
  shortcutLabel: string | null;
}) {
  const gt = useGT();
  const label = maximized ? gt`Restore panel size` : gt`Maximize panel`;
  const tooltipLabel = shortcutLabel
    ? maximized
      ? gt`Restore panel size (${{ shortcut: shortcutLabel }})`
      : gt`Maximize panel (${{ shortcut: shortcutLabel }})`
    : label;
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          className="shrink-0 [-webkit-app-region:no-drag]"
          pressed={maximized}
          onPressedChange={onToggle}
          aria-label={label}
          variant="ghost"
          size="sm"
        >
          {maximized ? <Minimize2Icon className="size-4" /> : <Maximize2Icon className="size-4" />}
        </Toggle>
      }
      label={tooltipLabel}
      side="bottom"
    />
  );
});

/**
 * The window's top-right panel controls. Every toggle keeps its place whether the panel is open or
 * not; the panel's maximize toggle joins on the free side, so no button lands where another was.
 */
export function WorkspaceTitlebarControls(props: {
  readonly showMaximizeControl: boolean;
  readonly rightPanelOpen: boolean;
  readonly animationsActive: boolean;
  readonly maximized: boolean;
  readonly onToggleMaximized: () => void;
  readonly maximizeShortcutLabel: string | null;
  readonly children: ReactNode;
}) {
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  return (
    <div
      className={cn(
        "pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] z-50 mr-px flex h-[var(--workspace-topbar-height)] items-center gap-0.5 sm:gap-1 [-webkit-app-region:no-drag]",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-workspace-titlebar-controls
    >
      {props.showMaximizeControl ? (
        <span
          aria-hidden={!props.rightPanelOpen}
          className={cn(
            "flex shrink-0",
            props.rightPanelOpen &&
              props.animationsActive &&
              "motion-safe:transition-opacity motion-safe:duration-(--panel-animation-duration) motion-safe:ease-out",
            props.rightPanelOpen
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none absolute right-full mr-1 opacity-0",
          )}
          inert={!props.rightPanelOpen}
        >
          <RightPanelMaximizeControl
            maximized={props.maximized}
            onToggle={props.onToggleMaximized}
            shortcutLabel={props.maximizeShortcutLabel}
          />
        </span>
      ) : null}
      <div className="pointer-events-auto flex h-full items-center">{props.children}</div>
    </div>
  );
}
