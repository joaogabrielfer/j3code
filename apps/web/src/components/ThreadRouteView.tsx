import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { threadErrorText, visibilityParentKey } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Link, Navigate, useNavigate, useRouterState } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import ChatView from "./ChatView";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { BackgroundThreadContext, HiddenThreadContext } from "./chat/backgroundThread";
import { Button } from "./ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { useComposerDraftStore } from "../composerDraftStore";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { useThreadPopout } from "../threadPopoutStore";
import { useAnyEnvironmentHiding, useQuietThreadShell } from "../state/entities";
import { environmentUnreachableAtom } from "../state/presentation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentShellStatus } from "../state/shell";
import {
  environmentThreadShells,
  environmentThreadStateAtom,
  threadFamilies,
  useEnvironmentThread,
} from "../state/threads";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";

const WARM_THREAD_LIMIT = 12;
const WARM_THREAD_TTL_MS = 2 * 60_000;
const warmThreads = new Map<
  string,
  { dispose: () => void; timer: ReturnType<typeof setTimeout> }
>();

/** Keeps the most recently visited thread atoms mounted briefly so switching back is instant. */
function touchWarmThread(threadRef: ScopedThreadRef | null) {
  if (!threadRef) return;
  const key = scopedThreadKey(threadRef);
  const existing = warmThreads.get(key);
  if (existing) {
    clearTimeout(existing.timer);
    warmThreads.delete(key);
    existing.timer = setTimeout(() => {
      existing.dispose();
      warmThreads.delete(key);
    }, WARM_THREAD_TTL_MS);
    warmThreads.set(key, existing);
    return;
  }
  const dispose = appAtomRegistry.mount(
    environmentThreadStateAtom(threadRef.environmentId, threadRef.threadId),
  );
  const timer = setTimeout(() => {
    dispose();
    warmThreads.delete(key);
  }, WARM_THREAD_TTL_MS);
  warmThreads.set(key, { dispose, timer });
  while (warmThreads.size > WARM_THREAD_LIMIT) {
    const oldestKey = warmThreads.keys().next().value;
    if (!oldestKey) break;
    const oldest = warmThreads.get(oldestKey);
    warmThreads.delete(oldestKey);
    if (oldest) {
      clearTimeout(oldest.timer);
      oldest.dispose();
    }
  }
}

/**
 * Keeps the family of an open thread the shell leaves out (an older settled thread or completed
 * subagent) in the shell rows until the route leaves it. Mounts the next family before releasing
 * the previous one so switching between sibling subagents never drops the target row or blanks the view.
 */
