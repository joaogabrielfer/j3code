/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3Artifact, J3ArtifactKind, J3ArtifactRevision } from "@t3tools/contracts";
import { useState } from "react";

import {
  ArrowLeftIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronDownIcon,
  Code2Icon,
  Columns2Icon,
  DownloadIcon,
  EyeIcon,
  FileDiffIcon,
  FileTextIcon,
  GlobeIcon,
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
import { cn } from "~/lib/utils";
import { wrapSandboxedHtml } from "../InlineStructuredCard";
import { j3Api } from "../j3Api";
import { errorText, runJ3 } from "../j3Store";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { PANE_ROW_CLASS, PaneBody, PaneEmpty, PaneHeader, RowActions } from "./PaneParts";

type ArtifactViewMode = "preview" | "split" | "edit";

const refOf = (artifact: Pick<J3Artifact, "kind" | "slug">) =>
  `${artifact.kind === "adr" ? "adr" : "art"}:${artifact.slug}`;
const slugOf = (refUri: string) => refUri.slice(refUri.indexOf(":") + 1);

const DECISION_TEMPLATE = "## Context\n\n\n## Decision\n\n\n## Consequences\n\n";
const SPEC_TEMPLATE = "## Overview\n\n\n## Requirements\n\n\n## Open questions\n\n";
const HTML_TEMPLATE = `<div style="display:flex;flex-direction:column;gap:12px">
  <h2 style="margin:0;font-size:18px">Interactive Artifact</h2>
  <p style="margin:0;opacity:0.75;font-size:14px">Edit HTML, CSS, or JavaScript to preview changes live.</p>
</div>
`;

const ARTIFACT_KIND_BADGES: Partial<
  Record<J3ArtifactKind, { readonly label: string; readonly className: string }>
> = {
  html: { label: "HTML", className: "bg-info/15 text-info-foreground" },
  design: { label: "Design", className: "bg-primary/15 text-primary" },
  code: { label: "Code", className: "bg-muted text-muted-foreground" },
  spec: { label: "Spec", className: "bg-muted text-muted-foreground" },
};

const CREATE_OPTIONS: ReadonlyArray<{
  readonly kind: J3ArtifactKind;
  readonly label: string;
  readonly detail: string;
  readonly title: string;
  readonly content: string;
}> = [
  {
    kind: "markdown",
    label: "Markdown",
    detail: "Notes & prose",
    title: "Untitled",
    content: "",
  },
  {
    kind: "html",
    label: "HTML App",
    detail: "Interactive preview",
    title: "Untitled app",
    content: HTML_TEMPLATE,
  },
  {
    kind: "spec",
    label: "Spec",
    detail: "Technical spec",
    title: "New spec",
    content: SPEC_TEMPLATE,
  },
  {
    kind: "code",
    label: "Code",
    detail: "Source snippet",
    title: "Untitled snippet",
    content: "",
  },
];

interface DiffLine {
  readonly type: "context" | "add" | "remove";
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

function computeUnifiedDiff(oldText: string, newText: string): ReadonlyArray<DiffLine> {
  const oldLines = oldText.length === 0 ? [] : oldText.split("\n");
  const newLines = newText.length === 0 ? [] : newText.split("\n");
  const m = oldLines.length;
  const n = newLines.length;

  // Guard LCS memory for very large revisions.
  if (m * n > 250_000) {
    const fallback: DiffLine[] = [];
    const maxLen = Math.max(m, n);
    for (let i = 0; i < maxLen; i += 1) {
      const a = oldLines[i];
      const b = newLines[i];
      if (a === b && a !== undefined) {
        fallback.push({ type: "context", text: a, oldLine: i + 1, newLine: i + 1 });
      } else {
        if (a !== undefined)
          fallback.push({ type: "remove", text: a, oldLine: i + 1, newLine: null });
        if (b !== undefined) fallback.push({ type: "add", text: b, oldLine: null, newLine: i + 1 });
      }
    }
    return fallback;
  }

  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j -= 1) {
      row[j] =
        oldLines[i] === newLines[j] ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!);
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      result.push({ type: "context", text: oldLines[i]!, oldLine: i + 1, newLine: j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      result.push({ type: "remove", text: oldLines[i]!, oldLine: i + 1, newLine: null });
      i += 1;
    } else {
      result.push({ type: "add", text: newLines[j]!, oldLine: null, newLine: j + 1 });
      j += 1;
    }
  }
  while (i < m) {
    result.push({ type: "remove", text: oldLines[i]!, oldLine: i + 1, newLine: null });
    i += 1;
  }
  while (j < n) {
    result.push({ type: "add", text: newLines[j]!, oldLine: null, newLine: j + 1 });
    j += 1;
  }
  return result;
}

function artifactRowIcon(kind: J3ArtifactKind, decisions: boolean) {
  if (decisions) return ScaleIcon;
  if (kind === "html" || kind === "design") return GlobeIcon;
  if (kind === "code") return Code2Icon;
  return FileTextIcon;
}

export function ArtifactsPane(
  props: J3PaneProps & { readonly decisions: boolean; readonly onBack: () => void },
) {
  const { channelId, decisions, refUri, visible } = props;
  const [drafting, setDrafting] = useState<{ slug: string; kind: J3ArtifactKind } | null>(null);
  const list = useJ3Query(
    `artifacts:${channelId}:${decisions}`,
    () => j3Api.listArtifacts({ channelId }),
    {
      visible: visible && refUri === undefined,
    },
  );
  const artifacts = (list.data ?? []).filter((artifact) => (artifact.kind === "adr") === decisions);
  const Icon = decisions ? ScaleIcon : FileTextIcon;

  const create = async (kind?: J3ArtifactKind) => {
    const targetKind = decisions ? "adr" : (kind ?? "markdown");
    const preset = CREATE_OPTIONS.find((option) => option.kind === targetKind);
    const created = await runJ3("Could not create it", () =>
      j3Api.createArtifact({
        channelId,
        kind: targetKind,
        title: decisions ? "New decision" : (preset?.title ?? "Untitled"),
        content: decisions ? DECISION_TEMPLATE : (preset?.content ?? ""),
        author: "you",
      }),
    );
    if (created === null) return;
    setDrafting({ slug: created.slug, kind: created.kind });
    props.onOpenRef(refOf(created));
  };

  if (refUri !== undefined) {
    const currentSlug = slugOf(refUri);
    return (
      <ArtifactDocument
        key={refUri}
        slug={currentSlug}
        channelId={channelId}
        visible={visible}
        initialViewMode={
          drafting?.slug === currentSlug
            ? drafting.kind === "html" || drafting.kind === "design"
              ? "split"
              : "edit"
            : "preview"
        }
        onBack={() => {
          setDrafting(null);
          props.onBack();
          void list.reload();
        }}
        onOpenRef={props.onOpenRef}
      />
    );
  }

  const createButton = decisions ? (
    <Button size="xs" variant="ghost-muted" onClick={() => void create("adr")}>
      <PlusIcon />
      New
    </Button>
  ) : (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
        <PlusIcon />
        New
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="min-w-48">
        {CREATE_OPTIONS.map((option) => {
          const OptionIcon = artifactRowIcon(option.kind, false);
          return (
            <MenuItem key={option.kind} onClick={() => void create(option.kind)}>
              <OptionIcon />
              {option.label}
              <MenuItemDetail>{option.detail}</MenuItemDetail>
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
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
                : "Plans, specs, interactive HTML apps, and notes live here with every version kept."
            }
            action={
              decisions ? (
                <Button size="sm" variant="secondary" onClick={() => void create("adr")}>
                  <PlusIcon />
                  Record a decision
                </Button>
              ) : (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button size="sm" variant="secondary" onClick={() => void create("markdown")}>
                    <PlusIcon />
                    New Markdown
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void create("html")}>
                    <GlobeIcon />
                    New HTML App
                  </Button>
                </div>
              )
            }
          />
        ) : (
          <ul className="flex flex-col gap-px">
            {artifacts.map((artifact) => {
              const RowIcon = artifactRowIcon(artifact.kind, decisions);
              const badge = ARTIFACT_KIND_BADGES[artifact.kind];
              return (
                <li key={artifact.id} className={PANE_ROW_CLASS}>
                  <button
                    type="button"
                    onClick={() => props.onOpenRef(refOf(artifact))}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                  >
                    <RowIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm">{artifact.title}</span>
                        {badge ? (
                          <span
                            className={cn(
                              "shrink-0 rounded-md px-1.5 py-px text-2xs font-medium",
                              badge.className,
                            )}
                          >
                            {badge.label}
                          </span>
                        ) : null}
                      </span>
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
              );
            })}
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

function ArtifactPreviewSurface(props: {
  readonly kind: J3ArtifactKind;
  readonly title: string;
  readonly content: string;
  readonly onOpenRef: (refUri: string) => void;
  readonly onStartEdit?: (() => void) | undefined;
}) {
  if (props.content.trim() === "") {
    if (!props.onStartEdit) {
      return (
        <div className="flex h-full min-h-40 items-center justify-center rounded-lg border border-dashed border-border bg-muted/20 p-4 text-xs text-muted-foreground">
          Preview updates as you write.
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={props.onStartEdit}
        className="cursor-pointer text-left text-sm text-muted-foreground hover:text-foreground"
      >
        Empty. Click to write.
      </button>
    );
  }

  if (props.kind === "html" || props.kind === "design") {
    return (
      <div className="h-full min-h-80 w-full overflow-hidden rounded-lg border border-border/80 bg-background">
        <iframe
          sandbox="allow-scripts"
          title={props.title}
          srcDoc={wrapSandboxedHtml(props.content)}
          className="h-full min-h-80 w-full border-0 bg-background"
        />
      </div>
    );
  }

  if (props.kind === "code") {
    return (
      <pre className="h-full min-h-60 overflow-auto rounded-lg border border-border/80 bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground">
        <code>{props.content}</code>
      </pre>
    );
  }

  return <ChatMarkdown text={props.content} cwd={undefined} onOpenJ3Ref={props.onOpenRef} />;
}

function ArtifactDiffView(props: {
  readonly oldLabel: string;
  readonly newLabel: string;
  readonly oldContent: string;
  readonly newContent: string;
}) {
  const lines = computeUnifiedDiff(props.oldContent, props.newContent);
  const addedCount = lines.filter((line) => line.type === "add").length;
  const removedCount = lines.filter((line) => line.type === "remove").length;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card/80">
      <div className="flex items-center justify-between border-b border-border bg-muted/50 px-3 py-1.5 text-2xs">
        <span className="font-medium text-foreground">
          {props.oldLabel} to {props.newLabel}
        </span>
        <span className="flex items-center gap-2 font-mono tabular-nums">
          <span className="text-success-foreground">+{addedCount}</span>
          <span className="text-destructive">-{removedCount}</span>
        </span>
      </div>
      {addedCount === 0 && removedCount === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">
          No content differences between these versions.
        </p>
      ) : (
        <div className="max-h-[32rem] overflow-auto font-mono text-xs leading-relaxed">
          {lines.map((line) => (
            <div
              key={`${line.type}:${line.oldLine ?? "n"}:${line.newLine ?? "n"}`}
              className={cn(
                "flex min-w-max gap-2 px-2 py-px whitespace-pre",
                line.type === "add"
                  ? "bg-success/15 text-success-foreground"
                  : line.type === "remove"
                    ? "bg-destructive/15 text-destructive"
                    : "text-muted-foreground",
              )}
            >
              <span className="w-8 shrink-0 text-right opacity-60 tabular-nums select-none">
                {line.oldLine ?? ""}
              </span>
              <span className="w-8 shrink-0 text-right opacity-60 tabular-nums select-none">
                {line.newLine ?? ""}
              </span>
              <span className="w-3 shrink-0 text-center select-none">
                {line.type === "add" ? "+" : line.type === "remove" ? "-" : " "}
              </span>
              <span className="flex-1">{line.text || " "}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ArtifactDocument(props: {
  readonly slug: string;
  readonly channelId: string;
  readonly visible: boolean;
  readonly initialViewMode: ArtifactViewMode;
  readonly onBack: () => void;
  readonly onOpenRef: (refUri: string) => void;
}) {
  const { slug, channelId } = props;
  const [viewMode, setViewMode] = useState<ArtifactViewMode>(props.initialViewMode);
  const [draft, setDraft] = useState<{ title: string; content: string; version: number } | null>(
    null,
  );
  const [selectedRevision, setSelectedRevision] = useState<J3ArtifactRevision | null>(null);
  const [showDiff, setShowDiff] = useState(false);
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
    setSelectedRevision(null);
    setShowDiff(false);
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

  const badge = ARTIFACT_KIND_BADGES[data.kind];
  const isHtmlKind = data.kind === "html" || data.kind === "design";
  const viewingOldRevision = selectedRevision !== null && selectedRevision.version !== data.version;
  const previewContent = viewingOldRevision ? selectedRevision.content : shown.content;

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
        {badge ? (
          <span
            className={cn(
              "hidden shrink-0 rounded-md px-1.5 py-0.5 text-2xs font-medium sm:inline-flex",
              badge.className,
            )}
          >
            {badge.label}
          </span>
        ) : null}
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
              <HistoryIcon />v{viewingOldRevision ? selectedRevision.version : data.version}
            </MenuTrigger>
            <MenuPopup align="end" className="max-w-72">
              {(history.data?.revisions ?? []).map((revision) => (
                <MenuItem
                  key={revision.version}
                  onClick={() => {
                    if (revision.version === data.version) {
                      setSelectedRevision(null);
                      setShowDiff(false);
                      return;
                    }
                    setSelectedRevision(revision);
                    setShowDiff(true);
                    setViewMode("preview");
                  }}
                >
                  {revision.version === data.version
                    ? `Current v${revision.version}`
                    : `Inspect v${revision.version}`}
                  <MenuItemDetail>
                    {revision.author}, <RelativeTime timestamp={revision.createdAt} />
                  </MenuItemDetail>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}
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

      <div className="mb-2 flex shrink-0 items-center gap-2 border-b border-border/60 px-4 pb-2">
        <div
          role="tablist"
          aria-label="Artifact view mode"
          className="inline-flex shrink-0 items-center rounded-lg border border-border/70 bg-muted/60 p-0.5"
        >
          {(
            [
              { id: "preview", label: "Preview", Icon: EyeIcon },
              { id: "split", label: "Split", Icon: Columns2Icon },
              { id: "edit", label: "Edit", Icon: PencilIcon },
            ] as const
          ).map(({ id, label, Icon: ModeIcon }) => {
            const active = viewMode === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setViewMode(id);
                  if (id !== "preview") setShowDiff(false);
                }}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                  active
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <ModeIcon className="size-3" />
                {label}
              </button>
            );
          })}
        </div>

        {viewingOldRevision ? (
          <div className="ms-auto flex items-center gap-1">
            <Button
              size="xs"
              variant={showDiff ? "secondary" : "outline"}
              aria-pressed={showDiff}
              onClick={() => {
                setShowDiff((prev) => !prev);
                setViewMode("preview");
              }}
            >
              <FileDiffIcon className="size-3" />
              Diff
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                edit({ content: selectedRevision.content });
                setSelectedRevision(null);
                setShowDiff(false);
                setViewMode("edit");
              }}
            >
              Restore
            </Button>
          </div>
        ) : null}
      </div>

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
        {viewingOldRevision ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/60 px-3 py-1.5 text-xs text-foreground">
            <span className="min-w-0 flex-1">
              Viewing v{selectedRevision.version} by {selectedRevision.author} (latest is v
              {data.version}).
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setSelectedRevision(null);
                setShowDiff(false);
              }}
            >
              Back to v{data.version}
            </Button>
          </div>
        ) : null}

        {showDiff && viewingOldRevision ? (
          <ArtifactDiffView
            oldLabel={`v${selectedRevision.version}`}
            newLabel={`v${data.version}`}
            oldContent={selectedRevision.content}
            newContent={data.content}
          />
        ) : viewMode === "edit" ? (
          <textarea
            aria-label="Content"
            value={shown.content}
            autoFocus
            placeholder={
              isHtmlKind
                ? "Write HTML, CSS, or JavaScript"
                : data.kind === "code"
                  ? "Write code"
                  : "Write in Markdown"
            }
            onChange={(event) => {
              if (viewingOldRevision) {
                setSelectedRevision(null);
                setShowDiff(false);
              }
              edit({ content: event.target.value });
            }}
            onKeyDown={(event) => {
              if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
            className="min-h-80 w-full flex-1 resize-none bg-transparent font-mono text-xs leading-relaxed outline-none placeholder:text-placeholder"
          />
        ) : viewMode === "split" ? (
          <div className="@container flex min-h-96 flex-1 flex-col">
            <div className="grid min-h-96 flex-1 grid-cols-1 gap-3 @[540px]:grid-cols-2">
              <textarea
                aria-label="Content"
                value={shown.content}
                placeholder={
                  isHtmlKind
                    ? "Write HTML, CSS, or JavaScript"
                    : data.kind === "code"
                      ? "Write code"
                      : "Write in Markdown"
                }
                onChange={(event) => {
                  if (viewingOldRevision) {
                    setSelectedRevision(null);
                    setShowDiff(false);
                  }
                  edit({ content: event.target.value });
                }}
                onKeyDown={(event) => {
                  if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void save();
                  }
                }}
                className="min-h-60 w-full flex-1 resize-none rounded-lg border border-border/80 bg-muted/30 p-3 font-mono text-xs leading-relaxed outline-none placeholder:text-placeholder focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
              <div className="min-h-60 min-w-0 flex-1 overflow-auto">
                <ArtifactPreviewSurface
                  kind={data.kind}
                  title={shown.title}
                  content={shown.content}
                  onOpenRef={props.onOpenRef}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-80 flex-1 flex-col">
            <ArtifactPreviewSurface
              kind={data.kind}
              title={shown.title}
              content={previewContent}
              onOpenRef={props.onOpenRef}
              onStartEdit={viewingOldRevision ? undefined : () => setViewMode("edit")}
            />
          </div>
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
