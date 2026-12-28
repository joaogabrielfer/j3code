// oxlint-disable unicorn/require-post-message-target-origin t3code/no-low-value-comments t3code/prefer-effect-fn t3code/no-inline-schema-compile effecttsgo/any-unknown-in-error-context effecttsgo/effect-fn-opportunity effecttsgo/prefer-typed-schema-decoder -- pre-existing J3 HTTP routes; incremental cleanup tracked separately.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  HttpServerRespondable,
} from "effect/http";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  J3_CLIENT_CAPABILITY,
  J3AddChannelMemberInput,
  J3ArtifactKind,
  J3BoardAddNodeInput,
  J3BoardConnectInput,
  J3BoardPinPositionInput,
  J3BoardUpdateNodeInput,
  J3ChannelKind,
  J3CreateAgentInput,
  J3CreateArtifactInput,
  J3CreateChannelInput,
  J3CreateInboxItemInput,
  J3CreateQueueTaskInput,
  J3CreateScratchInput,
  J3DelegationPolicy,
  J3DistillChannelInput,
  J3EnqueueUsageResetInput,
  J3EntityLinkInput,
  J3InboxStatus,
  J3MobileInboundInput,
  J3MobileInboxReplyInput,
  J3OperationError,
  J3OptMemForgetInput,
  J3OptMemNapInput,
  J3OptMemNoteInput,
  J3OptMemRecallInput,
  J3PatchArtifactInput,
  J3PostChannelMessageInput,
  J3PostScratchMessageInput,
  J3PromoteScratchInput,
  J3QueuedMessageStatus,
  J3QueueTaskStatus,
  J3RecordActivityInput,
  J3SelfRenameInput,
  J3SpawnSubchatInput,
  J3UpdateAgentInput,
  J3UpdateQueuedMessageInput,
  J3UpdateQueueTaskInput,
  J3WorkingSetPinInput,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentRegistryService from "./AgentRegistryService.ts";
import * as ArtifactService from "./ArtifactService.ts";
import * as ChannelOrchestratorService from "./ChannelOrchestratorService.ts";
import * as InboxActivityService from "./InboxActivityService.ts";
import * as MobileProjectionService from "./MobileProjectionService.ts";
import * as OptMemService from "./OptMemService.ts";
import * as J3Database from "./persistence/J3Database.ts";
import * as QueueService from "./QueueService.ts";
import * as RefGraphService from "./RefGraphService.ts";
import * as RoomService from "./RoomService.ts";
import * as ScratchChannelService from "./ScratchChannelService.ts";
import * as SemanticBoardService from "./SemanticBoardService.ts";
import * as UsageResetQueueService from "./UsageResetQueueService.ts";

const authenticate = (
  scope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
      Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
        failEnvironmentAuthInvalid(
          EnvironmentAuth.serverAuthCredentialReason(error),
          EnvironmentAuth.serverAuthDpopFailureReason(error),
          EnvironmentAuth.serverAuthCredentialFailureReason(error),
        ),
      ),
      Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
        failEnvironmentInternal("internal_error", error),
      ),
    );
    if (!session.scopes.includes(scope)) {
      return yield* failEnvironmentScopeRequired(scope);
    }
  });

const jsonResponse = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status });

const handleRoute = <R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, R>) =>
  effect.pipe(
    Effect.catch((error) => {
      if (HttpServerRespondable.isRespondable(error)) {
        return HttpServerRespondable.toResponse(error);
      }
      const message =
        error &&
        typeof error === "object" &&
        "message" in error &&
        typeof error.message === "string"
          ? error.message
          : String(error);
      return Effect.succeed(jsonResponse({ error: message }, 400));
    }),
  );

const readJsonBody = <S extends Schema.Top>(schema: S) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const raw = yield* request.json;
    return yield* Schema.decodeUnknownEffect(schema)(raw);
  });