export function useOpenThreadFamily(threadRef: ScopedThreadRef | null, keepMounted: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = key !== null && (keepMounted || mountedKey === key) ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  const activeMountRef = useRef<{ key: string; dispose: () => void } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the open thread's family in the thread family registry until the route leaves it
  useEffect(() => {
    if (activeMountRef.current?.key === mountedKey) return;
    const previous = activeMountRef.current;
    if (mountedKey !== null) {
      const ref = parseScopedThreadKey(mountedKey);
      activeMountRef.current =
        ref === null
          ? null
          : {
              key: mountedKey,
              dispose: threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId),
            };
    } else {
      activeMountRef.current = null;
    }
    previous?.dispose();
  }, [mountedKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases any retained family mount on unmount
  useEffect(
    () => () => {
      activeMountRef.current?.dispose();
      activeMountRef.current = null;
    },
    [],
  );
}

/**
 * The load error of an unloaded thread, or null. Each retry clears the error while it runs, so
 * the failure stays until a retry succeeds or the thread changes.
 */
export function useThreadLoadFailure(
  threadRef: ScopedThreadRef | null,
  renderState: ThreadRouteRenderState,
  error: Option.Option<string>,
): string | null {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [last, setLast] = useState<{ key: string; error: string } | null>(null);
  const next =
    renderState === "failed" && key !== null && Option.isSome(error)
      ? last?.key === key && last.error === error.value
        ? last
        : { key, error: error.value }
      : renderState === "loading" && last?.key === key
        ? last
        : null;
  if (next !== last) setLast(next);
  return next?.error ?? null;
}

/**
 * Unkeyed so one ChatView serves every server thread; `_chat` renders it to survive route swaps.
 * `background` keeps the thread mounted and inert under Settings or Usage; `overlay` (Settings)
 * draws over it, outside the inert part.
 */
export function ThreadRouteView({
  target,
  background = false,
  overlay = null,
}: {
  target: ThreadRouteTarget;
  background?: boolean;
  overlay?: ReactNode;
}) {
  const navigate = useNavigate();
  // Matches still name the thread being left while a navigation away from it loads.
  const navigating = useRouterState({ select: (state) => state.isLoading });
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const serverThreadRef = target.kind === "server" ? target.threadRef : null;
  const serverThreadEnvironmentId = serverThreadRef?.environmentId ?? null;
  const serverThreadId = serverThreadRef?.threadId ?? null;
  const serverThreadShell = useQuietThreadShell(serverThreadRef);
  // One view per thread: its own window has the chat, so this one offers the way back.
  const poppedOut = useThreadPopout(serverThreadRef) !== undefined;
  const shellStatus = useEnvironmentShellStatus(serverThreadRef?.environmentId ?? null);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(serverThreadRef?.environmentId ?? null),
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const draftThread = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftThreadByRef(serverThreadRef) : null,
  );
  // Reached from the sidebar before finalize, the thread still has its draft.
  const serverThreadDraftId = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftIdByRef(serverThreadRef) : null,
  );
  // The ChatView that carried a draft keeps its key through the redirect to its thread, and only
  // until the route leaves that thread, so later visits reuse the shared unkeyed ChatView.
  const [handoffKey, setHandoffKey] = useState<{ threadKey: string; key: string } | null>(null);
  const nextHandoffKey =
    draftId !== null && draftSession === null && draftRedirect
      ? handoffKey?.key === draftId
        ? handoffKey
        : { threadKey: scopedThreadKey(draftRedirect), key: draftId }
      : serverThreadRef && handoffKey?.threadKey === scopedThreadKey(serverThreadRef)
        ? handoffKey
        : serverThreadRef && serverThreadDraftId
          ? { threadKey: scopedThreadKey(serverThreadRef), key: serverThreadDraftId }
          : null;
  if (nextHandoffKey !== handoffKey) {
    setHandoffKey(nextHandoffKey);
  }
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  const unlistedThreadRef =
    target.kind === "server" && serverThreadShell === null && draftThread === null
      ? target.threadRef
      : null;
  const unlistedThreadDetail = useEnvironmentThread(
    unlistedThreadRef?.environmentId ?? null,
    unlistedThreadRef?.threadId ?? null,
  );
  const serverThreadFamilyNeeded =
    bootstrapComplete &&
    (unlistedThreadRef !== null ||
      serverThreadShell?.lineage.relationshipToParent === "subagent" ||
      serverThreadShell?.lineage.sideChat === true);
  useOpenThreadFamily(serverThreadRef, serverThreadFamilyNeeded);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warms the visited thread's live atom in a small LRU cache for instant back-and-forth chat switches
  useEffect(() => {
    if (serverThreadEnvironmentId !== null && serverThreadId !== null) {
      touchWarmThread({ environmentId: serverThreadEnvironmentId, threadId: serverThreadId });
    }
  }, [serverThreadEnvironmentId, serverThreadId]);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const unlistedThread = Option.getOrNull(Option.map(unlistedThreadDetail.data, (p) => p.thread));
  const unlistedParentKey =
    unlistedThreadRef === null || unlistedThread === null
      ? null
      : visibilityParentKey(unlistedThreadRef.environmentId, unlistedThread);
  const unlistedParentShell = useQuietThreadShell(
    unlistedParentKey === null ? null : parseThreadKey(unlistedParentKey),
  );
  const hidingAnywhere = useAnyEnvironmentHiding();
  const draftRedirectShell = useQuietThreadShell(draftRedirect ?? null);
  const hiddenByTagFilter = serverThreadRef !== null && hiddenKeys.has(threadKey(serverThreadRef));
  // Cached detail can predate a tag or an archive, so while hiding an off-shell thread opens only
  // as the child of a loaded, visible parent (lineage never changes); anything else stays closed.
  const offShellBlocked =
    hidingAnywhere &&
    unlistedThreadRef !== null &&
    !(
      unlistedParentKey !== null &&
      unlistedParentShell !== null &&
      !hiddenKeys.has(unlistedParentKey)
    );
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: serverThreadShell !== null,
    serverThreadDeleted: serverThreadShell?.deletedAt != null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
    environmentUnreachable,
  });
  const loadFailure = useThreadLoadFailure(
    unlistedThreadRef,
    renderState,
    unlistedThreadDetail.error,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending file drops and navigates the router home once a server thread is confirmed missing
  useEffect(() => {
    if (target.kind !== "server" || !bootstrapComplete) {
      return;
    }
    if (renderState === "missing") {
      const { clearPendingFileDropsForThread } = useSidebarPendingFileDropStore.getState();
      clearPendingFileDropsForThread(target.threadRef);
      // A navigation under way, such as archive opening the project's draft, is not replaced.
      if (!background && !navigating) {
        void navigate({ to: "/", replace: true });
      }
    }
  }, [background, bootstrapComplete, navigate, navigating, renderState, target]);

  let view: React.ReactNode = null;
  let redirect: React.ReactNode = null;
  if (target.kind === "draft") {
    if (
      draftSession &&
      hiddenKeys.has(
        threadKey({ environmentId: draftSession.environmentId, threadId: draftSession.threadId }),
      )
    ) {
      // A draft whose thread is already live and hidden (mid-promotion): never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftSession) {
      view = (
        <ChatView
          key={target.draftId}
          draftId={target.draftId}
          environmentId={draftSession.environmentId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    } else if (draftRedirect && hiddenKeys.has(threadKey(draftRedirect))) {
      // Back to a promoted draft whose thread is now hidden: never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftRedirect && hidingAnywhere && draftRedirectShell === null) {
      // While hiding, a thread outside the live list is judged by the server route, unmounted here.
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else if (draftRedirect) {
      // Same slot and key as the server route renders, so the swap keeps this instance.
      view = (
        <ChatView
          key={target.draftId}
          environmentId={draftRedirect.environmentId}
          threadId={draftRedirect.threadId}
          routeKind="server"
        />
      );
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else {
      redirect = <Navigate to="/" replace />;
    }
  } else if (renderState === "unreachable") {
    view = <UnreachableEnvironmentState />;
  } else if (hiddenByTagFilter) {
    redirect = <Navigate to="/" replace />;
  } else if (loadFailure !== null) {
    view = <ThreadLoadFailedState error={loadFailure} />;
  } else if (offShellBlocked) {
    // Before the shell bootstraps, a listed visible thread can still look off-shell.
    if (bootstrapComplete && unlistedThread !== null) redirect = <Navigate to="/" replace />;
  } else if (poppedOut) {
    view = <PoppedOutThreadState threadRef={target.threadRef} />;
  } else if (renderState === "ready" || (renderState === "loading" && serverThreadShell !== null)) {
    view = (
      <ChatView
        key={nextHandoffKey?.key}
        environmentId={target.threadRef.environmentId}
        threadId={target.threadRef.threadId}
        routeKind="server"
      />
    );
  }

  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      {/* Always rendered, so a pane opening over the thread never remounts it.
          Hidden when covered by a full-screen overlay (Room/Inbox/Settings) so
          ChatView header controls cannot bleed on top of the active overlay. */}
      <div className={background ? "hidden" : "contents"} inert={background}>
        <BackgroundThreadContext value={background}>
          <HiddenThreadContext value={background}>{view}</HiddenThreadContext>
        </BackgroundThreadContext>
        {background ? null : redirect}
      </div>
      {overlay}
    </SidebarInset>
  );
}

function ThreadLoadFailedState({ error }: { error: string }) {
  const messages = useMessages();
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Could not load this thread</T>
        </EmptyTitle>
        <EmptyDescription>{threadErrorText(error, messages)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function UnreachableEnvironmentState() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Thread unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>This thread is on an environment this app is not connected to.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/settings/connections" />} size="sm">
          <T>Open Environments</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
