import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { projectIconColorClassName } from "~/projectIconColors";
import { deriveProjectIdentity } from "~/projectIdentity";
import { readProject, readThreadShell } from "~/state/entities";
import { useJ3Workspace } from "./j3Store";

const PLUGIN_KEY = new PluginKey("j3InlineTokenHighlight");

const COMPOSER_TOKEN_RE =
  /(^|[\s([{"'*_>|])((?:(?:art|adr|board|node|task|mem|xray):[a-zA-Z0-9][a-zA-Z0-9._/-]*|chan:[a-zA-Z0-9][a-zA-Z0-9._-]*|project:[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9_-]*|project:[a-zA-Z0-9][a-zA-Z0-9._-]*|agent:[a-zA-Z0-9][a-zA-Z0-9_-]*)|@([a-z0-9][a-z0-9_-]*)(!?))/gi;

function projectColorClass(project: EnvironmentProject | null): string {
  if (!project) return "text-primary";
  const override = project.projectIcon;
  const color =
    override && (override.kind === "monogram" || override.kind === "lucide")
      ? override.color
      : deriveProjectIdentity(project.title).color;
  return projectIconColorClassName(color);
}

function resolveBotProject(botId: string, envId: EnvironmentId | null): EnvironmentProject | null {
  if (!envId) return null;
  const shell = readThreadShell(scopeThreadRef(envId, botId as ThreadId));
  if (!shell) return null;
  const candidate = readProject(scopeProjectRef(shell.environmentId, shell.projectId));
  return candidate && !candidate.isScratch ? candidate : null;
}

let activeComposerEnvId: EnvironmentId | null = null;

export function setActiveComposerEnvId(envId: EnvironmentId | null): void {
  activeComposerEnvId = envId;
}

/**
 * Highlights live @agent pings and J3 URIs (agent:, project:, art:, task:, board:, etc.)
 * inside Tiptap using ProseMirror inline decorations so the composer matches rendered chat text
 * without mutating plain-text serialization.
 */
export const J3ComposerHighlightExtension = Extension.create({
  name: "j3InlineTokenHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: PLUGIN_KEY,
        props: {
          decorations(state) {
            const bots = useJ3Workspace.getState().workspace.bots;
            const botByHandle = new Map(bots.map((b) => [b.name.toLowerCase(), b] as const));
            const envId = activeComposerEnvId;
            const decorations: Decoration[] = [];

            state.doc.descendants((node, pos) => {
              if (node.type.name === "codeBlock") return false;
              if (!node.isText || !node.text) return;
              if (node.marks.some((mark) => mark.type.name === "code")) return;

              const text = node.text;
              if (!text.includes("@") && !text.includes(":")) return;

              COMPOSER_TOKEN_RE.lastIndex = 0;
              for (const match of text.matchAll(COMPOSER_TOKEN_RE)) {
                const prefix = match[1] ?? "";
                const token = match[2] ?? "";
                const pingHandle = match[3];
                if (!token) continue;
                const from = pos + (match.index ?? 0) + prefix.length;
                const to = from + token.length;

                if (pingHandle) {
                  const lower = pingHandle.toLowerCase();
                  if (lower === "all") {
                    decorations.push(
                      Decoration.inline(from, to, {
                        class: "rounded-sm px-0.5 font-semibold text-primary",
                        style:
                          "background-color: color-mix(in srgb, currentColor 14%, transparent);",
                      }),
                    );
                    continue;
                  }
                  const bot = botByHandle.get(lower);
                  if (!bot) continue;
                  const colorClass = projectColorClass(resolveBotProject(bot.id, envId));
                  decorations.push(
                    Decoration.inline(from, to, {
                      class: `rounded-sm px-0.5 font-semibold ${colorClass}`,
                      style: "background-color: color-mix(in srgb, currentColor 13%, transparent);",
                    }),
                  );
                  continue;
                }

                // Passive J3 URI (agent:, project:, art:, adr:, task:, board:, mem:, chan:)
                const trimmed = token.replace(/[.,;:!?]+$/, "");
                const uriTo = from + trimmed.length;
                if (trimmed.startsWith("agent:")) {
                  const handle = trimmed.slice("agent:".length).toLowerCase();
                  const bot = botByHandle.get(handle);
                  const colorClass = bot
                    ? projectColorClass(resolveBotProject(bot.id, envId))
                    : "text-primary";
                  decorations.push(
                    Decoration.inline(from, uriTo, {
                      class: `font-medium underline decoration-current/35 underline-offset-2 ${colorClass}`,
                    }),
                  );
                } else if (trimmed.startsWith("project:")) {
                  decorations.push(
                    Decoration.inline(from, uriTo, {
                      class:
                        "font-medium text-primary underline decoration-current/35 underline-offset-2",
                    }),
                  );
                } else {
                  decorations.push(
                    Decoration.inline(from, uriTo, {
                      class:
                        "font-medium text-foreground underline decoration-foreground/35 underline-offset-2",
                    }),
                  );
                }
              }
            });

            return decorations.length > 0
              ? DecorationSet.create(state.doc, decorations)
              : DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
