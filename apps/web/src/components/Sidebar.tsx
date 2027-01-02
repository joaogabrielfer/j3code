import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, plural, part } from "gt-react";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { attachSidebarTree } from "../lib/sidebarTree";
import { type EnvironmentId, type ScopedProjectRef } from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import {
  DndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxActiveOrder,
  isThreadWorking,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  deriveThreadListShelves,
  partitionThreadList,
  PROJECT_FOLDER_PREVIEW_COUNT,
  resolveOlderSettledScopes,
  searchThreadList,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { activeSortKeys, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import { threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type ScopedThreadRef,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";

import {
  ArchiveIcon,
  ArchiveX,
  ArrowLeftRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "~/classicIcons";
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  type AnyRouter,
  type HistoryState,
  Link,
  useMatches,
  useParams,
  useRouter,
} from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import { groupIconColor } from "../projectIconColors";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  buildProjectGroups,
  isSubfolderOfRepositoryGroup,
  memberIconFallbacks,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScope,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveProjectExpanded, useUiStateStore } from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  useMarkThreadVisited,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useProjectGroupUpdate, useProjectPin } from "../hooks/useProjectGroupUpdate";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import { updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readChildThreadInputs,
  readThreadShell,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
  readEnvironmentThreadGroupsEnabled,
} from "../state/entities";
import { environmentPresentations, hasMcpFailuresAtom } from "../state/presentation";
import { primaryServerKeybindingsAtom } from "../state/server";
import { environmentProjects } from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import {
  isDefaultSidebarRowLayout,
  resolveSidebarRowLayout,
  sidebarRowUsesInboxStyle,
} from "./sidebar/sidebarRowLayout";
import { cn } from "~/lib/utils";
import {
  buildDraftActionMenuItems,
  buildGroupMenuItems,
  buildSidebarThreadMenuItems,
  canMarkLatestRunUnread,
  joinMenuGroups,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import { closeThreadPopout, isThreadPoppedOut, threadPopoutsSupported } from "../threadPopoutStore";
import { popOutThread } from "../threadPopoutActions";
import {
  applySidebarThreadDrop,
  arrangeSidebarGroups,
  sortSidebarNeeds,
  groupSidebarThreadsByProject,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  listsOwnSidebarRow,
  orderItemsByPreferredIds,
  placePinnedGroupId,
  resolveSidebarLift,
  resolveThreadLastVisitedAt,
  sortSidebarRowsByActivity,
  threadGroupDestinations,
  planSidebarThreadDrop,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarReorderableThreadKeys,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarThreadKeyAtY,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "./Sidebar.snooze";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  resolveSidebarRouteReveal,
  type SidebarRouteReveal,
  useActiveRowReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import { j3Api } from "../j3/j3Api";
import {
  parsePolicy,
  runJ3,
  useJ3Ui,
  useJ3Workspace,
  useJ3WorkspaceSync,
  type J3Lens,
} from "../j3/j3Store";
import { arrangeSidebarLens, OLD_AFTER_MS } from "../j3/sidebarLens";
import { arrangeSidebarTree, isInnerThread, type SidebarTreeRow } from "../j3/sidebarTree";
import { SidebarTreeRails, treeIndent } from "../j3/SidebarTreeRails";
import {
  J3_BOTS_ROW,
  J3_ROW_CLASS,
  RoomRows,
  SidebarViewBar,
  SidebarInboxRow,
  SidebarBots,
  SidebarFold,
  SidebarRooms,
} from "../j3/SidebarSections";
import { SidebarSigil } from "../j3/SidebarSigil";
import { roomName } from "../j3/roomName";
import { ArchivedShelf } from "../j3/ArchivedShelf";
import {
  applyProjectThreadOrder,
  reorderProjectThread,
  useJ3ProjectThreadOrder,
} from "../j3/sidebarThreadOrder";
import { openNewRoom } from "../j3/NewRoomDialog";
import { ScratchTray } from "../j3/ScratchTray";
import { useBotHandles } from "../j3/useBots";
import { useStartChat } from "../j3/useStartChat";
import { textDirection } from "~/textDirection";
import { Button } from "./ui/button";
import { SidebarContent, SidebarGroup, SidebarInput, useSidebarMobile } from "./ui/sidebar";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "./ThreadGroupDialog";
import {
  outlineGroupId,
  outlineSection,
  SidebarThreadGroup,
  useSidebarOutlines,
  useSidebarPinnedGroups,
} from "./sidebar/SidebarThreadGroup";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { restoreFocusOnThreadReenter } from "../lib/terminalFocus";
import { SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { SidebarProjectScopeMenu } from "./sidebar/SidebarProjectScopeMenu";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  InboxRowMark,
  SidebarSearchResultRow,
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import {
  draftTerminalLabel,
  SidebarDraftBlock,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import {
  SidebarDragBoundary,
  SidebarDraftsSection,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
} from "./sidebar/SidebarListMarkers";
import { trackUnreadExpiryActivity, useUnreadExpiredBefore } from "./sidebar/unreadExpiry";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

// Most sidebar renders, such as each environment's reconnect, leave a row's props unchanged.
const MemoSortableThreadRow = memo(SortableThreadRow);

// Rows call the strategy only while dragging, so between drags one fixed strategy keeps them still.
const IDLE_SORTING_STRATEGY = () => null;

// A new strategy changes SortableContext's value, which re-renders every row. React Compiler can't
// memoize one built in the sidebar body from the derived drag order, but it memoizes one built here.
function SidebarSortableContext({
  children,
  items,
  dragging,
  enabled,
  settledOrder,
  settledExpanded,
  settledVisibleCount,
  routeThreadKey,
  snoozedThreadCount,
}: Required<
  Omit<Parameters<typeof createSidebarSortingStrategy>[0], "cardHeight" | "slimHeight">
> & {
  dragging: boolean;
  children: ReactNode;
}) {
  const strategy = dragging
    ? createSidebarSortingStrategy({
        items,
        enabled,
        settledOrder,
        settledExpanded,
        settledVisibleCount,
        routeThreadKey,
        snoozedThreadCount,
      })
    : IDLE_SORTING_STRATEGY;
  return (
    <SortableContext items={items.map(sidebarListItemId)} strategy={strategy}>
      {children}
    </SortableContext>
  );
}

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";
const MOBILE_SECTION_CARD_CLASS_NAME =
  "flex flex-col gap-0.5 max-md:rounded-2xl max-md:border max-md:border-sidebar-border/40 max-md:bg-card/40 max-md:p-1.5 dark:max-md:bg-card/30";
const MOBILE_LIST_ROWS_CLASS_NAME =
  "max-md:gap-2.5 max-md:[&_a[data-sidebar-row]]:h-auto max-md:[&_a[data-sidebar-row]]:min-h-10 max-md:[&_a[data-sidebar-row]]:rounded-xl max-md:[&_a[data-sidebar-row]]:py-2 max-md:[&_a[data-sidebar-row]]:text-sm max-md:[&_button[data-sidebar-row]]:h-auto max-md:[&_button[data-sidebar-row]]:min-h-10 max-md:[&_button[data-sidebar-row]]:rounded-xl max-md:[&_button[data-sidebar-row]]:py-2 max-md:[&_button[data-sidebar-row]]:text-sm max-md:[&_div[data-sidebar-row]]:rounded-xl max-md:[&_div[data-sidebar-row]>div.z-10]:h-auto max-md:[&_div[data-sidebar-row]>div.z-10]:min-h-10 max-md:[&_div[data-sidebar-row]>div.z-10]:py-2 max-md:[&_div[data-testid=sidebar-row-folder]]:h-auto max-md:[&_div[data-testid=sidebar-row-folder]]:min-h-10 max-md:[&_div[data-testid=sidebar-row-folder]]:py-2 max-md:[&_div[data-testid=sidebar-row-folder]]:text-sm max-md:[&_div[data-testid=sidebar-row-slim]]:h-auto max-md:[&_div[data-testid=sidebar-row-slim]]:min-h-10 max-md:[&_div[data-testid=sidebar-row-slim]]:py-2 max-md:[&_div[data-testid=sidebar-row-slim]]:text-sm max-md:[&_[data-testid=sidebar-project-folder]]:mt-0 max-md:[&_.group\\/j3-fold]:mt-0 max-md:[&_.group\\/j3-fold]:h-auto max-md:[&_.group\\/j3-fold]:min-h-9";
const MOBILE_SCRATCH_WRAPPER_CLASS_NAME =
  "shrink-0 px-3 pt-1 pb-1 max-md:[&_[data-scratch-tray]]:rounded-2xl max-md:[&_[data-scratch-tray]]:border max-md:[&_[data-scratch-tray]]:border-sidebar-border/40 max-md:[&_[data-scratch-tray]]:bg-card/40 max-md:[&_[data-scratch-tray]]:px-1.5 max-md:[&_[data-scratch-tray]]:py-1.5 dark:max-md:[&_[data-scratch-tray]]:bg-card/30 max-md:[&_[data-scratch-tray]_.group\\/j3-fold]:mt-0 max-md:[&_[data-scratch-tray]_.group\\/j3-fold]:min-h-9 max-md:[&_[data-scratch-tray]_.group\\/j3-fold>span]:hidden max-md:[&_[data-scratch-tray]_button[data-sidebar-row]]:h-auto max-md:[&_[data-scratch-tray]_button[data-sidebar-row]]:min-h-10 max-md:[&_[data-scratch-tray]_button[data-sidebar-row]]:rounded-xl max-md:[&_[data-scratch-tray]_button[data-sidebar-row]]:py-2 max-md:[&_[data-scratch-tray]_button[data-sidebar-row]]:text-sm";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";

function wrapMobileSectionCard(key: string, content: ReactNode): ReactNode {
  return (
    <li key={key} className="list-none">
      <ul className={MOBILE_SECTION_CARD_CLASS_NAME}>{content}</ul>
    </li>
  );
}
const DRAFTS_EXPANDED_KEY = "classic:sidebar:drafts-expanded";

const inboxReturns = createInboxReturnTracker();

type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
  /** Set when the drop moves the thread to another group (`to`), or out of its group. */
  readonly group?: { readonly from: string | null; readonly to: ThreadGroup | null };
};

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // Snooze wakes, the queued-turn grace and the Working shelf's exit grace depend
  // on the clock, so the minute tick, the precise snooze-wake tick and the inbox
  // tracker's expiry version are inputs: a new key repartitions.
  readonly clockKey: string;
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

/** When the newest ask of a child under `thread` was made, for ordering its Needs you row. */
function newestChildAskAt(thread: EnvironmentThreadShell): number | undefined {
  let newest: number | undefined;
  for (const child of readChildThreadInputs(scopeThreadRef(thread.environmentId, thread.id))) {
    const request = child.source.pendingRuntimeRequest;
    if (!request) continue;
    const at = DateTime.toEpochMillis(request.createdAt);
    if (newest === undefined || at > newest) newest = at;
  }
  return newest;
}

const NO_DRAGGED_ORDER: readonly string[] = [];
function resolveDraggedSettledOrder(
  drag: { readonly activeKey: string; readonly occurredAt: string },
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  settledThreads: readonly EnvironmentThreadShell[],
) {
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDER;
  return sortSettledThreads([
    ...settledThreads.filter((candidate) => threadShellKey(candidate) !== drag.activeKey),
    applySidebarThreadDrop(thread, "settled", drag.occurredAt),
  ]).map(threadShellKey);
}

/** Closing such a section would hide nothing, since the open thread keeps its row. */
function holdsOnlyRouteThread(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): boolean {
  return threads.length === 1 && threadShellKey(threads[0]!) === routeThreadKey;
}

const EMPTY_SUBAGENT_ROOMS: ReadonlyArray<
  ReturnType<typeof useJ3Workspace.getState>["workspace"]["rooms"][number]
> = [];

const toggleSidebarSubagentParent = (threadKey: string) =>
  useJ3Ui.getState().toggleSubagentParent(threadKey);

function NestedSubagentRooms(props: {
  readonly parentKey: string;
  readonly activeRooms: ReadonlyArray<(typeof EMPTY_SUBAGENT_ROOMS)[number]>;
  readonly archivedRooms: ReadonlyArray<(typeof EMPTY_SUBAGENT_ROOMS)[number]>;
  readonly depth: number;
  readonly openChannelId: string | null;
  readonly archivedExpanded: boolean;
  readonly onToggleArchived: (parentKey: string) => void;
}) {
  const gt = useGT();
  const {
    parentKey,
    activeRooms,
    archivedRooms,
    depth,
    openChannelId,
    archivedExpanded,
    onToggleArchived,
  } = props;
  const hasOpenArchivedRoom =
    openChannelId !== null && archivedRooms.some((room) => room.channel.id === openChannelId);
  const showArchived = archivedExpanded || hasOpenArchivedRoom;

  const renderRoom = (
    room: (typeof EMPTY_SUBAGENT_ROOMS)[number],
    roomDepth: number,
    isArchived: boolean,
  ) => {
    const isOpen = room.channel.id === openChannelId;
    const mentionCount = isOpen ? 0 : (room.mentionCount ?? 0);
    const unreadCount = isOpen ? 0 : (room.unreadCount ?? 0);
    const hasMention = mentionCount > 0;
    const hasAmbientUnread = !hasMention && unreadCount > 0;
    const displayTitle = roomName(room.channel.title);
    return (
      <li
        key={room.channel.id}
        className="group/subagent-room relative list-none"
        style={treeIndent(roomDepth)}
      >
        <SidebarTreeRails depth={roomDepth} />
        <Link
          to="/rooms/$channelId"
          params={{ channelId: room.channel.id }}
          data-sidebar-row={`j3:room:${room.channel.id}`}
          data-sidebar-parent={parentKey}
          aria-label={gt`Room ${room.channel.title}`}
          className={cn(
            J3_ROW_CLASS,
            "gap-1.5 px-1.5",
            !isArchived && "pe-7",
            isArchived && "text-sidebar-muted-foreground/75",
          )}
        >
          <SidebarSigil kind="room" />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-inbox-title transition-colors group-hover/j3-row:text-sidebar-foreground group-aria-[current=page]/j3-row:text-sidebar-foreground",
              isArchived
                ? "font-normal text-sidebar-muted-foreground"
                : hasMention
                  ? "font-semibold text-sidebar-foreground"
                  : hasAmbientUnread
                    ? "font-medium text-sidebar-foreground/95"
                    : "font-medium text-sidebar-foreground/70",
            )}
          >
            {displayTitle}
          </span>
          <span
            className={cn(
              "flex shrink-0 items-center",
              !isArchived &&
                "group-focus-within/subagent-room:invisible group-hover/subagent-room:invisible",
            )}
          >
            {room.thinkingBotIds.length > 0 ? (
              <InboxRowMark kind="quiet" activity="working" label={gt`Working`} />
            ) : hasMention ? (
              <span
                aria-label={`${mentionCount} pings`}
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-2xs font-semibold text-primary-foreground tabular-nums"
              >
                {mentionCount > 99 ? "99+" : mentionCount}
              </span>
            ) : hasAmbientUnread ? (
              <span
                aria-label={`${unreadCount} unread`}
                className="size-1.5 shrink-0 rounded-full bg-sidebar-foreground/55"
              />
            ) : null}
          </span>
        </Link>
        {isArchived ? null : (
          <SharedTooltipTrigger
            label={gt`Archive ${displayTitle}`}
            render={
              <button
                type="button"
                aria-label={gt`Archive ${displayTitle}`}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void runJ3("Could not archive group", () =>
                    j3Api.archiveChannel(room.channel.id, true),
                  );
                }}
                className="absolute inset-y-0 end-1 my-auto flex size-6 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 transition-opacity group-hover/subagent-room:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:left-1/2 pointer-coarse:after:top-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2"
              />
            }
          >
            <ArchiveIcon aria-hidden className="size-3.5" />
          </SharedTooltipTrigger>
        )}
      </li>
    );
  };

  return (
    <>
      {activeRooms.map((room) => renderRoom(room, depth, false))}
      {archivedRooms.length > 0 ? (
        <>
          <li className="relative list-none" style={treeIndent(depth)}>
            <SidebarTreeRails depth={depth} />
            <button
              type="button"
              data-sidebar-row={`j3:subagent-archived:${parentKey}`}
              data-sidebar-parent={parentKey}
              aria-expanded={showArchived}
              onClick={() => onToggleArchived(parentKey)}
              className={cn(J3_ROW_CLASS, "gap-1.5 px-1.5 text-sidebar-muted-foreground/80")}
            >
              {showArchived ? (
                <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 opacity-75" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 opacity-75" />
              )}
              <ArchiveIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
              <span className="min-w-0 flex-1 truncate text-inbox-title font-normal">
                {gt`Archived`}
              </span>
              <span className="shrink-0 text-inbox-detail tabular-nums opacity-70">
                {archivedRooms.length}
              </span>
            </button>
          </li>
          {showArchived ? archivedRooms.map((room) => renderRoom(room, depth + 1, true)) : null}
        </>
      ) : null}
    </>
  );
}

