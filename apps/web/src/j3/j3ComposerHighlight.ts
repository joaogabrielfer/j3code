import type { EnvironmentId, J3Agent, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { readProject, readThreadShell } from "~/state/entities";
import {
  findProjectBySlug,
  matchesUserPingHandle,
  projectAccentColorClass,
} from "./J3InlineRefChip";
import { useJ3Workspace } from "./j3Store";

const PLUGIN_KEY = new PluginKey("j3InlineTokenHighlight");

const COMPOSER_TOKEN_RE =
  /(^|[\s([{"'*_>|])((?:(?:art|adr|board|node|task|mem|xray):[a-zA-Z0-9][a-zA-Z0-9._/-]*|chan:[a-zA-Z0-9][a-zA-Z0-9._-]*|project:[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*|project:[a-zA-Z0-9][a-zA-Z0-9._-]*|agent:[a-zA-Z0-9][a-zA-Z0-9_-]*|user:[\p{L}\p{N}][\p{L}\p{N}_-]*)|@(!?)([\p{L}\p{N}][\p{L}\p{N}_-]*))/giu;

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

export interface J3ComposerHighlightSegment {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly className: string | null;
  readonly backgroundStyle: string | null;
}

export interface J3ComposerHighlightContext {
  readonly bots: ReadonlyArray<J3Agent>;
  readonly userHandle: string | undefined;
  readonly envId: EnvironmentId | null;
}

/**
 * Resolves exact CSS classes & tint styles matching J3InlineRefChip in rendered chat text,
 * shared by both ChatComposer (Tiptap decorations) and RoomComposer (mirrored highlight layer).
 */
export function collectJ3ComposerHighlightSpans(
  text: string,
  ctx: J3ComposerHighlightContext,
  options?: { readonly preserveMetrics?: boolean },
): ReadonlyArray<Omit<J3ComposerHighlightSegment, "text">> {
  if (!text.includes("@") && !text.includes(":")) return [];
  const botByHandle = new Map(ctx.bots.map((b) => [b.name.toLowerCase(), b] as const));
  const spans: Array<Omit<J3ComposerHighlightSegment, "text">> = [];
  const boldClass = options?.preserveMetrics ? "" : "font-semibold ";
  const mediumClass = options?.preserveMetrics ? "" : "font-medium ";

  COMPOSER_TOKEN_RE.lastIndex = 0;
  for (const match of text.matchAll(COMPOSER_TOKEN_RE)) {
    const prefix = match[1] ?? "";
    const token = match[2] ?? "";
    const pingHandle = match[4];
    if (!token) continue;
    const start = (match.index ?? 0) + prefix.length;
    const end = start + token.length;

    if (pingHandle) {
      const lower = pingHandle.toLowerCase();
      if (lower === "all") {
        spans.push({
          start,
          end,
          className: `rounded-sm ${boldClass}text-primary`,
          backgroundStyle: "color-mix(in srgb, currentColor 14%, transparent)",
        });
        continue;
      }
      if (matchesUserPingHandle(pingHandle, ctx.userHandle)) {
        spans.push({
          start,
          end,
          className: `rounded-sm ${boldClass}text-warning`,
          backgroundStyle: "color-mix(in srgb, currentColor 16%, transparent)",
        });
        continue;
      }
      const bot = botByHandle.get(lower);
      if (!bot) continue;
      const colorClass = projectAccentColorClass(resolveBotProject(bot.id, ctx.envId));
      spans.push({
        start,
        end,
        className: `rounded-sm ${boldClass}${colorClass}`,
        backgroundStyle: "color-mix(in srgb, currentColor 13%, transparent)",
      });
      continue;
    }

    const trimmed = token.replace(/[.,;:!?]+$/, "");
    const uriEnd = start + trimmed.length;
    if (trimmed.startsWith("project:")) {
      const rest = trimmed.slice("project:".length);
      const colonIdx = rest.indexOf(":");
      const projectSlug = colonIdx === -1 ? rest : rest.slice(0, colonIdx);
      const project = findProjectBySlug(projectSlug);
      const colorClass = projectAccentColorClass(project);
      spans.push({
        start,
        end: uriEnd,
        className: `${mediumClass}underline decoration-current/35 underline-offset-[0.2em] ${colorClass}`,
        backgroundStyle: null,
      });
    } else if (trimmed.startsWith("user:")) {
      spans.push({
        start,
        end: uriEnd,
        className: `${mediumClass}underline decoration-current/35 underline-offset-[0.2em] text-warning`,
        backgroundStyle: null,
      });
    } else if (trimmed.startsWith("agent:")) {
      const handle = trimmed.slice("agent:".length).toLowerCase();
      const bot = botByHandle.get(handle);
      const colorClass = bot
        ? projectAccentColorClass(resolveBotProject(bot.id, ctx.envId))
        : "text-primary";
      spans.push({
        start,
        end: uriEnd,
        className: `${mediumClass}underline decoration-current/35 underline-offset-[0.2em] ${colorClass}`,
        backgroundStyle: null,
      });
    } else {
      spans.push({
        start,
        end: uriEnd,
        className: `${mediumClass}text-foreground/90 underline decoration-foreground/25 underline-offset-[0.2em]`,
        backgroundStyle: null,
      });
    }
  }
  return spans;
}

/** Splits plain text into alternating plain & highlighted segments, respecting code fences & backticks. */
export function tokenizeJ3ComposerText(
  text: string,
  ctx: J3ComposerHighlightContext,
  options?: { readonly preserveMetrics?: boolean },
): ReadonlyArray<J3ComposerHighlightSegment> {
  if (!text) return [];
  const out: J3ComposerHighlightSegment[] = [];
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  let offset = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    if (!part) continue;
    if (i % 2 === 1) {
      out.push({
        text: part,
        start: offset,
        end: offset + part.length,
        className: null,
        backgroundStyle: null,
      });
      offset += part.length;
      continue;
    }
    const spans = collectJ3ComposerHighlightSpans(part, ctx, options);
    let cursor = 0;
    for (const span of spans) {
      if (span.start > cursor) {
        out.push({
          text: part.slice(cursor, span.start),
          start: offset + cursor,
          end: offset + span.start,
          className: null,
          backgroundStyle: null,
        });
      }
      out.push({
        text: part.slice(span.start, span.end),
        start: offset + span.start,
        end: offset + span.end,
        className: span.className,
        backgroundStyle: span.backgroundStyle,
      });
      cursor = span.end;
    }
    if (cursor < part.length) {
      out.push({
        text: part.slice(cursor),
        start: offset + cursor,
        end: offset + part.length,
        className: null,
        backgroundStyle: null,
      });
    }
    offset += part.length;
  }
  return out;
}

/**
 * Highlights live @agent/@user pings and J3 URIs (agent:, project:, art:, task:, board:, etc.)
 * inside Tiptap using ProseMirror inline decorations matching rendered chat text 1:1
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
            const { bots, userHandle } = useJ3Workspace.getState().workspace;
            const ctx: J3ComposerHighlightContext = {
              bots,
              userHandle,
              envId: activeComposerEnvId,
            };
            const decorations: Decoration[] = [];

            state.doc.descendants((node, pos) => {
              if (node.type.name === "codeBlock") return false;
              if (!node.isText || !node.text) return;
              if (node.marks.some((mark) => mark.type.name === "code")) return;

              const spans = collectJ3ComposerHighlightSpans(node.text, ctx);
              for (const span of spans) {
                decorations.push(
                  Decoration.inline(pos + span.start, pos + span.end, {
                    ...(span.className ? { class: span.className } : {}),
                    ...(span.backgroundStyle
                      ? {
                          style: `background-color: ${span.backgroundStyle}; padding-inline: 2px;`,
                        }
                      : {}),
                  }),
                );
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
