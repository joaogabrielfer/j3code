import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Outlet, createFileRoute, redirect, useMatches } from "@tanstack/react-router";
import { useState } from "react";

import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";

function threadRouteTargetKey(target: ThreadRouteTarget | null) {
  if (target === null) return null;
  return target.kind === "server"
    ? `server:${scopedThreadKey(target.threadRef)}`
    : `draft:${target.draftId}`;
}

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  // Settings and Usage are panes over the thread they opened from.
  const settingsOpen = useMatches({
    select: (matches) => matches.some((match) => isPanePage(match.pathname)),
  });
  const roomOpen = useMatches({
    select: (matches) => matches.some((match) => isRoomPage(match.pathname)),
  });
  const [retainedTarget, setRetainedTarget] = useState<ThreadRouteTarget | null>(null);
  if (
    shownTarget !== null &&
    threadRouteTargetKey(shownTarget) !== threadRouteTargetKey(retainedTarget)
  ) {
    setRetainedTarget(shownTarget);
  }
  // Room routes keep the last thread mounted underneath so DM <-> room switches stay instant.
  const roomTarget = !modalOpen && shownTarget === null && roomOpen ? retainedTarget : null;
  const activeTarget = shownTarget ?? roomTarget;
  const threadBackground = modalOpen || roomTarget !== null;
  const settingsPane = modalOpen && settingsOpen ? <Outlet /> : null;
  const roomPane =
    roomTarget === null ? null : (
      <div className="absolute inset-0 z-40 flex min-h-0 flex-col bg-background">
        <Outlet />
      </div>
    );
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {activeTarget ? (
        <ThreadRouteView
          target={activeTarget}
          background={threadBackground}
          overlay={roomPane ?? settingsPane}
        />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh">{settingsPane}</SidebarInset>
      ) : (
        <Outlet />
      )}
      {modalOpen && !settingsOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen && !settingsOpen} />
    </>
  );
}

function isPanePage(pathname: string) {
  return (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/usage" ||
    pathname === "/usage/"
  );
}

function isRoomPage(pathname: string) {
  return (
    pathname === "/rooms" ||
    pathname.startsWith("/rooms/") ||
    pathname === "/inbox" ||
    pathname.startsWith("/inbox/")
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
