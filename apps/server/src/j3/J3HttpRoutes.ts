// oxlint-disable unicorn/require-post-message-target-origin t3code/no-low-value-comments t3code/prefer-effect-fn t3code/no-inline-schema-compile effecttsgo/any-unknown-in-error-context effecttsgo/effect-fn-opportunity effecttsgo/node-builtin-import effecttsgo/prefer-typed-schema-decoder -- pre-existing J3 HTTP routes; incremental cleanup tracked separately.
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import {
  HttpClient,
  HttpClientRequest,
  HttpMethod,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  HttpServerRespondable,
} from "effect/http";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  J3_CLIENT_CAPABILITY,
  J3AddChannelMemberInput,
  J3AgentPermissions,
  J3ArtifactKind,
  J3BoardAddNodeInput,
  J3BoardConnectInput,
  J3BoardPinPositionInput,
  J3BoardUpdateNodeInput,
  J3ChannelKind,
  J3CreateAgentInput,
  J3CreateArtifactInput,
  J3CreateChannelInput,
  J3CreateGraphInput,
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
  J3ResolveGraphApprovalInput,
  J3RunGraphInput,
  J3SelfRenameInput,
  J3SpawnSubchatInput,
  J3UpdateAgentInput,
  J3UpdateGraphInput,
  J3UpdateQueuedMessageInput,
  J3UpdateQueueTaskInput,
  J3WorkingSetPinInput,
  MessageId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentNotFound,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentRegistryService from "./AgentRegistryService.ts";
import * as ArtifactService from "./ArtifactService.ts";
import * as ChannelOrchestratorService from "./ChannelOrchestratorService.ts";
import * as GraphService from "./GraphService.ts";
import * as HeadlessVerifyService from "./HeadlessVerifyService.ts";
import * as InboxActivityService from "./InboxActivityService.ts";
import * as MobileProjectionService from "./MobileProjectionService.ts";
import * as OptMemService from "./OptMemService.ts";
import * as PluginRegistryService from "./PluginRegistryService.ts";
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

const parseByteRange = (
  header: string,
  total: number,
): { readonly start: number; readonly end: number } | null => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return null;
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (rawStart === "" && rawEnd === "") return null;
  if (total <= 0) return null;
  let start: number;
  let end: number;
  if (rawStart === "") {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    start = Math.max(0, total - suffixLength);
    end = total - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    if (!Number.isFinite(start) || start < 0 || start >= total) return null;
    end = rawEnd === "" ? total - 1 : Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(end)) return null;
    end = Math.min(end, total - 1);
  }
  if (start > end) return null;
  return { start, end };
};

const pathSegment = (prefix: string, suffix = "") =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://localhost");
    const segment = parsePathSegment(pathname, prefix, suffix);
    return segment ?? (yield* new J3OperationError({ message: `Invalid path: ${pathname}` }));
  });

const PATH_ID_MISMATCH_ERROR = "Path ID does not match body ID";

const readJsonObject = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const raw = yield* request.json;
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
});

const bodyIdConflicts = (
  raw: Record<string, unknown>,
  pathId: string,
  bodyIdKeys: ReadonlyArray<string>,
): boolean =>
  bodyIdKeys.some((key) => {
    const value = raw[key];
    if (typeof value !== "string" && typeof value !== "number") return false;
    const id = typeof value === "number" ? String(value) : value.trim();
    return id.length > 0 && id !== pathId;
  });

const readBodyWithPathId = (pathId: string, bodyIdKeys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const raw = yield* readJsonObject;
    if (bodyIdConflicts(raw, pathId, bodyIdKeys)) {
      return yield* new J3OperationError({ message: PATH_ID_MISMATCH_ERROR });
    }
    return raw;
  });

const isoString = (value: DateTime.Utc | string | null): string | null => {
  if (value === null) return null;
  return typeof value === "string" ? value : DateTime.formatIso(value);
};

const shellStatus = (shell: {
  readonly archivedAt: unknown;
  readonly activeRunId: unknown;
}): "archived" | "running" | "idle" =>
  shell.archivedAt ? "archived" : shell.activeRunId ? "running" : "idle";

