import { msg, useGT, useMessages } from "gt-react";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "@t3tools/client-runtime/thread-pull-requests";
import {
  matchComposerEnvironmentItems,
  matchComposerThreadItems,
} from "@t3tools/client-runtime/composerThreadItems";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import type {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  PullRequestListInput,
  ServerProvider,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "@t3tools/shared/composerPullRequestMatches";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";

import type { ComposerTrigger } from "../../composer-logic";
import type { DraftId } from "../../composerDraftStore";
import { useJ3Workspace } from "../../j3/j3Store";
import { j3Api } from "../../j3/j3Api";
import { DEFAULT_J3_SNIPPETS } from "../../j3/silentTabComplete";
import { useJ3Query } from "../../j3/useJ3Query";
import {
  dedupeSlashMenuItems,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
} from "@t3tools/client-runtime/providerSkills";
import { searchProviderSkills } from "../../providerSkillSearch";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { useEnvironmentIdentities, useEnvironmentMachines } from "~/state/environments";
import { offersLinkedEnvironmentsAtom } from "~/state/peerLinks";
import {
  pullRequestEnvironment,
  usePullRequestList,
  type EnvironmentQueryTarget,
} from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useComposerPathSearch, useDebouncedValue, useThreadSearch } from "~/state/queries";
import {
  matchesPullRequestQuery,
  rankPullRequestMatches,
} from "../pullRequest/pullRequestList.logic";
import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { matchComposerModelItems } from "./composerModelMentions";
import type { ModelEsque } from "./providerIconUtils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";

const COMPOSER_PULL_REQUEST_LIST_LIMIT = 99;
const COMPOSER_PULL_REQUEST_RESULT_LIMIT = 12;
// React Compiler will not cache `items` around inline gt`` calls, which re-rendered every row per keypress.
const MODEL_COMMAND_DESCRIPTION = msg("Switch response model for this thread");
const SIDE_COMMAND_DESCRIPTION = msg("Ask a side question in a new side chat");
const BTW_COMMAND_DESCRIPTION = msg("Same as /side");
const CLEAR_COMMAND_DESCRIPTION = msg("Start a fresh session; earlier messages stay visible");
const EMPTY_PULL_REQUEST_LIST_TARGETS: ReadonlyArray<EnvironmentQueryTarget<PullRequestListInput>> =
  [];

