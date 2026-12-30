/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { EnvironmentId, J3Artifact, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { memo, useState } from "react";
import { FolderCodeIcon, HashIcon, RobotIcon, UserIcon } from "~/classicIcons";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { RelativeTime } from "~/components/RelativeTime";
import { ThreadHoverCard, ThreadHoverCardTrigger } from "~/components/ThreadHoverCard";
import { cn } from "~/lib/utils";
import { projectIconColorClassName } from "~/projectIconColors";
import { deriveProjectIdentity } from "~/projectIdentity";
import { readProject, readProjects, readThreadShell } from "~/state/entities";
import { j3Api } from "./j3Api";
import { useJ3Workspace } from "./j3Store";
import { parseJ3InlineHref } from "./j3MarkdownRefs";
import { openJ3Ref } from "./plugins/J3PluginSurface";
import { pluginForRef } from "./plugins/types";
import { roomName } from "./roomName";

const ARTIFACT_PREVIEW_TTL_MS = 30_000;
const artifactPreviewCache = new Map<
  string,
  { readonly artifact: J3Artifact | null; readonly fetchedAt: number }
>();

function foldDiacritics(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

export function matchesUserPingHandle(handle: string, userHandle: string | undefined): boolean {
  const lower = handle.toLowerCase();
  if (lower === "user") return true;
  if (!userHandle) return false;
  const target = userHandle.trim().replace(/^@+/, "");
  if (!target) return false;
  return lower === target.toLowerCase() || foldDiacritics(handle) === foldDiacritics(target);
}

export function slugifyProjectName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function findProjectBySlug(slug: string | null): EnvironmentProject | null {
  if (!slug) return null;
  const target = slug.toLowerCase();
  return (
    readProjects().find(
      (p) =>
        !p.isScratch &&
        (p.id.toLowerCase() === target ||
          slugifyProjectName(p.title) === target ||
          p.title.toLowerCase() === target),
    ) ?? null
  );
}

export function projectAccentColorClass(project: EnvironmentProject | null): string {
  if (!project) return "text-primary";
  const override = project.projectIcon;
  const color =
    override && (override.kind === "monogram" || override.kind === "lucide")
      ? override.color
      : deriveProjectIdentity(project.title).color;
  return projectIconColorClassName(color);
}

function resolveProjectForBot(
  botId: string | undefined,
  envId: EnvironmentId | undefined,
  explicitProjectSlug: string | null,
): EnvironmentProject | null {
  const explicit = findProjectBySlug(explicitProjectSlug);
  if (explicit) return explicit;
  if (!botId || !envId) return null;
  const shell = readThreadShell(scopeThreadRef(envId, botId as ThreadId));
  if (!shell) return null;
  const candidate = readProject(scopeProjectRef(shell.environmentId, shell.projectId));
  return candidate && !candidate.isScratch ? candidate : null;
}

const REF_KIND_LABEL: Record<string, string> = {
  art: "Artifact",
  adr: "Decision",
  board: "Idea board",
  node: "Board node",
  task: "Queue task",
  mem: "Memory note",
  xray: "Context X-Ray",
};

function refScheme(refUri: string): string {
  const idx = refUri.indexOf(":");
  return idx === -1 ? "" : refUri.slice(0, idx);
}

function refBody(refUri: string): string {
  const idx = refUri.indexOf(":");
  return idx === -1 ? refUri : refUri.slice(idx + 1);
}

/** Strips raw URI prefixes like `art:` / `task:` when the label is just the bare URI. */
function displayLabelForPluginRef(refUri: string, rawLabel: string): string {
  const trimmed = rawLabel.trim();
  if (trimmed !== refUri && trimmed !== "") return trimmed;
  const scheme = refScheme(refUri);
  const body = refBody(refUri);
  if (scheme === "task" || scheme === "mem") return `#${body}`;
  if (scheme === "board" && (body.startsWith("board_chan_") || body.startsWith("board_thread_"))) {
    return "Idea board";
  }
  return body;
}

function excerptMarkdown(content: string): string {
  const lines = content
    .split("\n")
    .map((line) => line.replace(/^#{1,6}\s+/, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("```"));
  const joined = lines.slice(0, 3).join(" ");
  return joined.length > 170 ? `${joined.slice(0, 167)}...` : joined;
}

const J3PluginRefChip = memo(function J3PluginRefChip(props: {
  readonly refUri: string;
  readonly label: string;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onOpenJ3Ref: ((refUri: string) => void) | undefined;
}) {
  const scheme = refScheme(props.refUri);
  const body = refBody(props.refUri);
  const isArtifactLike = scheme === "art" || scheme === "adr";
  const [previewArtifact, setPreviewArtifact] = useState<J3Artifact | null>(() =>
    isArtifactLike ? (artifactPreviewCache.get(body)?.artifact ?? null) : null,
  );

  const loadArtifactPreview = () => {
    if (!isArtifactLike) return;
    const cached = artifactPreviewCache.get(body);
    if (cached && Date.now() - cached.fetchedAt < ARTIFACT_PREVIEW_TTL_MS) {
      if (cached.artifact !== previewArtifact) setPreviewArtifact(cached.artifact);
      return;
    }
    void j3Api
      .getArtifact(body)
      .then((artifact) => {
        artifactPreviewCache.set(body, { artifact, fetchedAt: Date.now() });
        setPreviewArtifact(artifact);
      })
      .catch(() => {
        artifactPreviewCache.set(body, { artifact: null, fetchedAt: Date.now() });
      });
  };

  const plugin = pluginForRef(props.refUri);
  const Icon = plugin?.icon;
  const kindName = REF_KIND_LABEL[scheme] ?? "Reference";
  const visibleLabel =
    isArtifactLike && props.label.trim() === props.refUri && previewArtifact?.title
      ? previewArtifact.title
      : displayLabelForPluginRef(props.refUri, props.label);

  const openRef =
    props.onOpenJ3Ref ??
    (props.threadRef ? (ref: string) => openJ3Ref(props.threadRef!, ref) : null);

  const card = (
    <ThreadHoverCard
      compact
      title={previewArtifact?.title ?? visibleLabel}
      footer={
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
          <span className="truncate font-mono">{props.refUri}</span>
          {openRef ? <span className="shrink-0">Click to open</span> : null}
        </div>
      }
    >
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="font-medium text-foreground/80">{kindName}</span>
        {previewArtifact ? (
          <>
            <span>·</span>
            <span className="tabular-nums">v{previewArtifact.version}</span>
            <span>·</span>
            <RelativeTime timestamp={previewArtifact.updatedAt} />
          </>
        ) : null}
      </div>
      {previewArtifact?.content ? (
        <p className="line-clamp-3 text-xs leading-snug text-muted-foreground">
          {excerptMarkdown(previewArtifact.content)}
        </p>
      ) : null}
    </ThreadHoverCard>
  );

  const chipClass =
    "inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm px-1 py-px align-baseline font-medium text-foreground/90 underline decoration-foreground/25 decoration-1 underline-offset-[0.2em] transition-colors hover:bg-foreground/[0.07] hover:text-foreground hover:decoration-foreground/65";

  const trigger = openRef ? (
    <button
      type="button"
      onClick={() => openRef(props.refUri)}
      onPointerEnter={isArtifactLike ? loadArtifactPreview : undefined}
      className={chipClass}
    >
      {Icon ? <Icon className="size-[0.92em] shrink-0 text-muted-foreground" aria-hidden /> : null}
      <span className="truncate">{visibleLabel}</span>
    </button>
  ) : (
    <span
      onPointerEnter={isArtifactLike ? loadArtifactPreview : undefined}
      className="inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-px align-baseline font-medium text-foreground/90"
    >
      {Icon ? <Icon className="size-[0.92em] shrink-0 text-muted-foreground" aria-hidden /> : null}
      <span className="truncate">{visibleLabel}</span>
    </span>
  );

  return (
    <ThreadHoverCardTrigger side="top" align="start" sideOffset={6} card={card} render={trigger} />
  );
});

const J3ChannelRefChip = memo(function J3ChannelRefChip(props: { readonly channelId: string }) {
  const navigate = useNavigate();
  const room = useJ3Workspace(
    (state) => state.workspace.rooms.find((entry) => entry.channel.id === props.channelId) ?? null,
  );
  const label = room ? roomName(room.channel.title) : props.channelId;
  const card = (
    <ThreadHoverCard
      compact
      title={`#${label}`}
      footer={
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
          <span className="truncate font-mono">chan:{props.channelId}</span>
          <span className="shrink-0">Click to open</span>
        </div>
      }
    >
      <div className="text-2xs text-muted-foreground">
        Room{room ? ` · ${room.botIds.length + 1} members` : ""}
      </div>
    </ThreadHoverCard>
  );
  return (
    <ThreadHoverCardTrigger
      side="top"
      align="start"
      sideOffset={6}
      card={card}
      render={
        <button
          type="button"
          onClick={() =>
            void navigate({ to: "/rooms/$channelId", params: { channelId: props.channelId } })
          }
          className="inline-flex max-w-full cursor-pointer items-center gap-0.5 rounded-sm px-1 py-px align-baseline font-medium text-foreground/90 underline decoration-foreground/25 underline-offset-[0.2em] transition-colors hover:bg-foreground/[0.07] hover:decoration-foreground/65"
        >
          <HashIcon className="size-[0.9em] shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{label}</span>
        </button>
      }
    />
  );
});

const J3PingRefChip = memo(function J3PingRefChip(props: {
  readonly handle: string;
  readonly urgent: boolean;
  readonly label: string;
  readonly envId: EnvironmentId | undefined;
}) {
  const navigate = useNavigate();
  const lower = props.handle.toLowerCase();
  const userHandle = useJ3Workspace((state) => state.workspace.userHandle);
  const directBot = useJ3Workspace(
    (state) => state.workspace.bots.find((b) => b.name.toLowerCase() === lower) ?? null,
  );
  const matchedSubagent = useJ3Workspace(
    (state) =>
      state.workspace.subagentProfiles?.find((s) => s.handle.toLowerCase() === lower) ?? null,
  );
  const bot =
    directBot ??
    (matchedSubagent
      ? {
          id: matchedSubagent.id,
          name: matchedSubagent.handle,
          kind: "bot" as const,
          systemPrompt: matchedSubagent.title,
          memoryTreeId: null,
          createdAt: "",
          updatedAt: "",
        }
      : null);

  if (lower === "all") {
    return (
      <span
        style={{ backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }}
        className="inline-flex items-center rounded-sm px-1 py-px align-baseline font-semibold text-primary"
      >
        @{props.urgent ? "!" : ""}
        {props.handle}
      </span>
    );
  }

  if (matchesUserPingHandle(props.handle, userHandle)) {
    const displayHandle = userHandle?.trim() || props.handle;
    const card = (
      <ThreadHoverCard compact title={`@${displayHandle}`}>
        <div className="text-2xs text-muted-foreground">You · Direct user ping</div>
      </ThreadHoverCard>
    );
    return (
      <ThreadHoverCardTrigger
        side="top"
        align="start"
        sideOffset={6}
        card={card}
        render={
          <span
            style={{ backgroundColor: "color-mix(in srgb, currentColor 16%, transparent)" }}
            className="inline-flex items-center rounded-sm px-1 py-px align-baseline font-semibold text-warning"
          >
            @{props.urgent ? "!" : ""}
            {props.handle}
          </span>
        }
      />
    );
  }

  if (!bot) return <span>{props.label}</span>;

  const project = resolveProjectForBot(bot.id, props.envId, null);
  const colorClass = projectAccentColorClass(project);
  const roleLabel = bot.kind === "daemon" ? "Daemon" : "Agent";
  const card = (
    <ThreadHoverCard
      compact
      title={`@${bot.name}`}
      footer={
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
          <span>{props.urgent ? "Private whisper ping" : "Active ping · wakes agent"}</span>
          <span className="shrink-0">Click to open</span>
        </div>
      }
    >
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        {project ? (
          <>
            <ProjectFavicon project={project} className="size-3 shrink-0" />
            <span className="truncate font-medium text-foreground/80">{project.title}</span>
            <span>·</span>
          </>
        ) : null}
        <span>{roleLabel}</span>
      </div>
      {bot.systemPrompt?.trim() ? (
        <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
          {excerptMarkdown(bot.systemPrompt)}
        </p>
      ) : null}
    </ThreadHoverCard>
  );

  return (
    <ThreadHoverCardTrigger
      side="top"
      align="start"
      sideOffset={6}
      card={card}
      render={
        <button
          type="button"
          onClick={() => {
            if (!props.envId) return;
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: props.envId, threadId: bot.id },
            });
          }}
          style={{ backgroundColor: "color-mix(in srgb, currentColor 13%, transparent)" }}
          className={cn(
            "inline-flex cursor-pointer items-center rounded-sm px-1 py-px align-baseline font-semibold transition-[filter,background-color] hover:brightness-115",
            colorClass,
          )}
        >
          @{props.urgent ? "!" : ""}
          {bot.name}
        </button>
      }
    />
  );
});

const J3UserRefChip = memo(function J3UserRefChip(props: { readonly handle: string }) {
  const userHandle = useJ3Workspace((state) => state.workspace.userHandle);
  const label = props.handle || userHandle || "user";
  const card = (
    <ThreadHoverCard
      compact
      title={label}
      footer={
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
          <span className="font-mono">user:{label}</span>
          <span>Passive mention</span>
        </div>
      }
    >
      <div className="text-2xs text-muted-foreground">Referenced without pinging your inbox</div>
    </ThreadHoverCard>
  );
  return (
    <ThreadHoverCardTrigger
      side="top"
      align="start"
      sideOffset={6}
      card={card}
      render={
        <span className="inline-flex items-center gap-1 rounded-sm px-1 py-px align-baseline font-medium text-warning-foreground underline decoration-current/25 decoration-1 underline-offset-[0.2em] transition-colors hover:bg-foreground/[0.06] hover:decoration-current">
          <UserIcon className="size-3.5 shrink-0 opacity-85" aria-hidden />
          <span>{label}</span>
        </span>
      }
    />
  );
});

const J3AgentRefChip = memo(function J3AgentRefChip(props: {
  readonly handle: string;
  readonly projectSlug: string | null;
  readonly envId: EnvironmentId | undefined;
}) {
  const navigate = useNavigate();
  const lower = props.handle.toLowerCase();
  const directBot = useJ3Workspace(
    (state) => state.workspace.bots.find((b) => b.name.toLowerCase() === lower) ?? null,
  );
  const matchedSubagent = useJ3Workspace(
    (state) =>
      state.workspace.subagentProfiles?.find((s) => s.handle.toLowerCase() === lower) ?? null,
  );
  const bot =
    directBot ??
    (matchedSubagent
      ? {
          id: matchedSubagent.id,
          name: matchedSubagent.handle,
          kind: "bot" as const,
          systemPrompt: matchedSubagent.title,
          memoryTreeId: null,
          createdAt: "",
          updatedAt: "",
        }
      : null);
  const project = resolveProjectForBot(bot?.id, props.envId, props.projectSlug);
  const matchingRoom = useJ3Workspace((state) =>
    props.projectSlug === null
      ? null
      : (state.workspace.rooms.find((entry) => {
          const titleSlug = slugifyProjectName(entry.channel.title);
          const matchesName =
            entry.channel.title.toLowerCase() === lower ||
            titleSlug === lower ||
            entry.channel.id.toLowerCase() === lower;
          if (!matchesName) return false;
          return (
            !project || entry.channel.projectId === null || entry.channel.projectId === project.id
          );
        }) ?? null),
  );
  const colorClass = projectAccentColorClass(project);
  if (!bot && matchingRoom) {
    const label = roomName(matchingRoom.channel.title);
    const roomCard = (
      <ThreadHoverCard
        compact
        title={`#${label}`}
        footer={
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
            <span className="font-mono">
              project:{props.projectSlug}:{label}
            </span>
            <span className="shrink-0">Click to open</span>
          </div>
        }
      >
        <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
          {project ? <ProjectFavicon project={project} className="size-3 shrink-0" /> : null}
          <span>Room · {matchingRoom.botIds.length + 1} members</span>
        </div>
      </ThreadHoverCard>
    );
    return (
      <ThreadHoverCardTrigger
        side="top"
        align="start"
        sideOffset={6}
        card={roomCard}
        render={
          <button
            type="button"
            onClick={() =>
              void navigate({
                to: "/rooms/$channelId",
                params: { channelId: matchingRoom.channel.id },
              })
            }
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-sm px-1 py-px align-baseline font-medium underline decoration-transparent decoration-1 underline-offset-[0.2em] transition-colors hover:bg-foreground/[0.06] hover:decoration-current",
              colorClass,
            )}
          >
            {project ? (
              <ProjectFavicon project={project} className="size-3.5 shrink-0" />
            ) : (
              <HashIcon className="size-3.5 shrink-0 opacity-85" aria-hidden />
            )}
            <span>#{label}</span>
          </button>
        }
      />
    );
  }
  const displayName = bot?.name ?? props.handle;
  const roleLabel = bot?.kind === "daemon" ? "Daemon" : "Agent";
  const icon = project ? (
    <ProjectFavicon project={project} className="size-3.5 shrink-0" />
  ) : (
    <RobotIcon className="size-3.5 shrink-0 opacity-85" aria-hidden />
  );
  const card = (
    <ThreadHoverCard
      compact
      title={displayName}
      footer={
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
          <span className="font-mono">
            {props.projectSlug
              ? `project:${props.projectSlug}:${displayName}`
              : `agent:${displayName}`}
          </span>
          {bot ? <span className="shrink-0">Passive ref</span> : null}
        </div>
      }
    >
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        {project ? (
          <>
            <ProjectFavicon project={project} className="size-3 shrink-0" />
            <span className="truncate font-medium text-foreground/80">{project.title}</span>
            <span>·</span>
          </>
        ) : null}
        <span>{roleLabel}</span>
      </div>
      {bot?.systemPrompt?.trim() ? (
        <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
          {excerptMarkdown(bot.systemPrompt)}
        </p>
      ) : null}
    </ThreadHoverCard>
  );
  const chipClass = cn(
    "inline-flex items-center gap-1 rounded-sm px-1 py-px align-baseline font-medium underline decoration-transparent decoration-1 underline-offset-[0.2em] transition-colors hover:bg-foreground/[0.06] hover:decoration-current",
    bot && props.envId && "cursor-pointer",
    colorClass,
  );
  const trigger =
    bot && props.envId ? (
      <button
        type="button"
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: props.envId!, threadId: bot.id },
          })
        }
        className={chipClass}
      >
        {icon}
        <span>{displayName}</span>
      </button>
    ) : (
      <span className={chipClass}>
        {icon}
        <span>{displayName}</span>
      </span>
    );

  return (
    <ThreadHoverCardTrigger side="top" align="start" sideOffset={6} card={card} render={trigger} />
  );
});