function AgentDmRoomRows(props: {
  readonly rooms: ReadonlyArray<(typeof EMPTY_SUBAGENT_ROOMS)[number]>;
  readonly parentRow: string;
  readonly openChannelId: string | null;
  readonly openOnly: boolean;
  readonly archived: boolean;
}) {
  const gt = useGT();
  const { rooms, parentRow, openChannelId, openOnly, archived } = props;
  const visibleRooms = rooms.filter((room) => !openOnly || room.channel.id === openChannelId);
  return visibleRooms.map((room) => {
    const isOpen = room.channel.id === openChannelId;
    const mentionCount = isOpen ? 0 : (room.mentionCount ?? 0);
    const unreadCount = isOpen ? 0 : (room.unreadCount ?? 0);
    const hasMention = mentionCount > 0;
    const hasAmbientUnread = !hasMention && unreadCount > 0;
    const displayTitle = room.channel.title;
    const archiveActionLabel = archived
      ? gt`Unarchive ${displayTitle}`
      : gt`Archive ${displayTitle}`;
    return (
      <li key={room.channel.id} className="group/agent-dm relative list-none">
        <Link
          to="/rooms/$channelId"
          params={{ channelId: room.channel.id }}
          data-sidebar-row={`j3:room:${room.channel.id}`}
          data-sidebar-parent={parentRow}
          aria-label={gt`Agent chat ${displayTitle}`}
          className={cn(J3_ROW_CLASS, "pe-7", archived && "text-sidebar-muted-foreground/75")}
        >
          <span
            aria-hidden
            className="flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground"
          >
            <ArrowLeftRightIcon className="size-3.5" />
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-inbox-title transition-colors group-hover/j3-row:text-sidebar-foreground group-aria-[current=page]/j3-row:text-sidebar-foreground",
              archived
                ? "font-normal text-sidebar-muted-foreground"
                : hasMention
                  ? "font-semibold text-sidebar-foreground"
                  : hasAmbientUnread
                    ? "font-medium text-sidebar-foreground/95"
                    : "font-medium text-sidebar-foreground/70",
            )}
          >
            {displayTitle}
          </span>
          <span className="flex shrink-0 items-center group-focus-within/agent-dm:invisible group-hover/agent-dm:invisible">
            {room.thinkingBotIds.length > 0 ? (
              <InboxRowMark kind="quiet" activity="working" label={gt`Working`} />
            ) : hasMention ? (
              <span
                aria-label={gt`${plural({ count: mentionCount }, { one: part`${mentionCount} ping`, other: part`${mentionCount} pings` })}`}
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-2xs font-semibold text-primary-foreground tabular-nums"
              >
                {mentionCount > 99 ? "99+" : mentionCount}
              </span>
            ) : hasAmbientUnread ? (
              <span
                aria-label={gt`${unreadCount} unread`}
                className="size-1.5 shrink-0 rounded-full bg-sidebar-foreground/55"
              />
            ) : null}
          </span>
        </Link>
        <SharedTooltipTrigger
          label={archiveActionLabel}
          render={
            <button
              type="button"
              aria-label={archiveActionLabel}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void runJ3(
                  archived ? gt`Could not unarchive agent chat` : gt`Could not archive agent chat`,
                  () => j3Api.archiveChannel(room.channel.id, !archived),
                );
              }}
              className="absolute inset-y-0 end-1 my-auto flex size-6 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 transition-opacity group-hover/agent-dm:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100 pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:left-1/2 pointer-coarse:after:top-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2"
            />
          }
        >
          {archived ? (
            <ArchiveX aria-hidden className="size-3.5" />
          ) : (
            <ArchiveIcon aria-hidden className="size-3.5" />
          )}
        </SharedTooltipTrigger>
      </li>
    );
  });
}

type J3PolicyEntry = ReturnType<typeof useJ3Workspace.getState>["workspace"]["policies"][number];
const mutedThreadsCache = new WeakMap<ReadonlyArray<J3PolicyEntry>, ReadonlySet<string>>();
function getMutedThreadIds(policies: ReadonlyArray<J3PolicyEntry>): ReadonlySet<string> {
  let cached = mutedThreadsCache.get(policies);
  if (!cached) {
    const next = new Set<string>();
    for (const entry of policies) {
      if (parsePolicy(entry.policyJson)?.muted === true) next.add(entry.threadId);
    }
    mutedThreadsCache.set(policies, next);
    cached = next;
  }
  return cached;
}

function routeThreadOnly(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  if (routeThreadKey === null) return EMPTY_THREADS;
  const routeThread = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
  return routeThread === undefined ? EMPTY_THREADS : [routeThread];
}

function useSidebarLift(now: string) {
  const localVisits = useUiStateStore((store) => store.threadLastVisitedAtById);
  const unreadExpiredBefore = useUnreadExpiredBefore();
  return (thread: EnvironmentThreadShell) =>
    resolveSidebarLift(thread, {
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localVisits[threadShellKey(thread)],
      ),
      now,
      childAskedAt: thread.pendingSubagentRequest == null ? undefined : newestChildAskAt(thread),
      unreadExpiredBefore,
    });
}

/**
 * Places the threads of Pinned and Active: single pins, the groups, Needs you and Idle. A hook of
 * its own, so the compiler sees its lists as frozen and caches what they feed.
 */
function useSidebarInbox(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pinnedThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  /** False with project folders, where a pinned member lists its whole group under Pinned. */
  readonly listsGroups: boolean;
  readonly now: string;
  readonly liftOf: ReturnType<typeof useSidebarLift>;
}) {
  const { listsGroups, now, liftOf } = input;
  const { pinnedGroupIds, setPinnedGroupIds } = useSidebarPinnedGroups(input.threads, now);
  const pinned = input.pinnedThreads.filter(listsOwnSidebarRow);
  const active = input.activeThreads.filter(listsOwnSidebarRow);
  const grouped = listsGroups ? [...pinned, ...active].filter((thread) => thread.group) : [];
  const single = listsGroups ? active.filter((thread) => !thread.group) : active;
  // Needs you takes the ungrouped threads that need the user or hold an unread result. A group stays
  // whole: its own list starts with the threads that ask, and its heading marks them when it is
  // closed. Single pins and project folders keep their own place.
  const lifted = (listsGroups ? [...grouped, ...single] : []).flatMap((thread) => {
    const lift = liftOf(thread);
    return lift === null ? [] : [{ thread, ...lift }];
  });
  const lifts = new Map(lifted.map((entry) => [entry.thread, entry]));
  const groups = arrangeSidebarGroups({
    threads: grouped,
    pinnedGroupIds,
    askedAt: (thread) => {
      const entry = lifts.get(thread);
      return entry?.lift === "needs" ? entry.at : undefined;
    },
  });
  return {
    pinnedThreads: listsGroups ? pinned.filter((thread) => !thread.group) : pinned,
    pinnedGroups: groups.pinned,
    pinnedGroupThreads: groups.pinned.flatMap(({ members }) => members),
    pinnedGroupIds,
    setPinnedGroupIds,
    needsThreads: sortSidebarNeeds(lifted.filter(({ thread }) => !listsGroups || !thread.group)),
    groups: groups.unpinned,
    groupThreads: groups.unpinned.flatMap(({ members }) => members),
    // Idle threads list most recent activity first so finished threads land at the top.
    activeThreads: listsGroups
      ? sortSidebarRowsByActivity(single.filter((thread) => !lifts.has(thread)))
      : single,
  };
}

