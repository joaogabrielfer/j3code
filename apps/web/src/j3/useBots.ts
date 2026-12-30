/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { J3Agent, J3SubagentProfile } from "@t3tools/contracts";

import { useQuietThreadShells } from "../state/entities";
import { useJ3Workspace } from "./j3Store";

const UNTITLED = new Set(["", "New thread", "New chat"]);
// Mirrors the server: a bot carries this until its first turn picks a name.
const PROVISIONAL_HANDLE = /^bot-[a-z0-9]{6}$/;
const EMPTY_SUBAGENT_PROFILES: ReadonlyArray<J3SubagentProfile> = [];

const botHandlesCache = new WeakMap<ReadonlyArray<J3Agent>, ReadonlyMap<string, string | null>>();
const subagentProfilesCache = new WeakMap<
  ReadonlyArray<J3SubagentProfile>,
  ReadonlyMap<string, J3SubagentProfile>
>();

const toKebabHandle = (raw: string): string =>
  raw
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const isRawThreadId = (id: string): boolean =>
  id.startsWith("thread:delegated-task:") || id.startsWith("thread:");

const fallbackSubagentHandle = (id: string): string => {
  const suffix = id
    .slice(-6)
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
  return `subagent-${suffix || "worker"}`;
};

function indexSubagentProfiles(
  profiles: ReadonlyArray<J3SubagentProfile>,
): ReadonlyMap<string, J3SubagentProfile> {
  let cached = subagentProfilesCache.get(profiles);
  if (!cached) {
    cached = new Map(profiles.map((profile) => [profile.id, profile] as const));
    subagentProfilesCache.set(profiles, cached);
  }
  return cached;
}

export interface RoomMemberInfo {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly isSubagent: boolean;
  readonly kind?: J3Agent["kind"];
}

/** A bot goes by its thread's title; its stored handle is never shown. */
export const botTitle = (thread: Pick<EnvironmentThreadShell, "title"> | undefined) => {
  const title = thread?.title.trim() ?? "";
  return UNTITLED.has(title) ? "New bot" : title;
};

export function useBotThreads(): ReadonlyArray<EnvironmentThreadShell> {
  const bots = useJ3Workspace((state) => state.workspace.bots);
  const threads = useQuietThreadShells();
  const ids = new Set<string>(bots.map((bot) => bot.id));
  return threads.filter((thread) => ids.has(thread.id) && thread.archivedAt === null);
}

/** The name to `@` a bot by, in kebab-case; null until it has picked one. */
export function useBotHandles(): ReadonlyMap<string, string | null> {
  const bots = useJ3Workspace((state) => state.workspace.bots);
  let cached = botHandlesCache.get(bots);
  if (!cached) {
    cached = new Map(
      bots.map((bot) => [bot.id, PROVISIONAL_HANDLE.test(bot.name) ? null : bot.name] as const),
    );
    botHandlesCache.set(bots, cached);
  }
  return cached;
}

/** What a bot or subagent is called in a room: its clean handle, never a raw thread ID. */
export function useBotHandle(): (id: string) => string {
  const handles = useBotHandles();
  const profiles = useJ3Workspace(
    (state) => state.workspace.subagentProfiles ?? EMPTY_SUBAGENT_PROFILES,
  );
  const profileById = indexSubagentProfiles(profiles);
  const threads = useQuietThreadShells();
  return (id) => {
    if (id === "user" || id === "you") return "You";
    const botHandle = handles.get(id);
    if (botHandle) return botHandle;
    const profile = profileById.get(id);
    if (profile) {
      const clean = toKebabHandle(profile.handle);
      return clean || fallbackSubagentHandle(id);
    }
    const thread = threads.find((candidate) => candidate.id === id);
    if (thread) {
      const title = botTitle(thread);
      if (isRawThreadId(id)) {
        return toKebabHandle(title) || fallbackSubagentHandle(id);
      }
      return title;
    }
    return isRawThreadId(id) ? fallbackSubagentHandle(id) : id;
  };
}

export function useBotName(): (id: string) => string {
  const profiles = useJ3Workspace(
    (state) => state.workspace.subagentProfiles ?? EMPTY_SUBAGENT_PROFILES,
  );
  const profileById = indexSubagentProfiles(profiles);
  const threads = useQuietThreadShells();
  return (id) => {
    if (id === "user" || id === "you") return "You";
    const profile = profileById.get(id);
    if (profile?.title.trim()) return profile.title.trim();
    const thread = threads.find((candidate) => candidate.id === id);
    if (thread) return botTitle(thread);
    return isRawThreadId(id) ? fallbackSubagentHandle(id) : id;
  };
}

/** Resolves every member in a room from bots, subagent profiles, and thread shells. */
export function useRoomMembers(botIds: readonly string[]): ReadonlyArray<RoomMemberInfo> {
  const bots = useJ3Workspace((state) => state.workspace.bots);
  const profiles = useJ3Workspace(
    (state) => state.workspace.subagentProfiles ?? EMPTY_SUBAGENT_PROFILES,
  );
  const threads = useQuietThreadShells();
  const botById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const profileById = indexSubagentProfiles(profiles);
  const threadById = new Map<string, EnvironmentThreadShell>(
    threads.map((thread) => [thread.id, thread] as const),
  );

  return botIds.map((id) => {
    const bot = botById.get(id);
    const profile = profileById.get(id);
    const thread = threadById.get(id);
    const botHandle = bot && !PROVISIONAL_HANDLE.test(bot.name) ? toKebabHandle(bot.name) : "";
    const profileHandle = profile ? toKebabHandle(profile.handle) : "";
    const threadTitle = thread ? botTitle(thread) : "";
    const handle =
      botHandle ||
      profileHandle ||
      (threadTitle ? toKebabHandle(threadTitle) : "") ||
      (isRawThreadId(id)
        ? fallbackSubagentHandle(id)
        : toKebabHandle(id) || fallbackSubagentHandle(id));
    const title =
      profile?.title.trim() ||
      threadTitle ||
      (bot && !PROVISIONAL_HANDLE.test(bot.name) ? bot.name : "") ||
      (isRawThreadId(id) ? fallbackSubagentHandle(id) : id);
    const isSubagent =
      profile !== undefined ||
      isRawThreadId(id) ||
      (bot === undefined && thread?.lineage.relationshipToParent === "subagent");
    return {
      id,
      handle,
      title,
      isSubagent,
      ...(bot?.kind !== undefined ? { kind: bot.kind } : {}),
    };
  });
}