const J3ProjectRefChip = memo(function J3ProjectRefChip(props: { readonly projectSlug: string }) {
  const project = findProjectBySlug(props.projectSlug);
  const colorClass = projectAccentColorClass(project);
  const projectTitle = project?.title ?? props.projectSlug;
  const card = (
    <ThreadHoverCard
      compact
      title={projectTitle}
      footer={
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
          <span className="font-mono">project:{props.projectSlug}</span>
          <span>Project</span>
        </div>
      }
    >
      {project?.workspaceRoot ? (
        <span className="truncate font-mono text-2xs text-muted-foreground">
          {project.workspaceRoot}
        </span>
      ) : null}
    </ThreadHoverCard>
  );
  return (
    <ThreadHoverCardTrigger
      side="top"
      align="start"
      sideOffset={6}
      card={card}
      render={
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-sm px-1 py-px align-baseline font-medium transition-colors hover:bg-foreground/[0.06]",
            colorClass,
          )}
        >
          {project ? (
            <ProjectFavicon project={project} className="size-3.5 shrink-0" />
          ) : (
            <FolderCodeIcon className="size-3.5 shrink-0 opacity-80" aria-hidden />
          )}
          <span>{projectTitle}</span>
        </span>
      }
    />
  );
});

/**
 * Clean inline URI / mention chip styled in the Linear / Notion / Discord / T3 ContextChip idiom:
 * - Kind-split & memoized so plugin/artifact chips subscribe to zero workspace/project/router stores.
 * - Passive refs & artifacts: no muddy gray box; crisp icon + accent ink + subtle underline & tint on hover.
 * - Active @pings: translucent self-tinted highlight in the agent's project color (no heavy dark rectangle).
 */
export const J3InlineRefChip = memo(function J3InlineRefChip(props: {
  readonly href: string;
  readonly label: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onOpenJ3Ref: ((refUri: string) => void) | undefined;
}) {
  const parsed = parseJ3InlineHref(props.href);
  if (!parsed) return <span>{props.label}</span>;

  const envId = props.threadRef?.environmentId ?? props.environmentId;

  switch (parsed.kind) {
    case "plugin":
      return (
        <J3PluginRefChip
          refUri={parsed.refUri}
          label={props.label}
          threadRef={props.threadRef}
          onOpenJ3Ref={props.onOpenJ3Ref}
        />
      );
    case "channel":
      return <J3ChannelRefChip channelId={parsed.channelId} />;
    case "ping":
      return (
        <J3PingRefChip
          handle={parsed.handle}
          urgent={parsed.urgent}
          label={props.label}
          envId={envId}
        />
      );
    case "user":
      return <J3UserRefChip handle={parsed.handle} />;
    case "agent":
      return (
        <J3AgentRefChip handle={parsed.handle} projectSlug={parsed.projectSlug} envId={envId} />
      );
    case "project":
      return <J3ProjectRefChip projectSlug={parsed.projectSlug} />;
  }
});
