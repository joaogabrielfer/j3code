/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3Artifact } from "@t3tools/contracts";
import { useState } from "react";

import {
  ArrowLeftIcon,
  BookmarkIcon,
  CheckIcon,
  Code2Icon,
  DownloadIcon,
  EyeIcon,
  FileTextIcon,
  HistoryIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  ScaleIcon,
} from "~/classicIcons";
import ChatMarkdown from "~/components/ChatMarkdown";
import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { j3Api } from "../j3Api";
import { errorText, runJ3 } from "../j3Store";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { PANE_ROW_CLASS, PaneBody, PaneEmpty, PaneHeader, RowActions } from "./PaneParts";

const refOf = (artifact: Pick<J3Artifact, "kind" | "slug">) =>
  `${artifact.kind === "adr" ? "adr" : "art"}:${artifact.slug}`;
const slugOf = (refUri: string) => refUri.slice(refUri.indexOf(":") + 1);

const DECISION_TEMPLATE = "## Context\n\n\n## Decision\n\n\n## Consequences\n\n";

export function ArtifactsPane(
  props: J3PaneProps & { readonly decisions: boolean; readonly onBack: () => void },
) {
  const { channelId, decisions, refUri, visible } = props;
  const [drafting, setDrafting] = useState<string | null>(null);
  const list = useJ3Query(
    `artifacts:${channelId}:${decisions}`,
    () => j3Api.listArtifacts({ channelId }),
    {
      visible: visible && refUri === undefined,
    },
  );
  const artifacts = (list.data ?? []).filter((artifact) => (artifact.kind === "adr") === decisions);
  const Icon = decisions ? ScaleIcon : FileTextIcon;

  const create = async () => {
    const created = await runJ3("Could not create it", () =>
      j3Api.createArtifact({
        channelId,
        kind: decisions ? "adr" : "markdown",
        title: decisions ? "New decision" : "Untitled",
        content: decisions ? DECISION_TEMPLATE : "",
        author: "you",
      }),
    );
    if (created === null) return;
    setDrafting(created.slug);
    props.onOpenRef(refOf(created));
  };

  if (refUri !== undefined) {
    return (
      <ArtifactDocument
        key={refUri}
        slug={slugOf(refUri)}
        channelId={channelId}
        visible={visible}
        startsEditing={drafting === slugOf(refUri)}
        onBack={() => {
          props.onBack();
          void list.reload();
        }}
        onOpenRef={props.onOpenRef}
      />
    );
  }

  const createButton = (
    <Button size="xs" variant="ghost-muted" onClick={() => void create()}>
      <PlusIcon />
      New
    </Button>
  );
  return (
    <>
      <PaneHeader>
        <span className="text-muted-foreground tabular-nums">
          {artifacts.length === 0
            ? null
            : `${artifacts.length} ${decisions ? "decision" : "artifact"}${artifacts.length === 1 ? "" : "s"}`}
        </span>
        <span className="ms-auto">{createButton}</span>
      </PaneHeader>
      <PaneBody error={list.error}>
        {artifacts.length === 0 && !list.loading ? (
          <PaneEmpty
            icon={<Icon />}
            title={decisions ? "No decisions recorded" : "No artifacts yet"}
            description={
              decisions
                ? "Record what was decided in this chat, and why."
                : "Plans, specs and notes for this chat live here, with every version kept."
            }
            action={
              <Button size="sm" variant="secondary" onClick={() => void create()}>
                <PlusIcon />
                {decisions ? "Record a decision" : "New artifact"}
              </Button>
            }
          />
        ) : (
          <ul className="flex flex-col gap-px">
            {artifacts.map((artifact) => (
              <li key={artifact.id} className={PANE_ROW_CLASS}>
                <button
                  type="button"
                  onClick={() => props.onOpenRef(refOf(artifact))}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{artifact.title}</span>
                    <span className="block truncate text-2xs text-muted-foreground">
                      v{artifact.version} by {artifact.updatedBy},{" "}
                      <RelativeTime timestamp={artifact.updatedAt} />
                    </span>
                  </span>
                </button>
                <RowActions>
                  <SharedTooltipTrigger
                    label="Park on the shelf"
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={`Park ${artifact.title} on the shelf`}
                        onClick={() => void park(channelId, refOf(artifact))}
                      />
                    }
                  >
                    <BookmarkIcon />
                  </SharedTooltipTrigger>
                </RowActions>
              </li>
            ))}
          </ul>
        )}
      </PaneBody>
    </>
  );
}

async function park(channelId: string, refUri: string) {
  const parked = await runJ3("Could not park it", () => j3Api.pinWorkingSet({ channelId, refUri }));
  if (parked) toastManager.add({ type: "success", title: "Parked on the shelf" });
}

