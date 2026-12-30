/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3BoardLayoutNode, J3BoardNodeKind } from "@t3tools/contracts";
import { useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import {
  ArrowLeft,
  ArrowRight,
  BlocksIcon,
  PackageIcon,
  CopyIcon,
  DownloadIcon,
  LightbulbIcon,
  ListTreeIcon,
  MessageCircleQuestionIcon,
  MoreHorizontalIcon,
  PinOffIcon,
  PlusIcon,
  RouteIcon,
  ScaleIcon,
  SquareDashedIcon,
  Trash2Icon,
} from "~/classicIcons";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { j3Api } from "../j3Api";
import { runJ3 } from "../j3Store";
import { useJ3Query } from "../useJ3Query";
import { InfiniteCanvas, type InfiniteCanvasBounds } from "./InfiniteCanvas";
import type { J3PaneProps } from "./J3PluginSurface";
import { PaneEmpty, PaneHeader } from "./PaneParts";

const KINDS = [
  { id: "idea", label: "Idea", icon: LightbulbIcon, tone: "text-warning-foreground" },
  { id: "component", label: "Component", icon: PackageIcon, tone: "text-info-foreground" },
  { id: "decision", label: "Decision", icon: ScaleIcon, tone: "text-success-foreground" },
  { id: "question", label: "Question", icon: MessageCircleQuestionIcon, tone: "text-primary" },
  { id: "group", label: "Group", icon: SquareDashedIcon, tone: "text-muted-foreground" },
] as const satisfies ReadonlyArray<{ readonly id: J3BoardNodeKind } & Record<string, unknown>>;

const LIST_GROUPS = [
  {
    id: "decisions",
    label: "Decisions",
    kinds: new Set<J3BoardNodeKind>(["decision"]),
    icon: ScaleIcon,
    tone: "text-success-foreground",
  },
  {
    id: "ideas",
    label: "Ideas",
    kinds: new Set<J3BoardNodeKind>(["idea"]),
    icon: LightbulbIcon,
    tone: "text-warning-foreground",
  },
  {
    id: "questions",
    label: "Questions",
    kinds: new Set<J3BoardNodeKind>(["question"]),
    icon: MessageCircleQuestionIcon,
    tone: "text-primary",
  },
  {
    id: "other",
    label: "Notes / Other",
    kinds: new Set<J3BoardNodeKind>(["component", "group"]),
    icon: PackageIcon,
    tone: "text-muted-foreground",
  },
] as const;

function splitNodeText(label: string): { readonly title: string; readonly body: string | null } {
  const trimmed = label.trim();
  const nlIndex = trimmed.indexOf("\n");
  if (nlIndex > 0) {
    const title = trimmed.slice(0, nlIndex).trim();
    const body = trimmed.slice(nlIndex + 1).trim();
    return { title, body: body.length > 0 ? body : null };
  }
  const colonIndex = trimmed.indexOf(": ");
  if (colonIndex > 0 && colonIndex <= 64 && trimmed.length > colonIndex + 24) {
    return {
      title: trimmed.slice(0, colonIndex).trim(),
      body: trimmed.slice(colonIndex + 2).trim(),
    };
  }
  return { title: trimmed, body: null };
}

const MIN_WIDTH = 168;
const MIN_HEIGHT = 56;
const DRAG_THRESHOLD = 3;

/** Quadratic curve between two boxes, gently bowed when bypassing intermediate nodes or pairing. */
function edgeGeometry(
  from: PlacedNode,
  to: PlacedNode,
  allNodes: ReadonlyArray<PlacedNode>,
  hasReverse: boolean,
) {
  const start = edgePoint(from, to);
  const end = edgePoint(to, from);
  const mx = (start.x + end.x) / 2;
  const my = (start.y + end.y) / 2;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  // Normal unit vector perpendicular to the chord.
  const nx = -dy / len;
  const ny = dx / len;

  // Bow outward if another node intersects the straight chord, or if a reverse edge exists.
  const crossesOther = allNodes.some((other) => {
    if (other.node.id === from.node.id || other.node.id === to.node.id) return false;
    const cx = other.x + other.width / 2;
    const cy = other.y + other.height / 2;
    const t = ((cx - start.x) * dx + (cy - start.y) * dy) / (len * len);
    if (t <= 0.08 || t >= 0.92) return false;
    const px = start.x + t * dx;
    const py = start.y + t * dy;
    return (
      px >= other.x - 10 &&
      px <= other.x + other.width + 10 &&
      py >= other.y - 10 &&
      py <= other.y + other.height + 10
    );
  });

  const bend = hasReverse ? 28 : crossesOther ? (start.x <= end.x ? -52 : 52) : 0;
  const cx = mx + nx * bend;
  const cy = my + ny * bend;
  // Point at t = 0.5 on quadratic Bezier: 0.25*start + 0.5*ctrl + 0.25*end.
  const labelX = 0.25 * start.x + 0.5 * cx + 0.25 * end.x;
  const labelY = 0.25 * start.y + 0.5 * cy + 0.25 * end.y;
  return { start, end, cx, cy, labelX, labelY, curved: bend !== 0 };
}

type PlacedNode = J3BoardLayoutNode;

/** Where the line between two boxes' centers leaves the first one. */
function edgePoint(from: PlacedNode, to: PlacedNode) {
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  const dx = to.x + to.width / 2 - x;
  const dy = to.y + to.height / 2 - y;
  if (dx === 0 && dy === 0) return { x, y };
  const scale = Math.min(
    dx === 0 ? Infinity : from.width / 2 / Math.abs(dx),
    dy === 0 ? Infinity : from.height / 2 / Math.abs(dy),
  );
  return { x: x + dx * scale, y: y + dy * scale };
}

export function BoardPane(props: J3PaneProps & { readonly boardId: string }) {
  const { boardId, visible, refUri } = props;
  const isNarrow = useMediaQuery("max-md");
  const [viewModeOverride, setViewModeOverride] = useState<"list" | "canvas" | null>(null);
  const viewMode: "list" | "canvas" = viewModeOverride ?? (isNarrow ? "list" : "canvas");
  const [highlightedNodeId, setHighlightedNodeId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<J3BoardNodeKind>("idea");
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [moved, setMoved] = useState<{ id: string; x: number; y: number } | null>(null);
  const [localPins, setLocalPins] = useState<Record<string, { x: number; y: number }>>({});
  const [measuredSizes, setMeasuredSizes] = useState<
    Record<string, { readonly width: number; readonly height: number }>
  >({});
  const drag = useRef<{
    id: string;
    startX: number;
    startY: number;
    x: number;
    y: number;
    zoom: number;
  } | null>(null);
  const arrowId = useId();
  const { data, error, loading, reload } = useJ3Query(
    `board:${boardId}`,
    () => j3Api.getBoardLayout(boardId),
    { visible },
  );
  const change = async (action: () => Promise<unknown>) => {
    await runJ3("Could not change the board", action);
    await reload();
  };

  const groupIdsWithChildren = new Set(
    (data?.nodes ?? [])
      .map((entry) => entry.node.parentGroupId)
      .filter((parentId): parentId is string => parentId !== null),
  );
  const baseNodes: ReadonlyArray<PlacedNode> = (data?.nodes ?? []).map((node) => {
    const optimistic = localPins[node.node.id];
    const measured = measuredSizes[node.node.id];
    const isFrame = node.node.kind === "group" && groupIdsWithChildren.has(node.node.id);
    return {
      ...node,
      ...(optimistic ? { x: optimistic.x, y: optimistic.y, isPinned: true } : {}),
      width: Math.max(node.width, isFrame ? node.width : (measured?.width ?? 0), MIN_WIDTH),
      height: Math.max(node.height, isFrame ? node.height : (measured?.height ?? 0), MIN_HEIGHT),
    };
  });
  const nodes: ReadonlyArray<PlacedNode> = baseNodes.map((node) =>
    moved?.id === node.node.id ? { ...node, x: moved.x, y: moved.y } : node,
  );
  // Render group frames behind member cards so member nodes stay clickable and readable.
  const orderedNodes = [...nodes].toSorted((a, b) => {
    const aFrame = a.node.kind === "group" && groupIdsWithChildren.has(a.node.id) ? 0 : 1;
    const bFrame = b.node.kind === "group" && groupIdsWithChildren.has(b.node.id) ? 0 : 1;
    return aFrame - bFrame;
  });
  const byId = new Map(nodes.map((node) => [node.node.id, node]));
  const contentBounds: InfiniteCanvasBounds | null =
    nodes.length === 0
      ? null
      : {
          minX: Math.min(...nodes.map((node) => node.x)),
          minY: Math.min(...nodes.map((node) => node.y)),
          maxX: Math.max(...nodes.map((node) => node.x + node.width)),
          maxY: Math.max(...nodes.map((node) => node.y + node.height)),
        };
  const svgMinX = (contentBounds?.minX ?? 0) - 240;
  const svgMinY = (contentBounds?.minY ?? 0) - 240;
  const svgWidth = Math.max(800, (contentBounds?.maxX ?? 400) - svgMinX + 240);
  const svgHeight = Math.max(600, (contentBounds?.maxY ?? 300) - svgMinY + 240);
  const activeKind = KINDS.find((entry) => entry.id === kind) ?? KINDS[0];

  const add = () => {
    const next = label.trim();
    if (!next) return;
    setLabel("");
    void change(() => j3Api.addBoardNode({ boardId, label: next, kind }));
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, node: PlacedNode) => {
    const start = drag.current;
    drag.current = null;
    if (start === null) return;
    const x = Math.round(start.x + (event.clientX - start.startX) / start.zoom);
    const y = Math.round(start.y + (event.clientY - start.startY) / start.zoom);
    if (moved === null) {
      if (connectFrom !== null && connectFrom !== node.node.id) {
        const fromNodeId = connectFrom;
        setConnectFrom(null);
        void change(() => j3Api.connectBoardNodes({ boardId, fromNodeId, toNodeId: node.node.id }));
      }
      return;
    }
    setLocalPins((prev) => ({ ...prev, [node.node.id]: { x, y } }));
    setMoved(null);
    void change(() => j3Api.pinBoardNodePosition({ id: node.node.id, x, y })).finally(() =>
      setLocalPins((prev) => {
        const next = { ...prev };
        delete next[node.node.id];
        return next;
      }),
    );
  };

  const exportBoard = (json: string) => {
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "board.excalidraw";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const jumpToListNode = (targetId: string, doc: Document) => {
    setHighlightedNodeId(targetId);
    const el = doc.getElementById(`board-list-node-${targetId}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const edges = data?.edges ?? [];
  const edgesByNode = new Map<
    string,
    Array<{
      readonly id: string;
      readonly direction: "out" | "in";
      readonly otherId: string;
      readonly label: string | null;
    }>
  >();
  for (const edge of edges) {
    const outList = edgesByNode.get(edge.fromNodeId);
    const outEntry = {
      id: `out:${edge.id}`,
      direction: "out" as const,
      otherId: edge.toNodeId,
      label: edge.label,
    };
    if (outList) outList.push(outEntry);
    else edgesByNode.set(edge.fromNodeId, [outEntry]);

    const inList = edgesByNode.get(edge.toNodeId);
    const inEntry = {
      id: `in:${edge.id}`,
      direction: "in" as const,
      otherId: edge.fromNodeId,
      label: edge.label,
    };
    if (inList) inList.push(inEntry);
    else edgesByNode.set(edge.toNodeId, [inEntry]);
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-background">
      <PaneHeader>
        <div
          role="radiogroup"
          aria-label="Board view mode"
          className="relative grid shrink-0 grid-cols-2 items-center rounded-md bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
        >
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-sm bg-background/95 shadow-xs ring-1 ring-foreground/[0.08] transition-transform duration-150 ease-out motion-reduce:transition-none",
              viewMode === "canvas" && "translate-x-full",
            )}
          />
          <button
            type="button"
            role="radio"
            aria-checked={viewMode === "list"}
            onClick={() => setViewModeOverride("list")}
            className={cn(
              "relative z-10 flex h-5 cursor-pointer items-center justify-center gap-1 rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
              viewMode === "list"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <ListTreeIcon className="size-3" />
            List
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={viewMode === "canvas"}
            onClick={() => setViewModeOverride("canvas")}
            className={cn(
              "relative z-10 flex h-5 cursor-pointer items-center justify-center gap-1 rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
              viewMode === "canvas"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <BlocksIcon className="size-3" />
            Canvas
          </button>
        </div>

        {nodes.length > 0 ? (
          <span className="text-2xs text-muted-foreground tabular-nums">
            {nodes.length} {nodes.length === 1 ? "node" : "nodes"}
          </span>
        ) : null}

        {data !== null && nodes.length > 0 ? (
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <Menu>
              <MenuTrigger
                render={<Button size="icon-xs" variant="ghost-muted" aria-label="Export" />}
              >
                <DownloadIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => exportBoard(data.excalidrawJson)}>
                  <DownloadIcon />
                  Download for Excalidraw
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    void navigator.clipboard.writeText(data.excalidrawJson);
                    toastManager.add({ type: "success", title: "Board copied" });
                  }}
                >
                  <CopyIcon />
                  Copy as Excalidraw
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
      </PaneHeader>

      {error ? (
        <p role="alert" className="px-4 py-2 text-xs text-warning-foreground">
          {error}
        </p>
      ) : null}

      {viewMode === "list" ? (
        <>
          {nodes.length === 0 ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-4">
              {loading ? null : (
                <PaneEmpty
                  icon={<BlocksIcon />}
                  title="An empty board"
                  description="Capture ideas, decisions, and questions below, or switch to Canvas to arrange them spatially."
                />
              )}
            </div>
          ) : (
            <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-4 sm:px-4">
              <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
                {connectFrom !== null ? (
                  <div className="flex items-center gap-2 rounded-xl border border-primary/35 bg-primary/8 px-3 py-2 text-xs text-foreground">
                    <RouteIcon className="size-3.5 shrink-0 text-primary" />
                    <span className="min-w-0 flex-1 truncate">
                      Tap a card to connect from{" "}
                      <strong>{byId.get(connectFrom)?.node.label ?? "selected card"}</strong>
                    </span>
                    <Button size="xs" variant="ghost" onClick={() => setConnectFrom(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : null}

                {LIST_GROUPS.map((group) => {
                  const groupItems = nodes.filter((item) => group.kinds.has(item.node.kind));
                  if (groupItems.length === 0) return null;
                  const GroupIcon = group.icon;
                  return (
                    <section key={group.id} className="flex flex-col gap-2">
                      <h2 className="flex items-center gap-1.5 px-0.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                        <GroupIcon className={cn("size-3.5", group.tone)} />
                        <span>{group.label}</span>
                        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground/[0.07] px-1 text-2xs font-semibold text-muted-foreground tabular-nums">
                          {groupItems.length}
                        </span>
                      </h2>
                      <ul className="flex flex-col gap-2">
                        {groupItems.map((item) => {
                          const { node } = item;
                          const meta = KINDS.find((entry) => entry.id === node.kind) ?? KINDS[0];
                          const NodeIcon = meta.icon;
                          const parts = splitNodeText(node.label);
                          const connected = edgesByNode.get(node.id) ?? [];
                          const parentGroup = node.parentGroupId
                            ? byId.get(node.parentGroupId)?.node
                            : undefined;
                          const isHighlighted =
                            highlightedNodeId === node.id ||
                            connectFrom === node.id ||
                            refUri === `node:${node.id}`;
                          const isConnectTarget = connectFrom !== null && connectFrom !== node.id;

                          return (
                            <li
                              key={node.id}
                              id={`board-list-node-${node.id}`}
                              onClick={() => {
                                if (!isConnectTarget) return;
                                const fromNodeId = connectFrom;
                                setConnectFrom(null);
                                void change(() =>
                                  j3Api.connectBoardNodes({
                                    boardId,
                                    fromNodeId,
                                    toNodeId: node.id,
                                  }),
                                );
                              }}
                              className={cn(
                                "flex flex-col gap-2 rounded-xl border border-border/80 bg-card/90 p-3.5 shadow-xs transition-colors",
                                isHighlighted && "border-primary/60 ring-2 ring-primary/30",
                                isConnectTarget &&
                                  "cursor-pointer border-dashed border-primary/50 hover:bg-card",
                              )}
                            >
                              <div className="flex items-start gap-2.5">
                                <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05]">
                                  <NodeIcon className={cn("size-4", meta.tone)} />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-sm leading-snug font-semibold break-words text-foreground">
                                      {parts.title}
                                    </span>
                                    {group.id === "other" ? (
                                      <span className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                                        {meta.label}
                                      </span>
                                    ) : null}
                                    {node.status ? (
                                      <span className="rounded-md bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                                        {node.status}
                                      </span>
                                    ) : null}
                                    {parentGroup ? (
                                      <span className="rounded-md border border-dashed border-border px-1.5 py-0.5 text-2xs text-muted-foreground">
                                        {parentGroup.label}
                                      </span>
                                    ) : null}
                                  </div>
                                  {parts.body ? (
                                    <p className="mt-1 line-clamp-3 text-xs leading-relaxed break-words whitespace-pre-line text-muted-foreground">
                                      {parts.body}
                                    </p>
                                  ) : null}
                                </div>
                                <div
                                  className="-me-1 shrink-0"
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <Menu>
                                    <MenuTrigger
                                      render={
                                        <Button
                                          size="icon-xs"
                                          variant="ghost-muted"
                                          aria-label={`Actions for ${node.label}`}
                                        />
                                      }
                                    >
                                      <MoreHorizontalIcon />
                                    </MenuTrigger>
                                    <MenuPopup align="end">
                                      <MenuItem onClick={() => setConnectFrom(node.id)}>
                                        <RouteIcon />
                                        Connect to another
                                      </MenuItem>
                                      <MenuItem
                                        onClick={() => {
                                          setHighlightedNodeId(node.id);
                                          setViewModeOverride("canvas");
                                        }}
                                      >
                                        <BlocksIcon />
                                        Show on canvas
                                      </MenuItem>
                                      {node.refUri ? (
                                        <MenuItem onClick={() => props.onOpenRef(node.refUri!)}>
                                          <ArrowRight />
                                          Open {node.refUri}
                                        </MenuItem>
                                      ) : null}
                                      {item.isPinned ? (
                                        <MenuItem
                                          onClick={() =>
                                            void change(() =>
                                              j3Api.pinBoardNodePosition({
                                                id: node.id,
                                                x: null,
                                                y: null,
                                              }),
                                            )
                                          }
                                        >
                                          <PinOffIcon />
                                          Place automatically
                                        </MenuItem>
                                      ) : null}
                                      <MenuSeparator />
                                      <MenuItem
                                        variant="destructive"
                                        onClick={() =>
                                          void change(() => j3Api.removeBoardNode(node.id))
                                        }
                                      >
                                        <Trash2Icon />
                                        Delete
                                      </MenuItem>
                                    </MenuPopup>
                                  </Menu>
                                </div>
                              </div>

                              {connected.length > 0 ? (
                                <div
                                  className="flex flex-wrap items-center gap-1.5 ps-9"
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  {connected.map((conn) => {
                                    const other = byId.get(conn.otherId);
                                    if (!other) return null;
                                    const otherTitle = splitNodeText(other.node.label).title;
                                    return (
                                      <button
                                        key={conn.id}
                                        type="button"
                                        onClick={(event) =>
                                          jumpToListNode(
                                            other.node.id,
                                            event.currentTarget.ownerDocument,
                                          )
                                        }
                                        className="inline-flex min-h-7 max-w-full cursor-pointer items-center gap-1 rounded-full border border-border/75 bg-background/90 px-2.5 py-0.5 text-2xs font-medium text-foreground/85 transition-colors hover:border-border hover:bg-muted"
                                      >
                                        {conn.direction === "out" ? (
                                          <ArrowRight className="size-3 shrink-0 text-muted-foreground" />
                                        ) : (
                                          <ArrowLeft className="size-3 shrink-0 text-muted-foreground" />
                                        )}
                                        {conn.label?.trim() ? (
                                          <span className="shrink-0 text-muted-foreground">
                                            {conn.label}:
                                          </span>
                                        ) : null}
                                        <span className="truncate">{otherTitle}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  );
                })}
              </div>
            </div>
          )}

          {/* Anchored thumb-friendly quick + Add idea form for List mode */}
          <div className="shrink-0 border-t border-border/60 bg-background/95 backdrop-blur-sm">
            <form
              className="flex items-center gap-1.5 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                add();
              }}
            >
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size={isNarrow ? "icon" : "icon-sm"}
                      variant="outline"
                      aria-label={`New ${activeKind.label.toLowerCase()}, change kind`}
                    />
                  }
                >
                  <activeKind.icon className={activeKind.tone} />
                </MenuTrigger>
                <MenuPopup align="start" side="top">
                  {KINDS.map((entry) => (
                    <MenuItem key={entry.id} onClick={() => setKind(entry.id)}>
                      <entry.icon className={entry.tone} />
                      {entry.label}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
              <InputGroup variant="default" className="min-w-0 flex-1">
                <InputGroupInput
                  aria-label={`Add ${activeKind.label.toLowerCase()}`}
                  placeholder={`+ Add ${activeKind.label.toLowerCase()}`}
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </InputGroup>
              <Button type="submit" size={isNarrow ? "sm-touch" : "sm"} disabled={!label.trim()}>
                <PlusIcon className="size-3.5" />
                Add
              </Button>
            </form>
            <div aria-hidden className="h-[calc(env(safe-area-inset-bottom)+0px)] shrink-0" />
          </div>
        </>
      ) : (
        <>
          {nodes.length === 0 ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              {loading ? null : (
                <PaneEmpty
                  icon={<BlocksIcon />}
                  title="An empty board"
                  description="Map ideas, questions and decisions. Drag anywhere, wheel to zoom, connect nodes, or open in Excalidraw."
                />
              )}
            </div>
          ) : (
            <InfiniteCanvas
              className="touch-none"
              contentBounds={contentBounds}
              controlsClassName="bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+3.75rem)] right-3 sm:bottom-16 sm:right-4"
              onKeyDown={(event) => {
                if (event.key === "Escape") setConnectFrom(null);
              }}
            >
              {(camera) => (
                <>
                  <svg
                    aria-hidden
                    className="pointer-events-none absolute text-muted-foreground/65"
                    style={{ left: svgMinX, top: svgMinY, width: svgWidth, height: svgHeight }}
                  >
                    <defs>
                      <marker
                        id={arrowId}
                        viewBox="0 0 8 8"
                        refX="7"
                        refY="4"
                        markerWidth="7"
                        markerHeight="7"
                        orient="auto-start-reverse"
                      >
                        <path
                          d="M1 1 7 4 1 7"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.25"
                        />
                      </marker>
                    </defs>
                    {data?.edges.map((edge) => {
                      const from = byId.get(edge.fromNodeId);
                      const to = byId.get(edge.toNodeId);
                      if (!from || !to) return null;
                      const hasReverse = data.edges.some(
                        (other) =>
                          other.fromNodeId === edge.toNodeId && other.toNodeId === edge.fromNodeId,
                      );
                      const geom = edgeGeometry(from, to, nodes, hasReverse);
                      const d = geom.curved
                        ? `M ${geom.start.x - svgMinX} ${geom.start.y - svgMinY} Q ${geom.cx - svgMinX} ${geom.cy - svgMinY} ${geom.end.x - svgMinX} ${geom.end.y - svgMinY}`
                        : `M ${geom.start.x - svgMinX} ${geom.start.y - svgMinY} L ${geom.end.x - svgMinX} ${geom.end.y - svgMinY}`;
                      return (
                        <path
                          key={edge.id}
                          d={d}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={Math.max(1.35, 1.35 / Math.max(0.5, camera.zoom))}
                          markerEnd={`url(#${arrowId})`}
                        />
                      );
                    })}
                  </svg>
                  {data?.edges.map((edge) => {
                    if (!edge.label?.trim()) return null;
                    const from = byId.get(edge.fromNodeId);
                    const to = byId.get(edge.toNodeId);
                    if (!from || !to) return null;
                    const hasReverse = data.edges.some(
                      (other) =>
                        other.fromNodeId === edge.toNodeId && other.toNodeId === edge.fromNodeId,
                    );
                    const geom = edgeGeometry(from, to, nodes, hasReverse);
                    return (
                      <span
                        key={`label:${edge.id}`}
                        className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md border border-border/60 bg-background/95 px-1.5 py-0.5 text-2xs font-medium text-foreground/85 shadow-xs whitespace-nowrap"
                        style={{
                          left: geom.labelX,
                          top: geom.labelY,
                        }}
                      >
                        {edge.label}
                      </span>
                    );
                  })}
                  {orderedNodes.map((item) => {
                    const { node } = item;
                    const meta = KINDS.find((entry) => entry.id === node.kind) ?? KINDS[0];
                    const linked = node.refUri;
                    const isGroupFrame = node.kind === "group" && groupIdsWithChildren.has(node.id);
                    return (
                      <div
                        key={node.id}
                        ref={(el) => {
                          if (!el || isGroupFrame) return;
                          const w = Math.round(el.offsetWidth);
                          const h = Math.round(el.offsetHeight);
                          const prev = measuredSizes[node.id];
                          if (w > 0 && h > 0 && (!prev || Math.abs(prev.height - h) > 2)) {
                            setMeasuredSizes((current) => {
                              const existing = current[node.id];
                              if (existing && Math.abs(existing.height - h) <= 2) return current;
                              return { ...current, [node.id]: { width: w, height: h } };
                            });
                          }
                        }}
                        role="button"
                        tabIndex={0}
                        aria-label={`${meta.label}: ${node.label}`}
                        className={cn(
                          "group/node absolute flex touch-none cursor-grab items-start gap-2 rounded-xl border border-border px-3 py-2.5 shadow-xs/10 transition-shadow select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:shadow-md/10 active:cursor-grabbing",
                          isGroupFrame
                            ? "z-0 border-dashed border-border/80 bg-card/30 shadow-none"
                            : node.kind === "group"
                              ? "z-10 border-dashed bg-card/60"
                              : "z-10 bg-card",
                          (connectFrom === node.id || refUri === `node:${node.id}`) &&
                            "ring-2 ring-primary",
                          connectFrom !== null && connectFrom !== node.id && "cursor-pointer",
                        )}
                        style={{
                          left: item.x,
                          top: item.y,
                          width: item.width,
                          ...(isGroupFrame ? { height: item.height } : { minHeight: item.height }),
                        }}
                        onKeyDown={(event) => {
                          if (event.target !== event.currentTarget) return;
                          const step = event.shiftKey ? 40 : 16;
                          let nx: number | null = null;
                          let ny: number | null = null;
                          if (event.key === "ArrowLeft") {
                            nx = Math.round(item.x - step);
                            ny = Math.round(item.y);
                          } else if (event.key === "ArrowRight") {
                            nx = Math.round(item.x + step);
                            ny = Math.round(item.y);
                          } else if (event.key === "ArrowUp") {
                            nx = Math.round(item.x);
                            ny = Math.round(item.y - step);
                          } else if (event.key === "ArrowDown") {
                            nx = Math.round(item.x);
                            ny = Math.round(item.y + step);
                          } else if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            if (connectFrom !== null && connectFrom !== node.id) {
                              const fromNodeId = connectFrom;
                              setConnectFrom(null);
                              void change(() =>
                                j3Api.connectBoardNodes({ boardId, fromNodeId, toNodeId: node.id }),
                              );
                            } else if (linked) {
                              props.onOpenRef(linked);
                            }
                            return;
                          } else {
                            return;
                          }
                          event.preventDefault();
                          setLocalPins((prev) => ({ ...prev, [node.id]: { x: nx, y: ny } }));
                          void change(() =>
                            j3Api.pinBoardNodePosition({ id: node.id, x: nx, y: ny }),
                          ).finally(() =>
                            setLocalPins((prev) => {
                              const next = { ...prev };
                              delete next[node.id];
                              return next;
                            }),
                          );
                        }}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return;
                          event.stopPropagation();
                          event.currentTarget.setPointerCapture(event.pointerId);
                          drag.current = {
                            id: node.id,
                            startX: event.clientX,
                            startY: event.clientY,
                            x: item.x,
                            y: item.y,
                            zoom: camera.zoom,
                          };
                        }}
                        onPointerMove={(event) => {
                          const start = drag.current;
                          if (start?.id !== node.id) return;
                          const dx = (event.clientX - start.startX) / start.zoom;
                          const dy = (event.clientY - start.startY) / start.zoom;
                          if (moved === null && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
                          setMoved({
                            id: node.id,
                            x: Math.round(start.x + dx),
                            y: Math.round(start.y + dy),
                          });
                        }}
                        onPointerUp={(event) => endDrag(event, item)}
                        onPointerCancel={() => {
                          drag.current = null;
                          setMoved(null);
                        }}
                      >
                        <meta.icon
                          aria-label={meta.label}
                          className={cn(
                            "mt-px shrink-0",
                            camera.zoom < 0.65 ? "size-5" : "size-4",
                            meta.tone,
                          )}
                        />
                        <span
                          className={cn(
                            "min-w-0 flex-1 leading-snug break-words",
                            camera.zoom < 0.65 ? "text-base font-semibold" : "text-sm",
                          )}
                        >
                          {node.label}
                          {node.status && camera.zoom >= 0.65 ? (
                            <span className="block text-2xs text-muted-foreground">
                              {node.status}
                            </span>
                          ) : null}
                        </span>
                        <span
                          className="-me-1.5 opacity-0 transition-opacity group-hover/node:opacity-100 focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100"
                          onPointerDown={(event) => event.stopPropagation()}
                        >
                          <Menu>
                            <MenuTrigger
                              render={
                                <Button
                                  size="icon-micro"
                                  variant="ghost-muted"
                                  aria-label={`Actions for ${node.label}`}
                                />
                              }
                            >
                              <MoreHorizontalIcon />
                            </MenuTrigger>
                            <MenuPopup align="end">
                              <MenuItem onClick={() => setConnectFrom(node.id)}>
                                <RouteIcon />
                                Connect to another
                              </MenuItem>
                              {linked ? (
                                <MenuItem onClick={() => props.onOpenRef(linked)}>
                                  <BlocksIcon />
                                  Open {linked}
                                </MenuItem>
                              ) : null}
                              {item.isPinned ? (
                                <MenuItem
                                  onClick={() =>
                                    void change(() =>
                                      j3Api.pinBoardNodePosition({ id: node.id, x: null, y: null }),
                                    )
                                  }
                                >
                                  <PinOffIcon />
                                  Place automatically
                                </MenuItem>
                              ) : null}
                              <MenuSeparator />
                              <MenuItem
                                variant="destructive"
                                onClick={() => void change(() => j3Api.removeBoardNode(node.id))}
                              >
                                <Trash2Icon />
                                Delete
                              </MenuItem>
                            </MenuPopup>
                          </Menu>
                        </span>
                      </div>
                    );
                  })}
                </>
              )}
            </InfiniteCanvas>
          )}
          <form
            className="absolute inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center gap-1.5 rounded-xl border border-border bg-popover p-1.5 shadow-float sm:inset-x-4 sm:bottom-4"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            {connectFrom === null ? (
              <>
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`New ${activeKind.label.toLowerCase()}, change kind`}
                      />
                    }
                  >
                    <activeKind.icon className={activeKind.tone} />
                  </MenuTrigger>
                  <MenuPopup align="start" side="top">
                    {KINDS.map((entry) => (
                      <MenuItem key={entry.id} onClick={() => setKind(entry.id)}>
                        <entry.icon className={entry.tone} />
                        {entry.label}
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
                <InputGroup variant="ghost">
                  <InputGroupInput
                    aria-label={`Add ${activeKind.label.toLowerCase()}`}
                    placeholder={`Add ${activeKind.id === "idea" ? "an" : "a"} ${activeKind.label.toLowerCase()}`}
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                  />
                </InputGroup>
              </>
            ) : (
              <span className="flex h-7 min-w-0 flex-1 items-center gap-1 px-2 text-sm text-muted-foreground">
                <span className="min-w-0 truncate">Click the card to connect to</span>
                <Button
                  size="xs"
                  variant="ghost"
                  className="ms-auto shrink-0"
                  onClick={() => setConnectFrom(null)}
                >
                  Cancel
                </Button>
              </span>
            )}
            {data !== null && nodes.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={<Button size="icon-sm" variant="ghost-muted" aria-label="Export" />}
                >
                  <DownloadIcon />
                </MenuTrigger>
                <MenuPopup align="end" side="top">
                  <MenuItem onClick={() => exportBoard(data.excalidrawJson)}>
                    <DownloadIcon />
                    Download for Excalidraw
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      void navigator.clipboard.writeText(data.excalidrawJson);
                      toastManager.add({ type: "success", title: "Board copied" });
                    }}
                  >
                    <CopyIcon />
                    Copy as Excalidraw
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : null}
          </form>
        </>
      )}
    </div>
  );
}
