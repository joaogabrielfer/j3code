import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";

import { sidebarActivityAt, type SidebarLift } from "../components/Sidebar.logic";
import type { J3Lens } from "./j3Store";

type Thread = EnvironmentThreadShell;
type Threads = readonly Thread[];

export const OLD_AFTER_MS = 7 * 24 * 60 * 60_000;
const NONE: Threads = [];

export interface SidebarLensLists {
  readonly pinnedThreads: Threads;
  readonly activeThreads: Threads;
  readonly workingThreads: Threads;
  readonly snoozedThreads: Threads;
  readonly settledThreads: Threads;
}

/** Shares the listed threads out. A bot sits in its project; one with no project joins the daemons. */
export function arrangeSidebarLens(
  lists: SidebarLensLists,
  input: {
    readonly lens: J3Lens;
    readonly isBot: (thread: Thread) => boolean;
    readonly isScratch: (thread: Thread) => boolean;
    readonly liftOf: (thread: Thread) => SidebarLift | null;
    readonly isOpen: (thread: Thread) => boolean;
    readonly now: string;
  },
) {
  const { lens, liftOf, isOpen } = input;
  const now = Date.parse(input.now);
  const isOld = (thread: Thread) =>
    now - sidebarActivityAt(thread) > OLD_AFTER_MS &&
    liftOf(thread) === null &&
    !isThreadWorking(thread);
  const open = [...lists.pinnedThreads, ...lists.workingThreads, ...lists.activeThreads];
  const everything = [...open, ...lists.snoozedThreads, ...lists.settledThreads];
  const counts = {
    asks: open.filter((thread) => liftOf(thread) === "needs").length,
    needs: open.filter((thread) => liftOf(thread) !== null).length,
    working: open.filter(isThreadWorking).length,
  };
  const scratchThreads = everything
    .filter((thread) => input.isScratch(thread) && !input.isBot(thread) && thread.pinnedAt == null)
    .toSorted((left, right) => sidebarActivityAt(right) - sidebarActivityAt(left));
  const shared = { counts, isOld, scratchThreads };

  if (lens === "needs" || lens === "working") {
    const keep = (thread: Thread) =>
      lens === "working" ? isThreadWorking(thread) : liftOf(thread) !== null || isOpen(thread);
    return {
      ...shared,
      botThreads: NONE,
      pinnedThreads: lists.pinnedThreads.filter(keep),
      activeThreads: lists.activeThreads.filter(keep),
      workingThreads: lists.workingThreads.filter(keep),
      snoozedThreads: NONE,
      settledThreads: NONE,
    };
  }

  const bots = lens === "flat" ? NONE : everything.filter(input.isBot);
  const inProject = (thread: Thread) => lens === "projects" && !input.isScratch(thread);
  const botThreads = bots
    .filter((thread) => !inProject(thread))
    .toSorted(
      (left, right) =>
        rowRank(left, liftOf) - rowRank(right, liftOf) ||
        sidebarActivityAt(right) - sidebarActivityAt(left),
    );
  if (lens === "bots") {
    return {
      ...shared,
      botThreads,
      pinnedThreads: NONE,
      activeThreads: NONE,
      workingThreads: NONE,
      snoozedThreads: NONE,
      settledThreads: NONE,
    };
  }
  const rest = (threads: Threads) =>
    threads.filter((thread) =>
      input.isBot(thread) ? lens === "flat" : !input.isScratch(thread) || thread.pinnedAt != null,
    );
  const active = [
    ...bots.filter((thread) => inProject(thread) && thread.pinnedAt == null),
    ...rest(lists.activeThreads),
  ];
  return {
    ...shared,
    botThreads,
    pinnedThreads: [
      ...rest(lists.pinnedThreads),
      ...bots.filter((thread) => inProject(thread) && thread.pinnedAt != null),
    ],
    activeThreads:
      lens === "projects"
        ? active.toSorted(
            (left, right) =>
              rowRank(left, liftOf) - rowRank(right, liftOf) ||
              Number(isOld(left)) - Number(isOld(right)) ||
              Number(input.isBot(right)) - Number(input.isBot(left)),
          )
        : active,
    workingThreads: rest(lists.workingThreads),
    snoozedThreads: rest(lists.snoozedThreads),
    settledThreads: rest(lists.settledThreads),
  };
}

/** Asks first, then unread results, then running work, then the rest in its own order. */
function rowRank(thread: Thread, liftOf: (thread: Thread) => SidebarLift | null) {
  const lift = liftOf(thread);
  return lift === "needs" ? 0 : lift === "unread" ? 1 : isThreadWorking(thread) ? 2 : 3;
}