function ArtifactDocument(props: {
  readonly slug: string;
  readonly channelId: string;
  readonly visible: boolean;
  readonly startsEditing: boolean;
  readonly onBack: () => void;
  readonly onOpenRef: (refUri: string) => void;
}) {
  const { slug, channelId } = props;
  const [editing, setEditing] = useState(props.startsEditing);
  const [draft, setDraft] = useState<{ title: string; content: string; version: number } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const { data, error, reload } = useJ3Query(`artifact:${slug}`, () => j3Api.getArtifact(slug), {
    visible: props.visible,
  });
  const history = useJ3Query(
    `artifact-history:${slug}:${data?.version ?? 0}`,
    async () => {
      if (data === null) return { revisions: [], links: [] };
      const [revisions, links] = await Promise.all([
        j3Api.listArtifactRevisions(data.id),
        j3Api.listBacklinks(refOf(data)),
      ]);
      return { revisions, links };
    },
    { visible: props.visible && data !== null, everyMs: 60_000 },
  );

  if (data === null) {
    return (
      <>
        <PaneHeader>
          <BackButton onBack={props.onBack} />
        </PaneHeader>
        <PaneBody error={error}>{null}</PaneBody>
      </>
    );
  }
  const shown = draft ?? data;
  const dirty = draft !== null && (draft.title !== data.title || draft.content !== data.content);
  const outdated = draft !== null && dirty && draft.version !== data.version;
  const edit = (patch: Partial<Pick<J3Artifact, "title" | "content">>) =>
    setDraft({ title: shown.title, content: shown.content, version: shown.version, ...patch });

  const save = async () => {
    if (!dirty || saving || draft === null) return;
    setSaving(true);
    const saved = await runJ3("Could not save", () =>
      j3Api.patchArtifact({
        idOrSlug: data.id,
        // Saving over a newer version is a choice the notice below names.
        expectedVersion: data.version,
        title: draft.title.trim() || data.title,
        content: draft.content,
        author: "you",
      }),
    );
    setSaving(false);
    if (saved === null) return;
    setDraft(null);
    await reload();
  };

  const exportToFile = async () => {
    try {
      const { writtenPath } = await j3Api.exportArtifactToFile(data.id);
      toastManager.add({ type: "success", title: "Exported", description: writtenPath });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Could not export",
        description: errorText(cause),
      });
    }
  };

  return (
    <>
      <PaneHeader>
        <BackButton onBack={props.onBack} />
        <input
          aria-label="Title"
          value={shown.title}
          onChange={(event) => edit({ title: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") void save();
          }}
          className="min-w-0 flex-1 truncate rounded-md bg-transparent px-1 py-0.5 text-sm font-medium outline-none hover:bg-fill-hover focus:bg-fill-hover"
        />
        {dirty ? (
          <Button size="xs" disabled={saving} onClick={() => void save()}>
            <CheckIcon />
            Save
          </Button>
        ) : (
          <Menu>
            <MenuTrigger
              render={<Button size="xs" variant="ghost-muted" aria-label="Version history" />}
            >
              <HistoryIcon />v{data.version}
            </MenuTrigger>
            <MenuPopup align="end" className="max-w-72">
              {(history.data?.revisions ?? []).map((revision) => (
                <MenuItem
                  key={revision.version}
                  disabled={revision.version === data.version}
                  onClick={() => {
                    edit({ content: revision.content });
                    setEditing(true);
                  }}
                >
                  Restore v{revision.version}
                  <MenuItemDetail>
                    {revision.author}, <RelativeTime timestamp={revision.createdAt} />
                  </MenuItemDetail>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}
        <SharedTooltipTrigger
          label={editing ? "Read" : "Edit"}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={editing ? "Read" : "Edit"}
              onClick={() => setEditing(!editing)}
            />
          }
        >
          {editing ? <EyeIcon /> : <PencilIcon />}
        </SharedTooltipTrigger>
        <Menu>
          <MenuTrigger
            render={<Button size="icon-xs" variant="ghost-muted" aria-label="More actions" />}
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => void park(channelId, refOf(data))}>
              <BookmarkIcon />
              Park on the shelf
            </MenuItem>
            <MenuItem
              onClick={() => {
                void navigator.clipboard.writeText(refOf(data));
                toastManager.add({ type: "success", title: "Reference copied" });
              }}
            >
              <Code2Icon />
              Copy reference
              <MenuItemDetail>{refOf(data)}</MenuItemDetail>
            </MenuItem>
            <MenuItem onClick={() => void exportToFile()}>
              <DownloadIcon />
              Export to a file
            </MenuItem>
            {(history.data?.links.length ?? 0) > 0 ? (
              <MenuGroup>
                <MenuGroupLabel>Referenced by</MenuGroupLabel>
                {history.data?.links.map((link) => (
                  <MenuItem
                    key={`${link.fromUri}:${link.relation}`}
                    onClick={() => props.onOpenRef(link.fromUri)}
                  >
                    {link.fromUri}
                    <MenuItemDetail>{link.relation}</MenuItemDetail>
                  </MenuItem>
                ))}
              </MenuGroup>
            ) : null}
          </MenuPopup>
        </Menu>
      </PaneHeader>
      <PaneBody error={error}>
        {outdated ? (
          <div className="mb-3 flex items-center gap-2 rounded-lg bg-warning-surface px-3 py-1.5 text-xs text-warning-foreground">
            <span className="min-w-0 flex-1">
              {data.updatedBy} saved v{data.version} while you were editing. Saving replaces it.
            </span>
            <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
              Use v{data.version}
            </Button>
          </div>
        ) : null}
        {editing ? (
          <textarea
            aria-label="Content"
            value={shown.content}
            autoFocus
            placeholder="Write in Markdown"
            onChange={(event) => edit({ content: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
            className="min-h-80 w-full flex-1 resize-none bg-transparent font-mono text-xs leading-relaxed outline-none placeholder:text-placeholder"
          />
        ) : shown.content.trim() === "" ? (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="cursor-pointer text-left text-sm text-muted-foreground hover:text-foreground"
          >
            Empty. Click to write.
          </button>
        ) : (
          <ChatMarkdown text={shown.content} cwd={undefined} onOpenJ3Ref={props.onOpenRef} />
        )}
      </PaneBody>
    </>
  );
}

function BackButton(props: { readonly onBack: () => void }) {
  return (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      aria-label="Back"
      className="-ms-1.5"
      onClick={props.onBack}
    >
      <ArrowLeftIcon />
    </Button>
  );
}
