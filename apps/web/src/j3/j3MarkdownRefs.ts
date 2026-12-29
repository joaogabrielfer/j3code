import { pluginForRef } from "./plugins/types";

const PLUGIN_REF_BODY = "(?:art|adr|board|node|task|mem|xray):[a-zA-Z0-9][a-zA-Z0-9._/-]*";
const CHAN_BODY = "chan:[a-zA-Z0-9][a-zA-Z0-9._-]*";
const PROJECT_AGENT_BODY = "project:[a-zA-Z0-9][a-zA-Z0-9._-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*";
const PROJECT_BODY = "project:[a-zA-Z0-9][a-zA-Z0-9._-]*";
const AGENT_BODY = "agent:[a-zA-Z0-9][a-zA-Z0-9_-]*";
const USER_BODY = "user:[\\p{L}\\p{N}][\\p{L}\\p{N}_-]*";

const J3_PLUGIN_REF_RE = new RegExp(`^${PLUGIN_REF_BODY}$`);
const J3_CHAN_HREF_RE = /^chan:([a-zA-Z0-9][a-zA-Z0-9._-]*)$/;
const J3_PING_HREF_RE = /^j3-ping:(!)?([\p{L}\p{N}][\p{L}\p{N}_-]*)$/iu;
const J3_AGENT_HREF_RE = /^agent:([a-z0-9][a-z0-9_-]*)$/i;
const J3_USER_HREF_RE = /^user:([\p{L}\p{N}][\p{L}\p{N}_-]*)$/iu;
const J3_PROJECT_AGENT_HREF_RE = /^project:([a-z0-9][a-z0-9._-]*):([a-z0-9][a-z0-9._-]*)$/i;
const J3_PROJECT_HREF_RE = /^project:([a-z0-9][a-z0-9._-]*)$/i;

/** Fast non-allocating gate so ordinary messages with colons skip markdown splitting altogether. */
const FAST_CANDIDATE_RE =
  /@!?[\p{L}\p{N}]|\b(?:art|adr|board|node|task|mem|xray|chan|agent|project|user):/iu;

/** Exact match for an inline backtick code span that contains only a J3 URI. */
const INLINE_CODE_URI_RE = new RegExp(
  `^\`(${PLUGIN_REF_BODY}|${CHAN_BODY}|${PROJECT_AGENT_BODY}|${PROJECT_BODY}|${AGENT_BODY}|${USER_BODY})\`$`,
  "u",
);

/** Matches bare J3 URIs and active @pings / @!whispers outside code/links. */
const BARE_TOKEN_RE = new RegExp(
  `(^|[\\s([{"'*_>|])((?:${PLUGIN_REF_BODY}|${CHAN_BODY}|${PROJECT_AGENT_BODY}|${PROJECT_BODY}|${AGENT_BODY}|${USER_BODY})|@(!?)([\\p{L}\\p{N}][\\p{L}\\p{N}_-]*))`,
  "giu",
);

/** Splits markdown into fenced code blocks, existing links, inline code spans, and plain prose. */
const MARKDOWN_PROTECTED_SPLIT_RE = /(```[\s\S]*?```|\[[^\]]*\]\([^)\n]+\)|`[^`\n]+`)/g;

const PREPROCESS_CACHE_LIMIT = 512;
const preprocessCache = new Map<string, string>();

export type ParsedJ3InlineHref =
  | { readonly kind: "plugin"; readonly refUri: string }
  | { readonly kind: "channel"; readonly channelId: string }
  | { readonly kind: "ping"; readonly handle: string; readonly urgent: boolean }
  | { readonly kind: "agent"; readonly handle: string; readonly projectSlug: string | null }
  | { readonly kind: "user"; readonly handle: string }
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
  if (ping?.[2]) {
    return { kind: "ping", handle: ping[2], urgent: ping[1] === "!" };
  }
  const user = J3_USER_HREF_RE.exec(href);
  if (user?.[1]) {
    return { kind: "user", handle: user[1] };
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
  if (!FAST_CANDIDATE_RE.test(text)) return text;
  const cached = preprocessCache.get(text);
  if (cached !== undefined) return cached;

  let changed = false;
  const parts = text.split(MARKDOWN_PROTECTED_SPLIT_RE);
  const transformed = parts
    .map((segment, index) => {
      if (index % 2 === 1) {
        // Keep fenced code blocks and existing markdown links untouched,
        // but allow standalone backticked J3 URIs like `art:slug` to become clickable chips.
        const codeUri = INLINE_CODE_URI_RE.exec(segment);
        if (codeUri?.[1]) {
          changed = true;
          return `[${codeUri[1]}](${codeUri[1]})`;
        }
        return segment;
      }
      const next = segment.replace(
        BARE_TOKEN_RE,
        (full, prefix: string, token: string, urgent?: string, pingHandle?: string) => {
          if (pingHandle) {
            return `${prefix}[${token}](j3-ping:${urgent ?? ""}${pingHandle})`;
          }
          // Strip trailing punctuation like period or comma that isn't part of the ref.
          const trimmed = token.replace(/[.,;:!?]+$/, "");
          const trailing = token.slice(trimmed.length);
          if (!isJ3InlineHref(trimmed)) return full;
          return `${prefix}[${trimmed}](${trimmed})${trailing}`;
        },
      );
      if (next !== segment) changed = true;
      return next;
    })
    .join("");

  const result = changed ? transformed : text;
  if (preprocessCache.size >= PREPROCESS_CACHE_LIMIT) {
    const oldest = preprocessCache.keys().next().value;
    if (oldest !== undefined) preprocessCache.delete(oldest);
  }
  preprocessCache.set(text, result);
  return result;
}
