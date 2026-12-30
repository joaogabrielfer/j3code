/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState } from "react";

import type { EnvironmentId, J3Agent } from "@t3tools/contracts";
import {
  AtSignIcon,
  BlocksIcon,
  Code2Icon,
  EyeOffIcon,
  FileTextIcon,
  FolderCodeIcon,
  PlusIcon,
  RobotIcon,
  ScaleIcon,
  UsersIcon,
} from "~/classicIcons";
import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { ComposerControl } from "../../components/chat/ComposerControl";
import { ComposerPrimaryActions } from "../../components/chat/ComposerPrimaryActions";
import {
  ComposerSurface,
  composerMainSurfaceClassName,
} from "../../components/chat/ComposerSurface";
import { useComposerMultilinePrompt } from "../../components/chat/useComposerMultilinePrompt";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { readProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { j3Api } from "../j3Api";
import { tokenizeJ3ComposerText } from "../j3ComposerHighlight";
import { runJ3, useJ3Workspace } from "../j3Store";
import { roomName } from "../roomName";
import { DEFAULT_J3_SNIPPETS, isCursorInsideCodeFence } from "../silentTabComplete";
import { useRoomMembers } from "../useBots";
import { useJ3Query } from "../useJ3Query";

const noop = () => {};

function shouldAutoFocusRoomComposer(): boolean {
  if (typeof window === "undefined") return false;
  return !window.matchMedia?.("(pointer: coarse)").matches;
}

const mentionOf = (handle: string) =>
  new RegExp(`(^|\\s)@(!?)${handle.replace(/[^\w-]/g, "")}(?=$|[\\s.,:;!?])`, "gi");

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

interface RoomTrigger {
  readonly kind: "ping" | "slash";
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

interface RoomMenuCandidate {
  readonly id: string;
  readonly kind: "agent" | "uri" | "snippet" | "skill";
  readonly iconKind: "agent" | "all" | "project" | "art" | "adr" | "snippet" | "skill";
  readonly trigger: string;
  readonly label: string;
  readonly replacement: string;
  readonly cursorOffsetFromStart?: number;
}

function detectRoomTrigger(text: string, cursor: number): RoomTrigger | null {
  if (isCursorInsideCodeFence(text, cursor)) return null;
  const before = text.slice(0, cursor);
  const match = /(^|[\s([{"'])([@/])([^\s]*)$/.exec(before);
  if (!match) return null;
  const prefixLen = match[1]?.length ?? 0;
  const sigil = match[2];
  const query = match[3] ?? "";
  const start = before.length - (sigil ? sigil.length : 0) - query.length;
  // Ignore URLs or path fragments like foo/bar when preceded by non-boundary (already handled by regex).
  void prefixLen;
  return {
    kind: sigil === "@" ? "ping" : "slash",
    start,
    end: cursor,
    query,
  };
}

function expandSnippetTemplate(template: string): {
  readonly replacement: string;
  readonly cursorOffsetFromStart: number;
} {
  const caret = template.indexOf("|");
  if (caret === -1) return { replacement: template, cursorOffsetFromStart: template.length };
  return {
    replacement: template.slice(0, caret) + template.slice(caret + 1),
    cursorOffsetFromStart: caret,
  };
}

export function RoomComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly room: {
    readonly channel: { readonly id: string; readonly title: string };
    readonly botIds: readonly string[];
  };
  readonly onSent: () => Promise<void>;
}) {
  const { room } = props;
  const allBots = useJ3Workspace((state) => state.workspace.bots);
  const subagentProfiles = useJ3Workspace((state) => state.workspace.subagentProfiles);
  const allRooms = useJ3Workspace((state) => state.workspace.rooms);
  const userHandle = useJ3Workspace((state) => state.workspace.userHandle);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? [];
  const members = useRoomMembers(room.botIds);

  const input = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [sending, setSending] = useState(false);
  const [isMultiline, observeBody] = useComposerMultilinePrompt();

  const speech = useTextFieldSpeech({
    environmentId: props.environmentId,
    ownerKey: `j3-room:${room.channel.id}`,
    label: `#${roomName(room.channel.title)}`,
    text,
    textareaRef: input,
    onTextChange: (next) => {
      setText(next);
      setCursor(next.length);
    },
    disabled: sending,
  });

  const trigger = detectRoomTrigger(text, cursor);
  const artifactsQuery = useJ3Query(
    `room-composer-artifacts:${room.channel.id}`,
    () => j3Api.listArtifacts().catch(() => []),
    { visible: trigger?.kind === "slash" },
  );

  const candidates: ReadonlyArray<RoomMenuCandidate> = (() => {
    if (!trigger) return [];
    const raw = trigger.query.trim();
    const q = raw.toLowerCase();
    if (trigger.kind === "ping") {
      const isWhisper = raw.startsWith("!");
      const cleanQ = (isWhisper ? raw.slice(1) : raw).toLowerCase();
      const prefix = isWhisper ? "@!" : "@";
      const items: RoomMenuCandidate[] = members
        .filter(
          (member) =>
            cleanQ === "" ||
            member.handle.toLowerCase().includes(cleanQ) ||
            member.title.toLowerCase().includes(cleanQ),
        )
        .sort((a, b) => {
          const aStarts = a.handle.toLowerCase().startsWith(cleanQ) ? 0 : 1;
          const bStarts = b.handle.toLowerCase().startsWith(cleanQ) ? 0 : 1;
          return aStarts - bStarts || a.handle.localeCompare(b.handle);
        })
        .map((member) => {
          const hasDistinctTitle =
            member.title !== "" &&
            slugOf(member.title) !== member.handle.toLowerCase() &&
            member.title.toLowerCase() !== member.handle.toLowerCase();
          return {
            id: `ping:${isWhisper ? "!" : ""}${member.id}`,
            kind: "agent",
            iconKind: "agent",
            trigger: `${prefix}${member.handle}`,
            label: isWhisper
              ? "Whisper privately"
              : hasDistinctTitle
                ? member.title
                : member.isSubagent
                  ? "Ping subagent"
                  : member.kind === "daemon"
                    ? "Ping daemon"
                    : "Ping agent",
            replacement: `${prefix}${member.handle} `,
          };
        });
      if (!isWhisper && (cleanQ === "" || "all".startsWith(cleanQ))) {
        items.push({
          id: "ping:all",
          kind: "agent",
          iconKind: "all",
          trigger: "@all",
          label: "Ping everyone in room",
          replacement: "@all ",
        });
      }
      return items;
    }

    const visibleProjects = readProjects().filter((p) => !p.isScratch && p.archivedAt == null);
    const artifacts = artifactsQuery.data ?? [];
    const colonIdx = q.indexOf(":");
    if (colonIdx !== -1) {
      const ns = q.slice(0, colonIdx);
      const rest = q.slice(colonIdx + 1);
      if (ns === "agent") {
        return allBots
          .filter((bot) => bot.name.toLowerCase().includes(rest))
          .map((bot) => ({
            id: `uri:agent:${bot.id}`,
            kind: "uri",
            iconKind: "agent",
            trigger: `/agent:${bot.name}`,
            label: "Passive agent reference (no ping)",
            replacement: `agent:${bot.name} `,
          }));
      }
      if (ns === "user") {
        const handle = userHandle ?? "user";
        if (rest === "" || handle.toLowerCase().includes(rest) || "user".includes(rest)) {
          return [
            {
              id: `uri:user:${handle}`,
              kind: "uri",
              iconKind: "agent",
              trigger: `/user:${handle}`,
              label: "Passive user mention (no ping)",
              replacement: `user:${handle} `,
            },
          ];
        }
        return [];
      }
      if (ns === "project") {
        const secondColon = rest.indexOf(":");
        if (secondColon !== -1) {
          const projSlug = rest.slice(0, secondColon);
          const targetQ = rest.slice(secondColon + 1);
          const botMatches: RoomMenuCandidate[] = allBots
            .filter((bot) => bot.name.toLowerCase().includes(targetQ))
            .map((bot) => ({
              id: `uri:project:${projSlug}:bot:${bot.id}`,
              kind: "uri",
              iconKind: "agent",
              trigger: `/project:${projSlug}:${bot.name}`,
              label: "Passive project agent reference",
              replacement: `project:${projSlug}:${bot.name} `,
            }));
          const matchedProject = visibleProjects.find((p) => slugOf(p.title) === projSlug);
          const groupRooms = allRooms.filter((r) => r.channel.kind === "group");
          const scopedRooms = matchedProject
            ? groupRooms.filter((r) => r.channel.projectId === matchedProject.id)
            : [];
          const candidateRooms = scopedRooms.length > 0 ? scopedRooms : groupRooms;
          const roomMatches: RoomMenuCandidate[] = candidateRooms
            .filter((r) => {
              const rSlug = slugOf(r.channel.title) || r.channel.title.toLowerCase();
              return (
                targetQ === "" ||
                rSlug.includes(targetQ) ||
                r.channel.title.toLowerCase().includes(targetQ)
              );
            })
            .map((r) => {
              const rSlug = slugOf(r.channel.title) || r.channel.title.toLowerCase();
              return {
                id: `uri:project:${projSlug}:room:${r.channel.id}`,
                kind: "uri",
                iconKind: "all",
                trigger: `/project:${projSlug}:${rSlug}`,
                label: `Room: #${roomName(r.channel.title)}`,
                replacement: `project:${projSlug}:${rSlug} `,
              };
            });
          return [...botMatches, ...roomMatches];
        }
        return visibleProjects
          .filter((p) => slugOf(p.title).includes(rest) || p.title.toLowerCase().includes(rest))
          .map((p) => {
            const slug = slugOf(p.title);
            return {
              id: `uri:project:${p.id}`,
              kind: "uri",
              iconKind: "project",
              trigger: `/project:${slug}`,
              label: p.title,
              replacement: `project:${slug} `,
            };
          });
      }
      if (ns === "art" || ns === "adr") {
        return artifacts
          .filter(
            (a) =>
              (ns === "adr" ? a.kind === "adr" : a.kind !== "adr") &&
              (a.slug.toLowerCase().includes(rest) || a.title.toLowerCase().includes(rest)),
          )
          .map((a) => ({
            id: `uri:${ns}:${a.id}`,
            kind: "uri",
            iconKind: ns,
            trigger: `/${ns}:${a.slug}`,
            label: `${a.title} (v${a.version})`,
            replacement: `${ns}:${a.slug} `,
          }));
      }
      if (ns === "snippet") {
        return DEFAULT_J3_SNIPPETS.filter(
          (s) => s.trigger.startsWith(rest) || s.label.toLowerCase().includes(rest),
        ).map((s) => {
          const expanded = expandSnippetTemplate(s.template);
          return {
            id: `uri:snippet:${s.trigger}`,
            kind: "snippet",
            iconKind: "snippet",
            trigger: `/snippet:${s.trigger}`,
            label: s.label,
            replacement: expanded.replacement,
            cursorOffsetFromStart: expanded.cursorOffsetFromStart,
          };
        });
      }
      if (ns === "skill") {
        const seen = new Set<string>();
        const out: RoomMenuCandidate[] = [];
        for (const provider of providers) {
          for (const skill of provider.skills ?? []) {
            const key = skill.name.toLowerCase();
            if (seen.has(key) || !key.includes(rest)) continue;
            seen.add(key);
            out.push({
              id: `uri:skill:${skill.name}`,
              kind: "skill",
              iconKind: "skill",
              trigger: `/skill:${skill.name}`,
              label: skill.shortDescription ?? skill.description ?? "Skill",
              replacement: `/skill:${skill.name} `,
            });
          }
        }
        return out;
      }
      return [];
    }

    const namespaces: RoomMenuCandidate[] = [
      {
        id: "ns:user",
        kind: "uri",
        iconKind: "agent",
        trigger: "/user:",
        label: "Mention user without pinging",
        replacement: "/user:",
      },
      {
        id: "ns:agent",
        kind: "uri",
        iconKind: "agent",
        trigger: "/agent:",
        label: "Mention an agent without pinging",
        replacement: "/agent:",
      },
      {
        id: "ns:project",
        kind: "uri",
        iconKind: "project",
        trigger: "/project:",
        label: "Reference a project or project:name:agent",
        replacement: "/project:",
      },
      {
        id: "ns:art",
        kind: "uri",
        iconKind: "art",
        trigger: "/art:",
        label: "Reference an artifact",
        replacement: "/art:",
      },
      {
        id: "ns:adr",
        kind: "uri",
        iconKind: "adr",
        trigger: "/adr:",
        label: "Reference a decision record",
        replacement: "/adr:",
      },
      {
        id: "ns:snippet",
        kind: "snippet",
        iconKind: "snippet",
        trigger: "/snippet:",
        label: "Insert a codeblock snippet (/snippet:rs, ts, py...)",
        replacement: "/snippet:",
      },
      {
        id: "ns:skill",
        kind: "skill",
        iconKind: "skill",
        trigger: "/skill:",
        label: "Invoke a skill",
        replacement: "/skill:",
      },
    ];
    return namespaces.filter((ns) => q === "" || ns.trigger.slice(1).startsWith(q));
  })();

  const triggerKey = trigger ? `${trigger.kind}:${trigger.start}:${trigger.query}` : null;
  const menuOpen = trigger !== null && candidates.length > 0 && dismissedTriggerKey !== triggerKey;
  const safeIndex = candidates.length === 0 ? 0 : Math.min(highlightedIndex, candidates.length - 1);

  const everyone = /(^|\s)@all\b/i.test(text);
  const named = everyone
    ? members
    : members.filter((member) => mentionOf(member.handle).test(text));
  const whispers =
    named.length > 0 &&
    !everyone &&
    named.some((member) =>
      new RegExp(`(^|\\s)@!${member.handle.replace(/[^\w-]/g, "")}(?=$|[\\s.,:;!?])`, "i").test(
        text,
      ),
    );

  const put = (next: string, nextCursor: number) => {
    setText(next);
    setCursor(nextCursor);
    setHighlightedIndex(0);
    setDismissedTriggerKey(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };
  const toggleMention = (handle: string) => {
    if (mentionOf(handle).test(text)) {
      const next = text.replace(mentionOf(handle), "").trimStart();
      put(next, next.length);
    } else {
      const next = `@${handle} ${text}`;
      put(next, next.length);
    }
  };
  const toggleWhisper = () => {
    let next = text;
    for (const member of named) {
      next = next.replace(mentionOf(member.handle), `$1@${whispers ? "" : "!"}${member.handle}`);
    }
    put(next, next.length);
  };
  const audience =
    text.trim() === ""
      ? null
      : named.length === 0
        ? "No agent will answer"
        : whispers
          ? "Only they see this"
          : named.length === 1
            ? "1 agent will answer"
            : `${named.length} agents will answer`;
  const pick = (candidate: RoomMenuCandidate) => {
    if (!trigger) return;
    const before = text.slice(0, trigger.start);
    const after = text.slice(trigger.end);
    const nextText = `${before}${candidate.replacement}${after}`;
    const offset = candidate.cursorOffsetFromStart ?? candidate.replacement.length;
    put(nextText, before.length + offset);
  };
  const toggleEveryone = () => {
    const next = everyone ? text.replace(/(^|\s)@all\b/gi, "").trimStart() : `@all ${text}`;
    put(next, next.length);
  };
  const send = async (draft: string) => {
    const body = draft.trim();
    if (body === "" || sending) return;
    setSending(true);
    const sent = await runJ3("Could not send", () =>
      j3Api.postChannelMessage({
        channelId: room.channel.id,
        body,
        ...(named.length > 0
          ? {
              deliveryMode: whispers ? "whisper" : "ping",
              targetAgentIds: named.map((member) => member.id),
            }
          : {}),
      }),
    );
    setSending(false);
    if (sent === null) return;
    setText("");
    setCursor(0);
    await props.onSent();
  };

  const submit = () => speech.submitAfterDictation((draft) => void send(draft));

  const highlightBots: J3Agent[] = [...allBots];
  const seenHighlightHandles = new Set(allBots.map((bot) => bot.name.toLowerCase()));
  for (const member of members) {
    const key = member.handle.toLowerCase();
    if (seenHighlightHandles.has(key)) continue;
    seenHighlightHandles.add(key);
    highlightBots.push({
      id: member.id,
      name: member.handle,
      systemPrompt: "",
      providerInstanceId: null,
      modelId: null,
      memoryTreeId: "",
      turnBudgetPerHour: 0,
      capabilities: [],
      createdAt: "",
    });
  }
  for (const profile of subagentProfiles ?? []) {
    const handle = slugOf(profile.handle);
    if (!handle || seenHighlightHandles.has(handle)) continue;
    seenHighlightHandles.add(handle);
    highlightBots.push({
      id: profile.id,
      name: handle,
      systemPrompt: "",
      providerInstanceId: null,
      modelId: null,
      memoryTreeId: "",
      turnBudgetPerHour: 0,
      capabilities: [],
      createdAt: "",
    });
  }

  // preserveMetrics keeps glyph widths identical to the underlying textarea so the caret never drifts.
  const highlightedSegments = tokenizeJ3ComposerText(
    text,
    {
      bots: highlightBots,
      userHandle,
      envId: props.environmentId,
    },
    { preserveMetrics: true },
  );

  const renderCandidateIcon = (kind: RoomMenuCandidate["iconKind"]) => {
    switch (kind) {
      case "agent":
        return <RobotIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
      case "all":
        return <UsersIcon className="size-4 shrink-0 text-primary" aria-hidden />;
      case "project":
        return <FolderCodeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
      case "adr":
        return <ScaleIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
      case "snippet":
        return <Code2Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
      case "skill":
        return <BlocksIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
      default:
        return <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
    }
  };

  // The classic composer layout keys on these data attributes; keep them in step with ChatComposer.
  return (
    <div className="chat-composer-lane shrink-0 pt-1.5 pb-4 sm:pb-5">
      <ComposerSurface.Shell data-room-composer="true">
        <ComposerSurface.Host>
          {menuOpen ? (
            <ul
              role="listbox"
              aria-label="Suggestions"
              className="absolute bottom-full left-3 z-20 mb-2 max-h-64 min-w-64 max-w-96 overflow-y-auto rounded-xl border border-border/80 bg-popover p-1 shadow-float"
            >
              {candidates.map((candidate, index) => (
                <li key={candidate.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === safeIndex}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    onClick={() => pick(candidate)}
                    className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm outline-none hover:bg-fill-hover aria-selected:bg-fill-active"
                  >
                    {renderCandidateIcon(candidate.iconKind)}
                    <span className="shrink-0 font-medium text-foreground">
                      {candidate.trigger}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {candidate.label}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <form
            data-chat-composer-form="true"
            className="relative z-10"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div data-chat-composer-main-surface="true" className={composerMainSurfaceClassName()}>
              <div
                data-chat-composer-surface="true"
                data-chat-composer-mobile-collapsed="false"
                className="rounded-2xl"
              >
                <div
                  ref={observeBody}
                  data-chat-composer-body="true"
                  data-composer-multiline={isMultiline || undefined}
                  className="relative px-4 pt-3.5 pb-2 sm:pt-4"
                >
                  <div data-composer-prompt="">
                    <TextFieldDictationCover speech={speech} inset="flush">
                      <div className="-m-1 grid max-h-40 min-h-6 grid-cols-[minmax(0,1fr)] overflow-y-auto font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) font-normal [scrollbar-width:none] max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)">
                        {/* Mirrored highlight layer: sizes the field AND renders live @ping / URI colors with identical metrics. */}
                        <div
                          ref={highlightRef}
                          aria-hidden="true"
                          data-testid="composer-editor"
                          className="composer-tiptap pointer-events-none col-start-1 row-start-1 m-0 box-border min-h-6 w-full overflow-hidden border-0 p-1 font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) leading-5 font-normal whitespace-pre-wrap break-words wrap-break-word text-foreground max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)"
                        >
                          {highlightedSegments.map((seg) =>
                            seg.className || seg.backgroundStyle ? (
                              <span
                                key={`${seg.start}:${seg.end}`}
                                className={seg.className ?? undefined}
                                style={
                                  seg.backgroundStyle
                                    ? { backgroundColor: seg.backgroundStyle }
                                    : undefined
                                }
                              >
                                {seg.text}
                              </span>
                            ) : (
                              <span key={`${seg.start}:${seg.end}`}>{seg.text}</span>
                            ),
                          )}
                          {text === "" || text.endsWith("\n") ? "\u00a0" : null}
                        </div>
                        <textarea
                          ref={input}
                          value={text}
                          rows={1}
                          autoFocus={shouldAutoFocusRoomComposer()}
                          spellCheck={false}
                          readOnly={speech.freezesEditor}
                          aria-label="Message the room"
                          placeholder={`Message #${roomName(room.channel.title)} (@ ping, / refs & skills)`}
                          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
                          onChange={(event) => {
                            setText(event.target.value);
                            setCursor(event.target.selectionStart);
                            setHighlightedIndex(0);
                            setDismissedTriggerKey(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing) return;
                            const isCtrlNext =
                              event.ctrlKey &&
                              !event.metaKey &&
                              !event.altKey &&
                              !event.shiftKey &&
                              (event.key === "n" || event.key === "N");
                            const isCtrlPrev =
                              event.ctrlKey &&
                              !event.metaKey &&
                              !event.altKey &&
                              !event.shiftKey &&
                              (event.key === "p" || event.key === "P");

                            if (menuOpen) {
                              const step =
                                event.key === "ArrowDown" || isCtrlNext
                                  ? 1
                                  : event.key === "ArrowUp" || isCtrlPrev
                                    ? -1
                                    : 0;
                              if (step !== 0) {
                                event.preventDefault();
                                const count = candidates.length;
                                setHighlightedIndex((safeIndex + step + count) % count);
                                return;
                              }
                              const chosen = candidates[safeIndex];
                              if ((event.key === "Enter" || event.key === "Tab") && chosen) {
                                event.preventDefault();
                                pick(chosen);
                                return;
                              }
                              if (event.key === "Escape") {
                                event.preventDefault();
                                setDismissedTriggerKey(triggerKey);
                                return;
                              }
                            }
                            if (event.key === "Tab" && !event.shiftKey) {
                              const pos = event.currentTarget.selectionStart;
                              if (isCursorInsideCodeFence(text, pos)) {
                                event.preventDefault();
                                put(`${text.slice(0, pos)}  ${text.slice(pos)}`, pos + 2);
                                return;
                              }
                              const chosen = candidates[safeIndex];
                              if (trigger && chosen) {
                                event.preventDefault();
                                pick(chosen);
                                return;
                              }
                            }
                            if (event.key === "Enter" && !event.shiftKey) {
                              event.preventDefault();
                              submit();
                            }
                          }}
                          className="composer-tiptap col-start-1 row-start-1 m-0 block box-border min-h-6 w-full resize-none overflow-hidden border-0 bg-transparent p-1 font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) leading-5 font-normal whitespace-pre-wrap break-words wrap-break-word text-transparent caret-foreground outline-none selection:bg-primary/25 placeholder:text-placeholder max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)"
                        />
                      </div>
                    </TextFieldDictationCover>
                  </div>
                </div>
                <div
                  data-chat-composer-footer="true"
                  className="flex min-w-0 flex-nowrap items-center px-2 pb-2"
                >
                  <div className="me-2">
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            aria-label="Choose who to ask"
                          />
                        }
                      >
                        <PlusIcon aria-hidden="true" />
                      </MenuTrigger>
                      <MenuPopup side="top" align="start">
                        {members.map((member) => (
                          <MenuItem key={member.id} onClick={() => toggleMention(member.handle)}>
                            <AtSignIcon />
                            {named.includes(member) && !everyone
                              ? `Stop asking @${member.handle}`
                              : `Ask @${member.handle}`}
                          </MenuItem>
                        ))}
                        <MenuItem onClick={toggleEveryone}>
                          <UsersIcon />
                          {everyone ? "Stop asking everyone" : "Ask everyone"}
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem disabled={named.length === 0 || everyone} onClick={toggleWhisper}>
                          <EyeOffIcon />
                          {whispers ? "Ask in the open" : "Ask privately"}
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </div>
                  <div
                    data-chat-composer-actions="right"
                    className="relative flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-2"
                  >
                    <div
                      data-chat-composer-controls="footer"
                      className="relative flex min-w-0 flex-1 items-center justify-end gap-0.5"
                    >
                      <span
                        role="status"
                        className="truncate px-1.75 text-xs text-muted-foreground"
                      >
                        {audience}
                      </span>
                      {named.length > 0 && !everyone ? (
                        <ComposerControl size="xs" aria-pressed={whispers} onClick={toggleWhisper}>
                          <EyeOffIcon />
                          Private
                        </ComposerControl>
                      ) : null}
                    </div>
                    <span className="inline-flex empty:hidden">
                      <TextFieldSpeechControls speech={speech} disabled={sending} />
                    </span>
                    <ComposerPrimaryActions
                      compact={false}
                      canOperateThread
                      pendingAction={null}
                      isRunning={false}
                      canInterrupt={false}
                      isSendBusy={sending}
                      sendDisabledReason={null}
                      isEnvironmentUnavailable={false}
                      isPreparingWorktree={false}
                      voiceInputActive={speech.blocksSubmission}
                      hasSendableContent={text.trim() !== "" || speech.blocksSubmission}
                      onPreviousPendingQuestion={noop}
                      onInterrupt={noop}
                    />
                  </div>
                </div>
              </div>
            </div>
          </form>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}
