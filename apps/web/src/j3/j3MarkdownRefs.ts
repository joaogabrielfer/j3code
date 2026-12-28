import { pluginForRef } from "./plugins/types";

const PLUGIN_REF_BODY = "(?:art|adr|board|node|task|mem|xray):[a-zA-Z0-9][a-zA-Z0-9._/-]*";
const CHAN_BODY = "chan:[a-zA-Z0-9][a-zA-Z0-9._-]*";
const PROJECT_AGENT_BODY = "project:[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9_-]*";
const PROJECT_BODY = "project:[a-zA-Z0-9][a-zA-Z0-9._-]*";
const AGENT_BODY = "agent:[a-zA-Z0-9][a-zA-Z0-9_-]*";

const J3_PLUGIN_REF_RE = new RegExp(`^${PLUGIN_REF_BODY}$`);
const J3_CHAN_HREF_RE = /^chan:([a-zA-Z0-9][a-zA-Z0-9._-]*)$/;
const J3_PING_HREF_RE = /^j3-ping:([a-z0-9][a-z0-9_-]*)(!?)$/i;
const J3_AGENT_HREF_RE = /^agent:([a-z0-9][a-z0-9_-]*)$/i;
const J3_PROJECT_AGENT_HREF_RE = /^project:([a-z0-9][a-z0-9._-]*):([a-z0-9][a-z0-9_-]*)$/i;
const J3_PROJECT_HREF_RE = /^project:([a-z0-9][a-z0-9._-]*)$/i;

/** Exact match for an inline backtick code span that contains only a J3 URI. */
const INLINE_CODE_URI_RE = new RegExp(
  `^\`(${PLUGIN_REF_BODY}|${CHAN_BODY}|${PROJECT_AGENT_BODY}|${PROJECT_BODY}|${AGENT_BODY})\`$`,
);

/** Matches bare J3 URIs and active @pings outside code/links. */
const BARE_TOKEN_RE = new RegExp(
  `(^|[\\s([{"'*_>|])((?:${PLUGIN_REF_BODY}|${CHAN_BODY}|${PROJECT_AGENT_BODY}|${PROJECT_BODY}|${AGENT_BODY})|@([a-z0-9][a-z0-9_-]*)(!?))`,
  "gi",
);

/** Splits markdown into fenced code blocks, existing links, inline code spans, and plain prose. */
const MARKDOWN_PROTECTED_SPLIT_RE = /(```[\s\S]*?```|\[[^\]]*\]\([^)\n]+\)|`[^`\n]+`)/g;

export type ParsedJ3InlineHref =
  | { readonly kind: "plugin"; readonly refUri: string }
  | { readonly kind: "channel"; readonly channelId: string }
  | { readonly kind: "ping"; readonly handle: string; readonly urgent: boolean }
  | { readonly kind: "agent"; readonly handle: string; readonly projectSlug: string | null }
  | { readonly kind: "project"; readonly projectSlug: string };

export function parseJ3InlineHref(href: string): ParsedJ3InlineHref | null {
  if (J3_PLUGIN_REF_RE.test(href) && pluginForRef(href) !== null) {
    return { kind: "plugin", refUri: href };
  }
  const chan = J3_CHAN_HREF_RE.exec(href);
  if (chan?.[1]) {
    return { kind: "channel", channelId: chan[1] };
  }
  const ping = J3_PING_HREF_RE.exec(href);
  if (ping?.[1]) {
    return { kind: "ping", handle: ping[1], urgent: ping[2] === "!" };
  }
  const projectAgent = J3_PROJECT_AGENT_HREF_RE.exec(href);
  if (projectAgent?.[1] && projectAgent[2]) {
    return { kind: "agent", projectSlug: projectAgent[1], handle: projectAgent[2] };
  }
  const agent = J3_AGENT_HREF_RE.exec(href);
  if (agent?.[1]) {
    return { kind: "agent", projectSlug: null, handle: agent[1] };
  }
  const project = J3_PROJECT_HREF_RE.exec(href);
  if (project?.[1]) {
    return { kind: "project", projectSlug: project[1] };
  }
  return null;
}

export function isJ3InlineHref(href: string): boolean {
  return parseJ3InlineHref(href) !== null;
}

/**
 * Turns bare J3 URIs (art:..., agent:..., project:..., etc.) and @handle pings into
 * markdown links so ChatMarkdown renders them as interactive chips across all chats.
 * Also unwraps backticked J3 URIs like `art:my-doc` so agent-cited refs are clickable.
 */
export function preprocessJ3MarkdownRefs(text: string): string {
  if (!text.includes(":") && !text.includes("@")) return text;
  const parts = text.split(MARKDOWN_PROTECTED_SPLIT_RE);
  return parts
    .map((segment, index) => {
      if (index % 2 === 1) {
        // Keep fenced code blocks and existing markdown links untouched,
        // but allow standalone backticked J3 URIs like `art:slug` to become clickable chips.
        const codeUri = INLINE_CODE_URI_RE.exec(segment);
        if (codeUri?.[1]) {
          return `[${codeUri[1]}](${codeUri[1]})`;
        }
        return segment;
      }
      return segment.replace(
        BARE_TOKEN_RE,
        (full, prefix: string, token: string, pingHandle?: string, urgent?: string) => {
          if (pingHandle) {
            return `${prefix}[${token}](j3-ping:${pingHandle}${urgent ?? ""})`;
          }
          // Strip trailing punctuation like period or comma that isn't part of the ref.
          const trimmed = token.replace(/[.,;:!?]+$/, "");
          const trailing = token.slice(trimmed.length);
          if (!isJ3InlineHref(trimmed)) return full;
          return `${prefix}[${trimmed}](${trimmed})${trailing}`;
        },
      );
    })
    .join("");
}