const resolveAgentTarget = (agentIdOrHandle: string) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const agents = yield* AgentRegistryService.AgentRegistryService;
    const clean = agentIdOrHandle.replace(/^@+/, "").trim();
    const directShell =
      clean.length === 0
        ? null
        : yield* threads
            .getThreadShell(ThreadId.make(clean))
            .pipe(Effect.orElseSucceed(() => null));
    const allAgents = yield* agents.listAgents();
    const byId = allAgents.find((candidate) => candidate.id === clean) ?? null;
    if (directShell !== null) return { shell: directShell, agent: byId };
    const wanted = AgentRegistryService.normalizeAgentHandle(agentIdOrHandle);
    const matched = allAgents.find(
      (candidate) => AgentRegistryService.normalizeAgentHandle(candidate.name) === wanted,
    );
    if (matched === undefined) {
      return yield* failEnvironmentNotFound("thread_not_found");
    }
    const shell = yield* threads
      .getThreadShell(ThreadId.make(matched.id))
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return yield* failEnvironmentNotFound("thread_not_found");
    return { shell, agent: matched };
  });

const VerifyActionSchema = Schema.Struct({
  click: Schema.optionalKey(TrimmedNonEmptyString),
  fill: Schema.optionalKey(
    Schema.Struct({
      selector: TrimmedNonEmptyString,
      value: Schema.String,
    }),
  ),
  waitMs: Schema.optionalKey(Schema.Number),
});

const VerifyRequestSchema = Schema.Struct({
  target: Schema.Literals(["plugin", "artifact", "url"]),
  idOrUrl: TrimmedNonEmptyString,
  projectId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
  theme: Schema.optionalKey(Schema.Literals(["dark", "light"])),
  waitMs: Schema.optionalKey(Schema.Number),
  actions: Schema.optionalKey(Schema.Array(VerifyActionSchema)),
});

