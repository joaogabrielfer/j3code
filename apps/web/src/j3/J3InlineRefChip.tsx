/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { EnvironmentId, J3Artifact, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { FolderCodeIcon, HashIcon, RobotIcon } from "~/classicIcons";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { RelativeTime } from "~/components/RelativeTime";
import { ThreadHoverCard, ThreadHoverCardTrigger } from "~/components/ThreadHoverCard";
import { cn } from "~/lib/utils";
import { projectIconColorClassName } from "~/projectIconColors";
import { deriveProjectIdentity } from "~/projectIdentity";
import { readProject, readThreadShell, useProjects } from "~/state/entities";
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

function slugifyProjectName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function projectAccentColorClass(project: EnvironmentProject | null): string {
  if (!project) return "text-primary";
  const override = project.projectIcon;
  const color =
    override && (override.kind === "monogram" || override.kind === "lucide")
      ? override.color
      : deriveProjectIdentity(project.title).color;
  return projectIconColorClassName(color);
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

/**
 * Clean inline URI / mention chip styled in the Linear / Notion / Discord / T3 ContextChip idiom:
 * - Passive refs & artifacts: no muddy gray box; crisp icon + accent ink + subtle underline & tint on hover.
 * - Active @pings: translucent self-tinted highlight in the agent's project color (no heavy dark rectangle).
 * - Rich hover preview card showing entity type, version/status, excerpt, and click hint.
 */
export function J3InlineRefChip(props: {
  readonly href: string;
  readonly label: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onOpenJ3Ref: ((refUri: string) => void) | undefined;
}) {
  const parsed = parseJ3InlineHref(props.href);
  const bots = useJ3Workspace((state) => state.workspace.bots);
  const rooms = useJ3Workspace((state) => state.workspace.rooms);
  const projects = useProjects();
  const navigate = useNavigate();
  const [previewArtifact, setPreviewArtifact] = useState<J3Artifact | null>(() => {
    if (parsed?.kind !== "plugin") return null;
    const scheme = refScheme(parsed.refUri);
    if (scheme !== "art" && scheme !== "adr") return null;
    return artifactPreviewCache.get(refBody(parsed.refUri))?.artifact ?? null;
  });

  if (!parsed) return <span>{props.label}</span>;

  const envId = props.threadRef?.environmentId ?? props.environmentId;

  const loadArtifactPreview = (slug: string) => {
    const cached = artifactPreviewCache.get(slug);
    if (cached && Date.now() - cached.fetchedAt < ARTIFACT_PREVIEW_TTL_MS) {
      if (cached.artifact !== previewArtifact) setPreviewArtifact(cached.artifact);
      return;
    }
    void j3Api
      .getArtifact(slug)
      .then((artifact) => {
        artifactPreviewCache.set(slug, { artifact, fetchedAt: Date.now() });
        setPreviewArtifact(artifact);
      })
      .catch(() => {
        artifactPreviewCache.set(slug, { artifact: null, fetchedAt: Date.now() });
      });
  };

  if (parsed.kind === "plugin") {
    const plugin = pluginForRef(parsed.refUri);
    const Icon = plugin?.icon;
    const scheme = refScheme(parsed.refUri);
    const body = refBody(parsed.refUri);
    const kindName = REF_KIND_LABEL[scheme] ?? "Reference";
    const isArtifactLike = scheme === "art" || scheme === "adr";
    const visibleLabel =
      isArtifactLike && props.label.trim() === parsed.refUri && previewArtifact?.title
        ? previewArtifact.title
        : displayLabelForPluginRef(parsed.refUri, props.label);

    const openRef =
      props.onOpenJ3Ref ??
      (props.threadRef ? (ref: string) => openJ3Ref(props.threadRef!, ref) : null);

    const card = (
      <ThreadHoverCard
        compact
        title={previewArtifact?.title ?? visibleLabel}
        footer={
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
            <span className="truncate font-mono">{parsed.refUri}</span>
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
        onClick={() => openRef(parsed.refUri)}
        onPointerEnter={isArtifactLike ? () => loadArtifactPreview(body) : undefined}
        className={chipClass}
      >
        {Icon ? (
          <Icon className="size-[0.92em] shrink-0 text-muted-foreground" aria-hidden />
        ) : null}
        <span className="truncate">{visibleLabel}</span>
      </button>
    ) : (
      <span
        onPointerEnter={isArtifactLike ? () => loadArtifactPreview(body) : undefined}
        className="inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-px align-baseline font-medium text-foreground/90"
      >
        {Icon ? (
          <Icon className="size-[0.92em] shrink-0 text-muted-foreground" aria-hidden />
        ) : null}
        <span className="truncate">{visibleLabel}</span>
      </span>
    );

    return (
      <ThreadHoverCardTrigger
        side="top"
        align="start"
        sideOffset={6}
        card={card}
        render={trigger}
      />
    );
  }

  if (parsed.kind === "channel") {
    const room = rooms.find((entry) => entry.channel.id === parsed.channelId) ?? null;
    const label = room ? roomName(room.channel.title) : parsed.channelId;
    const card = (
      <ThreadHoverCard
        compact
        title={`#${label}`}
        footer={
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
            <span className="truncate font-mono">chan:{parsed.channelId}</span>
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
              void navigate({ to: "/rooms/$channelId", params: { channelId: parsed.channelId } })
            }
            className="inline-flex max-w-full cursor-pointer items-center gap-0.5 rounded-sm px-1 py-px align-baseline font-medium text-foreground/90 underline decoration-foreground/25 underline-offset-[0.2em] transition-colors hover:bg-foreground/[0.07] hover:decoration-foreground/65"
          >
            <HashIcon className="size-[0.9em] shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{label}</span>
          </button>
        }
      />
    );
  }

  const findProjectBySlug = (slug: string | null) => {
    if (!slug) return null;
    const target = slug.toLowerCase();
    return (
      projects.find(
        (p) =>
          !p.isScratch &&
          (p.id.toLowerCase() === target ||
            slugifyProjectName(p.title) === target ||
            p.title.toLowerCase() === target),
      ) ?? null
    );
  };

  const resolveBotAndProject = (handle: string, explicitProjectSlug: string | null) => {
    const lower = handle.toLowerCase();
    const bot = bots.find((b) => b.name.toLowerCase() === lower) ?? null;
    let project = findProjectBySlug(explicitProjectSlug);
    if (!project && bot && envId) {
      const shell = readThreadShell(scopeThreadRef(envId, bot.id as ThreadId));
      if (shell) {
        const candidate = readProject(scopeProjectRef(shell.environmentId, shell.projectId));
        if (candidate && !candidate.isScratch) project = candidate;
      }
    }
    return { bot, project };
  };

  const openBotThread = (botId: string) => {
    if (!envId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: envId, threadId: botId },
    });
  };

  if (parsed.kind === "ping") {
    if (parsed.handle.toLowerCase() === "all") {
      return (
        <span
          style={{ backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }}
          className="inline-flex items-center rounded-sm px-1 py-px align-baseline font-semibold text-primary"
        >
          @{parsed.handle}
          {parsed.urgent ? "!" : ""}
        </span>
      );
    }
    const { bot, project } = resolveBotAndProject(parsed.handle, null);
    if (!bot) {
      return <span>{props.label}</span>;
    }
    const colorClass = projectAccentColorClass(project);
    const roleLabel = bot.kind === "daemon" ? "Daemon" : "Agent";
    const card = (
      <ThreadHoverCard
        compact
        title={`@${bot.name}`}
        footer={
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
            <span>{parsed.urgent ? "Private whisper ping" : "Active ping · wakes agent"}</span>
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
            onClick={() => openBotThread(bot.id)}
            style={{ backgroundColor: "color-mix(in srgb, currentColor 13%, transparent)" }}
            className={cn(
              "inline-flex cursor-pointer items-center rounded-sm px-1 py-px align-baseline font-semibold transition-[filter,background-color] hover:brightness-115",
              colorClass,
            )}
          >
            @{bot.name}
            {parsed.urgent ? "!" : ""}
          </button>
        }
      />
    );
  }

  if (parsed.kind === "agent") {
    const { bot, project } = resolveBotAndProject(parsed.handle, parsed.projectSlug);
    const colorClass = projectAccentColorClass(project);
    const displayName = bot?.name ?? parsed.handle;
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
              {parsed.projectSlug
                ? `project:${parsed.projectSlug}:${displayName}`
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
      bot && envId && "cursor-pointer",
      colorClass,
    );
    const trigger =
      bot && envId ? (
        <button type="button" onClick={() => openBotThread(bot.id)} className={chipClass}>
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
      <ThreadHoverCardTrigger
        side="top"
        align="start"
        sideOffset={6}
        card={card}
        render={trigger}
      />
    );
  }

  // project:<slug>
  const project = findProjectBySlug(parsed.projectSlug);
  const colorClass = projectAccentColorClass(project);
  const projectTitle = project?.title ?? parsed.projectSlug;
  const card = (
    <ThreadHoverCard
      compact
      title={projectTitle}
      footer={
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-1 text-2xs text-muted-foreground/80">
          <span className="font-mono">project:{parsed.projectSlug}</span>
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
}
