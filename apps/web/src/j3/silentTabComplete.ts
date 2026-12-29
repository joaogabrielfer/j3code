/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
export interface J3SlashSnippet {
  readonly trigger: string;
  readonly label: string;
  readonly kind: "snippet" | "skill";
  /** Replacement text; optional `|` marks where the cursor should land after expansion. */
  readonly template: string;
}

export interface J3AgentMentionCandidate {
  readonly handle: string;
  readonly displayName?: string;
}

export interface J3UriRefCandidate {
  readonly uri: string;
  readonly label: string;
}

export interface SilentTabCompleteContext {
  readonly text: string;
  readonly cursor: number;
  readonly snippets?: ReadonlyArray<J3SlashSnippet>;
  readonly skills?: ReadonlyArray<string>;
  readonly harnessCommands?: ReadonlyArray<string>;
  readonly agents?: ReadonlyArray<J3AgentMentionCandidate>;
  readonly userHandle?: string | undefined;
  readonly projects?: ReadonlyArray<{ readonly slug: string; readonly title: string }>;
  readonly rooms?: ReadonlyArray<{ readonly slug: string; readonly title: string }>;
  readonly artifacts?: ReadonlyArray<J3UriRefCandidate>;
  readonly tasks?: ReadonlyArray<J3UriRefCandidate>;
  readonly boards?: ReadonlyArray<J3UriRefCandidate>;
}

export interface SilentTabCandidate {
  readonly id: string;
  readonly trigger: string;
  readonly label: string;
  readonly category: "snippet" | "skill" | "harness" | "namespace" | "agent" | "uri";
  readonly replacement: string;
  readonly cursorOffsetFromReplacementStart: number;
}

export type SilentTabCompleteResult =
  | {
      readonly kind: "expand";
      readonly rangeStart: number;
      readonly rangeEnd: number;
      readonly candidate: SilentTabCandidate;
      readonly nextText: string;
      readonly nextCursor: number;
    }
  | {
      readonly kind: "ambiguous";
      readonly rangeStart: number;
      readonly rangeEnd: number;
      readonly prefix: string;
      readonly candidates: ReadonlyArray<SilentTabCandidate>;
    };

export const DEFAULT_J3_SNIPPETS: ReadonlyArray<J3SlashSnippet> = [
  { trigger: "rs", label: "Rust codeblock", kind: "snippet", template: "```rust\n|\n```" },
  { trigger: "ts", label: "TypeScript codeblock", kind: "snippet", template: "```ts\n|\n```" },
  { trigger: "tsx", label: "TSX codeblock", kind: "snippet", template: "```tsx\n|\n```" },
  { trigger: "js", label: "JavaScript codeblock", kind: "snippet", template: "```js\n|\n```" },
  { trigger: "py", label: "Python codeblock", kind: "snippet", template: "```python\n|\n```" },
  { trigger: "sh", label: "Shell codeblock", kind: "snippet", template: "```bash\n|\n```" },
  { trigger: "sql", label: "SQL codeblock", kind: "snippet", template: "```sql\n|\n```" },
  { trigger: "json", label: "JSON codeblock", kind: "snippet", template: "```json\n|\n```" },
  { trigger: "md", label: "Markdown codeblock", kind: "snippet", template: "```md\n|\n```" },
  { trigger: "lisp", label: "Common Lisp codeblock", kind: "snippet", template: "```lisp\n|\n```" },
  { trigger: "go", label: "Go codeblock", kind: "snippet", template: "```go\n|\n```" },
  { trigger: "diff", label: "Diff codeblock", kind: "snippet", template: "```diff\n|\n```" },
];

