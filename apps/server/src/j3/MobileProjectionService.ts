// oxlint-disable effecttsgo/deterministic-keys effecttsgo/effect-fn-opportunity t3code/prefer-effect-fn unicorn/require-post-message-target-origin -- Pre-existing J3 Phase 1 service (channels.postMessage is not Window.postMessage).
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3Channel,
  type J3InboxItem,
  type J3PostChannelMessageResult,
} from "@t3tools/contracts";

import { AgentRegistryService } from "./AgentRegistryService.ts";
import { ChannelOrchestratorService, parseChannelMentions } from "./ChannelOrchestratorService.ts";
import { InboxActivityService } from "./InboxActivityService.ts";

export interface ProjectedMobileMessage {
  readonly id: string;
  readonly seq: number;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAt: string;
}

export interface MobileInboxProjection {
  readonly virtualThreadTitle: "# Inbox";
  readonly unreadCount: number;
  readonly items: ReadonlyArray<{
    readonly inboxItem: J3InboxItem;
    readonly formattedLine: string;
  }>;
}

export interface MobileProjectionServiceShape {
  /** Lists channels visible to legacy T3 Mobile (excludes ephemeral scratch chats). */
  readonly listProjectedChannels: () => Effect.Effect<ReadonlyArray<J3Channel>, J3OperationError>;
  /** Projects a group/direct channel into plain `[AgentName]: ...` messages, omitting private whispers. */
  readonly projectChannelMessages: (
    channelId: string,
  ) => Effect.Effect<ReadonlyArray<ProjectedMobileMessage>, J3OperationError>;
  /**
   * Routes a plain-text message sent from official T3 Mobile:
   * parses inline `@agent` / `@agent!`, or falls back to `defaultAgentId` when un-pinged.
   */
  readonly handleMobileInboundMessage: (
    channelId: string,
    body: string,
  ) => Effect.Effect<J3PostChannelMessageResult, J3OperationError>;
  /** Projects unread/recent `# Inbox` items as a virtual pinned thread for T3 Mobile. */
  readonly projectInboxThread: () => Effect.Effect<MobileInboxProjection, J3OperationError>;
  /** Routes a reply posted inside the virtual `# Inbox` thread back to the originating channel & agent. */
  readonly replyToInboxFromMobile: (input: {
    readonly inboxItemId?: string;
    readonly body: string;
  }) => Effect.Effect<
    {
      readonly resolvedItem: J3InboxItem;
      readonly dispatched: J3PostChannelMessageResult;
    },
    J3OperationError
  >;
}

export class MobileProjectionService extends Context.Service<
  MobileProjectionService,
  MobileProjectionServiceShape
>()("j3/MobileProjectionService") {}

export const layer = Layer.effect(
  MobileProjectionService,
  Effect.gen(function* () {
    const channels = yield* ChannelOrchestratorService;
    const agents = yield* AgentRegistryService;
    const inbox = yield* InboxActivityService;

    const listProjectedChannels: MobileProjectionServiceShape["listProjectedChannels"] = () =>
      channels.listChannels();

    const projectChannelMessages: MobileProjectionServiceShape["projectChannelMessages"] = (
      channelId,
    ) =>
      Effect.gen(function* () {
        const allAgents = yield* agents.listAgents();
        const agentNameById = new Map(allAgents.map((a) => [a.id, a.name]));
        const messages = yield* channels.listMessages(channelId);

        const projected: Array<ProjectedMobileMessage> = [];
        for (const msg of messages) {
          // Omit private whispers from legacy mobile projection unless retroactively broadcast
          if (msg.visibleTo !== null) continue;
          const role: ProjectedMobileMessage["role"] =
            msg.senderKind === "user"
              ? "user"
              : msg.senderKind === "agent"
                ? "assistant"
                : "system";
          const displayName =
            msg.senderKind === "agent"
              ? `@${agentNameById.get(msg.senderId) ?? msg.senderId}`
              : msg.senderId;
          const text = msg.senderKind === "agent" ? `[${displayName}]: ${msg.body}` : msg.body;
          projected.push({
            id: msg.id,
            seq: msg.seq,
            role,
            text,
            createdAt: msg.createdAt,
          });
        }
        return projected;
      });

    const handleMobileInboundMessage: MobileProjectionServiceShape["handleMobileInboundMessage"] = (
      channelId,
      body,
    ) =>
      Effect.gen(function* () {
        const channel = yield* channels.getChannel(channelId);
        if (!channel) {
          return yield* new J3OperationError({ message: `Channel not found: ${channelId}` });
        }
        const mentions = parseChannelMentions(body);
        if (mentions.length > 0) {
          return yield* channels.postMessage({
            channelId,
            body,
            senderKind: "user",
            senderId: "user",
          });
        }
        // Un-pinged mobile message: route to channel's default/lead agent so mobile user is never silently ignored
        const members = yield* channels.listMembers(channelId);
        const fallbackAgentId =
          channel.defaultAgentId ?? members.find((m) => m.memberKind === "agent")?.memberId;
        return yield* channels.postMessage({
          channelId,
          body,
          senderKind: "user",
          senderId: "user",
          ...(fallbackAgentId
            ? { deliveryMode: "ping" as const, targetAgentIds: [fallbackAgentId] }
            : {}),
        });
      });

    const projectInboxThread: MobileProjectionServiceShape["projectInboxThread"] = () =>
      Effect.gen(function* () {
        const items = yield* inbox.listInbox();
        const allAgents = yield* agents.listAgents();
        const agentNameById = new Map(allAgents.map((a) => [a.id, a.name]));
        const unreadCount = items.filter((item) => item.status === "unread").length;

        return {
          virtualThreadTitle: "# Inbox" as const,
          unreadCount,
          items: items.map((item) => {
            const handle = agentNameById.get(item.agentId) ?? item.agentId;
            return {
              inboxItem: item,
              formattedLine: `[${item.status.toUpperCase()}] @${handle} (${item.channelId}): ${item.summary}`,
            };
          }),
        };
      });

    const replyToInboxFromMobile: MobileProjectionServiceShape["replyToInboxFromMobile"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const targetItem = input.inboxItemId
          ? yield* inbox.getInboxItem(input.inboxItemId)
          : ((yield* inbox.listInbox("unread"))[0] ?? null);

        if (!targetItem) {
          return yield* new J3OperationError({
            message: "No unread inbox item found to reply to.",
          });
        }

        const dispatched = yield* channels.postMessage({
          channelId: targetItem.channelId,
          body: input.body,
          senderKind: "user",
          senderId: "user",
          deliveryMode: "ping",
          targetAgentIds: [targetItem.agentId],
        });

        const resolvedItem = yield* inbox.setInboxStatus(targetItem.id, "resolved");
        return { resolvedItem, dispatched };
      });

    return {
      listProjectedChannels,
      projectChannelMessages,
      handleMobileInboundMessage,
      projectInboxThread,
      replyToInboxFromMobile,
    };
  }),
);
