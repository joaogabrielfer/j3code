/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { useRef, useState } from "react";

import type { EnvironmentId } from "@t3tools/contracts";
import { AtSignIcon, EyeOffIcon, PlusIcon, UsersIcon } from "~/classicIcons";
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
import { j3Api } from "../j3Api";
import { runJ3, useJ3Workspace } from "../j3Store";
import { roomName } from "../roomName";
import {
  applySilentTabCandidate,
  isCursorInsideCodeFence,
  resolveSilentTabComplete,
  type SilentTabCandidate,
} from "../silentTabComplete";
import { useProjects } from "../../state/entities";
import { useJ3Query } from "../useJ3Query";
import { useBotHandle } from "../useBots";

const noop = () => {};

const mentionOf = (handle: string) =>
  new RegExp(`(^|\\s)@${handle.replace(/[^\w-]/g, "")}(!?)(?=$|[\\s.,:;?])`, "gi");

export function RoomComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly room: {
    readonly channel: { readonly id: string; readonly title: string };
    readonly botIds: readonly string[];
  };
  readonly onSent: () => Promise<void>;
}) {
  const { room } = props;
  const botName = useBotHandle();
  const bots = useJ3Workspace((state) => state.workspace.bots).filter((bot) =>
    room.botIds.includes(bot.id),
  );
  const allProjects = useProjects();
  const artifactsQuery = useJ3Query(
    `room-composer-artifacts:${room.channel.id}`,
    () => j3Api.listArtifacts().catch(() => []),
    { visible: true },
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [isMultiline, observeBody] = useComposerMultilinePrompt();
  const speech = useTextFieldSpeech({
    environmentId: props.environmentId,
    ownerKey: `j3-room:${room.channel.id}`,
    label: `#${roomName(room.channel.title)}`,
    text,
    textareaRef: input,
    onTextChange: setText,
    disabled: sending,
  });
  const [choices, setChoices] = useState<{
    readonly start: number;
    readonly end: number;
    readonly candidates: ReadonlyArray<SilentTabCandidate>;
    readonly index: number;
  } | null>(null);

  const everyone = /(^|\s)@all\b/i.test(text);
  const named = everyone ? bots : bots.filter((bot) => mentionOf(bot.name).test(text));
  const whispers =
    named.length > 0 && !everyone && named.some((bot) => text.includes(`@${bot.name}!`));

  const put = (next: string, cursor: number) => {
    setText(next);
    setChoices(null);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(cursor, cursor);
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
    for (const bot of named) {
      next = next.replace(mentionOf(bot.name), `$1@${bot.name}${whispers ? "" : "!"}`);
    }
    put(next, next.length);
  };
  const audience =
    text.trim() === ""
      ? null
      : named.length === 0
        ? "No bot will answer"
        : whispers
          ? "Only they see this"
          : named.length === 1
            ? "1 bot will answer"
            : `${named.length} bots will answer`;
  const pick = (candidate: SilentTabCandidate) => {
    if (choices === null) return;
    const applied = applySilentTabCandidate(text, choices.start, choices.end, candidate);
    put(applied.nextText, applied.nextCursor);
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
      j3Api.postChannelMessage({ channelId: room.channel.id, body }),
    );
    setSending(false);
    if (sent === null) return;
    setText("");
    await props.onSent();
  };

  const submit = () => speech.submitAfterDictation((draft) => void send(draft));

  // The classic composer layout keys on these data attributes; keep them in step with ChatComposer.
  return (
    <div className="chat-composer-lane shrink-0 pt-1.5 pb-4 sm:pb-5">
      <ComposerSurface.Shell contextRow>
        <ComposerSurface.Host>
          {choices ? (
            <ul
              role="listbox"
              aria-label="Complete"
              className="absolute bottom-full left-3 z-20 mb-2 min-w-48 rounded-xl border border-border bg-popover p-1 shadow-float"
            >
              {choices.candidates.map((candidate, index) => (
                <li key={candidate.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === choices.index}
                    onClick={() => pick(candidate)}
                    className="flex h-8 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-sm outline-none hover:bg-fill-hover aria-selected:bg-fill-active"
                  >
                    <span className="font-medium">{candidate.trigger}</span>
                    <span className="truncate text-muted-foreground">{candidate.label}</span>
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
                      <div className="-m-1 grid grid-cols-[minmax(0,1fr)] font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)">
                        {/* Sizes the field, and is what useComposerMultilinePrompt measures. */}
                        <div
                          aria-hidden="true"
                          data-testid="composer-editor"
                          className="composer-tiptap invisible col-start-1 row-start-1 max-h-52 overflow-hidden p-1 whitespace-pre-wrap wrap-break-word"
                        >
                          <p>{text.endsWith("\n") ? `${text}\u00a0` : text}</p>
                        </div>
                        <textarea
                          ref={input}
                          value={text}
                          rows={1}
                          autoFocus
                          readOnly={speech.freezesEditor}
                          aria-label="Message the room"
                          placeholder={`Message #${roomName(room.channel.title)}`}
                          onChange={(event) => {
                            setText(event.target.value);
                            setChoices(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing) return;
                            if (choices) {
                              const step =
                                event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                              if (step !== 0) {
                                event.preventDefault();
                                const count = choices.candidates.length;
                                setChoices({
                                  ...choices,
                                  index: (choices.index + step + count) % count,
                                });
                                return;
                              }
                              const chosen = choices.candidates[choices.index];
                              if ((event.key === "Enter" || event.key === "Tab") && chosen) {
                                event.preventDefault();
                                pick(chosen);
                                return;
                              }
                              if (event.key === "Escape") {
                                event.preventDefault();
                                setChoices(null);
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
                              const slugOf = (title: string) =>
                                title
                                  .toLowerCase()
                                  .replace(/[^a-z0-9]+/g, "-")
                                  .replace(/^-+|-+$/g, "");
                              const result = resolveSilentTabComplete({
                                text,
                                cursor: pos,
                                agents: bots.map((bot) => ({
                                  handle: bot.name,
                                  displayName: botName(bot.id),
                                })),
                                projects: allProjects
                                  .filter((p) => !p.isScratch && p.archivedAt == null)
                                  .map((p) => ({ slug: slugOf(p.title), title: p.title })),
                                artifacts: (artifactsQuery.data ?? []).map((a) => ({
                                  uri: `${a.kind === "adr" ? "adr" : "art"}:${a.slug}`,
                                  label: a.title,
                                })),
                              });
                              if (result === null) return;
                              event.preventDefault();
                              if (result.kind === "expand") put(result.nextText, result.nextCursor);
                              else
                                setChoices({
                                  start: result.rangeStart,
                                  end: result.rangeEnd,
                                  candidates: result.candidates,
                                  index: 0,
                                });
                              return;
                            }
                            if (event.key === "Enter" && !event.shiftKey) {
                              event.preventDefault();
                              submit();
                            }
                          }}
                          className="composer-tiptap col-start-1 row-start-1 block h-full w-full resize-none overflow-y-auto bg-transparent p-1 wrap-break-word text-foreground outline-none placeholder:text-placeholder"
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
                        {bots.map((bot) => (
                          <MenuItem key={bot.id} onClick={() => toggleMention(bot.name)}>
                            <AtSignIcon />
                            {named.includes(bot) && !everyone
                              ? `Stop asking ${botName(bot.id)}`
                              : `Ask ${botName(bot.id)}`}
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
        <div>
          <ComposerSurface.ContextStrip>
            <div className="flex h-7 min-w-0 flex-1 flex-wrap items-center gap-x-0.5 overflow-hidden sm:h-6">
              {bots.map((bot) => (
                <ComposerControl
                  key={bot.id}
                  size="xs"
                  aria-pressed={named.includes(bot)}
                  onClick={() => toggleMention(bot.name)}
                >
                  @{botName(bot.id)}
                </ComposerControl>
              ))}
            </div>
          </ComposerSurface.ContextStrip>
        </div>
      </ComposerSurface.Shell>
    </div>
  );
}
