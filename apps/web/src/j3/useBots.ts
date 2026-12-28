/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { J3Agent } from "@t3tools/contracts";

import { useQuietThreadShells } from "../state/entities";
import { useJ3Workspace } from "./j3Store";

const UNTITLED = new Set(["", "New thread", "New chat"]);
// Mirrors the server: a bot carries this until its first turn picks a name.
const PROVISIONAL_HANDLE = /^bot-[a-z0-9]{6}$/;

const botHandlesCache = new WeakMap<ReadonlyArray<J3Agent>, ReadonlyMap<string, string | null>>();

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

/** What a bot is called in a room: its handle, or its title until it has one. */
export function useBotHandle(): (id: string) => string {
  const handles = useBotHandles();
  const botName = useBotName();
  return (id) => handles.get(id) ?? botName(id);
}

export function useBotName(): (id: string) => string {
  const threads = useQuietThreadShells();
  return (id) => {
    if (id === "user" || id === "you") return "You";
    const thread = threads.find((candidate) => candidate.id === id);
    return thread ? botTitle(thread) : id;
  };
}