/** Builds the @, /, $ and # suggestion lists, running the searches each trigger needs. */
export function useComposerMenuItems({
  composerTrigger,
  environmentId,
  linkedEnvironments,
  gitCwd,
  activeThreadId,
  pullRequestProjectId,
  pullRequestRepository,
  threadPullRequests,
  sideChatAvailable,
  sideChatDisabledReason,
  freshSessionAvailable,
  compactSlashCommandAvailable,
  slashCommandAtPromptStart,
  selectedProvider,
  selectedProviderSkills,
  selectedProviderSlashCommands,
  showSkillsInSlashMenu,
  workspaceSkillsScanning,
  questionAttachmentTarget,
  modelMentions,
}: {
  readonly composerTrigger: ComposerTrigger | null;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly gitCwd: string | null;
  readonly activeThreadId: ThreadId | null;
  readonly pullRequestProjectId: ProjectId | null;
  readonly pullRequestRepository: string | null;
  readonly threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
  readonly freshSessionAvailable: boolean;
  readonly compactSlashCommandAvailable: boolean;
  readonly slashCommandAtPromptStart: boolean;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedProviderSkills: ServerProvider["skills"];
  readonly selectedProviderSlashCommands: ServerProvider["slashCommands"];
  readonly showSkillsInSlashMenu: boolean;
  readonly workspaceSkillsScanning: boolean;
  readonly questionAttachmentTarget: DraftId | null;
  readonly modelMentions: {
    readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
    readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  };
}) {
  const gt = useGT();
  const messages = useMessages();
  // Thread mentions rank by recency as of when the composer mounted.
  const [now] = useState(() => Date.now());
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const pathTriggerQuery = composerTrigger?.kind === "path" ? composerTrigger.query : "";
  const pullRequestTriggerQuery =
    composerTrigger?.kind === "pull-request" ? composerTrigger.query : "";
  const pullRequestTextQuery =
    composerTriggerKind === "pull-request" &&
    pullRequestTriggerQuery.length > 0 &&
    !/^\d+$/u.test(pullRequestTriggerQuery)
      ? pullRequestTriggerQuery
      : null;
  const debouncedPullRequestTextQuery = useDebouncedValue(pullRequestTextQuery, 180);
  const settledPullRequestTextQuery =
    pullRequestTextQuery === debouncedPullRequestTextQuery ? pullRequestTextQuery : null;
  const isPathTrigger = composerTriggerKind === "path";
  const environmentThreadShells = useVisibleThreadShells(isPathTrigger);
  const j3Bots = useJ3Workspace((state) => state.workspace.bots);
  const allProjects = useProjects();
  const slashArtifactsQuery = useJ3Query(
    "composer-slash-artifacts",
    () => j3Api.listArtifacts().catch(() => []),
    { visible: composerTrigger?.kind === "slash-command" },
  );
  // Mounts older settled threads matching the mention, here and on linked machines, which shells
  // may leave out.
  useThreadSearch(
    isPathTrigger ? [environmentId, ...linkedEnvironments.keys()] : [],
    pathTriggerQuery,
    { titlesOnly: true },
  );
  // The user's machines feed `@` machine matches; the catalog summary is cheap and stable.
  const environmentIdentities = useEnvironmentIdentities();
  const environmentMachines = useEnvironmentMachines();
  const offersMachines = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  const workspaceEntries = useComposerPathSearch(
    {
      environmentId,
      cwd: isPathTrigger ? gitCwd : null,
      query: isPathTrigger ? pathTriggerQuery : null,
    },
    messages,
  );

  const pullRequestListTargets =
    composerTriggerKind !== "pull-request" ||
    pullRequestProjectId === null ||
    (pullRequestTextQuery !== null && settledPullRequestTextQuery === null)
      ? EMPTY_PULL_REQUEST_LIST_TARGETS
      : [
          {
            environmentId,
            input: {
              state: "all" as const,
              projectId: pullRequestProjectId,
              limit: COMPOSER_PULL_REQUEST_LIST_LIMIT,
              ...(settledPullRequestTextQuery === null
                ? {}
                : { query: settledPullRequestTextQuery }),
            },
          },
        ];
  const pullRequestLookup = usePullRequestList(pullRequestListTargets);
  const pullRequestTriggerNumber = (() => {
    if (composerTrigger?.kind !== "pull-request" || composerTrigger.query.length === 0) {
      return null;
    }
    const number = Number(composerTrigger.query);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  })();
  const debouncedPullRequestNumber = useDebouncedValue(pullRequestTriggerNumber, 180);
  const settledPullRequestNumber =
    pullRequestTriggerNumber === debouncedPullRequestNumber ? pullRequestTriggerNumber : null;
  const recentHasExactPullRequest =
    settledPullRequestNumber !== null &&
    pullRequestLookup.data?.entries.some(
      (entry) =>
        entry.projectId === pullRequestProjectId &&
        entry.repository.trim().toLowerCase() === pullRequestRepository?.trim().toLowerCase() &&
        entry.number === settledPullRequestNumber,
    ) === true;
  const exactPullRequestLookup = useEnvironmentQuery(
    settledPullRequestNumber === null ||
      pullRequestProjectId === null ||
      pullRequestRepository === null ||
      recentHasExactPullRequest
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: {
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            number: settledPullRequestNumber,
          },
        }),
  );

  const linkedPullRequests =
    pullRequestProjectId === null
      ? []
      : composerPullRequestsFromLinks(threadPullRequests ?? [], pullRequestProjectId);

  const mentionableEnvironments = environmentIdentities.map((identity) => ({
    ...identity,
    machine: environmentMachines.get(identity.environmentId) ?? ("server" as const),
  }));

  const items = ((): ComposerCommandItem[] => {
    if (!composerTrigger) return [];
    if (composerTrigger.kind === "path") {
      const q = composerTrigger.query.trim().toLowerCase();
      const matchedBotPings: ComposerCommandItem[] = j3Bots
        .filter(
          (bot) => bot.id !== activeThreadId && (q === "" || bot.name.toLowerCase().includes(q)),
        )
        .sort((a, b) => {
          const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
          const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
          return aStarts - bStarts || a.name.localeCompare(b.name);
        })
        .map((bot) => ({
          id: `j3-ping:${bot.id}`,
          type: "j3-agent-ping",
          botId: bot.id,
          handle: bot.name,
          label: `@${bot.name}`,
          description: bot.kind === "daemon" ? gt`Ping daemon` : gt`Ping agent`,
        }));
      const botIds = new Set(j3Bots.map((bot) => bot.id));
      const otherThreads = matchComposerThreadItems(
        {
          shells: environmentThreadShells.filter((shell) => !botIds.has(shell.id)),
          environmentId,
          linkedEnvironments,
          excludeThreadId: activeThreadId,
          query: composerTrigger.query,
          now,
        },
        messages,
      );
      return [
        ...matchedBotPings,
        ...otherThreads,
        // An answer to an agent's question carries thread links, not machines.
        ...(questionAttachmentTarget === null && offersMachines
          ? matchComposerEnvironmentItems(
              {
                environments: mentionableEnvironments,
                linkedEnvironments,
                environmentId,
                query: composerTrigger.query,
              },
              messages,
            )
          : []),
        ...matchComposerModelItems({
          instanceEntries: modelMentions.instanceEntries,
          modelOptionsByInstance: modelMentions.modelOptionsByInstance,
          query: composerTrigger.query,
        }),
      ];
    }
    if (composerTrigger.kind === "slash-command") {
      const query = composerTrigger.query.trim().toLowerCase();
      const slugOf = (title: string) =>
        title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
      const visibleProjects = allProjects.filter((p) => !p.isScratch && p.archivedAt == null);
      const artifacts = slashArtifactsQuery.data ?? [];

      const expandSnippet = (template: string) => {
        const caret = template.indexOf("|");
        if (caret === -1) return { replacement: template, cursorOffsetFromStart: template.length };
        return {
          replacement: template.slice(0, caret) + template.slice(caret + 1),
          cursorOffsetFromStart: caret,
        };
      };

      const colonIndex = query.indexOf(":");
      if (colonIndex !== -1) {
        const ns = query.slice(0, colonIndex);
        const rest = query.slice(colonIndex + 1);

        if (ns === "agent") {
          return j3Bots
            .filter((bot) => bot.name.toLowerCase().includes(rest))
            .map((bot) => ({
              id: `j3-uri:agent:${bot.id}`,
              type: "j3-uri" as const,
              category: "agent" as const,
              label: `/agent:${bot.name}`,
              description: gt`Passive agent reference (no ping)`,
              replacement: `agent:${bot.name} `,
            }));
        }
        if (ns === "project") {
          const secondColon = rest.indexOf(":");
          if (secondColon !== -1) {
            const projQuery = rest.slice(0, secondColon);
            const agentQuery = rest.slice(secondColon + 1);
            const proj = visibleProjects.find(
              (p) => slugOf(p.title) === projQuery || p.id.toLowerCase() === projQuery,
            );
            const projSlug = proj ? slugOf(proj.title) : projQuery;
            return j3Bots
              .filter((bot) => bot.name.toLowerCase().includes(agentQuery))
              .map((bot) => ({
                id: `j3-uri:project:${projSlug}:${bot.id}`,
                type: "j3-uri" as const,
                category: "agent" as const,
                label: `/project:${projSlug}:${bot.name}`,
                description: gt`Passive project agent reference`,
                replacement: `project:${projSlug}:${bot.name} `,
              }));
          }
          return visibleProjects
            .filter((p) => slugOf(p.title).includes(rest) || p.title.toLowerCase().includes(rest))
            .map((p) => {
              const slug = slugOf(p.title);
              return {
                id: `j3-uri:project:${p.id}`,
                type: "j3-uri" as const,
                category: "project" as const,
                label: `/project:${slug}`,
                description: p.title,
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
              id: `j3-uri:${ns}:${a.id}`,
              type: "j3-uri" as const,
              category: ns,
              label: `/${ns}:${a.slug}`,
              description: `${a.title} (v${a.version})`,
              replacement: `${ns}:${a.slug} `,
            }));
        }
        if (ns === "snippet") {
          return DEFAULT_J3_SNIPPETS.filter(
            (s) => s.trigger.startsWith(rest) || s.label.toLowerCase().includes(rest),
          ).map((s) => {
            const expanded = expandSnippet(s.template);
            return {
              id: `j3-uri:snippet:${s.trigger}`,
              type: "j3-uri" as const,
              category: "snippet" as const,
              label: `/snippet:${s.trigger}`,
              description: s.label,
              replacement: expanded.replacement,
              cursorOffsetFromStart: expanded.cursorOffsetFromStart,
            };
          });
        }
        if (ns === "skill") {
          return getProviderSkillsForSlashMenu(selectedProviderSkills, true)
            .filter((skill) => skill.name.toLowerCase().includes(rest))
            .map((skill) => ({
              id: `skill:${selectedProvider}:${skill.name}`,
              type: "skill" as const,
              provider: selectedProvider,
              skill,
              label: `/skill:${skill.name}`,
              description: skill.shortDescription ?? skill.description ?? "",
            }));
        }
        if (ns === "harness") {
          return getProviderSlashCommandsForSlashMenu(
            selectedProviderSlashCommands,
            selectedProviderSkills,
            selectedProvider,
            showSkillsInSlashMenu,
          )
            .filter((cmd) => cmd.name.toLowerCase().includes(rest))
            .map((cmd) => ({
              id: `j3-uri:harness:${cmd.name}`,
              type: "j3-uri" as const,
              category: "harness" as const,
              label: `/harness:${cmd.name}`,
              description: cmd.description ?? cmd.input?.hint ?? gt`Forward harness command`,
              replacement: `/${cmd.name} `,
            }));
        }
        return [];
      }

      // Flat shorthand snippets (/rs, /ts, /py...) get exact-match priority so /rs + Tab works silently.
      const exactSnippet = DEFAULT_J3_SNIPPETS.find((s) => s.trigger === query);
      if (exactSnippet) {
        const expanded = expandSnippet(exactSnippet.template);
        return [
          {
            id: `j3-uri:snippet:${exactSnippet.trigger}`,
            type: "j3-uri",
            category: "snippet",
            label: `/${exactSnippet.trigger}`,
            description: exactSnippet.label,
            replacement: expanded.replacement,
            cursorOffsetFromStart: expanded.cursorOffsetFromStart,
          },
        ];
      }

      const j3Namespaces: Array<Extract<ComposerCommandItem, { type: "j3-uri" }>> = [
        {
          id: "j3-uri:ns:agent",
          type: "j3-uri",
          category: "agent",
          label: "/agent:",
          description: gt`Mention an agent without pinging`,
          replacement: "/agent:",
        },
        {
          id: "j3-uri:ns:project",
          type: "j3-uri",
          category: "project",
          label: "/project:",
          description: gt`Reference a project or project:agent`,
          replacement: "/project:",
        },
        {
          id: "j3-uri:ns:art",
          type: "j3-uri",
          category: "art",
          label: "/art:",
          description: gt`Reference an artifact`,
          replacement: "/art:",
        },
        {
          id: "j3-uri:ns:adr",
          type: "j3-uri",
          category: "adr",
          label: "/adr:",
          description: gt`Reference a decision (ADR)`,
          replacement: "/adr:",
        },
        {
          id: "j3-uri:ns:snippet",
          type: "j3-uri",
          category: "snippet",
          label: "/snippet:",
          description: gt`Insert a codeblock snippet (/rs, /ts, /py...)`,
          replacement: "/snippet:",
        },
        {
          id: "j3-uri:ns:skill",
          type: "j3-uri",
          category: "namespace",
          label: "/skill:",
          description: gt`Invoke a skill`,
          replacement: "/skill:",
        },
        {
          id: "j3-uri:ns:harness",
          type: "j3-uri",
          category: "harness",
          label: "/harness:",
          description: gt`Forward a native harness command`,
          replacement: "/harness:",
        },
      ];
      const matchingNamespaces = j3Namespaces.filter(
        (item) => query === "" || item.label.slice(1).startsWith(query),
      );
      const matchingSnippets: Array<Extract<ComposerCommandItem, { type: "j3-uri" }>> =
        query.length > 0
          ? DEFAULT_J3_SNIPPETS.filter((s) => s.trigger.startsWith(query)).map((s) => {
              const expanded = expandSnippet(s.template);
              return {
                id: `j3-uri:snippet:${s.trigger}`,
                type: "j3-uri",
                category: "snippet",
                label: `/${s.trigger}`,
                description: s.label,
                replacement: expanded.replacement,
                cursorOffsetFromStart: expanded.cursorOffsetFromStart,
              };
            })
          : [];

      const builtInSlashCommandItems = [
        {
          id: "slash:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: messages(MODEL_COMMAND_DESCRIPTION),
        },
        ...(sideChatAvailable
          ? ([
              {
                id: "slash:side",
                type: "slash-command",
                command: "side",
                label: "/side",
                description: sideChatDisabledReason ?? messages(SIDE_COMMAND_DESCRIPTION),
              },
              {
                id: "slash:btw",
                type: "slash-command",
                command: "btw",
                label: "/btw",
                description: sideChatDisabledReason ?? messages(BTW_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
        ...(freshSessionAvailable
          ? ([
              {
                id: "slash:clear",
                type: "slash-command",
                command: "clear",
                label: "/clear",
                description: messages(CLEAR_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
      ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;
      const slashMenuSkills = getProviderSkillsForSlashMenu(
        selectedProviderSkills,
        showSkillsInSlashMenu,
      );
      const providerSlashCommandItems = getProviderSlashCommandsForSlashMenu(
        selectedProviderSlashCommands,
        selectedProviderSkills,
        selectedProvider,
        showSkillsInSlashMenu,
      ).map((command) => ({
        id: `provider-slash-command:${selectedProvider}:${command.name}`,
        type: "provider-slash-command" as const,
        provider: selectedProvider,
        command,
        label: `/${command.name}`,
        description: command.description ?? command.input?.hint ?? gt`Run provider command`,
      }));
      const skillItems = slashMenuSkills.map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: `/skill:${skill.name}`,
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? gt`${{ scope: skill.scope }} skill` : ""),
      }));
      // T3's `/clear` replaces the provider's, which would clear a session T3 still treats as live.
      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>
          (item.command.name !== "compact" || compactSlashCommandAvailable) &&
          (item.command.name !== "clear" || !freshSessionAvailable),
      );
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [...builtInSlashCommandItems, ...visibleProviderSlashCommandItems, ...skillItems],
        slashCommandAtPromptStart,
      );
      const matchedT3 = dedupeSlashMenuItems(searchSlashCommandItems(slashCommandItems, query));
      return [...matchingSnippets, ...matchingNamespaces, ...matchedT3];
    }
    if (composerTrigger.kind === "skill") {
      return searchProviderSkills(selectedProviderSkills, composerTrigger.query).map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: formatProviderSkillDisplayName(skill),
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? gt`${{ scope: skill.scope }} skill` : gt`Run provider skill`),
      }));
    }
    if (
      composerTrigger.kind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null
    ) {
      const exactPullRequest =
        exactPullRequestLookup.data?.number === pullRequestTriggerNumber
          ? [
              {
                ...exactPullRequestLookup.data,
                // Only the host: the URL's full repository path would not match the project's selector.
                host: legacyThreadPullRequestKey(exactPullRequestLookup.data).host,
              },
            ]
          : [];
      const matches = /^\d*$/u.test(composerTrigger.query)
        ? filterComposerPullRequestMatches({
            keyOf: threadPullRequestKeyOf,
            entries: [...exactPullRequest, ...(pullRequestLookup.data?.entries ?? [])],
            linked: linkedPullRequests,
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          })
        : withLinkedComposerPullRequestsFirst({
            keyOf: threadPullRequestKeyOf,
            matches: rankPullRequestMatches(
              (pullRequestLookup.data?.entries ?? []).filter((entry) => {
                if (
                  entry.projectId !== pullRequestProjectId ||
                  entry.repository.trim().toLowerCase() !==
                    pullRequestRepository.trim().toLowerCase()
                ) {
                  return false;
                }
                const provider = pullRequestLookup.data?.providers.find(
                  (candidate) => candidate.host === entry.host,
                );
                return (
                  provider?.searchesOnHost === true ||
                  matchesPullRequestQuery(entry, composerTrigger.query)
                );
              }),
              composerTrigger.query,
            ),
            linked: linkedPullRequests,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          });
      return matches.map((pullRequest) => ({
        id: `pull-request:${pullRequest.projectId}:${threadPullRequestKeyOf(pullRequest)}`,
        type: "pull-request",
        pullRequest: {
          number: pullRequest.number,
          title: pullRequest.title,
          url: pullRequest.url,
          headBranch: pullRequest.headBranch,
          baseBranch: pullRequest.baseBranch,
          state: pullRequest.state,
          isDraft: pullRequest.isDraft,
        },
        label: `#${pullRequest.number}`,
        description:
          pullRequest.repository.trim().toLowerCase() === pullRequestRepository.trim().toLowerCase()
            ? pullRequest.title
            : `${pullRequest.repository} · ${pullRequest.title}`,
      }));
    }
    return [];
  })();
  const isLoading =
    (composerTriggerKind === "path" && workspaceEntries.isPending) ||
    ((composerTriggerKind === "skill" || composerTriggerKind === "slash-command") &&
      workspaceSkillsScanning) ||
    (composerTriggerKind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null &&
      (pullRequestLookup.isPending ||
        pullRequestTextQuery !== debouncedPullRequestTextQuery ||
        pullRequestTriggerNumber !== debouncedPullRequestNumber ||
        exactPullRequestLookup.isPending));
  const emptyState = (() => {
    if (composerTriggerKind === "skill") {
      return gt`No skills found. Try / to browse provider commands.`;
    }
    if (composerTriggerKind === "pull-request") {
      if (pullRequestProjectId === null || pullRequestRepository === null) {
        return gt`Pull requests are not available for this project.`;
      }
      if (
        pullRequestLookup.error !== null ||
        pullRequestLookup.data?.errors.some((error) => error.projectId === pullRequestProjectId)
      ) {
        return gt`Pull requests could not be read for this project.`;
      }
      return composerTrigger?.query
        ? gt`No pull request matches ${{ query: composerTrigger.query }}.`
        : gt`No pull requests found in this repository.`;
    }
    return composerTriggerKind === "path"
      ? gt`No matching files or folders.`
      : gt`No matching command.`;
  })();

  return { items, isLoading, emptyState };
}