/** Returns true if the cursor currently sits inside an unclosed triple-backtick code fence. */
export function isCursorInsideCodeFence(text: string, cursor: number): boolean {
  const before = text.slice(0, Math.max(0, Math.min(text.length, cursor)));
  const fences = before.match(/```/g);
  return (fences?.length ?? 0) % 2 === 1;
}

function expandTemplate(template: string): {
  readonly replacement: string;
  readonly cursorOffset: number;
} {
  const caretIndex = template.indexOf("|");
  if (caretIndex === -1) {
    return { replacement: template, cursorOffset: template.length };
  }
  return {
    replacement: template.slice(0, caretIndex) + template.slice(caretIndex + 1),
    cursorOffset: caretIndex,
  };
}

export function applySilentTabCandidate(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  candidate: SilentTabCandidate,
): { readonly nextText: string; readonly nextCursor: number } {
  const nextText = text.slice(0, rangeStart) + candidate.replacement + text.slice(rangeEnd);
  const nextCursor = rangeStart + candidate.cursorOffsetFromReplacementStart;
  return { nextText, nextCursor };
}

/** Silent Tab-complete for J3 (`/` namespaces/snippets/skills/harness and `@` agent pings). */
export function resolveSilentTabComplete(
  ctx: SilentTabCompleteContext,
): SilentTabCompleteResult | null {
  const cursor = Math.max(0, Math.min(ctx.text.length, ctx.cursor));
  if (isCursorInsideCodeFence(ctx.text, cursor)) {
    return null;
  }

  let tokenStart = cursor;
  while (tokenStart > 0 && !/\s/.test(ctx.text[tokenStart - 1] ?? "")) {
    tokenStart -= 1;
  }

  const token = ctx.text.slice(tokenStart, cursor);
  if (token.length < 2) {
    return null;
  }

  const sigil = token[0];
  if (sigil === "/") {
    const rawQuery = token.slice(1).toLowerCase();
    // Ignore filesystem paths like /home/user or /tmp/foo.
    if (rawQuery.includes("/") || rawQuery.includes("\\")) {
      return null;
    }

    const snippets = ctx.snippets ?? DEFAULT_J3_SNIPPETS;
    const skills = ctx.skills ?? [];
    const harnessCommands = ctx.harnessCommands ?? [];
    const agents = ctx.agents ?? [];
    const projects = ctx.projects ?? [];
    const artifacts = ctx.artifacts ?? [];
    const tasks = ctx.tasks ?? [];
    const boards = ctx.boards ?? [];

    const snippetCandidates: Array<SilentTabCandidate> = snippets.map((snippet) => {
      const expanded = expandTemplate(snippet.template);
      return {
        id: `snippet:${snippet.trigger}`,
        trigger: `/snippet:${snippet.trigger}`,
        label: snippet.label,
        category: "snippet",
        replacement: expanded.replacement,
        cursorOffsetFromReplacementStart: expanded.cursorOffset,
      };
    });
    const skillCandidates: Array<SilentTabCandidate> = skills.map((skill) => {
      const normalized = skill.replace(/^\/+/, "");
      const text = `/skill:${normalized} `;
      return {
        id: `skill:${normalized}`,
        trigger: `/skill:${normalized}`,
        label: `Skill /skill:${normalized}`,
        category: "skill",
        replacement: text,
        cursorOffsetFromReplacementStart: text.length,
      };
    });
    const harnessCandidates: Array<SilentTabCandidate> = harnessCommands.map((cmd) => {
      const normalized = cmd.replace(/^\/+/, "");
      const text = `/harness:${normalized} `;
      return {
        id: `harness:${normalized}`,
        trigger: `/harness:${normalized}`,
        label: `Harness /harness:${normalized}`,
        category: "harness",
        replacement: text,
        cursorOffsetFromReplacementStart: text.length,
      };
    });
    const agentUriCandidates: Array<SilentTabCandidate> = agents.map((agent) => {
      const text = `agent:${agent.handle} `;
      return {
        id: `uri-agent:${agent.handle}`,
        trigger: `/agent:${agent.handle}`,
        label: agent.displayName ? `${agent.displayName} (passive ref)` : `agent:${agent.handle}`,
        category: "agent",
        replacement: text,
        cursorOffsetFromReplacementStart: text.length,
      };
    });
    const userUriHandle = ctx.userHandle?.trim().replace(/^@+/, "") || "user";
    const userUriCandidates: Array<SilentTabCandidate> = [
      {
        id: `uri-user:${userUriHandle}`,
        trigger: `/user:${userUriHandle}`,
        label: `${userUriHandle} (passive mention, no ping)`,
        category: "uri",
        replacement: `user:${userUriHandle} `,
        cursorOffsetFromReplacementStart: `user:${userUriHandle} `.length,
      },
    ];
    const projectUriCandidates: Array<SilentTabCandidate> = projects.flatMap((project) => {
      const text = `project:${project.slug} `;
      const base: SilentTabCandidate = {
        id: `uri-project:${project.slug}`,
        trigger: `/project:${project.slug}`,
        label: project.title,
        category: "uri",
        replacement: text,
        cursorOffsetFromReplacementStart: text.length,
      };
      const memberAgents: SilentTabCandidate[] = agents.map((agent) => {
        const nested = `project:${project.slug}:${agent.handle} `;
        return {
          id: `uri-project:${project.slug}:agent:${agent.handle}`,
          trigger: `/project:${project.slug}:${agent.handle}`,
          label: `${project.title} · @${agent.handle} (passive ref)`,
          category: "uri",
          replacement: nested,
          cursorOffsetFromReplacementStart: nested.length,
        };
      });
      const memberRooms: SilentTabCandidate[] = (ctx.rooms ?? []).map((room) => {
        const nested = `project:${project.slug}:${room.slug} `;
        return {
          id: `uri-project:${project.slug}:room:${room.slug}`,
          trigger: `/project:${project.slug}:${room.slug}`,
          label: `${project.title} · #${room.title}`,
          category: "uri",
          replacement: nested,
          cursorOffsetFromReplacementStart: nested.length,
        };
      });
      return [base, ...memberRooms, ...memberAgents];
    });
    const artifactUriCandidates: Array<SilentTabCandidate> = artifacts.map((art) => {
      const slug = art.uri.slice(art.uri.indexOf(":") + 1);
      const scheme = art.uri.slice(0, art.uri.indexOf(":")) || "art";
      const text = `${art.uri} `;
      return {
        id: `uri-${art.uri}`,
        trigger: `/${scheme}:${slug}`,
        label: art.label,
        category: "uri",
        replacement: text,
        cursorOffsetFromReplacementStart: text.length,
      };
    });
    const taskUriCandidates: Array<SilentTabCandidate> = tasks.map((task) => {
      const id = task.uri.slice(task.uri.indexOf(":") + 1);
      const text = `${task.uri} `;
      return {
        id: `uri-${task.uri}`,
        trigger: `/task:${id}`,
        label: task.label,
        category: "uri",
        replacement: text,
        cursorOffsetFromReplacementStart: text.length,
      };
    });
    const boardUriCandidates: Array<SilentTabCandidate> = boards.map((board) => {
      const id = board.uri.slice(board.uri.indexOf(":") + 1);
      const text = `${board.uri} `;
      return {
        id: `uri-${board.uri}`,
        trigger: `/board:${id}`,
        label: board.label,
        category: "uri",
        replacement: text,
        cursorOffsetFromReplacementStart: text.length,
      };
    });

    const colonIndex = rawQuery.indexOf(":");
    let matches: ReadonlyArray<SilentTabCandidate>;

    if (colonIndex !== -1) {
      const ns = rawQuery.slice(0, colonIndex);
      const itemQuery = rawQuery.slice(colonIndex + 1);
      const pool =
        ns === "snippet"
          ? snippetCandidates
          : ns === "skill"
            ? skillCandidates
            : ns === "harness"
              ? harnessCandidates
              : ns === "agent"
                ? agentUriCandidates
                : ns === "user"
                  ? userUriCandidates
                  : ns === "project"
                    ? projectUriCandidates
                    : ns === "art" || ns === "adr"
                      ? artifactUriCandidates.filter((c) => c.trigger.startsWith(`/${ns}:`))
                      : ns === "task"
                        ? taskUriCandidates
                        : ns === "board"
                          ? boardUriCandidates
                          : [];
      const exact = pool.filter((c) => c.trigger.slice(colonIndex + 2).toLowerCase() === itemQuery);
      matches =
        exact.length === 1
          ? exact
          : pool.filter((c) =>
              c.trigger
                .slice(colonIndex + 2)
                .toLowerCase()
                .startsWith(itemQuery),
            );
    } else {
      // Match namespaces (/sk -> /skill:, /sn -> /snippet:, /h -> /harness:) plus flat shorthand (/rs, /skill).
      const namespaces: Array<SilentTabCandidate> = [
        {
          id: "ns:skill",
          trigger: "/skill:",
          label: "Skills (/skill:<name>)",
          category: "namespace",
          replacement: "/skill:",
          cursorOffsetFromReplacementStart: "/skill:".length,
        },
        {
          id: "ns:snippet",
          trigger: "/snippet:",
          label: "Snippets (/snippet:<trigger>)",
          category: "namespace",
          replacement: "/snippet:",
          cursorOffsetFromReplacementStart: "/snippet:".length,
        },
        {
          id: "ns:harness",
          trigger: "/harness:",
          label: "Harness commands (/harness:<cmd>)",
          category: "namespace",
          replacement: "/harness:",
          cursorOffsetFromReplacementStart: "/harness:".length,
        },
        {
          id: "ns:agent",
          trigger: "/agent:",
          label: "Mention agent without pinging (/agent:<handle>)",
          category: "namespace",
          replacement: "/agent:",
          cursorOffsetFromReplacementStart: "/agent:".length,
        },
        {
          id: "ns:user",
          trigger: "/user:",
          label: "Mention user without pinging (/user:<handle>)",
          category: "namespace",
          replacement: "/user:",
          cursorOffsetFromReplacementStart: "/user:".length,
        },
        {
          id: "ns:project",
          trigger: "/project:",
          label: "Reference project, room, or agent (/project:<slug>[:<member>])",
          category: "namespace",
          replacement: "/project:",
          cursorOffsetFromReplacementStart: "/project:".length,
        },
        {
          id: "ns:art",
          trigger: "/art:",
          label: "Reference artifact (/art:<slug>)",
          category: "namespace",
          replacement: "/art:",
          cursorOffsetFromReplacementStart: "/art:".length,
        },
        {
          id: "ns:task",
          trigger: "/task:",
          label: "Reference task (/task:<id>)",
          category: "namespace",
          replacement: "/task:",
          cursorOffsetFromReplacementStart: "/task:".length,
        },
        {
          id: "ns:board",
          trigger: "/board:",
          label: "Reference board (/board:<id>)",
          category: "namespace",
          replacement: "/board:",
          cursorOffsetFromReplacementStart: "/board:".length,
        },
      ];
      const flatCandidates: Array<SilentTabCandidate> = [
        ...snippets.map((snippet) => {
          const expanded = expandTemplate(snippet.template);
          return {
            id: `snippet:${snippet.trigger}`,
            trigger: `/${snippet.trigger}`,
            label: snippet.label,
            category: snippet.kind,
            replacement: expanded.replacement,
            cursorOffsetFromReplacementStart: expanded.cursorOffset,
          };
        }),
        ...skills.map((skill) => {
          const normalized = skill.replace(/^\/+/, "");
          return {
            id: `skill:${normalized}`,
            trigger: `/${normalized}`,
            label: `Skill /skill:${normalized}`,
            category: "skill" as const,
            replacement: `/skill:${normalized} `,
            cursorOffsetFromReplacementStart: `/skill:${normalized} `.length,
          };
        }),
      ];
      const exactFlat = flatCandidates.filter((c) => c.trigger.slice(1).toLowerCase() === rawQuery);
      if (exactFlat.length === 1) {
        matches = exactFlat;
      } else {
        const nsMatches = namespaces.filter((n) => n.trigger.slice(1).startsWith(rawQuery));
        const flatMatches = flatCandidates.filter((c) =>
          c.trigger.slice(1).toLowerCase().startsWith(rawQuery),
        );
        matches = [...nsMatches, ...flatMatches];
      }
    }

    if (matches.length === 0) return null;
    if (matches.length === 1) {
      const candidate = matches[0]!;
      const applied = applySilentTabCandidate(ctx.text, tokenStart, cursor, candidate);
      return {
        kind: "expand",
        rangeStart: tokenStart,
        rangeEnd: cursor,
        candidate,
        ...applied,
      };
    }

    return {
      kind: "ambiguous",
      rangeStart: tokenStart,
      rangeEnd: cursor,
      prefix: token,
      candidates: matches,
    };
  }

  if (sigil === "@") {
    const isWhisper = token.startsWith("@!");
    const rawQuery = (isWhisper ? token.slice(2) : token.slice(1)).toLowerCase();
    if (!rawQuery) return null;

    const agents = ctx.agents ?? [];
    const candidates: Array<SilentTabCandidate> = agents
      .filter((a) => a.handle.toLowerCase().startsWith(rawQuery))
      .map((a) => {
        const prefix = isWhisper ? "@!" : "@";
        const mention = `${prefix}${a.handle} `;
        return {
          id: `agent:${a.handle}`,
          trigger: `${prefix}${a.handle}`,
          label: a.displayName ? `${a.displayName} (@${a.handle})` : `@${a.handle}`,
          category: "agent" as const,
          replacement: mention,
          cursorOffsetFromReplacementStart: mention.length,
        };
      });

    if (candidates.length === 0) return null;
    if (candidates.length === 1) {
      const candidate = candidates[0]!;
      const applied = applySilentTabCandidate(ctx.text, tokenStart, cursor, candidate);
      return {
        kind: "expand",
        rangeStart: tokenStart,
        rangeEnd: cursor,
        candidate,
        ...applied,
      };
    }

    return {
      kind: "ambiguous",
      rangeStart: tokenStart,
      rangeEnd: cursor,
      prefix: token,
      candidates,
    };
  }

  return null;
}