const SendAgentMessageSchema = Schema.Struct({
  text: TrimmedNonEmptyString,
  mode: Schema.optionalKey(Schema.Literals(["queue", "steer", "auto"])),
  wait: Schema.optionalKey(Schema.Boolean),
  timeoutMs: Schema.optionalKey(Schema.Number),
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
    const graphs = yield* GraphService.GraphService;
    const plugins = yield* PluginRegistryService.PluginRegistryService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const headlessVerify = yield* HeadlessVerifyService.HeadlessVerifyService;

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
            const raw = yield* readBodyWithPathId(threadId, ["threadId", "id"]);
            const policy = yield* Schema.decodeUnknownEffect(J3DelegationPolicy)(raw);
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
        "GET",
        "/api/j3/defaults/permissions",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const config = yield* rooms.getDefaultAgentConfig();
            return jsonResponse({
              permissions: config.permissions,
              delegation: config.delegation,
            });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/defaults/permissions",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(
              Schema.Struct({
                permissions: Schema.optionalKey(J3AgentPermissions),
                delegation: Schema.optionalKey(J3DelegationPolicy),
              }),
            );
            const config = yield* rooms.setDefaultAgentConfig(input);
            return jsonResponse({
              permissions: config.permissions,
              delegation: config.delegation,
            });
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
            const raw = yield* readBodyWithPathId(threadId, ["threadId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ body: TrimmedNonEmptyString }),
            )(raw);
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
            const raw = yield* readBodyWithPathId(threadId, ["threadId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ wakeBody: Schema.optionalKey(Schema.String) }),
            )(raw);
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
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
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
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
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
            const raw = yield* readBodyWithPathId(id, ["id"]);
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
            const raw = yield* readBodyWithPathId(id, ["id"]);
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

      // --- Decoupled Headless Agent REST API ---
      HttpRouter.add(
        "GET",
        "/api/j3/health",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const snapshot = yield* rooms.snapshot();
            const activeAgentIds = [
              ...new Set(
                [...snapshot.rooms, ...(snapshot.subagentRooms ?? [])].flatMap(
                  (room) => room.thinkingBotIds,
                ),
              ),
            ];
            return jsonResponse({
              ok: true,
              uptimeSec: Math.floor(process.uptime()),
              botsCount: snapshot.bots.length,
              roomsCount: snapshot.rooms.length,
              subagentRoomsCount: (snapshot.subagentRooms ?? []).length,
              activeAgentIds,
            });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/agents/:agentId/status",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const agentId = parsePathSegment(url.pathname, "/api/j3/agents/", "/status");
            if (!agentId) return jsonResponse({ error: "Invalid agent id" }, 400);
            const { shell, agent } = yield* resolveAgentTarget(agentId);
            return jsonResponse({
              agentId: String(shell.id),
              name: agent?.name ?? shell.title,
              title: shell.title,
              projectId: String(shell.projectId),
              status: shellStatus(shell),
              activeRunId: shell.activeRunId === null ? null : String(shell.activeRunId),
              latestRunId: shell.latestRunId === null ? null : String(shell.latestRunId),
              archivedAt: isoString(shell.archivedAt),
            });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/agents/:agentId/messages",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const agentId = parsePathSegment(url.pathname, "/api/j3/agents/", "/messages");
            if (!agentId) return jsonResponse({ error: "Invalid agent id" }, 400);
            const rawLimit = url.searchParams.get("limit");
            const parsedLimit = rawLimit === null ? 50 : Number.parseInt(rawLimit, 10);
            const limit = Number.isFinite(parsedLimit)
              ? Math.min(200, Math.max(1, parsedLimit))
              : 50;
            const { shell } = yield* resolveAgentTarget(agentId);
            const records = yield* threads.getProjectThreadRecords(
              { projectId: shell.projectId, threadId: shell.id },
              ["messages"],
            );
            return jsonResponse({
              agentId: String(shell.id),
              title: shell.title,
              status: shellStatus(shell),
              messages: records.messages.slice(-limit).map((message) => ({
                id: String(message.id),
                role: message.role,
                text: message.text,
                createdAt: isoString(message.createdAt),
              })),
            });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/agents/:agentId/send",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const agentId = parsePathSegment(url.pathname, "/api/j3/agents/", "/send");
            if (!agentId) return jsonResponse({ error: "Invalid agent id" }, 400);
            const input = yield* readJsonBody(SendAgentMessageSchema);
            const { shell } = yield* resolveAgentTarget(agentId);
            const sent = yield* threads.sendToThread({
              projectId: shell.projectId,
              threadId: shell.id,
              commandId: CommandId.make("j3-api:" + NodeCrypto.randomUUID()),
              messageId: MessageId.make(NodeCrypto.randomUUID()),
              text: input.text,
              attachments: [],
              mode: input.mode ?? "queue",
              createdBy: "user",
              creationSource: "server",
            });
            if (input.wait !== true) {
              return jsonResponse({
                agentId: String(shell.id),
                runId: String(sent.run.id),
                status: "queued",
              });
            }
            const timeoutMs = Math.min(600_000, Math.max(1_000, input.timeoutMs ?? 120_000));
            const waited = yield* threads.waitForThread({
              projectId: shell.projectId,
              threadId: shell.id,
              runId: sent.run.id,
              timeoutMs,
            });
            const records = yield* threads.getProjectThreadRecords(
              { projectId: shell.projectId, threadId: shell.id },
              ["messages"],
              { runIds: [sent.run.id] },
            );
            const runAssistant = records.messages.filter(
              (message) =>
                message.role === "assistant" && String(message.runId) === String(sent.run.id),
            );
            const fallbackAssistant = records.messages.filter(
              (message) => message.role === "assistant",
            );
            const latestAssistant =
              (runAssistant.length > 0 ? runAssistant : fallbackAssistant).at(-1) ?? null;
            return jsonResponse({
              agentId: String(shell.id),
              runId: String(sent.run.id),
              status: waited.run?.status ?? "unknown",
              timedOut: waited.timedOut,
              reply: latestAssistant?.text ?? null,
            });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/verify",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const body = yield* readJsonBody(VerifyRequestSchema);
            const result = yield* headlessVerify.verify(body);
            return jsonResponse({ result });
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
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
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
            const channel = yield* channels.joinChannelAsUser(channelId);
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
            const raw = yield* readBodyWithPathId(parentChannelId, [
              "parentChannelId",
              "channelId",
              "id",
            ]);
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
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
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
            const raw = yield* readBodyWithPathId(id, ["id"]);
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
            const treeId = yield* pathSegment("/api/j3/memory/", "/note");
            const raw = yield* readBodyWithPathId(treeId, ["treeId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3OptMemNoteInput)({
              ...raw,
              treeId,
            });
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
            const treeId = yield* pathSegment("/api/j3/memory/", "/nap");
            const raw = yield* readBodyWithPathId(treeId, ["treeId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3OptMemNapInput)({
              ...raw,
              treeId,
            });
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
            const treeId = yield* pathSegment("/api/j3/memory/", "/recall");
            const raw = yield* readBodyWithPathId(treeId, ["treeId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3OptMemRecallInput)({
              ...raw,
              treeId,
            });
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
            const treeId = yield* pathSegment("/api/j3/memory/", "/forget");
            const raw = yield* readBodyWithPathId(treeId, ["treeId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3OptMemForgetInput)({
              ...raw,
              treeId,
            });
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
            const idOrSlug = yield* pathSegment("/api/j3/artifacts/");
            const raw = yield* readBodyWithPathId(idOrSlug, ["idOrSlug", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3PatchArtifactInput)({
              ...raw,
              idOrSlug,
            });
            const artifact = yield* artifacts.patchArtifact(input);
            return jsonResponse({ artifact });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/artifacts/:idOrSlug/state",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const idOrSlug = parsePathSegment(url.pathname, "/api/j3/artifacts/", "/state");
            if (!idOrSlug) return jsonResponse({ error: "Invalid artifact id" }, 400);
            const state = yield* artifacts.getArtifactState(idOrSlug);
            return jsonResponse({ state });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/artifacts/:idOrSlug/state",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const idOrSlug = parsePathSegment(url.pathname, "/api/j3/artifacts/", "/state");
            if (!idOrSlug) return jsonResponse({ error: "Invalid artifact id" }, 400);
            const raw = yield* readBodyWithPathId(idOrSlug, ["idOrSlug", "id"]);
            const patchValue = raw.patch;
            const patch =
              patchValue !== null && typeof patchValue === "object" && !Array.isArray(patchValue)
                ? (patchValue as Record<string, unknown>)
                : undefined;
            const state = yield* artifacts.patchArtifactState(idOrSlug, {
              ...(patch !== undefined ? { patch } : {}),
              ...("event" in raw ? { event: raw.event } : {}),
            });
            return jsonResponse({ state });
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
            const raw = yield* readBodyWithPathId(idOrSlug, ["idOrSlug", "id"]);
            const body = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ targetPath: Schema.optionalKey(Schema.String) }),
            )(raw);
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
            const channelId = yield* pathSegment("/api/j3/channels/", "/distill");
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3DistillChannelInput)({
              ...raw,
              channelId,
            });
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
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
            const policy = yield* Schema.decodeUnknownEffect(J3DelegationPolicy)(raw);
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
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3SelfRenameInput)(raw);
            const channel = yield* channels.selfRenameChannel(channelId, input.name);
            return jsonResponse({ channel });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/channels/:channelId/project",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const channelId = yield* pathSegment("/api/j3/channels/", "/project");
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ projectId: Schema.NullOr(TrimmedNonEmptyString) }),
            )(raw);
            const channel = yield* channels.moveChannelProject(channelId, input.projectId);
            return jsonResponse({ channel });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/channels/:channelId/archive",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const channelId = yield* pathSegment("/api/j3/channels/", "/archive");
            const raw = yield* readJsonObject.pipe(
              Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
            );
            if (bodyIdConflicts(raw, channelId, ["channelId", "id"])) {
              return yield* new J3OperationError({ message: PATH_ID_MISMATCH_ERROR });
            }
            const input = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ archived: Schema.optionalKey(Schema.Boolean) }),
            )(raw);
            const channel = yield* channels.setChannelArchived(channelId, input.archived ?? true);
            return jsonResponse({ channel });
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/channels/:channelId/auto-archive",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const channelId = yield* pathSegment("/api/j3/channels/", "/auto-archive");
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ hours: Schema.NullOr(Schema.Number) }),
            )(raw);
            const channel = yield* channels.setChannelAutoArchiveHours(channelId, input.hours);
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
            const boardId = yield* pathSegment("/api/j3/boards/", "/nodes");
            const raw = yield* readBodyWithPathId(boardId, ["boardId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3BoardAddNodeInput)({
              ...raw,
              boardId,
            });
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
            const id = yield* pathSegment("/api/j3/boards/nodes/");
            const raw = yield* readBodyWithPathId(id, ["id"]);
            const input = yield* Schema.decodeUnknownEffect(J3BoardUpdateNodeInput)({
              ...raw,
              id,
            });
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
            const id = yield* pathSegment("/api/j3/boards/nodes/", "/pin");
            const raw = yield* readBodyWithPathId(id, ["id"]);
            const input = yield* Schema.decodeUnknownEffect(J3BoardPinPositionInput)({
              ...raw,
              id,
            });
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
            const boardId = yield* pathSegment("/api/j3/boards/", "/edges");
            const raw = yield* readBodyWithPathId(boardId, ["boardId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3BoardConnectInput)({
              ...raw,
              boardId,
            });
            const edge = yield* boards.connect(input);
            return jsonResponse({ edge }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/boards/edges/:edgeId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const edgeId = yield* pathSegment("/api/j3/boards/edges/");
            const raw = yield* readBodyWithPathId(edgeId, ["edgeId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ label: Schema.NullOr(Schema.String) }),
            )(raw);
            const edge = yield* boards.updateEdge({ id: edgeId, label: input.label });
            return jsonResponse({ edge });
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
            const raw = yield* readBodyWithPathId(String(id), ["id"]);
            const body = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ agentId: Schema.String }),
            )(raw);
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
            const idStr = yield* pathSegment("/api/j3/tasks/");
            const id = Number.parseInt(idStr, 10);
            if (!Number.isFinite(id)) return jsonResponse({ error: "Invalid task id" }, 400);
            const raw = yield* readBodyWithPathId(String(id), ["id"]);
            const input = yield* Schema.decodeUnknownEffect(J3UpdateQueueTaskInput)({
              ...raw,
              id,
            });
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
            const channelId = yield* pathSegment("/api/j3/channels/", "/working-set");
            const raw = yield* readBodyWithPathId(channelId, ["channelId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3WorkingSetPinInput)({
              ...raw,
              channelId,
            });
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

      // --- Programmatic Graphs & Routines ---
      HttpRouter.add(
        "GET",
        "/api/j3/graphs",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const agentId = url.searchParams.get("agentId") ?? undefined;
            const projectId = url.searchParams.get("projectId") ?? undefined;
            const list = yield* graphs.listGraphs({
              ...(agentId ? { agentId } : {}),
              ...(projectId ? { projectId } : {}),
            });
            return jsonResponse({ graphs: list });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/graphs",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const input = yield* readJsonBody(J3CreateGraphInput);
            const graph = yield* graphs.createGraph(input);
            return jsonResponse({ graph }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "PATCH",
        "/api/j3/graphs/:graphId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const graphId = parsePathSegment(url.pathname, "/api/j3/graphs/");
            if (!graphId) return jsonResponse({ error: "Invalid graphId" }, 400);
            const raw = yield* readBodyWithPathId(graphId, ["graphId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3UpdateGraphInput)({
              ...raw,
              id: graphId,
            });
            const { id: _id, ...patch } = input;
            const graph = yield* graphs.updateGraph(graphId, patch);
            return jsonResponse({ graph });
          }),
        ),
      ),
      HttpRouter.add(
        "DELETE",
        "/api/j3/graphs/:graphId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const graphId = parsePathSegment(url.pathname, "/api/j3/graphs/");
            if (!graphId) return jsonResponse({ error: "Invalid graphId" }, 400);
            yield* graphs.deleteGraph(graphId);
            return jsonResponse({ ok: true });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/graphs/:graphId/run",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const graphId = parsePathSegment(url.pathname, "/api/j3/graphs/", "/run");
            if (!graphId) return jsonResponse({ error: "Invalid graphId" }, 400);
            const raw = yield* readBodyWithPathId(graphId, ["graphId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3RunGraphInput)(raw);
            const run = yield* graphs.runGraph(graphId, input);
            return jsonResponse({ run }, 201);
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/graphs/:graphId/runs",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const graphId = parsePathSegment(url.pathname, "/api/j3/graphs/", "/runs");
            if (!graphId) return jsonResponse({ error: "Invalid graphId" }, 400);
            const rawLimit = url.searchParams.get("limit");
            const limit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
            const runs = yield* graphs.listRuns(graphId, Number.isFinite(limit) ? limit : 50);
            return jsonResponse({ runs });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/graphs/runs/:runId",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const runId = parsePathSegment(url.pathname, "/api/j3/graphs/runs/");
            if (!runId) return jsonResponse({ error: "Invalid runId" }, 400);
            const run = yield* graphs.getRun(runId);
            if (!run) return jsonResponse({ error: "Graph run not found" }, 404);
            return jsonResponse({ run });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/graph-runs/:runId/approve",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const runId = parsePathSegment(url.pathname, "/api/j3/graph-runs/", "/approve");
            if (!runId) return jsonResponse({ error: "Invalid runId" }, 400);
            const raw = yield* readBodyWithPathId(runId, ["runId", "id"]);
            const input = yield* Schema.decodeUnknownEffect(J3ResolveGraphApprovalInput)(raw);
            const run = yield* graphs.resolveApproval(
              runId,
              input.nodeId,
              input.decision,
              input.note,
            );
            return jsonResponse({ run });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/plugins",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const rawProjectId = url.searchParams.get("projectId");
            const installed = yield* plugins.listPlugins(
              rawProjectId === null ? undefined : { projectId: rawProjectId || null },
            );
            return jsonResponse({ plugins: installed });
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/api/j3/plugins/reload",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationOperateScope);
            return jsonResponse({ plugins: yield* plugins.reload() });
          }),
        ),
      ),
      HttpRouter.add(
        "GET",
        "/api/j3/plugins/:pluginId/assets/*",
        handleRoute(
          Effect.gen(function* () {
            yield* authenticate(AuthOrchestrationReadScope);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const url = new URL(request.url, "http://localhost");
            const match = /^\/api\/j3\/plugins\/([^/]+)\/assets\/(.*)$/.exec(url.pathname);
            const rawPluginId = match?.[1];
            const rawAssetPath = match?.[2];
            if (!rawPluginId || !rawAssetPath) {
              return jsonResponse({ error: "Invalid plugin asset path" }, 400);
            }
            const pluginId = decodeURIComponent(rawPluginId);
            const rawProjectId = url.searchParams.get("projectId");
            const projectId = rawProjectId === null ? undefined : rawProjectId || null;
            const asset = yield* plugins.readPluginAsset(pluginId, rawAssetPath, projectId);
            if (asset.contentType.startsWith("text/html")) {
              return HttpServerResponse.uint8Array(asset.bytes, {
                contentType: asset.contentType,
                headers: { "Cache-Control": "no-cache" },
              });
            }
            const total = asset.bytes.byteLength;
            const rangeHeader = request.headers["range"];
            if (rangeHeader !== undefined && rangeHeader.trim() !== "") {
              const range = parseByteRange(rangeHeader, total);
              if (range === null) {
                return HttpServerResponse.uint8Array(new Uint8Array(), {
                  status: 416,
                  headers: {
                    "Accept-Ranges": "bytes",
                    "Content-Range": `bytes */${total}`,
                    "Cache-Control": "no-cache",
                  },
                });
              }
              const slice = asset.bytes.slice(range.start, range.end + 1);
              return HttpServerResponse.uint8Array(slice, {
                status: 206,
                contentType: asset.contentType,
                headers: {
                  "Accept-Ranges": "bytes",
                  "Cache-Control": "no-cache",
                  "Content-Range": `bytes ${range.start}-${range.end}/${total}`,
                  "Content-Length": String(slice.byteLength),
                },
              });
            }
            return HttpServerResponse.uint8Array(asset.bytes, {
              contentType: asset.contentType,
              headers: {
                "Accept-Ranges": "bytes",
                "Cache-Control": "no-cache",
                "Content-Length": String(total),
              },
            });
          }),
        ),
      ),
      HttpRouter.add(
        "*",
        "/api/j3/plugins/:pluginId/proxy/*",
        handleRoute(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const method = request.method;
            const allowedMethod =
              method === "GET" ||
              method === "POST" ||
              method === "PUT" ||
              method === "PATCH" ||
              method === "DELETE";
            if (!allowedMethod || !HttpMethod.isHttpMethod(method)) {
              return jsonResponse({ error: `Method not allowed: ${method}` }, 405);
            }
            yield* authenticate(
              method === "GET" ? AuthOrchestrationReadScope : AuthOrchestrationOperateScope,
            );
            const url = new URL(request.url, "http://localhost");
            const match = /^\/api\/j3\/plugins\/([^/]+)\/proxy(?:\/(.*))?$/.exec(url.pathname);
            const rawPluginId = match?.[1];
            if (!rawPluginId) {
              return jsonResponse({ error: "Invalid plugin proxy path" }, 400);
            }
            const pluginId = decodeURIComponent(rawPluginId);
            const subpath = (match?.[2] ?? "")
              .split("/")
              .filter((segment) => segment.length > 0)
              .map((segment) => decodeURIComponent(segment))
              .join("/");
            const rawProjectId = url.searchParams.get("projectId");
            const projectId = rawProjectId === null ? undefined : rawProjectId || null;
            const plugin = yield* plugins.getPlugin(pluginId, projectId);
            if (!plugin) {
              return jsonResponse({ error: `Plugin not found: ${pluginId}` }, 404);
            }
            if (!plugin.backendUrl) {
              return jsonResponse({ error: `Plugin ${pluginId} has no backendUrl` }, 404);
            }
            const base = plugin.backendUrl.replace(/\/+$/, "");
            const upstreamParams = new URLSearchParams(url.searchParams);
            upstreamParams.delete("projectId");
            const upstreamQuery = upstreamParams.toString();
            const upstreamUrl = `${base}/${subpath}${upstreamQuery.length > 0 ? `?${upstreamQuery}` : ""}`;
            const headers: Record<string, string> = {};
            const droppedHeaders = new Set([
              "host",
              "connection",
              "upgrade",
              "content-length",
              "accept-encoding",
              "cookie",
              "authorization",
              "dpop",
              "x-client-capabilities",
              "origin",
              "referer",
            ]);
            for (const [name, value] of Object.entries(request.headers)) {
              const lower = name.toLowerCase();
              if (value === undefined || droppedHeaders.has(lower)) continue;
              headers[lower] = value;
            }
            const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);
            const sendBody = method !== "GET";
            const upstreamRequest = HttpClientRequest.make(method)(upstreamUrl).pipe(
              HttpClientRequest.setHeaders(headers),
              sendBody
                ? HttpClientRequest.bodyStream(request.stream, {
                    contentType: request.headers["content-type"],
                  })
                : (self) => self,
            );
            return yield* httpClient.execute(upstreamRequest).pipe(
              Effect.map((response) => {
                const responseHeaders: Record<string, string> = {};
                for (const [name, value] of Object.entries(response.headers)) {
                  if (value === undefined) continue;
                  if (
                    name === "content-encoding" ||
                    name === "transfer-encoding" ||
                    name === "connection" ||
                    name === "set-cookie" ||
                    name === "clear-site-data" ||
                    name === "content-length"
                  ) {
                    continue;
                  }
                  responseHeaders[name] = value;
                }
                responseHeaders["cache-control"] = "no-store";
                responseHeaders["x-content-type-options"] = "nosniff";
                return HttpServerResponse.stream(response.stream, {
                  status: response.status,
                  headers: responseHeaders,
                  ...(responseHeaders["content-type"]
                    ? { contentType: responseHeaders["content-type"] }
                    : {}),
                });
              }),
              Effect.catchCause((cause) =>
                Effect.succeed(
                  jsonResponse(
                    {
                      error: `Plugin backend unreachable: ${Cause.pretty(cause).slice(0, 200)}`,
                    },
                    502,
                  ),
                ),
              ),
            );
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

const graphServicesLayer = Layer.mergeAll(
  MobileProjectionService.layer,
  RoomService.layer,
  GraphService.layer,
).pipe(Layer.provideMerge(dependentServicesLayer), Layer.provide(J3Database.layerConfig));

const graphSchedulerLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const graphs = yield* GraphService.GraphService;
    yield* graphs.startScheduler();
  }),
).pipe(Layer.provide(graphServicesLayer));

const headlessVerifyLayer = HeadlessVerifyService.layer.pipe(
  Layer.provideMerge(PluginRegistryService.layer),
  Layer.provide(graphServicesLayer),
);

/** One instance for the HTTP routes and the MCP tools: rooms track in memory who is answering. */
export const layerServices = Layer.mergeAll(
  graphServicesLayer,
  graphSchedulerLayer,
  PluginRegistryService.layer,
  headlessVerifyLayer,
);

export const layer = routesLayer.pipe(Layer.provide(layerServices));
