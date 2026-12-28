/**
 * What J3 adds ahead of a thread's turns. The provider layer reads it synchronously on every
 * turn start, and J3's own database sits above that layer, so J3 pushes text in here.
 */
export type J3ThreadContextPart = "bot_and_policy" | "working_set";

const PART_ORDER: ReadonlyArray<J3ThreadContextPart> = ["bot_and_policy", "working_set"];

const partsByThreadId = new Map<string, Partial<Record<J3ThreadContextPart, string>>>();

export const j3TurnContext = (threadId: string): string => {
  const parts = partsByThreadId.get(threadId);
  if (!parts) return "";
  return PART_ORDER.map((part) => parts[part] ?? "")
    .filter((text) => text !== "")
    .join("\n\n");
};

export const setJ3ThreadContextPart = (
  threadId: string,
  part: J3ThreadContextPart,
  text: string,
): void => {
  const trimmed = text.trim();
  const existing = partsByThreadId.get(threadId);
  if (trimmed === "") {
    if (!existing) return;
    delete existing[part];
    if (Object.keys(existing).length === 0) partsByThreadId.delete(threadId);
    return;
  }
  if (existing) {
    existing[part] = trimmed;
  } else {
    partsByThreadId.set(threadId, { [part]: trimmed });
  }
};

export const setJ3TurnContext = (threadId: string, text: string): void => {
  setJ3ThreadContextPart(threadId, "bot_and_policy", text);
};

const registeredBots = new Set<string>();
const roomWorkerToBot = new Map<string, string>();

export const setRegisteredJ3Bot = (threadId: string, registered: boolean): void => {
  if (registered) registeredBots.add(threadId);
  else registeredBots.delete(threadId);
};

export const isRegisteredJ3Bot = (threadId: string): boolean => registeredBots.has(threadId);

export const registerJ3RoomWorkerThread = (roomThreadId: string, botId: string): void => {
  roomWorkerToBot.set(roomThreadId, botId);
};

export const isJ3RoomWorkerThread = (threadId: string): boolean => roomWorkerToBot.has(threadId);

export const resolveJ3BotId = (threadId: string): string =>
  roomWorkerToBot.get(threadId) ?? threadId;

export interface J3CrossDmPingInput {
  readonly sourceThreadId: string;
  readonly messageId: string;
  readonly text: string;
}

type J3CrossDmPingHandler = (input: J3CrossDmPingInput) => void;
let crossDmPingHandler: J3CrossDmPingHandler | null = null;

export const registerJ3CrossDmPingHandler = (handler: J3CrossDmPingHandler | null): void => {
  crossDmPingHandler = handler;
};

export const notifyJ3UserMessageDispatched = (input: J3CrossDmPingInput): void => {
  crossDmPingHandler?.(input);
};