// Separate hooks cache maps independently of later Sidebar hooks and preserve dnd-kit inputs.
function useSidebarThreads(input: {
  readonly projectScopeKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  /** The open thread itself, even when it lives inside another. */
  readonly routeThreadKey: string | null;
  readonly departingThreadKey: string | null;
  // Set in boring mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
  readonly lens: J3Lens;
  /** When a project's rooms were last spoken in; null when it has none. */
  readonly roomsActiveAt: (group: SidebarProjectSnapshot) => number | null;
  readonly isBot: (thread: EnvironmentThreadShell) => boolean;
  readonly isScratch: (thread: EnvironmentThreadShell) => boolean;
  readonly subagentRoomsByParent: ReadonlyMap<
    string,
    ReadonlyArray<(typeof EMPTY_SUBAGENT_ROOMS)[number]>
  >;
}) {
  const {
    lens,
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups,
    keepEmptyFolders: keepEmpty,
  } = input;
  const shelfRouteThreadKey = routeRowThreadKey === departingThreadKey ? null : routeRowThreadKey;
  // Folders already separate the work, so boring mode has no Working shelf.
  const workingShelfEnabled = folderGroups === null;
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  const nowMinute = useNowMinute();
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const [settledShelfOpen, setSettledShelfExpanded] = useState(false);
  const [snoozedShelfOpen, setSnoozedShelfExpanded] = useState(false);
  const [workingShelfOpen, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    true,
    Schema.Boolean,
  );
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const expandedSubagentParents = useJ3Ui((state) => state.expandedSubagentParents);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: THREAD_LIST_SETTLED_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey
      ? settledTail.count
      : THREAD_LIST_SETTLED_INITIAL_COUNT;

  const partition = partitionSidebarThreads({
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend: folderGroups !== null,
    clockKey: `${nowMinute}:${snoozeWakeClock}:${inboxReturnsVersion}`,
  });

  const liftOf = useSidebarLift(partition.snoozeNow);
  // A subagent exists only as its parent; see listsOwnSidebarRow. Search still lists it.
  const view = arrangeSidebarLens(
    {
      pinnedThreads: partition.pinnedThreads.filter(listsOwnSidebarRow),
      activeThreads: partition.activeThreads.filter(listsOwnSidebarRow),
      workingThreads: partition.workingThreads.filter(listsOwnSidebarRow),
      snoozedThreads: partition.snoozedThreads.filter(listsOwnSidebarRow),
      settledThreads: partition.settledThreads.filter(listsOwnSidebarRow),
    },
    {
      lens,
      isBot: input.isBot,
      isScratch: input.isScratch,
      liftOf: (thread) => liftOf(thread)?.lift ?? null,
      isOpen: (thread) => threadShellKey(thread) === routeRowThreadKey,
      now: partition.snoozeNow,
    },
  );
  const listsHistory = lens === "projects" || lens === "flat";
  const { snoozedThreads, settledThreads, botThreads } = view;
  const listedWorking = view.workingThreads;
  const [pinnedOpen, setPinnedExpanded] = useLocalStorage(
    "classic:sidebar:pinned-expanded",
    true,
    Schema.Boolean,
  );
  const [needsOpen, setNeedsExpanded] = useLocalStorage(
    "classic:sidebar:needs-expanded",
    true,
    Schema.Boolean,
  );
  const [idleOpen, setIdleExpanded] = useLocalStorage(
    "classic:sidebar:idle-expanded",
    true,
    Schema.Boolean,
  );
  const {
    pinnedThreads,
    pinnedGroups,
    pinnedGroupThreads,
    pinnedGroupIds,
    setPinnedGroupIds,
    needsThreads,
    groups,
    groupThreads,
    activeThreads,
  } = useSidebarInbox({
    threads,
    pinnedThreads: view.pinnedThreads,
    activeThreads: view.activeThreads,
    listsGroups: folderGroups === null,
    now: partition.snoozeNow,
    liftOf,
  });
  // A closed section keeps the open thread's row. With no other row to hide it reads as open, and
  // its heading does nothing.
  const pinnedFixed =
    pinnedGroups.length === 0 && holdsOnlyRouteThread(pinnedThreads, routeRowThreadKey);
  const needsFixed = holdsOnlyRouteThread(needsThreads, routeRowThreadKey);
  const idleFixed = holdsOnlyRouteThread(activeThreads, routeRowThreadKey);
  const workingFixed = holdsOnlyRouteThread(listedWorking, routeRowThreadKey);
  const snoozedFixed = holdsOnlyRouteThread(snoozedThreads, shelfRouteThreadKey);
  const pinnedExpanded = pinnedOpen || pinnedFixed;
  const needsExpanded = needsOpen || needsFixed;
  const idleExpanded = idleOpen || idleFixed;
  const workingShelfExpanded = workingShelfOpen || workingFixed;
  const snoozedShelfExpanded = snoozedShelfOpen || snoozedFixed;
  const visiblePinned = pinnedExpanded
    ? pinnedThreads
    : routeThreadOnly([...pinnedGroupThreads, ...pinnedThreads], routeRowThreadKey);
  const workingThreads = listedWorking;
  const visibleNeeds = needsExpanded
    ? needsThreads
    : routeThreadOnly(needsThreads, routeRowThreadKey);
  // The rest list under Idle. Project folders draw them instead, with no Idle heading.
  const visibleActiveThreads =
    idleExpanded || folderGroups !== null
      ? activeThreads
      : routeThreadOnly(activeThreads, routeRowThreadKey);
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...serverConfigs.keys()],
      scopedProjectKeys,
    }),
    expanded: settledShelfOpen,
    visibleCount: settledVisibleCount,
  });
  const shelves = deriveThreadListShelves({
    workingThreads,
    snoozedThreads,
    settledThreads,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded: settledShelfOpen,
    workingRouteThreadKey: routeRowThreadKey,
    parkedRouteThreadKey: shelfRouteThreadKey,
    settledLimit: settledVisibleCount,
    isListedSettled: olderSettledShelf.isListed,
    unloadedSettledCount: listsHistory
      ? olderSettledShelf.unloadedCount(partition.visibleThreads)
      : 0,
  });
  const olderSettledFailed = useOlderSettledShelfGrowth(
    olderSettledShelf,
    shelves.listedSettledThreads,
  );
  const {
    settledCount,
    hiddenSettledCount,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
  } = shelves;
  const settledFixed =
    settledCount === 1 && holdsOnlyRouteThread(settledThreads, shelfRouteThreadKey);
  const settledShelfExpanded = settledShelfOpen || settledFixed;
  const isRouteThread = (thread: EnvironmentThreadShell) =>
    threadShellKey(thread) === routeRowThreadKey;
  const threadsByKey = new Map(threads.map((thread) => [threadShellKey(thread) as string, thread]));
  // Agents' own chats (subagents/forks) stay in the tree even after completion so they never
  // vanish; parents collapse them by default until expanded.
  const innerThreads =
    folderGroups === null
      ? EMPTY_THREADS
      : threads.filter((thread) => isInnerThread(thread) && thread.archivedAt === null);
  // Precompute each inner thread's nearest listed ancestor once in O(S * depth) via Map lookup
  // instead of scanning all threads per folder on every route switch.
  const innerByAncestorKey = new Map<string, EnvironmentThreadShell[]>();
  if (innerThreads.length > 0) {
    const listedKeySet = new Set<string>();
    for (const thread of activeThreads) listedKeySet.add(threadShellKey(thread));
    for (const thread of botThreads) listedKeySet.add(threadShellKey(thread));
    for (const inner of innerThreads) {
      const visited = new Set<string>([threadShellKey(inner)]);
      let cur: EnvironmentThreadShell | undefined = inner;
      let ancestorKey: string | null = null;
      while (cur) {
        const parentId =
          cur.forkedFrom?.type === "run" ? cur.forkedFrom.threadId : cur.lineage.parentThreadId;
        if (!parentId) break;
        const parentKey = scopedThreadKey(scopeThreadRef(cur.environmentId, parentId));
        if (visited.has(parentKey)) break;
        visited.add(parentKey);
        if (listedKeySet.has(parentKey)) {
          ancestorKey = parentKey;
          break;
        }
        cur = threadsByKey.get(parentKey);
      }
      if (ancestorKey) {
        const ancestor = threadsByKey.get(ancestorKey);
        const parentHasSubagentRoom =
          ancestor !== undefined &&
          (input.subagentRoomsByParent.get(`thread_${ancestor.id}`)?.length ?? 0) > 0;
        const innerKey = threadShellKey(inner);
        const keepLooseSubagent =
          !parentHasSubagentRoom ||
          inner.lineage.relationshipToParent !== "subagent" ||
          innerKey === input.routeThreadKey ||
          innerKey === routeRowThreadKey ||
          liftOf(inner)?.lift === "needs";
        if (keepLooseSubagent) {
          const bucket = innerByAncestorKey.get(ancestorKey);
          if (bucket) bucket.push(inner);
          else innerByAncestorKey.set(ancestorKey, [inner]);
        }
      }
    }
  }
  /** Rows of a list, each inner chat under the listed thread it belongs to. */
  const treeOf = (listed: readonly EnvironmentThreadShell[]) => {
    const attached: EnvironmentThreadShell[] = [];
    for (const thread of listed) {
      const bucket = innerByAncestorKey.get(threadShellKey(thread));
      if (bucket) attached.push(...bucket);
    }
    return arrangeSidebarTree(listed, attached, threadsByKey, {
      expandedKeys: expandedSubagentParents,
      routeThreadKey: input.routeThreadKey,
    });
  };
  const projectThreadOrder = useJ3ProjectThreadOrder();
  const [olderProjectsOpen, setOlderProjectsOpen] = useState(false);
  const folders =
    folderGroups === null
      ? null
      : groupSidebarThreadsByProject(
          folderGroups,
          activeThreads,
          (group) => keepEmpty(group) || input.roomsActiveAt(group) !== null,
        ).map((folder) => {
          const collapsed = !resolveProjectExpanded(
            projectExpandedById,
            sidebarFolderExpansionKeys(folder.group),
          );
          // Projects untouched for a week wait together at the end, unless one is pinned or open.
          const older =
            !keepEmpty(folder.group) &&
            Date.parse(partition.snoozeNow) - (input.roomsActiveAt(folder.group) ?? 0) >
              OLD_AFTER_MS &&
            folder.threads.every((thread) => view.isOld(thread) && !isRouteThread(thread));
          const orderedFolderThreads = applyProjectThreadOrder(
            folder.group.projectKey,
            folder.threads,
            threadShellKey,
            projectThreadOrder,
          );
          const family = arrangeSidebarTree(orderedFolderThreads, EMPTY_THREADS, threadsByKey).map(
            (row) => row.thread,
          );
          const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
          // A closed folder previews nothing; either way the open thread stays listed.
          const recentCount = older
            ? folder.threads.length
            : family.findLastIndex((thread) => !view.isOld(thread)) + 1;
          const previewCount = collapsed ? 0 : Math.min(PROJECT_FOLDER_PREVIEW_COUNT, recentCount);
          const tail = family.slice(previewCount);
          const hidden = tail.filter((thread) => !isRouteThread(thread));
          const listsAll = showAll || hidden.length === 0;
          const shown = listsAll
            ? family
            : [...family.slice(0, previewCount), ...tail.filter(isRouteThread)];
          const rows = collapsed
            ? shown.map((thread) => ({ thread, depth: 0, childCount: 0, expanded: false }))
            : treeOf(shown);
          return {
            group: folder.group,
            collapsed,
            older,
            rows,
            threads: rows.map((row) => row.thread),
            hiddenThreads: listsAll ? EMPTY_THREADS : hidden,
            hidesOnlyOld: hidden.length > 0 && hidden.every(view.isOld),
            canShowLess: showAll && hidden.length > 0,
          };
        });
  const olderProjects = folders?.filter((folder) => folder.older) ?? [];
  const projectFolders =
    folders === null
      ? null
      : [...folders.filter((folder) => !folder.older), ...(olderProjectsOpen ? olderProjects : [])];
  const botRows = treeOf(botThreads);
  const orderedThreads = [
    ...botRows.map((row) => row.thread),
    ...(pinnedExpanded ? pinnedGroupThreads : EMPTY_THREADS),
    ...visiblePinned,
    ...groupThreads,
    ...visibleNeeds,
    ...(projectFolders === null
      ? visibleActiveThreads
      : projectFolders.flatMap((folder) => folder.threads)),
    ...visibleWorkingThreads,
    ...visibleSnoozedThreads,
    ...renderedSettledThreads,
  ];
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [botRows.map((row) => row.thread), "active"],
    [pinnedGroupThreads, "pinned"],
    [pinnedThreads, "pinned"],
    [groupThreads, "active"],
    [activeThreads, "active"],
    [needsThreads, "active"],
    [workingThreads, "working"],
    [snoozedThreads, "snoozed"],
    [settledThreads, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  return {
    ...partition,
    pinnedThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    pinnedGroups,
    pinnedGroupIds,
    setPinnedGroupIds,
    groups,
    visiblePinned,
    pinnedExpanded,
    togglePinned: () => {
      if (!pinnedFixed) setPinnedExpanded((value) => !value);
    },
    activeThreads,
    needsThreads,
    visibleNeeds,
    needsExpanded,
    toggleNeeds: () => {
      if (!needsFixed) setNeedsExpanded((value) => !value);
    },
    visibleActiveThreads,
    idleExpanded,
    toggleIdle: () => {
      if (!idleFixed) setIdleExpanded((value) => !value);
    },
    threads,
    botRows,
    scratchThreads: view.scratchThreads,
    liftOf: (thread: EnvironmentThreadShell) => liftOf(thread)?.lift ?? null,
    lensCounts: view.counts,
    olderProjectCount: olderProjects.length,
    olderProjectsOpen,
    toggleOlderProjects: () => setOlderProjectsOpen((value) => !value),
    searchableThreads: [
      ...partition.pinnedThreads,
      ...partition.activeThreads,
      ...partition.workingThreads,
      ...partition.snoozedThreads,
      ...partition.settledThreads,
    ],
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count: current.count + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => {
      if (!settledFixed) setSettledShelfExpanded((value) => !value);
    },
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => {
      if (!snoozedFixed) setSnoozedShelfExpanded((value) => !value);
    },
    workingShelfExpanded,
    toggleWorkingShelf: () => {
      if (!workingFixed) setWorkingShelfExpanded((value) => !value);
    },
    projectFolders,
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    toggleProjectFolderShowAll: (projectKey: string) =>
      setShowAllFolderKeys((current) => {
        const next = new Set(current);
        if (!next.delete(projectKey)) next.add(projectKey);
        return next;
      }),
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys: orderedThreads.map(threadShellKey),
    threadByKey: new Map(orderedThreads.map((thread) => [threadShellKey(thread), thread] as const)),
    settledThreadKeys: new Set(settledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    // Needs you rows leave Active, so drop no-op and release checks must not count them.
    activeKeys: activeThreads.map(threadShellKey),
    pinnedKeysById: new Map(
      threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
    ),
    activeKeysById: new Map([
      ...threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
      ...[
        ...activeSortKeys(
          partition.activeThreads,
          workingShelfEnabled ? inboxActiveOrder(partition.inboxReturnAt) : undefined,
          partition.visibleThreads,
        ),
      ].map(([thread, key]) => [threadShellKey(thread), key] as const),
    ]),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
  } = input;
  const preciseNow = new Date().toISOString();
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  // Availability gates dragging only; sorting stays consistent across clients.
  const partition = partitionThreadList({
    threads,
    now: preciseNow,
    scopedProjectKeys,
    delegatedUnderParent,
    snoozeEnvironmentIds: serverConfigs,
    settlementEnvironmentIds: serverConfigs,
    workingShelfEnabled,
    sortActiveBySend,
    isWorking: inboxObservation.isWorking,
    inboxReturnAt: inboxObservation.returnedAt,
    overrideThread:
      optimisticDrop === null
        ? undefined
        : (thread, threadKey) => {
            if (optimisticDrop.key !== threadKey) return null;
            const projected = applySidebarThreadDrop(
              thread,
              optimisticDrop.section,
              optimisticDrop.occurredAt,
              optimisticDrop.assignedKeys.get(threadKey),
            );
            const grouped = optimisticDrop.group
              ? { ...projected, group: optimisticDrop.group.to }
              : projected;
            const section: SidebarSection =
              optimisticDrop.section === "pinned"
                ? "pinned"
                : optimisticDrop.section === "settled"
                  ? "settled"
                  : workingShelfEnabled && !grouped.group && isThreadWorking(projected)
                    ? "working"
                    : "active";
            return {
              section,
              thread: optimisticDrop.clearsSnooze
                ? grouped
                : { ...grouped, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
            };
          },
  });
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: partition.visibleThreads,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? partition.pinnedThreads
        : orderItemsByPreferredIds({
            items: partition.pinnedThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? partition.activeThreads
        : orderItemsByPreferredIds({
            items: partition.activeThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    visibleThreads: partition.visibleThreads,
    snoozeNow: preciseNow,
    inboxReturnAt: inboxObservation.returnedAt,
  };
}

function isOptimisticDropReleased(input: {
  readonly optimisticDrop: SidebarOptimisticDrop;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pinnedKeys: readonly string[];
  readonly activeKeys: readonly string[];
  readonly now: string;
}): boolean {
  const { optimisticDrop, threads, pinnedKeys, activeKeys, now } = input;
  const canonicalByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) {
    return true;
  }
  const canonicalSection = effectiveSnoozed(thread, { now })
    ? "snoozed"
    : thread.settledOverride === "settled"
      ? "settled"
      : thread.pinnedAt != null
        ? "pinned"
        : "active";
  if (
    canonicalSection !== optimisticDrop.sourceSection &&
    canonicalSection !== optimisticDrop.section
  ) {
    return true;
  }
  // The group write goes last, so the drop holds its place until that write lands.
  // With thread groups off the shells list no group, so the write could never show here.
  if (
    optimisticDrop.group &&
    (thread.group?.id ?? null) === optimisticDrop.group.from &&
    readEnvironmentThreadGroupsEnabled(thread.environmentId)
  )
    return false;
  if (optimisticDrop.order === null) {
    // Settle emits unpin/unsnooze too; hold projected fields and sort times until the whole move completes.
    if (
      canonicalSection === optimisticDrop.section &&
      thread.pinnedAt == null &&
      (!optimisticDrop.clearsSnooze || thread.snoozedUntil == null)
    ) {
      return true;
    }
    return false;
  }
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const canonicalDestination = destinationKeys.flatMap((key) => {
    const canonical = canonicalByKey.get(key);
    return canonical === undefined ? [] : [canonical];
  });
  const keyByThread = new Map(
    canonicalDestination.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      (optimisticDrop.section === "pinned" ? thread.pinOrderKey : thread.activeOrderKey) ?? null,
    ]),
  );
  const heldOrder = optimisticDrop.order;
  const heldKeys = new Set(heldOrder);
  const membershipChanged =
    destinationKeys.length !== heldOrder.length ||
    destinationKeys.some((key) => !heldKeys.has(key));
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = keyByThread.get(threadKey) ?? null;
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(
    ([threadKey, orderKey]) => keyByThread.get(threadKey) === orderKey,
  );
  return membershipChanged || foreignKeyLanded || allAssignmentsLanded;
}

// Build maps in a hook so the compiler can prove they are frozen and cache them.
function useSidebarLookups() {
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectGroups = useSidebarProjectGroups();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => {
        const key = `${ref.environmentId}:${ref.projectId}` as const;
        const project = projectByKey.get(key);
        return [
          key,
          project && isSubfolderOfRepositoryGroup(group.projectKey, project)
            ? project.title
            : group.displayName,
        ] as const;
      }),
    ),
  );
  // Built from projects alone, not the sidebar's groups, which are rebuilt on every thread update
  // and would hand every row new arrays.
  const projectIconFallbacksByKey = new Map(
    buildProjectGroups({
      projects,
      settings: groupingSettings,
      preferredEnvironmentId: primaryEnvironmentId,
      groupScratchProjects: true,
    }).flatMap((group) => {
      const members = group.members.map((member) => member.project);
      return members.flatMap((member) => {
        const fallbacks = memberIconFallbacks(members, group.representative, member);
        return fallbacks.length > 0
          ? [[`${member.environmentId}:${member.id}`, fallbacks] as const]
          : [];
      });
    }),
  );
  return {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectIconFallbacksByKey,
  };
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
  m: M,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const threadSearchResultId = (index: number) => `sidebar-thread-search-result-${index}`;

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const messages = useMessages();
  const {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectIconFallbacksByKey,
  } = useSidebarLookups();
  const delegatedUnderParent = useDelegatedUnderParent();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for use of the app so unread results stop lifting after a six hour gap
  useEffect(() => trackUnreadExpiryActivity(window), []);
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const startChat = useStartChat();
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const composerRef = useComposerHandleContext();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    requestThreadGroupUnpinConfirmation,
    turnThreadIntoProject,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const setThreadGroup = useOrchestrationCommand(threadEnvironment.setGroup, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const foldersSetting = useClientSettings((settings) => settings.boringSidebarEnabled);
  const lensFilter = useJ3Ui((state) => state.lensFilter);
  const homeLens: J3Lens = foldersSetting ? "projects" : "flat";
  const lens: J3Lens = lensFilter ?? homeLens;
  const boringSidebarEnabled = lens === "projects";
  const setLens = (next: J3Lens) => {
    const isFilter = next === "needs" || next === "working" || next === "bots";
    useJ3Ui.getState().setLensFilter(isFilter ? next : null);
    if (!isFilter && foldersSetting !== (next === "projects"))
      void updateClientSettings({ boringSidebarEnabled: next === "projects" });
  };
  const draftBotId = useJ3Ui((state) => state.draftBotId);
  const rawBots = useJ3Workspace((state) => state.workspace.bots);
  const rawPolicies = useJ3Workspace((state) => state.workspace.policies);
  const rawRooms = useJ3Workspace((state) => state.workspace.rooms);
  const rawActivity = useJ3Workspace((state) => state.workspace.activity);
  const silentUpdateAtByThreadId = new Map<string, string>();
  for (const event of rawActivity) {
    if (event.eventType !== "silent_update") continue;
    const prev = silentUpdateAtByThreadId.get(event.actor);
    if (!prev || event.createdAt > prev) {
      silentUpdateAtByThreadId.set(event.actor, event.createdAt);
    }
  }
  // The snapshot trails a bot's first message, so the chat just opened as one counts already.
  const botIdSet = new Set<string>([
    ...rawBots.map((bot) => bot.id),
    ...(draftBotId ? [draftBotId] : []),
  ]);
  const mutedThreadIds = getMutedThreadIds(rawPolicies);
  const subagentRooms = useJ3Workspace(
    (state) => state.workspace.subagentRooms ?? EMPTY_SUBAGENT_ROOMS,
  );
  const subagentRoomsByParent = new Map<string, Array<(typeof subagentRooms)[number]>>();
  for (const room of subagentRooms) {
    const parentId = room.channel.parentChannelId;
    if (!parentId) continue;
    const list = subagentRoomsByParent.get(parentId);
    if (list) list.push(room);
    else subagentRoomsByParent.set(parentId, [room]);
  }
  const expandedSubagentParents = useJ3Ui((state) => state.expandedSubagentParents);
  const [expandedArchivedSubagentParents, setExpandedArchivedSubagentParents] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const toggleArchivedSubagentParent = (parentKey: string) => {
    setExpandedArchivedSubagentParents((prev) => {
      const next = new Set(prev);
      if (next.has(parentKey)) next.delete(parentKey);
      else next.add(parentKey);
      return next;
    });
  };
  const openChannelId = useParams({ strict: false, select: (params) => params.channelId ?? null });
  const roomsSectionClosed = useJ3Ui((state) => state.closed.rooms === true);
  const archivedShelfOpen = useJ3Ui((state) => state.archivedOpen);
  const botHandles = useBotHandles();
  const rooms = rawRooms.toSorted((left, right) =>
    right.channel.updatedAt.localeCompare(left.channel.updatedAt),
  );
  const activeGlobalAgentDmRooms = rooms.filter(
    ({ channel }) => channel.kind === "agent_dm" && !channel.archivedAt,
  );
  const archivedGlobalAgentDmRooms = rooms.filter(
    ({ channel }) => channel.kind === "agent_dm" && Boolean(channel.archivedAt),
  );
  const roomsIn = (group: SidebarProjectSnapshot) =>
    rooms.filter(
      ({ channel }) =>
        channel.kind !== "agent_dm" &&
        group.memberProjectRefs.some(
          (ref) =>
            ref.environmentId === primaryEnvironmentId && ref.projectId === channel.projectId,
        ),
    );
  useJ3WorkspaceSync();
  const manualProjectOrder = useClientSettings(
    (settings) => settings.sidebarProjectSortOrder === "manual",
  );
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const groupTintEnabled = useClientSettings((settings) => settings.sidebarThreadGroupTint);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useHandleNewThread();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useMarkThreadVisited();
  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const projectGroupsRef = useRef(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [searchHighlightKey, setSearchHighlightKey] = useState<string | null>(null);
  const [scrollActiveSearchResult, setScrollActiveSearchResult] = useState(true);
  const [isKeyboardSearchHighlight, setIsKeyboardSearchHighlight] = useState(false);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const dragCarriedRef = useRef<{ height: number; contentHeight: number } | null>(null);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    /** The group the dragged thread would join or stay in. */
    readonly targetGroup: string | null;
    readonly contextDrag: boolean;
    /** How far drop hints and a row turning into a card can reach past the list end. */
    readonly reach: number;
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const folderMoveRowRef = useRef<HTMLElement | null>(null);
  const archiveDropZoneRef = useRef<HTMLElement | null>(null);
  const siblingReorderRowRef = useRef<HTMLElement | null>(null);
  const projectFoldersRef = useRef<ReadonlyArray<{
    readonly group: SidebarProjectSnapshot;
    readonly rows: ReadonlyArray<SidebarTreeRow>;
  }> | null>(null);
  const dragScrollRef = useRef<{
    readonly viewport: Element;
    readonly top: number;
    outside: boolean;
  } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const openAddProjectCommandPalette = useStableCallback(() => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "add-project" });
  });
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;

  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = useStableCallback((keys: readonly string[]) => {
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  });
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const {
    projectScopeKeys: chosenProjectScopeKeys,
    projectGroups: chosenProjectGroups,
    scopedProjectKeys: chosenScopeProjectKeys,
  } = resolveSidebarProjectScope({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  });
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const threads = useQuietThreadShells(isSearchingThreads);
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const listedThreads =
    promotingDraftThreadKeys.length === 0
      ? threads
      : threads.map((thread) =>
          promotingDraftThreadKeys.includes(threadShellKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const routeRowThreadKey =
    routeThreadRef === null
      ? null
      : scopedThreadKey(resolveListedAncestorThreadRef(routeThreadRef, threads));
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;
  // An unsent draft or a utility page such as Pull Requests lists no row but is
  // still a route, so returning to the previous thread counts as a new route;
  // null is left for Settings' gap.
  const routeRevealKey =
    routeRowThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: isSearchingThreads,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? threads.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  const projectScopeKey = projectScopeKeys.length === 0 ? null : projectScopeKeys.join("\n");
  const toggleProjectScopeKey = useStableCallback((key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? projectScopeKeys.filter((candidate) => candidate !== key)
        : [...projectScopeKeys, key],
    ),
  );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRevealKey, routeKeyInPlace);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  // The default layout names only remote machines.
  const rowsHidePrimaryEnvironment = isDefaultSidebarRowLayout(rowLayout);
  const groupLinesBranch = !sidebarRowUsesInboxStyle(rowLayout);
  const remoteMachineLabelById = new Map(
    [...environmentLabelById].filter(([environmentId]) => environmentId !== primaryEnvironmentId),
  );
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const searchEnvironmentLabels =
    environmentLabelById.size > 1
      ? Object.fromEntries(
          connectedEnvironmentIds.flatMap((environmentId) => {
            const label = environmentLabelById.get(environmentId);
            return label === undefined ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  const threadSearch = useThreadSearch(connectedEnvironmentIds, threadSearchQuery, {
    ...(scopedProjectGroups.length === 0
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(scopedProjectRefs) }),
    ...(searchEnvironmentLabels === undefined
      ? {}
      : { environmentLabels: searchEnvironmentLabels }),
  });
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
        },
      });
    },
  );
  const { canPinProjectGroup: canPinProject, setProjectGroupPinned } = useProjectPin();
  const { updateProjectGroup } = useProjectGroupUpdate();
  const [draggedProjectKey, setDraggedProjectKey] = useState<string | null>(null);
  const archiveProjectByKey = useStableCallback((projectKey: string) => {
    const group = projectGroups.find((candidate) => candidate.projectKey === projectKey);
    if (!group || group.archived) return;
    setDraggedProjectKey(null);
    void updateProjectGroup(
      group.memberProjects,
      { archived: true },
      gt`Failed to archive project`,
    );
  });
  const draggedProject =
    draggedProjectKey === null
      ? undefined
      : projectGroups.find((group) => group.projectKey === draggedProjectKey);
  const dropProject = useStableCallback((target: SidebarProjectSnapshot) => {
    if (!draggedProject) return;
    if (!manualProjectOrder) {
      void updateClientSettings({ sidebarProjectSortOrder: "manual" });
    }
    useUiStateStore
      .getState()
      .reorderProjects(
        projectGroups,
        projectGroups.indexOf(draggedProject),
        projectGroups.indexOf(target),
      );
    setDraggedProjectKey(null);
  });
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(scopeProjectRef(target.environmentId, target.id)).then((draft) => {
      if (draft && !target.isScratch) {
        void j3Api.makeBot(draft.threadId).catch(() => undefined);
      }
    });
  });
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      const roomProject = group.memberProjectRefs.find(
        (ref) => ref.environmentId === primaryEnvironmentId,
      );
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt`New thread` },
              // Rooms live on the primary server, so only its projects can hold one.
              ...(roomProject ? [{ id: "new-room", label: gt`New room` }] : []),
              { id: "copy-path", label: gt`Copy path` },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                      : { id: "pin", label: gt`Pin project`, icon: "pin" },
                  ]
                : []),
              { id: "project-settings", label: gt`Project settings`, icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "new-room":
            openNewRoom(roomProject?.projectId ?? null);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
        }
      })();
    },
  );

  const {
    pinnedThreads,
    visiblePinned,
    pinnedExpanded,
    togglePinned,
    draggableThreadKeys,
    activeThreads,
    needsThreads,
    visibleNeeds,
    needsExpanded,
    toggleNeeds,
    visibleActiveThreads,
    idleExpanded,
    toggleIdle,
    workingThreads,
    pinnedGroups,
    pinnedGroupIds,
    setPinnedGroupIds,
    groups,
    snoozedThreads,
    settledThreads,
    snoozeNow,
    searchableThreads,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    workingShelfExpanded,
    toggleWorkingShelf,
    projectFolders,
    botRows,
    scratchThreads,
    liftOf,
    lensCounts,
    olderProjectCount,
    olderProjectsOpen,
    toggleOlderProjects,
    toggleProjectFolder,
    toggleProjectFolderShowAll,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys: allOrderedThreadKeys,
    threadByKey,
    settledThreadKeys,
    snoozedThreadKeys,
    sectionByThreadKey,
    pinnedKeys,
    activeKeys,
    pinnedKeysById,
    activeKeysById,
  } = useSidebarThreads({
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads: listedThreads,
    delegatedUnderParent,
    routeRowThreadKey,
    routeThreadKey,
    departingThreadKey,
    folderGroups: boringSidebarEnabled
      ? scopedProjectGroups.length === 0
        ? // An archived project keeps a folder for its active threads, below the rest.
          [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
        : scopedProjectGroups
      : null,
    keepEmptyFolders: (group) =>
      scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
    lens,
    roomsActiveAt: (group) => {
      const latest = roomsIn(group)[0];
      return latest ? Date.parse(latest.channel.updatedAt) : null;
    },
    isBot: (thread) => botIdSet.has(thread.id),
    isScratch: (thread) =>
      projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.isScratch === true,
    subagentRoomsByParent,
  });

  // A closed Idle section lists only the open thread, so it takes no drops, as a closed Pinned.
  const idleCollapsed = projectFolders === null && !idleExpanded && activeThreads.length > 0;
  const setThreadGroups = useSetThreadGroups();
  const {
    outlines,
    pinnedOutlines,
    activeOutlines,
    groupOutlines,
    groupOutlinesByGroup,
    toggleGroup,
    orderedThreadKeys,
  } = useSidebarOutlines({
    pinnedGroups: pinnedExpanded ? pinnedGroups : [],
    groups,
    sections: [
      ["pinned", pinnedExpanded ? pinnedThreads : []],
      ["snoozed", snoozedShelfExpanded ? visibleSnoozedThreads : []],
      ["settled", settledShelfExpanded ? renderedSettledThreads : []],
    ],
    routeKey: routeRowThreadKey,
    threadKeys: allOrderedThreadKeys,
    settledThreads,
    loadedThreads: threads,
  });
  // With project folders a pinned member lists its group under Pinned. There, Unpin group also
  // covers pinned members the outline hides (other projects, snoozed, settled), since any of them
  // would bring the group back.
  const pinnedThreadsByGroup = threadGroups(
    threads.filter((thread) => thread.archivedAt === null && thread.pinnedAt != null),
  );
  const groupPinTargets = (outline: Parameters<typeof SidebarThreadGroup>[0]["outline"]) =>
    pinnedThreadsByGroup.get(outline.group.id) ?? EMPTY_THREADS;
  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // lock in place once multi-environment responses settle or the user navigates.
  const searchCandidates = isSearchingThreads
    ? filterSearchableThreads(searchableThreads)
    : searchableThreads;
  const searchProjectTitleOf = (thread: EnvironmentThreadShell) => {
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    return project && !project.isScratch ? project.title : null;
  };
  const searchEnvironmentLabelOf =
    environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) => environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchCandidates.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => {
            const thread = threadByMatchKey.get(threadSearchMatchKey(match));
            return thread
              ? threadSearchSubject(
                  thread,
                  searchProjectTitleOf(thread),
                  searchEnvironmentLabelOf?.(thread),
                )
              : undefined;
          },
          foldSearchQuery(threadSearchQuery),
          // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
          Date.now(),
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
    { locked: searchHighlightKey !== null || threadSearch.isSettled },
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const { titleMatches: threadTitleResults, contentMatches: threadContentResults } =
    searchThreadList(searchCandidates, threadSearchQuery, new Set(messageOrder.keys), undefined, {
      projectTitleOf: searchProjectTitleOf,
      ...(searchEnvironmentLabelOf === undefined
        ? {}
        : { environmentLabelOf: searchEnvironmentLabelOf }),
      // Keep the unvirtualized sidebar search list bounded when a query matches a large project name.
      titleLimit: 50,
    });
  const threadSearchResults = [...threadTitleResults, ...threadContentResults];
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const threadSearchResultKeys = threadSearchResults.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );

  // The highlight follows its thread, so rows that arrive late do not move
  // it under Enter; a new query starts at the top.
  const searchHighlightIndex =
    searchHighlightKey === null ? 0 : threadSearchResultKeys.indexOf(searchHighlightKey);
  const activeSearchResultIndex = Math.max(0, searchHighlightIndex);
  if (searchHighlightIndex < 0 && !scrollActiveSearchResult) {
    setScrollActiveSearchResult(true);
  }
  const setActiveSearchResultIndex = (index: number | ((index: number) => number)) =>
    setSearchHighlightKey(
      threadSearchResultKeys[
        typeof index === "function" ? index(activeSearchResultIndex) : index
      ] ?? null,
    );
  const moveSearchHighlight = (step: 1 | -1) => {
    const count = threadSearchResults.length;
    setScrollActiveSearchResult(true);
    setIsKeyboardSearchHighlight(true);
    setActiveSearchResultIndex((activeSearchResultIndex + step + count) % count);
  };

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
  );
  const [draftsExpanded, setDraftsExpanded] = useLocalStorage(
    DRAFTS_EXPANDED_KEY,
    true,
    Schema.Boolean,
  );
  // A closed Drafts section keeps the open draft's row, as the other sections do.
  const visibleDraftIds = draftsExpanded
    ? draftIds
    : draftIds.filter((id) => id === routeDraftIdForRows);
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = isSearchingThreads ? EMPTY_DRAFT_IDS : visibleDraftIds;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  // Drafts list below Idle and above Working, so jumps and traversal reach them there.
  const belowDrafts = orderedThreadKeys.findIndex((key) => {
    const section = sectionByThreadKey.get(key);
    return section === "working" || section === "snoozed" || section === "settled";
  });
  const draftsAt = belowDrafts < 0 ? orderedThreadKeys.length : belowDrafts;
  const orderedRowKeys = [
    ...orderedThreadKeys.slice(0, draftsAt),
    ...draftIdByRowKey.keys(),
    ...orderedThreadKeys.slice(draftsAt),
  ];
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();

  const navigateToThread = (threadRef: ScopedThreadRef, state?: HistoryState) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  };

  const handleThreadFileDrop = async (threadRef: ScopedThreadRef, files: File[]) => {
    const landedBefore =
      router.buildLocation({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      }).pathname === router.state.location.pathname;
    if (landedBefore) {
      queuePendingFileDrop({ threadRef, files });
      return;
    }

    // Hand files to the composer only once this drop's own history entry commits. Wait on that
    // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
    // and settles it early when a later navigation starts.
    const navigationId = `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;
    const settled = Promise.withResolvers<void>();
    let queuedId: string | null = null;
    const unsubscribeCommit = router.history.subscribe(({ location }) => {
      if (location.state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ threadRef, files });
      settled.resolve();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settled.resolve();
    });
    navigateToThread(threadRef, { sidebarFileDropId: navigationId }).catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settled.resolve();
    });
    await settled.promise;
    unsubscribeCommit();
    unsubscribeBlocked();
  };

  const navigateToDraft = (draftId: DraftId) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    void router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  const clearThreadSearch = () => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    setThreadSearchQuery("");
    setScrollActiveSearchResult(true);
    setIsKeyboardSearchHighlight(false);
    setSearchHighlightKey(null);
  };
  const selectThreadSearchResult = (thread: EnvironmentThreadShell) => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && threadSearchResults.length === 0)
      useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    if (event.key === "Escape" && isSearchingThreads) {
      event.preventDefault();
      event.stopPropagation();
      clearThreadSearch();
      return;
    }
    if (threadSearchResults.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveSearchHighlight(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveSearchHighlight(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = threadSearchResults[activeSearchResultIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) return;
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (routeThreadKey === threadKey) {
      if (isTrailingDoubleClick(event.detail)) return;
      // Staying on the same route skips the usual thread-entry focus effect.
      if (event.detail === 1 && !isMobile && !window.matchMedia("(pointer: coarse)").matches) {
        const { terminalOpen } = selectThreadTerminalUiState(
          useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
          threadRef,
        );
        if (!terminalOpen) composerRef?.current?.focusAtEnd();
      }
    }
    navigateToThread(threadRef);
    if (routeThreadKey !== threadKey) return;
    const doc = event.currentTarget.ownerDocument;
    restoreFocusOnThreadReenter(threadRef, doc);
    if (renamingThreadKey === threadKey) return;
    // Focus left the row, so its own F2 rename cannot see the key; honour F2 as the next key.
    const disarm = () => {
      doc.removeEventListener("keydown", onNextKey, true);
      doc.removeEventListener("pointerdown", disarm, true);
    };
    const onNextKey = (keyEvent: KeyboardEvent) => {
      disarm();
      const thread = threadByKeyRef.current.get(threadKey);
      if (keyEvent.key !== "F2" || keyEvent.defaultPrevented || !thread) return;
      // Focus may be back in a terminal, which must not also send F2 to its program.
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      startThreadRename(threadRef, thread.title);
    };
    doc.addEventListener("keydown", onNextKey, true);
    doc.addEventListener("pointerdown", disarm, true);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
    wrap = true,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [
            ...orderedKeys.slice(currentIndex + 1),
            ...(wrap ? orderedKeys.slice(0, currentIndex) : []),
          ].flatMap((key) => {
            const thread = threadByKeyRef.current.get(key);
            return thread &&
              !settledKeys.has(key) &&
              !snoozedKeys.has(key) &&
              !coParkingKeys?.has(key)
              ? [scopeThreadRef(thread.environmentId, thread.id)]
              : [];
          });
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigateToThread(nextRef);
      else if (shell) void handleNewThread(scopeProjectRef(shell.environmentId, shell.projectId));
      else void router.navigate({ to: "/" });
    };
  };

  const attemptSettle = (
    threadRef: ScopedThreadRef,
    opts: { coSettlingKeys?: ReadonlySet<string> } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (settlingThreadKeysRef.current.has(threadKey)) return;
      settlingThreadKeysRef.current.add(threadKey);
      const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
      if (navigateAfterSettle) departRouteThread(threadKey);
      const result = await settleThread(threadRef);
      settlingThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSettle?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
  // Send-and-next stops at the end of the list (new thread) instead of wrapping to the top.
  const planNextThreadStable = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planForwardNavigation(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's list order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextThreadStable), [planNextThreadStable]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      // A group settles whole, with the threads that a closed Needs you section does not list.
      const ref = parseScopedThreadKey(threadKey);
      const thread = threadByKeyRef.current.get(threadKey) ?? (ref && readThreadShell(ref));
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const restrictCarriedRows: Modifier = (args) =>
    restrictCarriedRowsToScrollContent(args, dragCarriedRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
    // Last: keeping the heading on screen must not push its members past the content end.
    restrictCarriedRows,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. The compiler memoizes this callback
      // with no deps (it reads only refs), so the cleanup runs only on unmount.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = (node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  };

  // Folder rows drag out to the composer or onto another project's folder. Folders own their
  // order, so nothing sorts in the list.
  const isContextDrag =
    projectFolders !== null ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  const dragTargetSection = isContextDrag ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    dragScrollRef.current = null;
    endThreadContextDrag();
    showFolderMoveTarget(null);
    showArchiveDropTarget(null);
    showSiblingReorderTarget(null, null);
    if (started) {
      listMotionRef.current?.release(0);
      setDragState(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  // A dragged heading carries the listed threads of its group. The callbacks below read refs
  // only: a render value here would stop the compiler from caching them.
  const groupDragThreads = (key: string) => {
    const groupId = outlineGroupId(key);
    const section = outlineSection(key);
    // A group can list in Snoozed or Settled too. The heading carries the threads it stands for:
    // under Pinned and Groups, that includes those with a row in Needs you.
    const live = (name: string | undefined) => name === "pinned" || name === "active";
    return groupId === undefined
      ? []
      : [...threadByKeyRef.current.values()].filter((thread) => {
          const listed = sectionByThreadKeyRef.current.get(threadShellKey(thread));
          return (
            thread.group?.id === groupId && (live(section) ? live(listed) : listed === section)
          );
        });
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const members = groupDragThreads(key);
    if (members.length > 0)
      return members.map((member) => scopeThreadRef(member.environmentId, member.id));
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    const keys = selected.has(key) ? [...selected] : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  // The folder a lone thread would move to, opened in the menu's "Move to project" dialog.
  const resolveFolderMove = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    const thread = key === null ? undefined : threadByKeyRef.current.get(key);
    if (
      !thread ||
      contextDragThreads().length !== 1 ||
      !canMoveThreadWorkspace(thread) ||
      !threadRuntimeCanArchive(thread.runtime)
    ) {
      return null;
    }
    const row = document
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>("[data-project-folder]");
    const group = row
      ? projectGroupsRef.current.find((group) => group.projectKey === row.dataset.projectFolder)
      : undefined;
    const members = group?.memberProjects.filter(
      (member) => member.environmentId === thread.environmentId,
    );
    if (!row || !members || members.some((member) => member.id === thread.projectId)) return null;
    const project = members.find((member) => !member.archivedAt && !member.isScratch);
    return project ? { row, thread, projectId: project.id } : null;
  };
  const showFolderMoveTarget = (row: HTMLElement | null) => {
    if (folderMoveRowRef.current === row) return;
    folderMoveRowRef.current?.removeAttribute("data-thread-move-over");
    row?.setAttribute("data-thread-move-over", "");
    folderMoveRowRef.current = row;
  };
  const showArchiveDropTarget = (zone: HTMLElement | null) => {
    if (archiveDropZoneRef.current === zone) return;
    archiveDropZoneRef.current?.removeAttribute("data-j3-archive-drop-over");
    zone?.setAttribute("data-j3-archive-drop-over", "true");
    archiveDropZoneRef.current = zone;
  };
  const showSiblingReorderTarget = (row: HTMLElement | null, edge: "before" | "after" | null) => {
    if (siblingReorderRowRef.current && siblingReorderRowRef.current !== row) {
      siblingReorderRowRef.current.removeAttribute("data-j3-reorder-over");
    }
    if (row && edge) {
      row.setAttribute("data-j3-reorder-over", edge);
    } else {
      row?.removeAttribute("data-j3-reorder-over");
    }
    siblingReorderRowRef.current = row && edge ? row : null;
  };
  const resolveArchiveDrop = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    const thread = key === null ? undefined : threadByKeyRef.current.get(key);
    if (!thread || !threadRuntimeCanArchive(thread.runtime)) return null;
    // Use elementsFromPoint so the dragged z-20 row itself doesn't shadow the Archive drop zone underneath.
    const hits = document.elementsFromPoint(point.x, point.y);
    for (const hit of hits) {
      const zone = hit.closest<HTMLElement>("[data-j3-archive-drop]");
      if (zone) return { zone, thread };
    }
    return null;
  };
  const resolveSiblingReorder = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    const foldersList = projectFoldersRef.current;
    if (!key || !foldersList) return null;
    const sourceFolder = foldersList.find((folder) =>
      folder.rows.some((row) => row.depth === 0 && threadShellKey(row.thread) === key),
    );
    if (!sourceFolder) return null;
    // Skip the dragged row itself (z-20) by scanning elementsFromPoint top-down.
    const hits = document.elementsFromPoint(point.x, point.y);
    let targetLi: HTMLElement | null = null;
    let targetKey: string | undefined;
    for (const hit of hits) {
      const candidate = hit.closest<HTMLElement>("[data-thread-item]");
      const candidateKey = candidate?.dataset.threadItem;
      if (candidate && candidateKey && candidateKey !== key) {
        targetLi = candidate;
        targetKey = candidateKey;
        break;
      }
    }
    if (!targetLi || !targetKey) return null;
    if (
      !sourceFolder.rows.some((row) => row.depth === 0 && threadShellKey(row.thread) === targetKey)
    )
      return null;
    const rect = targetLi.getBoundingClientRect();
    const edge: "before" | "after" = point.y < rect.top + rect.height / 2 ? "before" : "after";
    const visibleKeys = sourceFolder.rows
      .filter((row) => row.depth === 0)
      .map((row) => threadShellKey(row.thread));
    const thread = threadByKeyRef.current.get(key);
    if (!thread) return null;
    return {
      row: targetLi,
      edge,
      projectKey: sourceFolder.group.projectKey,
      activeKey: key,
      targetKey,
      visibleKeys,
      thread,
    };
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (!scroll) return;
    scroll.outside = true;
    if (scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    const scroll = dragScrollRef.current;
    setDragState((current) =>
      current === null || current.contextDrag === contextDrag
        ? current
        : { ...current, contextDrag },
    );
    const archiveDrop = contextDrag ? null : resolveArchiveDrop(point);
    showArchiveDropTarget(archiveDrop?.zone ?? null);
    const folderMove = contextDrag || archiveDrop ? null : resolveFolderMove(point);
    showFolderMoveTarget(folderMove?.row ?? null);
    const siblingReorder =
      contextDrag || archiveDrop || folderMove ? null : resolveSiblingReorder(point);
    showSiblingReorderTarget(siblingReorder?.row ?? null, siblingReorder?.edge ?? null);
    if (!contextDrag) {
      if (scroll?.outside) {
        scroll.outside = false;
        scroll.viewport.scrollTop = scroll.top;
      }
      if (archiveDrop) {
        moveThreadContextDragGhost(point, {
          title: gt`Archive ${{ title: archiveDrop.thread.title.trim() || gt`Thread` }}`,
          count: 1,
        });
        return true;
      }
      if (siblingReorder) {
        moveThreadContextDragGhost(point, {
          title: siblingReorder.thread.title.trim() || gt`Thread`,
          count: 1,
        });
        return true;
      }
      if (folderMove === null) {
        endThreadContextDrag();
        return false;
      }
      moveThreadContextDragGhost(point, {
        title: folderMove.thread.title.trim() || gt`Thread`,
        count: 1,
      });
      return true;
    }
    restoreDragScroll();
    const threads = contextDragThreads();
    const dragKey = contextDragKeyRef.current ?? "";
    const threadRef = parseScopedThreadKey(dragKey);
    const title =
      groupDragThreads(dragKey)[0]?.group?.name ||
      (threadRef && readThreadShell(threadRef)?.title.trim()) ||
      gt`Thread`;
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    const archiveDrop = resolveArchiveDrop(point);
    if (archiveDrop) {
      const { thread } = archiveDrop;
      void archiveThread(scopeThreadRef(thread.environmentId, thread.id));
      return true;
    }
    const siblingReorder = resolveSiblingReorder(point);
    if (siblingReorder) {
      reorderProjectThread(
        siblingReorder.projectKey,
        siblingReorder.activeKey,
        siblingReorder.targetKey,
        siblingReorder.edge,
        siblingReorder.visibleKeys,
      );
      return true;
    }
    const folderMove = resolveFolderMove(point);
    if (folderMove) {
      const { thread, projectId } = folderMove;
      openThreadWorkspaceDialog(
        scopeThreadRef(thread.environmentId, thread.id),
        "project",
        projectId,
      );
      return true;
    }
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    return true;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: attachDragSensor,
    onFinish: finishThreadDrag,
    onMove: moveThreadContextDrag,
    onDrop: dropThreadContextDrag,
    commitReleasePosition: true,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    projectFoldersRef.current = projectFolders;
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
          // Leaving the list backs out of the press: show no sweep, and a release there applies nothing.
          onMove: (point) => {
            if (!pointerOutsideThreadList(point)) return false;
            targetKey = null;
            sweptKeys = [];
            setActionSweep(null);
            return true;
          },
          onDrop: pointerOutsideThreadList,
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  // Release during render when server state catches up so canonical order appears in the same frame.
  if (
    optimisticDrop !== null &&
    isOptimisticDropReleased({
      optimisticDrop,
      threads,
      pinnedKeys,
      activeKeys,
      now: snoozeNow,
    })
  ) {
    setOptimisticDrop(null);
  }
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = (
    threadRef: ScopedThreadRef,
    confirmation?: ReturnType<typeof requestThreadGroupUnpinConfirmation>,
  ) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef, confirmation);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unpin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const pinThreadGroup = useStableCallback((outlineId: string) => {
    const outline = groupOutlines.get(outlineId);
    if (!outline) return;
    const confirmation =
      outline.section === "pinned" ? requestThreadGroupUnpinConfirmation(outline.group.name) : null;
    if (projectFolders === null) {
      void (async () => {
        const confirmed = await confirmation;
        if (confirmed && (confirmed._tag === "Failure" || !confirmed.value)) return;
        setPinnedGroupIds(
          confirmed
            ? pinnedGroupIds.filter((id) => id !== outline.group.id)
            : [outline.group.id, ...pinnedGroupIds],
        );
      })();
      return;
    }
    const targets = groupPinTargets(outline);
    if (!confirmation || !checkThreadOperations(targets, undefined, messages)) return;
    for (const member of targets)
      attemptUnpin(scopeThreadRef(member.environmentId, member.id), confirmation);
  });

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    contextDragKeyRef.current = activeKey;
    const draggedGroup = groupOutlines.has(activeKey);
    const activeSection =
      sectionByThreadKey.get(activeKey) ?? groupOutlines.get(activeKey)?.section;
    if (activeSection === undefined) return;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    const scale = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    dragScrollRef.current =
      viewport && projectFolders === null && activeSection !== "working" && !draggedGroup
        ? {
            viewport,
            top: viewport.scrollTop,
            outside: false,
          }
        : null;
    const header = list?.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]');
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      // A lifted row stops under the Pinned heading. With nothing pinned, the boundary has no height.
      dragLabelOffsetRef.current = headerRect.bottom - listRect.top;
    } else {
      dragLabelOffsetRef.current = 0;
    }
    const heading = draggedGroup
      ? list?.querySelector(`[data-sidebar-row="${CSS.escape(activeKey)}"]`)?.closest("li")
      : null;
    let carried = null;
    if (heading && viewport) {
      const members = new Set(groupOutlines.get(activeKey)!.members.map(threadShellKey));
      let last: Element = heading;
      for (
        let row = heading.nextElementSibling;
        row instanceof HTMLElement && members.has(row.dataset.threadItem ?? "");
        row = row.nextElementSibling
      ) {
        last = row;
      }
      carried = {
        height: last.getBoundingClientRect().bottom - heading.getBoundingClientRect().bottom,
        contentHeight: viewport.scrollHeight,
      };
    }
    dragCarriedRef.current = carried;
    const firstShelf = list?.querySelector(
      '[data-testid="sidebar-snoozed-header"], [data-testid="sidebar-settled-header"]',
    );
    // Match the sorting strategy's measured card height and fallback when the list has only slim rows.
    const cardGrowth =
      activeSection === "settled" || activeSection === "snoozed"
        ? (list
            ?.querySelector('[data-testid="sidebar-row-card"]')
            ?.closest("li")
            ?.getBoundingClientRect().height ?? 82 * scale) -
          36 * scale
        : 0;
    const hints =
      Number(
        !idleCollapsed && activeThreads.every((thread) => threadShellKey(thread) === activeKey),
      ) +
      Number(
        settledShelfExpanded &&
          (renderedSettledThreads.length === 0 ||
            (activeSection === "settled" && renderedSettledThreads.length === 1)),
      );
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      targetGroup: outlines.get(activeKey)?.group.id ?? null,
      contextDrag: false,
      // Only the empty drop slots and a slim row growing into a card need extra room.
      reach: Math.max(
        0,
        hints * (36 * scale + 1) +
          cardGrowth -
          (firstShelf ? Number.parseFloat(getComputedStyle(firstShelf).marginTop) : 0),
      ),
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const hasProjectFolders =
    projectFolders !== null && projectFolders.length + olderProjectCount > 0;
  const listsDrafts = lens === "projects" || lens === "flat";
  // Subscribe to draft content only when an otherwise empty sidebar could toggle its empty state.
  const canShowEmptyState =
    !isSearchingThreads &&
    lens !== "bots" &&
    !hasProjectFolders &&
    pinnedGroups.length +
      pinnedThreads.length +
      needsThreads.length +
      groups.length +
      activeThreads.length +
      workingThreads.length +
      snoozedThreads.length ===
      0 &&
    (settledCount === 0 || scopedProjectGroups.length > 0);
  const showEmptyState = useComposerDraftStore(
    (store) =>
      canShowEmptyState &&
      !Object.entries(store.draftThreadsByThreadKey).some(
        ([draftKey, session]) =>
          session.promotedTo == null &&
          (scopedProjectKeys === null ||
            scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)) &&
          (draftTerminalLabel(session, draftTerminalLabels) !== null ||
            composerDraftHasUserContent(store.draftsByThreadKey[draftKey])),
      ),
  );
  const revealShelf = (shelf: "snoozed" | "settled") => {
    if (isSearchingThreads) clearThreadSearch();
    if (shelf === "snoozed" && !snoozedShelfExpanded) toggleSnoozedShelf();
    if (shelf === "settled" && !settledShelfExpanded) toggleSettledShelf();
    requestAnimationFrame(() => {
      const header = threadListRef.current?.querySelector<HTMLElement>(
        '[data-sidebar-row="shelf:' + shelf + '"]',
      );
      header?.scrollIntoView({ block: "start" });
      header?.focus({ preventScroll: true });
    });
  };
  // An open inner chat is marked on its own row where the tree shows one, else on its parent's.
  const activeRowThreadKey =
    routeThreadKey !== null && allOrderedThreadKeys.includes(routeThreadKey)
      ? routeThreadKey
      : routeRowThreadKey;
  const needsKeys = new Set(visibleNeeds.map(threadShellKey));
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    type GroupOutline = Parameters<typeof SidebarThreadGroup>[0]["outline"];
    const groupItems = (outline: GroupOutline, section: SidebarSection): SidebarListItem[] => {
      const group = outline.group.id;
      return [
        {
          kind: "group",
          key: outline.id,
          section,
          group,
          ...(outline.collapsed ? { collapsed: true } : {}),
        },
        ...outline.members.map((thread): SidebarListItem => {
          const key = threadShellKey(thread);
          return {
            kind: "thread",
            key,
            section,
            group,
            // A collapsed group keeps the open thread's row, so the user can see where they are.
            ...(outline.collapsed && key !== routeRowThreadKey ? { hidden: true } : {}),
          };
        }),
      ];
    };
    const rowsOf = (
      list: readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      list.flatMap((thread): SidebarListItem[] => {
        const key = threadShellKey(thread);
        const outline = outlines.get(key);
        if (!outline) return [{ kind: "thread", key, section }];
        return outline.members[0] === thread ? groupItems(outline, section) : [];
      });
    // Boring mode keeps a pinned open project or one the user filtered to, so it can start a thread.
    if (
      !hasProjectFolders &&
      pinnedGroups.length +
        pinnedThreads.length +
        needsThreads.length +
        groups.length +
        activeThreads.length +
        workingThreads.length +
        snoozedThreads.length +
        settledCount ===
        0
    ) {
      return draftIds.length > 0 && listsDrafts ? [{ kind: "marker", marker: "drafts" }] : [];
    }
    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    items.push(...pinnedOutlines.flatMap((outline) => groupItems(outline, "pinned")));
    items.push(...rowsOf(visiblePinned, "pinned"));
    items.push({ kind: "marker", marker: "pinned-divider" });
    if (workingThreads.length > 0) {
      items.push({ kind: "marker", marker: "working-header" });
      items.push(...rowsOf(visibleWorkingThreads, "working"));
    }
    // Each group is its own section, so nothing names them together. The marker draws nothing; a
    // drag uses it as the slot between Pinned and the first group.
    if (groups.length > 0) {
      items.push({ kind: "marker", marker: "groups-header" });
      items.push(...activeOutlines.flatMap((outline) => groupItems(outline, "active")));
    }
    if (needsThreads.length > 0) {
      items.push({ kind: "marker", marker: "needs-header" });
      items.push(...rowsOf(visibleNeeds, "active"));
    }
    // The rest list under Idle, the way the other sections do. Project folders are their own
    // headings, so they take no Idle heading.
    if (projectFolders === null && activeThreads.length > 0) {
      items.push({ kind: "marker", marker: "idle-header" });
    }
    items.push({ kind: "marker", marker: "active-placeholder" });
    items.push(...rowsOf(visibleActiveThreads, "active"));
    if (draftIds.length > 0 && listsDrafts) items.push({ kind: "marker", marker: "drafts" });
    if (snoozedThreads.length > 0) {
      items.push({ kind: "marker", marker: "snoozed-header" });
    }
    items.push(...rowsOf(visibleSnoozedThreads, "snoozed"));
    if (settledCount > 0 || dragState !== null) {
      items.push({ kind: "marker", marker: "settled-header" });
      items.push({ kind: "marker", marker: "settled-placeholder" });
    }
    items.push(...rowsOf(renderedSettledThreads, "settled"));
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) =>
      item.kind === "marker"
        ? item.marker
        : item.section +
          ":" +
          item.key +
          (item.kind === "thread" && item.group
            ? ":" + item.group + (item.hidden ? ":hidden" : "")
            : item.kind === "group"
              ? item.collapsed
                ? ":collapsed"
                : ""
              : ""),
    )
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      !sidebarListItems.some((item) => item.kind !== "marker" && item.key === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    projectFolders
      ?.map(
        (folder) =>
          `${folder.group.projectKey}:${folder.canShowLess}:${folder.threads.map(threadShellKey).join(",")}`,
      )
      .join("\n") ?? "",
    visibleDraftIds.join("\n"),
    `${botRows.map((row) => threadShellKey(row.thread)).join("\n")}:${olderProjectCount}:${olderProjectsOpen}`,
  ].join("\0");
  const listMotionAnimate = dragState === null && sidebarListItems.length + draftIds.length > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfLayoutKey = [
    pinnedExpanded,
    idleExpanded,
    draftsExpanded,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    showEmptyState,
  ].join(":");
  const previousShelfLayoutKeyRef = useRef(shelfLayoutKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Expanding a shelf or hiding the empty state shifts offsets even for stationary rows.
    const shelvesUnchanged = previousShelfLayoutKeyRef.current === shelfLayoutKey;
    previousShelfLayoutKeyRef.current = shelfLayoutKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfLayoutKey]);
  const handleThreadDragOver = (event: DragOverEvent) => {
    const target = event.over
      ? resolveSidebarDropTarget(sidebarListItems, String(event.active.id), String(event.over.id))
      : null;
    const targetSection = target?.section ?? null;
    const targetGroup = target?.group ?? null;
    setDragState((current) =>
      current === null ||
      current.activeKey !== String(event.active.id) ||
      (current.targetSection === targetSection && current.targetGroup === targetGroup)
        ? current
        : { ...current, targetSection, targetGroup },
    );
  };

  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  const draggedSettledOrder =
    dragState === null
      ? NO_DRAGGED_ORDER
      : resolveDraggedSettledOrder(dragState, threadByKey, settledThreads);
  const operableEnvironments = useEnvironmentsWithScope(
    connectedEnvironmentIds.map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  const reorderableKeys = new Set(
    [...draggableThreadKeys].filter((key) => {
      const thread = threadByKey.get(key);
      return thread && operableEnvironments.has(thread.environmentId);
    }),
  );
  const draggedKey = dragState?.activeKey;
  const dragActivationY = dragState?.activationY;
  const dropTarget = (activeKey: string, overId: string) => {
    const target = resolveSidebarDropTarget(sidebarListItems, activeKey, overId);
    // A closed Pinned section lists only the open thread, so it has no order to drop into.
    return target === null ||
      target.stays ||
      (target.section === "pinned" && !pinnedExpanded) ||
      (target.section === "active" && target.group === null && idleCollapsed)
      ? null
      : target;
  };
  // The pinned groups after a heading drops on `overId`. Null when the drop changes nothing.
  const planGroupDrop = (activeKey: string, overId: string) => {
    const outline = groupOutlines.get(activeKey);
    const target = outline ? dropTarget(activeKey, overId) : null;
    if (!outline || target === null) return null;
    const { id } = outline.group;
    const next =
      target.section === "pinned"
        ? placePinnedGroupId(pinnedGroupIds, id, target.nextGroup)
        : pinnedGroupIds.filter((pinned) => pinned !== id);
    return next.length === pinnedGroupIds.length &&
      next.every((pinned, index) => pinned === pinnedGroupIds[index])
      ? null
      : next;
  };
  // What dropping the dragged thread on `overId` does. Null when the drop changes nothing.
  const planDrop = (activeKey: string, overId: string) => {
    const target = dropTarget(activeKey, overId);
    const thread = threadByKey.get(activeKey);
    const listed = sectionByThreadKey.get(activeKey);
    if (target === null || thread === undefined || listed === undefined) return null;
    const parked = listed === "snoozed" || listed === "settled";
    // A member of a group lists where its group does, whether it is pinned or not.
    const source: SidebarSection = parked ? listed : thread.pinnedAt == null ? "active" : "pinned";
    const from = thread.group?.id ?? null;
    const canRegroup =
      reorderableKeys.has(activeKey) && readEnvironmentThreadGroupsEnabled(thread.environmentId);
    if (target.group !== null && !parked && target.section !== "settled") {
      const to = groupOutlinesByGroup.get(target.group)?.group;
      if (to === undefined || target.group === from || !canRegroup) return null;
      // Joining a group changes nothing else: a pinned thread keeps its pin and lists first in it.
      return {
        target: { ...target, section: source === "pinned" ? "pinned" : "active" } as const,
        thread,
        source,
        group: { from, to },
        plan: { kind: "none" } as const,
      };
    }
    // A thread that comes back from Snoozed or Settled keeps its group wherever it lands.
    const leaves = from !== null && !parked && target.section !== "settled";
    if (leaves && !canRegroup) return null;
    const group = leaves ? { from, to: null } : undefined;
    const settled = thread.settledOverride === "settled";
    // Idle sorts by latest activity, so a drop there writes no order. A thread that comes back into
    // a pinned group only wakes: the group holds the pin.
    if (
      projectFolders === null &&
      (target.section === "active" || (parked && target.group !== null))
    ) {
      if (source === "active" && group === undefined) return null;
      if (!reorderableKeys.has(activeKey) || (settled && !serverConfigs.has(thread.environmentId)))
        return null;
      return {
        target: target.section === "active" ? target : ({ ...target, section: "active" } as const),
        thread,
        source,
        group,
        plan: {
          kind: "move-active",
          order: target.activeOrder,
          assignments: [],
          unpin: thread.pinnedAt != null,
          unsettle: settled,
          unsnooze: listed === "snoozed",
        } as const,
      };
    }
    const planned = planSidebarThreadDrop({
      activeKey,
      // A pinned member of a group has no place among the single pins yet.
      activeSection: group && source === "pinned" ? "active" : source,
      activePinned: thread.pinnedAt != null,
      activeSettled: settled,
      supportsSettlement: serverConfigs.has(thread.environmentId),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
    });
    if (planned.kind === "none") return null;
    // It is pinned already, so it takes its place there and leaves its group.
    const plan =
      planned.kind === "pin" && source === "pinned"
        ? ({
            kind: "reorder-pinned",
            order: planned.order,
            assignments: planned.extraAssignments,
          } as const)
        : planned;
    return { target, thread, source, group, plan };
  };
  // Joining a group has no verb: the row steps in under the heading.
  const dragVerb = (thread: EnvironmentThreadShell) => {
    if (dragState === null) return null;
    const { activeSection, targetGroup } = dragState;
    if (activeSection !== "pinned" && activeSection !== "active")
      return resolveSidebarDropVerb(activeSection, dragTargetSection);
    return targetGroup !== null && dragTargetSection !== "settled"
      ? null
      : resolveSidebarDropVerb(thread.pinnedAt == null ? "active" : "pinned", dragTargetSection);
  };
  const dndCollisionDetection =
    draggedKey === undefined
      ? createSidebarCollisionDetection(() => true)
      : createSidebarCollisionDetection(
          (id) =>
            (groupOutlines.has(draggedKey)
              ? planGroupDrop(draggedKey, id)
              : planDrop(draggedKey, id)) !== null,
          {
            items: sidebarListItems,
            activationY: dragActivationY ?? null,
          },
        );
  const handleThreadDragEnd = (event: DragEndEvent) => {
    if (projectFolders !== null) return;
    // dnd-kit publishes `over` in an effect, one commit behind the measured collisions.
    const overId = event.collisions?.[0]?.id ?? event.over?.id;
    if (overId === undefined) return;
    if (groupOutlines.has(String(event.active.id))) {
      const next = planGroupDrop(String(event.active.id), String(overId));
      if (next) setPinnedGroupIds(next);
      return;
    }
    const planned = planDrop(String(event.active.id), String(overId));
    if (planned === null) return;
    const { plan, target, thread: activeThread, group } = planned;
    const activeKey = threadShellKey(activeThread);
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    if (plan.kind === "settle" && settlingThreadKeysRef.current.has(activeKey)) return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    if (
      !checkThreadOperations(
        [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
          const thread = threadByKey.get(key);
          return thread ? [thread] : [];
        }),
        undefined,
        messages,
      )
    )
      return;
    const drop = {
      key: activeKey,
      sourceSection: planned.source,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        (plan.kind === "move-active" && plan.unsnooze),
      order:
        plan.kind === "settle" || (target.section === "active" && projectFolders === null)
          ? null
          : plan.kind !== "none"
            ? plan.order
            : target.section === "pinned"
              ? target.pinnedOrder
              : target.activeOrder,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop:
        target.section === "active"
          ? new Map([...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null]))
          : pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
      ...(group ? { group } : {}),
    };
    setOptimisticDrop(drop);
    void (async () => {
      const run = async (
        operation: Promise<AtomCommandResult<unknown, unknown>>,
        title: string,
      ) => {
        const result = await operation;
        if (result._tag === "Success") return true;
        setOptimisticDrop((current) => (current === drop ? null : current));
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          settlingThreadKeysRef.current.add(activeKey);
          const navigateAfterSettle = planForwardNavigation(activeKey);
          if (navigateAfterSettle) departRouteThread(activeKey);
          const settled = await run(settleThread(threadRef), gt`Failed to settle thread`).finally(
            () => settlingThreadKeysRef.current.delete(activeKey),
          );
          if (
            settled &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterSettle?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))
            return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), gt`Failed to un-settle thread`))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), gt`Failed to wake thread`)))
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              gt`Failed to pin thread`,
            ))
          )
            return;
          break;
        case "reorder-pinned":
        case "none":
          break;
      }
      const keyWrites =
        plan.kind === "pin" ? plan.extraAssignments : plan.kind === "none" ? [] : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = threadByKey.get(assignment.id);
        if (thread === undefined) continue;
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        if (
          !(await run(
            plan.kind === "move-active"
              ? reorderActiveThread(ref, assignment.orderKey)
              : reorderPinnedThread(ref, assignment.orderKey),
            plan.kind === "move-active"
              ? gt`Failed to reorder active threads`
              : gt`Failed to reorder pinned threads`,
          ))
        )
          return;
      }
      if (group) {
        await run(
          setThreadGroup({
            environmentId: activeThread.environmentId,
            input: {
              threadId: activeThread.id,
              group: group.to,
              expectedGroup: activeThread.group ?? null,
            },
          }),
          gt`Failed to update the thread group`,
        );
      }
    })();
  };
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    snoozingThreadKeysRef.current.delete(threadKey);
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, messages) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's snooze handler in the module-level snoozeAndAdvance registry
  useEffect(() => registerSnoozeAndAdvance(attemptSnooze), [attemptSnooze]);

  const snoozeThreads = async (
    selectedThreads: readonly EnvironmentThreadShell[],
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => {
    if (!checkThreadOperations(selectedThreads, true, messages)) return;
    const coSnoozingKeys = new Set(selectedThreads.map(threadShellKey));
    clearSelection();
    const outcomes = await Promise.all(
      selectedThreads.map(async (thread) => {
        const threadRef = scopeThreadRef(thread.environmentId, thread.id);
        const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
        return { outcome, threadRef };
      }),
    );
    const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
      outcome.status === "success" ? [threadRef] : [],
    );
    const failures = outcomes.flatMap(({ outcome }) =>
      outcome.status === "failure" ? [outcome.error] : [],
    );

    if (failures.length > 0) {
      const firstError = failures[0];
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title:
            snoozedThreadRefs.length > 0
              ? gt`${plural(
                  { count: failures.length },
                  {
                    one: part`Failed to snooze ${{ count: failures.length }} thread`,
                    other: part`Failed to snooze ${{ count: failures.length }} threads`,
                  },
                )}`
              : gt`Failed to snooze threads`,
          description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
        }),
      );
    }
  };

  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem(
        {
          supportedCount: titleRegenerationThreads.length,
          actionableCount: regeneratableTitleThreads.length,
        },
        messages,
      );
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem(
        {
          pinnedCount: pinnedSelectedThreads.length,
        },
        messages,
      );
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun) && threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
        messages,
      );
      const groups = joinableGroups(selectedThreads);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          // Same groups as the single-thread menu: status, edit and organize, remove.
          joinMenuGroups([
            [
              ...(unpinMenuItem
                ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
                : []),
              ...(canSnoozeSelection
                ? [
                    {
                      id: "snooze",
                      label: gt`Snooze (${{ count }})`,
                      disabled: !canOperateThreads(selectedThreads, true),
                      children: [
                        ...snoozePresets.map((preset) => ({
                          id: `snooze:${preset.id}`,
                          label: preset.label,
                          detail: preset.whenLabel,
                          disabled: !canOperateThreads(selectedThreads, true),
                        })),
                        {
                          id: "snooze:custom",
                          label: gt`Custom…`,
                          separatorBefore: snoozePresets.length > 0,
                          disabled: !canOperateThreads(selectedThreads, true),
                        },
                      ],
                    },
                  ]
                : []),
              {
                id: "settle",
                label: gt`Settle (${{ count: settlingThreads.length }})`,
                disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
              },
              ...(markUnreadThreads.length > 0
                ? [
                    {
                      id: "mark-unread",
                      label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                    },
                  ]
                : []),
            ],
            [
              ...(titleRegenerationMenuItem
                ? [
                    {
                      ...titleRegenerationMenuItem,
                      disabled:
                        titleRegenerationMenuItem.disabled ||
                        !canOperateThreads(regeneratableTitleThreads),
                    },
                  ]
                : []),
              ...(groups
                ? buildGroupMenuItems(
                    {
                      grouped: selectedThreads.some((thread) => thread.group),
                      groups,
                      disabled: !canOperateThreads(selectedThreads),
                    },
                    messages,
                  )
                : []),
            ],
            [
              {
                id: "delete",
                label: gt`Delete (${{ count }})`,
                destructive: true,
                disabled: !canOperateThreads(selectedThreads),
              },
            ],
          ]),
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value), messages)
      )
        return;
      // Read again: a group can be renamed or removed while the menu is open.
      const joined = joinableGroups(selectedThreads)?.find(
        (g) => clicked.value === `group:${g.id}`,
      );
      if (joined || clicked.value === "group" || clicked.value === "ungroup") {
        clearSelection();
        if (joined)
          void setThreadGroups(selectedThreads.map((thread) => ({ thread, group: joined })));
        else if (clicked.value === "group")
          openThreadGroupDialog({ kind: "add", threads: selectedThreads });
        else void setThreadGroups(ungrouped(selectedThreads));
        return;
      }
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
                messages,
              );
        if (preset) {
          await snoozeThreads(selectedThreads, preset);
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
          messages,
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
            ].join("\n"),
            {
              variant: "destructive",
              confirmLabel: gt({ context: "verb, delete the thread" })`Delete`,
            },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
          undefined,
          messages,
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete threads`,
            description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems(
              {
                hasPath: Boolean(workspacePath),
                hasBranch: Boolean(session.branch),
                hasProject: projectGroup != null,
              },
              messages,
            ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find((candidate) => threadShellKey(candidate) === threadKey);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
          messages,
        );
        // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
        const wasPoppedOut = isThreadPoppedOut(threadRef);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildSidebarThreadMenuItems(
              {
                canOperate: readEnvironmentScope(
                  threadRef.environmentId,
                  AuthOrchestrationOperateScope,
                ),
                canTriage: threadTriagePermitted(threadRef.environmentId),
                ...(readEnvironmentThreadGroupsEnabled(thread.environmentId)
                  ? { grouped: !!thread.group }
                  : {}),
                branch: thread.branch ?? null,
                isPinned,
                isSettled,
                isSnoozed,
                canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
                isRegeneratingTitle,
                isRunning: !threadRuntimeCanArchive(thread.runtime),
                hasCompletedRun: canMarkLatestRunUnread(thread.latestRun),
                canShareWithGuest: appAtomRegistry.get(
                  canShareWithGuestAtom(threadRef.environmentId),
                ),
                canMoveWorkspace: canMoveThreadWorkspace(thread),
                canContinueElsewhere:
                  threadCanStartHandoff(thread.handoff) &&
                  readCanMoveThreads(threadRef.environmentId),
                canTurnIntoProject: canTurnThreadIntoProject(threadRef),
                isBot: botIdSet.has(thread.id),
                canRename: !fromSearch,
                // With Labs off, an open window still offers its way back.
                canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
                isPoppedOut: wasPoppedOut,
                ...(threadKey === routeThreadKey
                  ? { shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command) }
                  : {}),
                supports: {
                  settlement: configLoaded,
                  snooze: configLoaded,
                  pinning: configLoaded,
                  titleRegeneration: configLoaded,
                },
                snoozePresets,
                confirmsDelete: confirmThreadDelete,
              },
              messages,
            ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value), messages)
        )
          return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                  messages,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        switch (clicked.value) {
          case "make-bot":
            void runJ3("Could not make it a bot", () => j3Api.makeBot(thread.id));
            return;
          case "remove-bot":
            useJ3Ui.getState().setDraftBot(null);
            void runJ3("Could not turn it back into a chat", () => j3Api.removeBot(thread.id));
            return;
          case "group":
            openThreadGroupDialog({ kind: "add", threads: [thread] });
            return;
          case "ungroup":
            void setThreadGroups(ungrouped([thread]));
            return;
          case "popout":
            if (wasPoppedOut) closeThreadPopout(threadRef);
            else popOutThread(threadRef, messages);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt`Project created`,
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast(
              [
                await regenerateThreadTitle({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId },
                }),
              ],
              messages,
            );
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), messages),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(gt`Archive thread "${{ title: thread.title }}"?`, {
                  confirmLabel: gt({ context: "verb, archive the thread" })`Archive`,
                }),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt`Thread archived, but navigation failed`
                    : gt`Failed to archive thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                  ].join("\n"),
                  {
                    variant: "destructive",
                    confirmLabel: gt({ context: "verb, delete the thread" })`Delete`,
                  },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, true),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      if (isInsideKeybindingCapture(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          capture
            ? threadTraversalDirectionFromCommand(candidate) !== null
            : threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(routeThreadRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    routeThreadRef,
    threadByKey,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      // The folder sidebar's header button always opens the picker.
      scopedProjectGroups: boringSidebarEnabled ? [] : scopedProjectGroups,
      viewed: newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(scopedProjectRef).then((draft) => {
        const project = projectGroups.find(
          (group) =>
            group.environmentId === scopedProjectRef.environmentId &&
            group.id === scopedProjectRef.projectId,
        );
        if (draft && !project?.isScratch) {
          void j3Api.makeBot(draft.threadId).catch(() => undefined);
        }
      });
      return;
    }
    if (
      shouldCreateNewThreadInCurrentProject(
        event?.shiftKey ?? false,
        scopeGroups.length,
        projectGroups.length,
      )
    ) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread,
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (shouldCreateNewThreadInCurrentProject(false, scopeGroups.length, projectGroups.length)
      ? shortcutLabelForCommand(keybindings, "chat.newLocal")
      : undefined);
  const openMobileSettings = () => {
    setOpenMobile(false);
    void router.navigate({ to: "/settings" });
  };
  const handleMobileNewChat = async () => {
    setOpenMobile(false);
    await startChat("chat");
  };
  const toggleMobileSearch = () => {
    if (mobileSearchOpen && !isSearchingThreads) {
      setMobileSearchOpen(false);
      return;
    }
    setMobileSearchOpen(true);
    requestAnimationFrame(() => threadSearchInputRef.current?.focus());
  };
  const closeMobileSearch = () => {
    clearThreadSearch();
    setMobileSearchOpen(false);
  };
  const mobileResultsVisible = isSearchingThreads && threadSearchResults.length > 0;
  const mobileActiveResultExists =
    mobileResultsVisible && activeSearchResultIndex < threadSearchResults.length;
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  return (
    <SidebarFolderDrop>
      <SidebarContent
        ref={sidebarContentRef}
        className="min-h-full"
        fixedHeader={
          isMobile ? (
            <div className="relative z-[1] flex w-full flex-col gap-2 px-4 pt-3.5 pb-2">
              <div className="flex min-h-10 items-center justify-between gap-2">
                <h2 className="truncate text-2xl font-bold tracking-tight text-sidebar-foreground">
                  <T>Chats</T>
                </h2>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="icon"
                    variant={mobileSearchOpen || isSearchingThreads ? "secondary" : "ghost"}
                    aria-label={gt`Search`}
                    aria-pressed={mobileSearchOpen || isSearchingThreads}
                    onClick={toggleMobileSearch}
                  >
                    <SearchIcon className="size-4.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={gt`Settings`}
                    onClick={openMobileSettings}
                  >
                    <span className="relative inline-flex items-center justify-center">
                      <SettingsIcon className="size-4.5" />
                      {hasMcpFailures ? (
                        <span
                          aria-hidden
                          className="absolute -right-1 -top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
                        />
                      ) : null}
                    </span>
                  </Button>
                </div>
              </div>
              {mobileSearchOpen || isSearchingThreads ? (
                <div className="flex items-center gap-2">
                  <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-2xl bg-card/65 px-3 text-sm text-sidebar-foreground ring-1 ring-inset ring-sidebar-border/60 focus-within:bg-card/85 focus-within:ring-ring/60">
                    <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
                    <SidebarInput
                      ref={threadSearchInputRef}
                      nativeInput
                      type="search"
                      dir={textDirection(threadSearchQuery) ?? "auto"}
                      value={threadSearchQuery}
                      onChange={(event) => {
                        setThreadSearchQuery(event.currentTarget.value);
                        setScrollActiveSearchResult(true);
                        setIsKeyboardSearchHighlight(false);
                        setSearchHighlightKey(null);
                      }}
                      onKeyDown={(event) => {
                        handleThreadSearchKeyDown(event);
                        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                          closeMobileSearch();
                        }
                      }}
                      placeholder={gt({ context: "search field placeholder" })`Search`}
                      aria-label={gt`Search threads`}
                      role="combobox"
                      aria-autocomplete="list"
                      aria-expanded={mobileResultsVisible}
                      aria-controls={
                        mobileResultsVisible ? "sidebar-thread-search-results" : undefined
                      }
                      aria-activedescendant={
                        mobileActiveResultExists
                          ? `sidebar-thread-search-result-${activeSearchResultIndex}`
                          : undefined
                      }
                      className="min-w-0 flex-1"
                    />
                    {isSearchingThreads ? (
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-label={gt`Clear thread search`}
                        onClick={() => {
                          clearThreadSearch();
                          threadSearchInputRef.current?.focus();
                        }}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                  <Button type="button" size="sm" variant="ghost" onClick={closeMobileSearch}>
                    <T>Cancel</T>
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="relative z-[1] flex w-full items-center pe-2 max-md:[&_div:has(>[data-sidebar=trigger])]:top-0">
              <SidebarChromeHeader isElectron={isElectron} />
              <SidebarThreadHeader
                hasProjects={projectGroups.length > 0}
                projectScope={
                  <SidebarProjectScopeMenu
                    scopeGroups={scopeGroups}
                    scopedProjectGroups={scopedProjectGroups}
                    projectScopeKeys={projectScopeKeys}
                    showProjectEnvironments={showProjectEnvironments}
                    primaryEnvironmentId={primaryEnvironmentId}
                    environmentMachineById={environmentMachineById}
                    keybindings={keybindings}
                    onSetProjectScopeKeys={setProjectScopeKeys}
                    onToggleProjectScopeKey={toggleProjectScopeKey}
                    onOpenProjectSettings={openProjectSettings}
                    onOpenAddProject={openAddProjectCommandPalette}
                  />
                }
                onNewThread={handleNewThreadClick}
                newThreadDisabled={projects.length === 0}
                newThreadShortcutLabel={newThreadShortcutLabel}
                newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
                showNewThreadInProjectHint={
                  !shouldCreateNewThreadInCurrentProject(
                    false,
                    scopeGroups.length,
                    projectGroups.length,
                  )
                }
                searchInputRef={threadSearchInputRef}
                searchQuery={threadSearchQuery}
                onSearchQueryChange={(value) => {
                  setThreadSearchQuery(value);
                  setScrollActiveSearchResult(true);
                  setIsKeyboardSearchHighlight(false);
                  setSearchHighlightKey(null);
                }}
                onSearchKeyDown={handleThreadSearchKeyDown}
                isSearching={isSearchingThreads}
                searchResultCount={threadSearchResults.length}
                activeSearchResultIndex={activeSearchResultIndex}
                onClearSearch={clearThreadSearch}
              />
            </div>
          )
        }
      >
        <SidebarGroup className="flex-1" role="presentation" data-sidebar-thread-list="">
          <div className="flex flex-1 flex-col max-md:px-1.5 max-md:pb-2">
            {isSearchingThreads ? null : isMobile ? (
              <div className="mb-1.5 px-1">
                <SidebarViewBar
                  lens={lens}
                  homeLens={homeLens}
                  counts={lensCounts}
                  onChange={setLens}
                />
              </div>
            ) : (
              <SidebarViewBar
                lens={lens}
                homeLens={homeLens}
                counts={lensCounts}
                onChange={setLens}
              />
            )}
            {isSearchingThreads ? (
              threadSearchResults.length > 0 ? (
                <DndContext
                  sensors={dndSensors}
                  autoScroll={false}
                  onDragStart={(event) => {
                    contextDragKeyRef.current = String(event.active.id);
                  }}
                >
                  <ul
                    ref={searchResultsListRef}
                    id="sidebar-thread-search-results"
                    role="listbox"
                    aria-label={gt`Thread search results`}
                    className={cn(
                      "flex flex-col gap-px",
                      isMobile && MOBILE_SECTION_CARD_CLASS_NAME,
                      isMobile && MOBILE_LIST_ROWS_CLASS_NAME,
                    )}
                  >
                    {threadSearchResults.map((thread, index) => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      const isHighlighted = activeSearchResultIndex === index;
                      return (
                        <SidebarSearchResultRow
                          isSettled={settledThreadKeys.has(threadKey)}
                          key={threadKey}
                          thread={thread}
                          project={
                            projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                          }
                          projectIconFallbacks={projectIconFallbacksByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          )}
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                          environmentMachine={
                            environmentMachineById.get(thread.environmentId) ?? "server"
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          isHighlighted={isHighlighted}
                          isKeyboardHighlighted={isHighlighted && isKeyboardSearchHighlight}
                          scrollIntoView={isHighlighted && scrollActiveSearchResult}
                          isRouteActive={routeRowThreadKey === threadKey}
                          resultId={threadSearchResultId(index)}
                          searchMatch={
                            threadSearchMatchByKey.get(
                              threadSearchMatchKey({
                                environmentId: thread.environmentId,
                                threadId: thread.id,
                              }),
                            ) ?? null
                          }
                          searchQuery={threadSearchQuery}
                          searchMatchQuery={threadSearch.query}
                          onHighlight={() => {
                            if (activeSearchResultIndex === index) return;
                            setScrollActiveSearchResult(false);
                            setIsKeyboardSearchHighlight(false);
                            setActiveSearchResultIndex(index);
                          }}
                          onSelect={() => selectThreadSearchResult(thread)}
                          onContextMenu={handleSearchResultContextMenu}
                          onFileDropThreads={handleThreadFileDrop}
                        />
                      );
                    })}
                  </ul>
                </DndContext>
              ) : (
                <p
                  role="status"
                  className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
                >
                  {threadSearch.isPending
                    ? gt`Searching thread messages…`
                    : threadSearch.failed
                      ? gt`Couldn't search thread messages`
                      : gt`No threads found`}
                </p>
              )
            ) : null}
            {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
            {showEmptyState ? (
              <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
                {projects.length === 0 ? (
                  <>
                    <span>
                      <T>No projects yet</T>
                    </span>
                    <button
                      type="button"
                      onClick={openAddProjectCommandPalette}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <PlusIcon className="-mx-0.5 size-3" />
                      <T>Add project</T>
                    </button>
                  </>
                ) : scopedProjectGroups.length > 0 ? (
                  <>
                    <span>
                      {settledCount > 0
                        ? scopedProjectGroups.length > 1
                          ? gt`No active threads in these projects`
                          : gt`No active threads in ${{ project: scopedProjectGroups[0]!.displayName }}`
                        : scopedProjectGroups.length > 1
                          ? gt`No threads in these projects yet`
                          : gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setProjectScopeKeys([])}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <T>Show all projects</T>
                    </button>
                  </>
                ) : lens === "needs" ? (
                  <T>Nothing needs you</T>
                ) : lens === "working" ? (
                  <T>No agent is working</T>
                ) : (
                  <T>No threads yet</T>
                )}
              </div>
            ) : null}
            {!isSearchingThreads ? (
              <DndContext
                sensors={dndSensors}
                autoScroll={isContextDrag ? false : SIDEBAR_AUTO_SCROLL}
                collisionDetection={dndCollisionDetection}
                modifiers={dndModifiers}
                onDragStart={handleThreadDragStart}
                onDragOver={handleThreadDragOver}
                onDragEnd={handleThreadDragEnd}
              >
                <SidebarSortableContext
                  items={sidebarListItems}
                  dragging={dragState !== null}
                  enabled={!isContextDrag}
                  settledOrder={draggedSettledOrder}
                  settledExpanded={settledShelfExpanded}
                  settledVisibleCount={settledVisibleCount}
                  routeThreadKey={routeRowThreadKey}
                  snoozedThreadCount={snoozedThreads.length}
                >
                  <ul
                    ref={attachTreeRef}
                    // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                    // controls.
                    role="presentation"
                    className={cn(
                      "relative flex flex-col gap-px",
                      isMobile && MOBILE_LIST_ROWS_CLASS_NAME,
                      sidebarListItems.length > 0 && "flex-1",
                      (actionSweep !== null || (dragState !== null && !isContextDrag)) &&
                        "**:pointer-events-none",
                      // Projected rows (two hints) extend the scroll range; a range that
                      // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                      // A group drag projects none.
                      dragState !== null &&
                        !isContextDrag &&
                        !groupOutlines.has(dragState.activeKey) &&
                        "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-(--sidebar-drag-reach) after:h-px after:content-['']",
                    )}
                    style={
                      dragState === null
                        ? undefined
                        : ({ "--sidebar-drag-reach": `${dragState.reach}px` } as CSSProperties)
                    }
                  >
                    {(() => {
                      const draggedOutline =
                        dragState === null || isContextDrag
                          ? undefined
                          : groupOutlines.get(dragState.activeKey);
                      const renderThreadRow = (
                        thread: EnvironmentThreadShell,
                        section: SidebarSection,
                        // The tree row of the project folder this row sits in.
                        folderRow?: string,
                        depth = 0,
                        childCount = 0,
                        subagentsExpanded = false,
                      ) => {
                        const threadKey = scopedThreadKey(
                          scopeThreadRef(thread.environmentId, thread.id),
                        );
                        const isCard =
                          section === "active" || section === "pinned" || section === "working";
                        const outline = outlines.get(threadKey);
                        const isBot = botIdSet.has(thread.id);
                        const attachedSubagentRooms =
                          subagentRoomsByParent.get(`thread_${thread.id}`) ?? EMPTY_SUBAGENT_ROOMS;
                        const activeSubagentRooms = attachedSubagentRooms.filter(
                          (room) => !room.channel.archivedAt,
                        );
                        const archivedSubagentRooms = attachedSubagentRooms.filter((room) =>
                          Boolean(room.channel.archivedAt),
                        );
                        const hasOpenSubagentRoom =
                          openChannelId !== null &&
                          attachedSubagentRooms.some((room) => room.channel.id === openChannelId);
                        const subagentMemberIds = new Set<string>();
                        for (const room of activeSubagentRooms) {
                          for (const botId of room.botIds) {
                            if (botId !== thread.id) subagentMemberIds.add(botId);
                          }
                        }
                        const subagentRoomBadgeCount =
                          attachedSubagentRooms.length === 0
                            ? 0
                            : activeSubagentRooms.length > 0
                              ? subagentMemberIds.size > 0
                                ? subagentMemberIds.size
                                : activeSubagentRooms.length
                              : archivedSubagentRooms.length;
                        const totalChildCount =
                          childCount === 0
                            ? subagentRoomBadgeCount
                            : Math.max(childCount, subagentRoomBadgeCount);
                        const isExpanded =
                          subagentsExpanded ||
                          (attachedSubagentRooms.length > 0 &&
                            (expandedSubagentParents[threadKey] === true || hasOpenSubagentRoom));
                        const rowVariant = outline
                          ? "outline"
                          : folderRow
                            ? folderRowsMultiline
                              ? "folder-multiline"
                              : "folder"
                            : isCard
                              ? "card"
                              : "slim";
                        const rowNode = (
                          <MemoSortableThreadRow
                            key={threadKey}
                            sortableId={threadKey}
                            contextDrag={isContextDrag}
                            sortableDisabled={
                              renamingThreadKey === threadKey ||
                              needsKeys.has(threadKey) ||
                              !draggableThreadKeys.has(threadKey) ||
                              isBot ||
                              optimisticDrop !== null
                            }
                            thread={thread}
                            depth={depth}
                            childCount={totalChildCount}
                            subagentsExpanded={isExpanded}
                            onToggleSubagents={
                              totalChildCount > 0 ? toggleSidebarSubagentParent : undefined
                            }
                            isMuted={mutedThreadIds.has(thread.id)}
                            silentUpdateAt={silentUpdateAtByThreadId.get(thread.id)}
                            botHandle={isBot ? (botHandles.get(thread.id) ?? undefined) : undefined}
                            variant={rowVariant}
                            lastInGroup={
                              outline?.collapsed === true || outline?.members.at(-1) === thread
                            }
                            followsGroupDrag={outline !== undefined && outline === draggedOutline}
                            dragInGroup={
                              dragState?.activeKey === threadKey && !isContextDrag
                                ? dragState.targetSection !== "settled" &&
                                  dragState.targetGroup !== null
                                : null
                            }
                            insetInGroup={
                              groupLinesBranch ||
                              (dragState?.activeKey === threadKey && !isContextDrag
                                ? dragState.targetSection
                                : outline?.section) !== "active"
                            }
                            activeGroup={outline?.active}
                            groupTint={
                              groupTintEnabled ? groupIconColor(outline?.group.icon) : undefined
                            }
                            layout={rowLayout}
                            section={section}
                            navigationParent={
                              outline?.id ??
                              folderRow ??
                              (needsKeys.has(threadKey) ? "shelf:needs" : undefined) ??
                              (section === "active" ? "shelf:idle" : undefined) ??
                              // Snoozed and Settled have a heading only while opened.
                              (section === "pinned" ||
                              section === "working" ||
                              (section === "snoozed" && snoozedShelfExpanded) ||
                              (section === "settled" && settledShelfExpanded)
                                ? `shelf:${section}`
                                : undefined)
                            }
                            variantAction={
                              section === "snoozed"
                                ? "unsnooze"
                                : section === "settled"
                                  ? "unsettle"
                                  : "settle"
                            }
                            settlementSupported={false}
                            snoozeSupported={false}
                            pinningSupported={serverConfigs.has(thread.environmentId)}
                            multiplePullRequestsSupported={serverConfigs.has(thread.environmentId)}
                            isPinned={thread.pinnedAt != null}
                            dropVerb={dragState?.activeKey === threadKey ? dragVerb(thread) : null}
                            dragOverPinned={
                              dragState?.activeKey === threadKey && dragTargetSection === "pinned"
                            }
                            sweepAction={
                              actionSweep?.keys.has(threadKey) ? actionSweep.action : null
                            }
                            snoozeWakeLabelText={
                              section === "snoozed" &&
                              !outline?.sharedWakeAt &&
                              thread.snoozedUntil != null
                                ? snoozeWakeLabel(
                                    thread.snoozedUntil,
                                    { now: new Date().toISOString() },
                                    messages,
                                  )
                                : null
                            }
                            wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                            isActive={activeRowThreadKey === threadKey}
                            revealRef={
                              activeRowThreadKey === threadKey ? revealActiveRow : undefined
                            }
                            isRouteThread={routeThreadKey === threadKey}
                            readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                            jumpLabel={
                              showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null
                            }
                            environmentLabel={
                              environmentLabelById.get(thread.environmentId) ?? null
                            }
                            hidesEnvironment={
                              rowsHidePrimaryEnvironment &&
                              thread.environmentId === primaryEnvironmentId
                            }
                            environmentMachine={
                              environmentMachineById.get(thread.environmentId) ?? "server"
                            }
                            project={
                              projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ??
                              null
                            }
                            projectIconFallbacks={projectIconFallbacksByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            )}
                            projectDisplayName={
                              projectDisplayNameByKey.get(
                                `${thread.environmentId}:${thread.projectId}`,
                              ) ?? null
                            }
                            providerEntryByInstanceId={
                              providerEntriesByEnvironment.get(thread.environmentId) ??
                              EMPTY_PROVIDER_ENTRIES
                            }
                            timestampFormat={timestampFormat}
                            onThreadClick={handleThreadClickStable}
                            onThreadActivate={navigateToThread}
                            onStartRename={startThreadRename}
                            onRenameTitleChange={setRenamingTitle}
                            onCommitRename={commitThreadRename}
                            onCancelRename={cancelThreadRename}
                            isRenaming={renamingThreadKey === threadKey}
                            renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                            onContextMenu={handleThreadContextMenu}
                            onSettle={attemptSettleStable}
                            onActionSweepStart={startActionSweep}
                            onUnsettle={attemptUnsettle}
                            onSnooze={attemptSnooze}
                            onUnsnooze={attemptUnsnooze}
                            onUnpin={attemptUnpin}
                            onAcknowledgeWoke={acknowledgeWoke}
                            onFileDropThreads={handleThreadFileDrop}
                          />
                        );
                        if (attachedSubagentRooms.length === 0 || !isExpanded) return rowNode;
                        return (
                          <Fragment key={threadKey}>
                            {rowNode}
                            <NestedSubagentRooms
                              parentKey={threadKey}
                              activeRooms={activeSubagentRooms}
                              archivedRooms={archivedSubagentRooms}
                              depth={depth + 1}
                              openChannelId={openChannelId}
                              archivedExpanded={expandedArchivedSubagentParents.has(threadKey)}
                              onToggleArchived={toggleArchivedSubagentParent}
                            />
                          </Fragment>
                        );
                      };
                      const from =
                        isContextDrag || draggedOutline ? null : (dragState?.activeSection ?? null);
                      const olderProjectsRow = (
                        <SidebarFold
                          key="j3:older-projects"
                          rowId="j3:older-projects"
                          label={gt`Older projects`}
                          count={olderProjectCount}
                          expanded={olderProjectsOpen}
                          onToggle={toggleOlderProjects}
                        />
                      );
                      const items: ReactNode[] = [];
                      if (lens === "projects" || lens === "bots") {
                        const inboxNode = (
                          <SidebarInboxRow key="j3:inbox" attentionCount={lensCounts.asks} />
                        );
                        const botsNode = (
                          <SidebarBots
                            key="j3:bots"
                            threads={botRows.flatMap((row) =>
                              row.depth === 0 ? [row.thread] : [],
                            )}
                            draftOpen={
                              draftBotId !== null && routeDraftThread?.threadId === draftBotId
                            }
                            now={snoozeNow}
                            renderThread={(thread) => {
                              const start = botRows.findIndex((row) => row.thread === thread);
                              const next = botRows.findIndex(
                                (row, index) => index > start && row.depth === 0,
                              );
                              return botRows
                                .slice(start, next === -1 ? undefined : next)
                                .map((row) =>
                                  renderThreadRow(
                                    row.thread,
                                    "active",
                                    J3_BOTS_ROW,
                                    row.depth,
                                    row.childCount,
                                    row.expanded,
                                  ),
                                );
                            }}
                          />
                        );
                        const regularGlobalRooms = (
                          lens === "bots"
                            ? rooms
                            : rooms.filter(
                                ({ channel }) =>
                                  channel.projectId === null ||
                                  !projects.some(
                                    (project) =>
                                      project.environmentId === primaryEnvironmentId &&
                                      project.id === channel.projectId,
                                  ),
                              )
                        ).filter(({ channel }) => channel.kind !== "agent_dm");
                        const needsRoomsFoldFallback =
                          regularGlobalRooms.length === 0 &&
                          rawBots.length === 0 &&
                          activeGlobalAgentDmRooms.length > 0;
                        const showsRoomsSection =
                          regularGlobalRooms.length > 0 ||
                          rawBots.length > 0 ||
                          activeGlobalAgentDmRooms.length > 0;
                        const roomsNode = (
                          <Fragment key="j3:rooms">
                            {needsRoomsFoldFallback ? (
                              <SidebarFold
                                rowId="j3:rooms"
                                label={gt`Rooms`}
                                count={activeGlobalAgentDmRooms.length}
                                expanded={!roomsSectionClosed}
                                onToggle={() => useJ3Ui.getState().toggleSection("rooms")}
                                action={
                                  <SharedTooltipTrigger
                                    label={gt`New room`}
                                    render={
                                      <button
                                        type="button"
                                        aria-label={gt`New room`}
                                        onClick={() => openNewRoom(null)}
                                        className="relative flex size-6 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground pointer-coarse:after:absolute pointer-coarse:after:left-1/2 pointer-coarse:after:top-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2"
                                      />
                                    }
                                  >
                                    <PlusIcon className="size-3.5" />
                                  </SharedTooltipTrigger>
                                }
                              />
                            ) : (
                              <SidebarRooms rooms={regularGlobalRooms} />
                            )}
                            {activeGlobalAgentDmRooms.length > 0 ? (
                              <AgentDmRoomRows
                                rooms={activeGlobalAgentDmRooms}
                                parentRow="j3:rooms"
                                openChannelId={openChannelId}
                                openOnly={roomsSectionClosed}
                                archived={false}
                              />
                            ) : null}
                          </Fragment>
                        );
                        if (isMobile) {
                          items.push(
                            wrapMobileSectionCard("j3:inbox-card", inboxNode),
                            wrapMobileSectionCard("j3:bots-card", botsNode),
                          );
                          if (showsRoomsSection) {
                            items.push(wrapMobileSectionCard("j3:rooms-card", roomsNode));
                          }
                        } else {
                          items.push(inboxNode, botsNode, roomsNode);
                        }
                      }
                      for (const item of sidebarListItems) {
                        if (item.kind === "group") {
                          const outline = groupOutlines.get(item.key);
                          if (!outline) continue;
                          const pinTargets =
                            projectFolders === null ? null : groupPinTargets(outline);
                          items.push(
                            <SidebarThreadGroup
                              key={outline.id}
                              outline={outline}
                              tint={
                                groupTintEnabled ? groupIconColor(outline.group.icon) : undefined
                              }
                              branches={groupLinesBranch}
                              canEdit={canOperateThreads(outline.members)}
                              canSettle={canOperateThreads(outline.members, true)}
                              canPin={
                                // The group's own pin stays in this browser, so it needs no access.
                                pinTargets === null ||
                                (pinTargets.length > 0 &&
                                  pinTargets.every((member) =>
                                    serverConfigs.has(member.environmentId),
                                  ) &&
                                  canOperateThreads(pinTargets))
                              }
                              onPin={pinThreadGroup}
                              contextDrag={isContextDrag}
                              draggable={
                                (outline.section === "pinned" || outline.section === "active") &&
                                optimisticDrop === null
                              }
                              timestampFormat={timestampFormat}
                              snoozeNow={snoozeNow}
                              onSnooze={(choice) => void snoozeThreads(outline.members, choice)}
                              onWake={() => {
                                if (!checkThreadOperations(outline.members, true, messages)) return;
                                for (const member of outline.members)
                                  attemptUnsnooze(scopeThreadRef(member.environmentId, member.id));
                              }}
                              onToggle={() => toggleGroup(outline)}
                              onSettle={() => {
                                if (!checkThreadOperations(outline.members, true, messages)) return;
                                if (outline.section === "settled") {
                                  for (const member of outline.members)
                                    attemptUnsettle(
                                      scopeThreadRef(member.environmentId, member.id),
                                    );
                                } else {
                                  settleThreads(outline.members.map(threadShellKey));
                                }
                              }}
                              newThreadDestinations={() =>
                                threadGroupDestinations({
                                  members: threads.filter(
                                    (t) =>
                                      t.group?.id === outline.group.id && t.archivedAt === null,
                                  ),
                                  projectLabel: (projectRef) => {
                                    const key =
                                      `${projectRef.environmentId}:${projectRef.projectId}` as const;
                                    const project = projectByKey.get(key);
                                    return project &&
                                      project.archivedAt == null &&
                                      connectedEnvironmentIds.includes(projectRef.environmentId) &&
                                      readEnvironmentThreadGroupsEnabled(
                                        projectRef.environmentId,
                                      ) &&
                                      readEnvironmentScope(
                                        projectRef.environmentId,
                                        AuthOrchestrationOperateScope,
                                      )
                                      ? (projectDisplayNameByKey.get(key) ?? project.title)
                                      : null;
                                  },
                                  environmentLabel: (environmentId) =>
                                    environmentLabelById.get(environmentId) ?? null,
                                })
                              }
                              onNewThread={(projectRef) => {
                                if (isMobile) setOpenMobile(false);
                                void handleNewThread(projectRef, { group: outline.group });
                              }}
                              onEdit={(kind) => {
                                const members = threads.filter(
                                  (t) => t.group?.id === outline.group.id && t.archivedAt === null,
                                );
                                if (checkThreadOperations(members, undefined, messages))
                                  openThreadGroupDialog({
                                    kind,
                                    group: outline.group,
                                    threads: members,
                                  });
                              }}
                            />,
                          );
                          continue;
                        }
                        if (item.kind === "thread") {
                          // Folders draw active rows in their own place below.
                          if (projectFolders !== null && item.section === "active") continue;
                          if (!item.hidden)
                            items.push(renderThreadRow(threadByKey.get(item.key)!, item.section));
                          continue;
                        }
                        if (projectFolders !== null && item.marker === "active-placeholder") {
                          let namedOlder = false;
                          for (const folder of projectFolders) {
                            if (folder.older && !namedOlder) {
                              namedOlder = true;
                              items.push(olderProjectsRow);
                            }
                            const folderRow = sidebarFolderRowId(folder.group.projectKey);
                            const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
                            const folderItems: ReactNode[] = [
                              <SidebarProjectFolderHeader
                                key={`project-folder:${folder.group.projectKey}`}
                                group={folder.group}
                                collapsed={folder.collapsed}
                                hiddenThreads={folder.hiddenThreads}
                                onDragProject={setDraggedProjectKey}
                                draggedProject={draggedProject}
                                onDropProject={dropProject}
                                onToggle={toggleProjectFolder}
                                onNewThread={startThreadInProjectFolder}
                                onContextMenu={handleProjectFolderContextMenu}
                              />,
                              <RoomRows
                                key={`${folderRow}:rooms`}
                                rooms={roomsIn(folder.group)}
                                parentRow={folderRow}
                                depth={1}
                                openOnly={folder.collapsed}
                              />,
                            ];
                            for (const row of folder.rows) {
                              folderItems.push(
                                renderThreadRow(
                                  row.thread,
                                  "active",
                                  folderRow,
                                  row.depth + 1,
                                  row.childCount,
                                  row.expanded,
                                ),
                              );
                            }
                            if (showMore || folder.canShowLess) {
                              folderItems.push(
                                <li
                                  key={`project-folder-more:${folder.group.projectKey}`}
                                  className="relative list-none"
                                  style={treeIndent(1)}
                                >
                                  <SidebarTreeRails depth={1} />
                                  <button
                                    type="button"
                                    data-sidebar-row={`${folderRow}:more`}
                                    data-sidebar-parent={folderRow}
                                    onClick={() =>
                                      toggleProjectFolderShowAll(folder.group.projectKey)
                                    }
                                    className={cn(REVEAL_ROW_CLASS_NAME, "gap-1.5 px-1.5")}
                                  >
                                    <ChevronDownIcon
                                      aria-hidden
                                      className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                                    />
                                    {showMore && folder.hidesOnlyOld
                                      ? gt`${{ count: folder.hiddenThreads.length }} older than a week`
                                      : showMore
                                        ? gt`${plural(
                                            { count: folder.hiddenThreads.length },
                                            {
                                              one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                              other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                            },
                                          )}`
                                        : gt`Show less`}
                                  </button>
                                </li>,
                              );
                            }
                            if (isMobile) {
                              items.push(
                                wrapMobileSectionCard(
                                  `project-card:${folder.group.projectKey}`,
                                  folderItems,
                                ),
                              );
                            } else {
                              items.push(...folderItems);
                            }
                          }
                          if (olderProjectCount > 0 && !namedOlder) items.push(olderProjectsRow);
                          continue;
                        }
                        switch (item.marker) {
                          case "pinned-header":
                            items.push(
                              pinnedGroups.length + pinnedThreads.length > 0 ? (
                                <SidebarSectionHeader
                                  key="pinned-header"
                                  marker="pinned-header"
                                  label={gt({ context: "sidebar section" })`Pinned`}
                                  count={pinnedGroups.length + pinnedThreads.length}
                                  toggle={{ expanded: pinnedExpanded, onToggle: togglePinned }}
                                />
                              ) : (
                                <SidebarDragBoundary key="pinned-header" marker="pinned-header" />
                              ),
                            );
                            break;
                          case "pinned-divider": {
                            // The Idle heading marks where the pins end. Project folders have no Idle
                            // heading, so they keep the room and the line.
                            const marksEnd =
                              projectFolders !== null &&
                              needsThreads.length + workingThreads.length + pinnedThreads.length >
                                0 &&
                              activeThreads.length > 0;
                            items.push(
                              <SidebarDragBoundary
                                key="pinned-divider"
                                marker="pinned-divider"
                                gap={marksEnd}
                                // The headings separate the sections. The line shows only while a
                                // row is carried, to mark where the pins end.
                                divider={from !== null && marksEnd}
                              />,
                            );
                            break;
                          }
                          case "groups-header":
                            items.push(
                              <SidebarDragBoundary
                                key="groups-header"
                                marker="groups-header"
                                // A pinned group takes any thread over its rows, so a single pin
                                // needs room of its own before the next group.
                                gap={pinnedGroups.length > 0}
                              />,
                            );
                            break;
                          case "idle-header":
                            items.push(
                              <SidebarSectionHeader
                                key="idle-shelf-header"
                                marker="idle-header"
                                label={gt({ context: "sidebar section" })`Idle`}
                                count={activeThreads.length}
                                toggle={{ expanded: idleExpanded, onToggle: toggleIdle }}
                              />,
                            );
                            break;
                          case "active-placeholder":
                            items.push(
                              <SidebarSectionPlaceholder
                                key="active-placeholder"
                                marker="active-placeholder"
                                label={gt({ context: "sidebar section" })`Idle`}
                                showHint={
                                  from !== null &&
                                  !idleCollapsed &&
                                  (activeThreads.length === 0 ||
                                    (activeThreads.length === 1 &&
                                      threadShellKey(activeThreads[0]!) === dragState?.activeKey &&
                                      dragTargetSection !== null &&
                                      (dragTargetSection !== "active" ||
                                        dragState.targetGroup !== null)))
                                }
                                isDropTarget={
                                  dragTargetSection === "active" && dragState?.targetGroup === null
                                }
                              />,
                            );
                            break;
                          case "needs-header":
                            items.push(
                              <SidebarSectionHeader
                                key="needs-shelf-header"
                                marker="needs-header"
                                label={gt`Needs you`}
                                count={needsThreads.length}
                                toggle={{ expanded: needsExpanded, onToggle: toggleNeeds }}
                              />,
                            );
                            break;
                          case "drafts":
                            items.push(
                              <SidebarDraftsSection
                                key="drafts"
                                label={gt({ context: "sidebar section" })`Drafts`}
                                count={draftIds.length}
                                toggle={{
                                  expanded: draftsExpanded,
                                  onToggle: () => setDraftsExpanded((value) => !value),
                                }}
                              >
                                <SidebarDraftBlock
                                  draftIds={visibleDraftIds}
                                  routeDraftComposer={routeDraftComposer}
                                  terminalLabels={draftTerminalLabels}
                                  jumpLabelByDraftId={draftJumpLabelById}
                                  projectByKey={projectByKey}
                                  projectIconFallbacksByKey={projectIconFallbacksByKey}
                                  projectDisplayNameByKey={projectDisplayNameByKey}
                                  remoteMachineLabelById={remoteMachineLabelById}
                                  routeDraftId={routeDraftIdForRows}
                                  onNavigateToDraft={navigateToDraft}
                                  onDraftContextMenu={handleDraftContextMenu}
                                />
                              </SidebarDraftsSection>,
                            );
                            break;
                          case "working-header":
                            items.push(
                              <SidebarSectionHeader
                                key="working-shelf-header"
                                marker="working-header"
                                label={gt({ context: "sidebar section" })`Working`}
                                count={workingThreads.length}
                                toggle={{
                                  expanded: workingShelfExpanded,
                                  onToggle: toggleWorkingShelf,
                                }}
                              />,
                            );
                            break;
                          case "snoozed-header":
                          case "settled-header":
                          case "settled-placeholder":
                            break;
                        }
                      }
                      return items;
                    })()}
                    {settledShelfExpanded && hiddenSettledCount > 0 ? (
                      <li className="list-none">
                        <button
                          type="button"
                          data-sidebar-row="settled:more"
                          data-sidebar-parent="shelf:settled"
                          aria-disabled={olderSettledShelf.loading}
                          onClick={() => {
                            if (olderSettledShelf.loading) return;
                            olderSettledShelf.retry();
                            // A failed page was already counted when it was first asked for.
                            if (!olderSettledFailed) showMoreSettled();
                          }}
                          className={REVEAL_ROW_CLASS_NAME}
                        >
                          {/* Plus means "add", so revealing more uses a chevron. */}
                          <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                          {olderSettledShelf.loading
                            ? gt`Loading`
                            : olderSettledFailed
                              ? gt`Could not load older threads. Retry`
                              : gt`${plural(
                                  {
                                    count: Math.min(
                                      hiddenSettledCount,
                                      THREAD_LIST_SETTLED_PAGE_COUNT,
                                    ),
                                  },
                                  {
                                    one: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                    other: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                  },
                                )}`}
                        </button>
                      </li>
                    ) : null}
                    {lens === homeLens ? (
                      <>
                        <ArchivedShelf
                          environmentIds={connectedEnvironmentIds}
                          onArchiveProject={archiveProjectByKey}
                          className="mt-auto"
                        />
                        {archivedGlobalAgentDmRooms.length > 0 ? (
                          <AgentDmRoomRows
                            rooms={archivedGlobalAgentDmRooms}
                            parentRow="shelf:archived"
                            openChannelId={openChannelId}
                            openOnly={!archivedShelfOpen}
                            archived
                          />
                        ) : null}
                      </>
                    ) : null}
                  </ul>
                </SidebarSortableContext>
              </DndContext>
            ) : null}
          </div>
        </SidebarGroup>
      </SidebarContent>
      {isMobile ? (
        <>
          {scratchThreads.length > 0 ? (
            <div className={MOBILE_SCRATCH_WRAPPER_CLASS_NAME}>
              <ScratchTray
                threads={scratchThreads}
                liftOf={liftOf}
                activeThreadKey={routeRowThreadKey}
                renamingThreadKey={renamingThreadKey}
                renamingTitle={renamingTitle}
                onRenameTitleChange={setRenamingTitle}
                onCommitRename={commitThreadRename}
                onCancelRename={cancelThreadRename}
                onOpen={(threadRef) => {
                  setOpenMobile(false);
                  navigateToThread(threadRef);
                }}
                onContextMenu={handleThreadContextMenu}
              />
            </div>
          ) : null}
          <footer
            data-sidebar="footer"
            data-slot="sidebar-footer"
            className="flex shrink-0 flex-col gap-2 border-t border-sidebar-border/40 px-3 pt-2.5 pb-3"
          >
            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={openMobileSettings}>
                <span className="relative inline-flex items-center justify-center">
                  <SettingsIcon className="size-4" />
                  {hasMcpFailures ? (
                    <span
                      aria-hidden
                      className="absolute -right-1 -top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
                    />
                  ) : null}
                </span>
                <T>Settings</T>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleMobileNewChat()}
              >
                <PlusIcon className="size-4" />
                <T>New chat</T>
              </Button>
            </div>
          </footer>
        </>
      ) : (
        <>
          <ScratchTray
            threads={scratchThreads}
            liftOf={liftOf}
            activeThreadKey={routeRowThreadKey}
            renamingThreadKey={renamingThreadKey}
            renamingTitle={renamingTitle}
            onRenameTitleChange={setRenamingTitle}
            onCommitRename={commitThreadRename}
            onCancelRename={cancelThreadRename}
            onOpen={(threadRef) => {
              navigateToThread(threadRef);
            }}
            onContextMenu={handleThreadContextMenu}
          />
          <SidebarChromeFooter
            onRevealShelf={revealShelf}
            settledCount={settledCount}
            snoozedCount={snoozedThreads.length}
            isElectron={isElectron}
          />
        </>
      )}
    </SidebarFolderDrop>
  );
}