const parsePathSegment = (pathname: string, prefix: string, suffix = ""): string | null => {
  if (!pathname.startsWith(prefix)) return null;
  if (suffix && !pathname.endsWith(suffix)) return null;
  const middle = pathname.slice(
    prefix.length,
    suffix ? pathname.length - suffix.length : undefined,
  );
  if (!middle || middle.includes("/")) return null;
  return decodeURIComponent(middle);
};

const pathSegment = (prefix: string, suffix = "") =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://localhost");
    const segment = parsePathSegment(pathname, prefix, suffix);
    return segment ?? (yield* new J3OperationError({ message: `Invalid path: ${pathname}` }));
  });

export const routesLayer = Layer.unwrap(
  Effect.gen(function* () {
    const scratch = yield* ScratchChannelService.ScratchChannelService;
    const queue = yield* UsageResetQueueService.UsageResetQueueService;
    const agents = yield* AgentRegistryService.AgentRegistryService;
    const channels = yield* ChannelOrchestratorService.ChannelOrchestratorService;
    const inbox = yield* InboxActivityService.InboxActivityService;
    const mobile = yield* MobileProjectionService.MobileProjectionService;
    const optMem = yield* OptMemService.OptMemService;
    const refGraph = yield* RefGraphService.RefGraphService;
    const artifacts = yield* ArtifactService.ArtifactService;
    const boards = yield* SemanticBoardService.SemanticBoardService;
    const tasks = yield* QueueService.QueueService;
    const rooms = yield* RoomService.RoomService;

    return Layer.mergeAll(
      HttpRouter.add(
        "GET",
        "/api/j3/workspace",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            return jsonResponse(yield* rooms.snapshot());
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/bots/:threadId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const threadId = yield* pathSegment("/api/j3/bots/");
            return jsonResponse({ bot: yield* rooms.makeBot(threadId) }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/bots/:threadId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            yield* rooms.removeBot(yield* pathSegment("/api/j3/bots/"));
            return jsonResponse({ ok: true });
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/rooms/:channelId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            yield* rooms.deleteRoom(yield* pathSegment("/api/j3/rooms/"));
            return jsonResponse({ ok: true });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/threads/:threadId/policy",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const threadId = yield* pathSegment("/api/j3/threads/", "/policy");
            const policy = yield* readJsonBody(J3DelegationPolicy);
            return jsonResponse({ channel: yield* rooms.setThreadPolicy(threadId, policy) });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/profile",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            return jsonResponse({ handle: yield* rooms.getUserHandle() });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/profile",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(Schema.Struct({ handle: Schema.String }));
            return jsonResponse({ handle: yield* rooms.setUserHandle(input.handle) });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:channelId/read",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const channelId = yield* pathSegment("/api/j3/channels/", "/read");
            yield* rooms.markRoomRead(channelId);
            return jsonResponse({ ok: true });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/threads/:threadId/buffer",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const threadId = yield* pathSegment("/api/j3/threads/", "/buffer");
            return jsonResponse({ items: yield* rooms.listDmBuffer(threadId) });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/threads/:threadId/buffer",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const threadId = yield* pathSegment("/api/j3/threads/", "/buffer");
            const input = yield* readJsonBody(Schema.Struct({ body: TrimmedNonEmptyString }));
            const item = yield* rooms.appendDmBuffer(threadId, input.body);
            return jsonResponse({ item }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/threads/:threadId/buffer/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const match = /^\/api\/j3\/threads\/([^/]+)\/buffer\/([^/]+)$/.exec(url.pathname);
            const rawThreadId = match?.[1];
            const rawId = match?.[2];
            if (!rawThreadId || !rawId) {
              return jsonResponse({ error: "Invalid buffer message path" }, 400);
            }
            yield* rooms.deleteDmBufferItem(
              decodeURIComponent(rawThreadId),
              decodeURIComponent(rawId),
            );
            return jsonResponse({ ok: true });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/threads/:threadId/buffer/flush",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const threadId = yield* pathSegment("/api/j3/threads/", "/buffer/flush");
            const input = yield* readJsonBody(
              Schema.Struct({ wakeBody: Schema.optionalKey(Schema.String) }),
            );
            const result = yield* rooms.flushDmBuffer(threadId, input.wakeBody);
            return jsonResponse(result);
          }),
        ),
      ),

      // --- Client Capability Negotiation (J3 vs T3 Mobile fallback) ---
      HttpRouter.add(
        "GET",
        "/api/j3/capabilities",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const rawHeader = request.headers["x-client-capabilities"] ?? "";
            const capabilities = rawHeader
              .split(",")
              .map((part) => part.trim().toLowerCase())
              .filter((part) => part.length > 0);
            const supportsJ3 = capabilities.includes(J3_CLIENT_CAPABILITY);
            return jsonResponse({
              client: supportsJ3 ? "j3" : "t3-mobile-fallback",
              supportsJ3,
              capabilities,
            });
          }),
        ),
      ),

      // --- Phase 1: Scratch Side-Chats ---
      HttpRouter.add(
        "GET",
        "/api/j3/scratch",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const list = yield* scratch.listScratchChannels();
            return jsonResponse({ channels: list });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/scratch",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3CreateScratchInput);
            const channel = yield* scratch.createScratchChannel(input);
            return jsonResponse({ channel }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/scratch/:channelId/messages",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/scratch/", "/messages");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const messages = yield* scratch.listMessages(channelId);
            return jsonResponse({ messages });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/scratch/:channelId/messages",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/scratch/", "/messages");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const raw = (yield* request.json) as Record<string, unknown>;
            const input = yield* Schema.decodeUnknownEffect(J3PostScratchMessageInput)({
              ...raw,
              channelId,
            });
            const message = yield* scratch.postMessage(input);
            return jsonResponse({ message }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/scratch/:channelId/promote",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/scratch/", "/promote");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const raw = (yield* request.json) as Record<string, unknown>;
            const input = yield* Schema.decodeUnknownEffect(J3PromoteScratchInput)({
              ...raw,
              channelId,
            });
            const settingsService = yield* ServerSettings.ServerSettingsService;
            const settings = yield* settingsService.getSettings.pipe(
              Effect.orElseSucceed(() => ({ defaultProjectsDirectory: "" })),
            );
            const result = yield* scratch.promoteScratchChannel(input, {
              defaultProjectsDirectory: settings.defaultProjectsDirectory,
            });
            return jsonResponse(result);
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/scratch/:channelId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/scratch/");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            yield* scratch.deleteScratchChannel(channelId);
            return jsonResponse({ ok: true });
          }),
        ),
      ),

      // --- Phase 1: Usage-Reset Queue ---
      HttpRouter.add(
        "GET",
        "/api/j3/queue",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = url.searchParams.get("channelId") ?? undefined;
            const rawStatus = url.searchParams.get("status");
            const status = rawStatus
              ? yield* Schema.decodeUnknownEffect(J3QueuedMessageStatus)(rawStatus)
              : undefined;
            const items = yield* queue.list({
              ...(channelId ? { channelId } : {}),
              ...(status ? { status } : {}),
            });
            return jsonResponse({ items });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/queue",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3EnqueueUsageResetInput);
            const item = yield* queue.enqueue(input);
            return jsonResponse({ item }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/queue/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/queue/");
            if (!id) return jsonResponse({ error: "Invalid queue id" }, 400);
            const raw = (yield* request.json) as Record<string, unknown>;
            const input = yield* Schema.decodeUnknownEffect(J3UpdateQueuedMessageInput)({
              ...raw,
              id,
            });
            const item = yield* queue.update(input);
            return jsonResponse({ item });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/queue/:id/send-now",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/queue/", "/send-now");
            if (!id) return jsonResponse({ error: "Invalid queue id" }, 400);
            const item = yield* queue.markSendNow(id);
            return jsonResponse({ item });
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/queue/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/queue/");
            if (!id) return jsonResponse({ error: "Invalid queue id" }, 400);
            yield* queue.remove(id);
            return jsonResponse({ ok: true });
          }),
        ),
      ),

      // --- Phase 2: Persistent Agents ---
      HttpRouter.add(
        "GET",
        "/api/j3/agents",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const list = yield* agents.listAgents();
            return jsonResponse({ agents: list });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/agents",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3CreateAgentInput);
            const agent = yield* agents.createAgent(input);
            return jsonResponse({ agent }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/agents/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/agents/");
            if (!id) return jsonResponse({ error: "Invalid agent id" }, 400);
            const raw = (yield* request.json) as Record<string, unknown>;
            const input = yield* Schema.decodeUnknownEffect(J3UpdateAgentInput)({ ...raw, id });
            const agent = yield* agents.updateAgent(input);
            return jsonResponse({ agent });
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/agents/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/agents/");
            if (!id) return jsonResponse({ error: "Invalid agent id" }, 400);
            yield* agents.deleteAgent(id);
            return jsonResponse({ ok: true });
          }),
        ),
      ),

      // --- Phase 2: Unified Channels, Whispers, Subchats & Agent Deltas ---
      HttpRouter.add(
        "GET",
        "/api/j3/channels",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const rawKind = url.searchParams.get("kind");
            const parentChannelId = url.searchParams.get("parentChannelId") ?? undefined;
            const kind = rawKind
              ? yield* Schema.decodeUnknownEffect(J3ChannelKind)(rawKind)
              : undefined;
            const list = yield* channels.listChannels({
              ...(kind ? { kind } : {}),
              ...(parentChannelId ? { parentChannelId } : {}),
            });
            return jsonResponse({ channels: list });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3CreateChannelInput);
            const channel = yield* channels.createChannel(input);
            return jsonResponse({ channel }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/channels/:channelId/members",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/members");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const members = yield* channels.listMembers(channelId);
            return jsonResponse({ members });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:channelId/members",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/members");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const raw = (yield* request.json) as Record<string, unknown>;
            const input = yield* Schema.decodeUnknownEffect(J3AddChannelMemberInput)({
              ...raw,
              channelId,
            });
            const member = yield* channels.addMember(input);
            return jsonResponse({ member }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:channelId/join",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/join");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const channel = yield* channels.joinChannel(channelId);
            return jsonResponse({ channel });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:channelId/subchats",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const parentChannelId = parsePathSegment(
              url.pathname,
              "/api/j3/channels/",
              "/subchats",
            );
            if (!parentChannelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const raw = (yield* request.json) as Record<string, unknown>;
            const input = yield* Schema.decodeUnknownEffect(J3SpawnSubchatInput)({
              ...raw,
              parentChannelId,
            });
            const channel = yield* channels.spawnSubchat(input);
            return jsonResponse({ channel }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/channels/:channelId/messages",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/messages");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const viewerId = url.searchParams.get("viewerId") ?? undefined;
            const messages = yield* channels.listMessages(channelId, viewerId);
            return jsonResponse({ messages });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:channelId/messages",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/messages");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const raw = (yield* request.json) as Record<string, unknown>;
            const input = yield* Schema.decodeUnknownEffect(J3PostChannelMessageInput)({
              ...raw,
              channelId,
            });
            const result = yield* rooms.post(input);
            return jsonResponse(result, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/messages/:messageId/broadcast",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const messageId = parsePathSegment(url.pathname, "/api/j3/messages/", "/broadcast");
            if (!messageId) return jsonResponse({ error: "Invalid messageId" }, 400);
            const message = yield* channels.broadcastWhisper(messageId);
            return jsonResponse({ message });
          }),
        ),
      ),

      // --- Phase 2: Inbox & Activity Digest ---
      HttpRouter.add(
        "GET",
        "/api/j3/inbox",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const rawStatus = url.searchParams.get("status");
            const status = rawStatus
              ? yield* Schema.decodeUnknownEffect(J3InboxStatus)(rawStatus)
              : undefined;
            const items = yield* inbox.listInbox(status);
            return jsonResponse({ items });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/inbox",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3CreateInboxItemInput);
            const item = yield* inbox.pingUserInbox(input);
            return jsonResponse({ item }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/inbox/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/inbox/");
            if (!id) return jsonResponse({ error: "Invalid inbox id" }, 400);
            const raw = (yield* request.json) as { status?: unknown };
            const status = yield* Schema.decodeUnknownEffect(J3InboxStatus)(raw.status);
            const item = yield* inbox.setInboxStatus(id, status);
            return jsonResponse({ item });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/activity",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const rawLimit = url.searchParams.get("limit");
            const limit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
            const events = yield* inbox.listActivity(Number.isFinite(limit) ? limit : 50);
            return jsonResponse({ events });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/activity",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3RecordActivityInput);
            const event = yield* inbox.recordActivity(input);
            return jsonResponse({ event }, 201);
          }),
        ),
      ),

      // --- Phase 2: T3 Mobile Projection Endpoints ---
      HttpRouter.add(
        "GET",
        "/api/j3/mobile/inbox",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const projection = yield* mobile.projectInboxThread();
            return jsonResponse(projection);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/mobile/inbox/reply",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3MobileInboxReplyInput);
            const result = yield* mobile.replyToInboxFromMobile(input);
            return jsonResponse(result);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/mobile/inbound",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3MobileInboundInput);
            const result = yield* mobile.handleMobileInboundMessage(input.channelId, input.body);
            return jsonResponse(result, 201);
          }),
        ),
      ),

      // --- Phase 3: OptMem Binary-Tree Memory ---
      HttpRouter.add(
        "GET",
        "/api/j3/memory/:treeId/wake",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const treeId = parsePathSegment(url.pathname, "/api/j3/memory/", "/wake");
            if (!treeId) return jsonResponse({ error: "Invalid treeId" }, 400);
            const rawRecent = url.searchParams.get("recentCount");
            const recentCount = rawRecent ? Number.parseInt(rawRecent, 10) : 4;
            const result = yield* optMem.memoWake(
              treeId,
              Number.isFinite(recentCount) ? recentCount : 4,
            );
            return jsonResponse(result);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/memory/:treeId/note",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3OptMemNoteInput);
            const entry = yield* optMem.memoNote(input);
            return jsonResponse({ entry }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/memory/:treeId/nap",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3OptMemNapInput);
            const nodes = yield* optMem.memoNap(input);
            return jsonResponse({ nodes });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/memory/:treeId/recall",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const input = yield* readJsonBody(J3OptMemRecallInput);
            const entries = yield* optMem.memoRecall(input);
            return jsonResponse({ entries });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/memory/:treeId/zoom",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const treeId = parsePathSegment(url.pathname, "/api/j3/memory/", "/zoom");
            if (!treeId) return jsonResponse({ error: "Invalid treeId" }, 400);
            const lo = Number.parseInt(url.searchParams.get("lo") ?? "", 10);
            const hi = Number.parseInt(url.searchParams.get("hi") ?? "", 10);
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
              return jsonResponse({ error: "Invalid lo/hi range" }, 400);
            }
            const result = yield* optMem.memoZoom({ treeId, lo, hi });
            return jsonResponse(result);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/memory/:treeId/forget",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3OptMemForgetInput);
            const markedCount = yield* optMem.memoForget(input);
            return jsonResponse({ markedCount });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/memory/:treeId/nodes",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const treeId = parsePathSegment(url.pathname, "/api/j3/memory/", "/nodes");
            if (!treeId) return jsonResponse({ error: "Invalid treeId" }, 400);
            const nodes = yield* optMem.listNodes(treeId);
            return jsonResponse({ nodes });
          }),
        ),
      ),

      // --- Phase 3: Living Artifacts, ADRs & /distill ---
      HttpRouter.add(
        "GET",
        "/api/j3/artifacts",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = url.searchParams.get("channelId") ?? undefined;
            const rawKind = url.searchParams.get("kind");
            const kind = rawKind
              ? yield* Schema.decodeUnknownEffect(J3ArtifactKind)(rawKind)
              : undefined;
            const list = yield* artifacts.listArtifacts(channelId, kind);
            return jsonResponse({ artifacts: list });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/artifacts",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3CreateArtifactInput);
            const artifact = yield* artifacts.createArtifact(input);
            return jsonResponse({ artifact }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/artifacts/:idOrSlug",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const idOrSlug = parsePathSegment(url.pathname, "/api/j3/artifacts/");
            if (!idOrSlug) return jsonResponse({ error: "Invalid artifact id" }, 400);
            const artifact = yield* artifacts.getArtifact(idOrSlug);
            if (!artifact) return jsonResponse({ error: "Artifact not found" }, 404);
            return jsonResponse({ artifact });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/artifacts/:idOrSlug",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3PatchArtifactInput);
            const artifact = yield* artifacts.patchArtifact(input);
            return jsonResponse({ artifact });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/artifacts/:id/revisions",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/artifacts/", "/revisions");
            if (!id) return jsonResponse({ error: "Invalid artifact id" }, 400);
            const revisions = yield* artifacts.listRevisions(id);
            return jsonResponse({ revisions });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/artifacts/:idOrSlug/export",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const idOrSlug = parsePathSegment(url.pathname, "/api/j3/artifacts/", "/export");
            if (!idOrSlug) return jsonResponse({ error: "Invalid artifact id" }, 400);
            const body = yield* readJsonBody(
              Schema.Struct({ targetPath: Schema.optionalKey(Schema.String) }),
            );
            const result = yield* artifacts.exportArtifactToFile(idOrSlug, body.targetPath);
            return jsonResponse(result);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:id/distill",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3DistillChannelInput);
            const result = yield* artifacts.distillChannel(input);
            return jsonResponse(result, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/channels/:id/policy",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/policy");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const policy = yield* readJsonBody(J3DelegationPolicy);
            const channel = yield* channels.updateDelegationPolicy(channelId, policy);
            return jsonResponse({ channel });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/channels/:id/rename",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/rename");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const input = yield* readJsonBody(J3SelfRenameInput);
            const channel = yield* channels.selfRenameChannel(channelId, input.name);
            return jsonResponse({ channel });
          }),
        ),
      ),

      // --- Phase 3: Semantic Idea Boards ---
      HttpRouter.add(
        "GET",
        "/api/j3/boards",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const list = yield* boards.listBoards();
            return jsonResponse({ boards: list });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/boards/:boardId/layout",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const boardId = parsePathSegment(url.pathname, "/api/j3/boards/", "/layout");
            if (!boardId) return jsonResponse({ error: "Invalid boardId" }, 400);
            const layout = yield* boards.compileLayout(boardId);
            return jsonResponse(layout);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/boards/:boardId/nodes",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3BoardAddNodeInput);
            const node = yield* boards.addNode(input);
            return jsonResponse({ node }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/boards/nodes/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3BoardUpdateNodeInput);
            const node = yield* boards.updateNode(input);
            return jsonResponse({ node });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/boards/nodes/:id/pin",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3BoardPinPositionInput);
            const node = yield* boards.pinNodePosition(input);
            return jsonResponse({ node });
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/boards/nodes/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const id = parsePathSegment(url.pathname, "/api/j3/boards/nodes/");
            if (!id) return jsonResponse({ error: "Invalid node id" }, 400);
            yield* boards.removeNode(id);
            return jsonResponse({ ok: true });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/boards/:boardId/edges",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3BoardConnectInput);
            const edge = yield* boards.connect(input);
            return jsonResponse({ edge }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/boards/edges/:edgeId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const edgeId = parsePathSegment(url.pathname, "/api/j3/boards/edges/");
            if (!edgeId) return jsonResponse({ error: "Invalid edge id" }, 400);
            yield* boards.disconnect(edgeId);
            return jsonResponse({ ok: true });
          }),
        ),
      ),

      // --- Phase 3: Agent Todo Queue ---
      HttpRouter.add(
        "GET",
        "/api/j3/tasks",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = url.searchParams.get("channelId") ?? undefined;
            const rawStatus = url.searchParams.get("status");
            const status = rawStatus
              ? yield* Schema.decodeUnknownEffect(J3QueueTaskStatus)(rawStatus)
              : undefined;
            const list = yield* tasks.listTasks(channelId, status);
            return jsonResponse({ tasks: list });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/tasks",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3CreateQueueTaskInput);
            const task = yield* tasks.addTask(input);
            return jsonResponse({ task }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/tasks/:id/claim",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const idStr = parsePathSegment(url.pathname, "/api/j3/tasks/", "/claim");
            const id = idStr ? Number.parseInt(idStr, 10) : Number.NaN;
            if (!Number.isFinite(id)) return jsonResponse({ error: "Invalid task id" }, 400);
            const body = yield* readJsonBody(Schema.Struct({ agentId: Schema.String }));
            const task = yield* tasks.claimTask(id, body.agentId);
            return jsonResponse({ task });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/tasks/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3UpdateQueueTaskInput);
            const task = yield* tasks.updateTask(input);
            return jsonResponse({ task });
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/tasks/:id",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const idStr = parsePathSegment(url.pathname, "/api/j3/tasks/");
            const id = idStr ? Number.parseInt(idStr, 10) : Number.NaN;
            if (!Number.isFinite(id)) return jsonResponse({ error: "Invalid task id" }, 400);
            yield* tasks.removeTask(id);
            return jsonResponse({ ok: true });
          }),
        ),
      ),

      // --- Phase 3: Working Set & Universal Refs ---
      HttpRouter.add(
        "GET",
        "/api/j3/channels/:id/working-set",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/working-set");
            if (!channelId) return jsonResponse({ error: "Invalid channelId" }, 400);
            const items = yield* refGraph.listWorkingSet(channelId);
            return jsonResponse({ items });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:id/working-set",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3WorkingSetPinInput);
            const item = yield* refGraph.pinToWorkingSet(input);
            return jsonResponse({ item }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/channels/:id/working-set",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const channelId = parsePathSegment(url.pathname, "/api/j3/channels/", "/working-set");
            const refUri = url.searchParams.get("refUri");
            if (!channelId || !refUri) {
              return jsonResponse({ error: "Missing channelId or refUri" }, 400);
            }
            yield* refGraph.unpinFromWorkingSet(channelId, refUri);
            return jsonResponse({ ok: true });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/refs/backlinks",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const refUri = url.searchParams.get("refUri");
            if (!refUri) return jsonResponse({ error: "Missing refUri" }, 400);
            const links = yield* refGraph.getBacklinks(refUri);
            return jsonResponse({ links });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/refs/links",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3EntityLinkInput);
            const link = yield* refGraph.addLink(input);
            return jsonResponse({ link }, 201);
          }),
        ),
      ),
    );
  }),
);

const coreServicesLayer = Layer.mergeAll(
  ScratchChannelService.layer,
  UsageResetQueueService.layer,
  AgentRegistryService.layer,
  InboxActivityService.layer,
  OptMemService.layer,
  RefGraphService.layer,
).pipe(Layer.provide(J3Database.layerConfig));

const dependentServicesLayer = Layer.mergeAll(
  ChannelOrchestratorService.layer,
  ArtifactService.layer,
  SemanticBoardService.layer,
  QueueService.layer,
).pipe(Layer.provideMerge(coreServicesLayer), Layer.provide(J3Database.layerConfig));

/** One instance for the HTTP routes and the MCP tools: rooms track in memory who is answering. */
export const layerServices = Layer.merge(MobileProjectionService.layer, RoomService.layer).pipe(
  Layer.provideMerge(dependentServicesLayer),
  Layer.provide(J3Database.layerConfig),
);

export const layer = routesLayer.pipe(Layer.provide(layerServices));
