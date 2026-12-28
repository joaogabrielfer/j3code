import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { BotIcon, FolderCodeIcon } from "~/classicIcons";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { cn } from "~/lib/utils";
import { projectIconColorClassName } from "~/projectIconColors";
import { deriveProjectIdentity } from "~/projectIdentity";
import { readProject, readThreadShell, useProjects } from "~/state/entities";
import { useJ3Workspace } from "./j3Store";
import { parseJ3InlineHref } from "./j3MarkdownRefs";
import { openJ3Ref } from "./plugins/J3PluginSurface";
import { pluginForRef } from "./plugins/types";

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

export function J3InlineRefChip(props: {
  readonly href: string;
  readonly label: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onOpenJ3Ref: ((refUri: string) => void) | undefined;
}) {
  const parsed = parseJ3InlineHref(props.href);
  const bots = useJ3Workspace((state) => state.workspace.bots);
  const projects = useProjects();
  const navigate = useNavigate();

  if (!parsed) return <span>{props.label}</span>;

  const envId = props.threadRef?.environmentId ?? props.environmentId;

  if (parsed.kind === "plugin") {
    const plugin = pluginForRef(parsed.refUri);
    const Icon = plugin?.icon;
    const openRef =
      props.onOpenJ3Ref ??
      (props.threadRef ? (ref: string) => openJ3Ref(props.threadRef!, ref) : null);
    if (!openRef) {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 align-baseline font-medium text-foreground">
          {Icon ? <Icon className="size-3 shrink-0 opacity-75" aria-hidden /> : null}
          {props.label}
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={() => openRef(parsed.refUri)}
        className="inline-flex cursor-pointer items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 align-baseline font-medium text-foreground transition-colors hover:bg-muted"
      >
        {Icon ? <Icon className="size-3 shrink-0 opacity-80" aria-hidden /> : null}
        {props.label}
      </button>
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
        <span className="inline-flex items-center rounded bg-primary/15 px-1.5 py-0.5 align-baseline font-semibold text-primary">
          @{parsed.handle}
          {parsed.urgent ? "!" : ""}
        </span>
      );
    }
    const { bot, project } = resolveBotAndProject(parsed.handle, null);
    if (!bot) {
      // Not a registered bot/agent: render as plain text so e.g. @types/node or @decorator stays untouched.
      return <span>{props.label}</span>;
    }
    const colorClass = projectAccentColorClass(project);
    return (
      <button
        type="button"
        onClick={() => openBotThread(bot.id)}
        className={cn(
          "inline-flex cursor-pointer items-center gap-0.5 rounded bg-muted/65 px-1.5 py-0.5 align-baseline font-semibold transition-colors hover:bg-muted",
          colorClass,
        )}
      >
        @{bot.name}
        {parsed.urgent ? "!" : ""}
      </button>
    );
  }

  if (parsed.kind === "agent") {
    const { bot, project } = resolveBotAndProject(parsed.handle, parsed.projectSlug);
    const colorClass = projectAccentColorClass(project);
    const displayName = bot?.name ?? parsed.handle;
    const icon = project ? (
      <ProjectFavicon project={project} className="size-3.5 shrink-0" />
    ) : (
      <BotIcon className="size-3 shrink-0 opacity-85" aria-hidden />
    );
    if (bot && envId) {
      return (
        <button
          type="button"
          onClick={() => openBotThread(bot.id)}
          className={cn(
            "inline-flex cursor-pointer items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5 align-baseline font-medium transition-colors hover:bg-muted",
            colorClass,
          )}
        >
          {icon}
          <span>{displayName}</span>
        </button>
      );
    }
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5 align-baseline font-medium",
          colorClass,
        )}
      >
        {icon}
        <span>{displayName}</span>
      </span>
    );
  }

  // project:<slug>
  const project = findProjectBySlug(parsed.projectSlug);
  const colorClass = projectAccentColorClass(project);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5 align-baseline font-medium",
        colorClass,
      )}
    >
      {project ? (
        <ProjectFavicon project={project} className="size-3.5 shrink-0" />
      ) : (
        <FolderCodeIcon className="size-3 shrink-0 opacity-80" aria-hidden />
      )}
      <span>{project?.title ?? parsed.projectSlug}</span>
    </span>
  );
}
