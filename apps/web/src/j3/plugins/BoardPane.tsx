/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3BoardLayoutNode, J3BoardNodeKind } from "@t3tools/contracts";
import { useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import {
  BlocksIcon,
  PackageIcon,
  CopyIcon,
  DownloadIcon,
  LightbulbIcon,
  MessageCircleQuestionIcon,
  MoreHorizontalIcon,
  PinOffIcon,
  RouteIcon,
  ScaleIcon,
  SquareDashedIcon,
  Trash2Icon,
} from "~/classicIcons";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { j3Api } from "../j3Api";
import { runJ3 } from "../j3Store";
import { useJ3Query } from "../useJ3Query";
import { InfiniteCanvas, type InfiniteCanvasBounds } from "./InfiniteCanvas";
import type { J3PaneProps } from "./J3PluginSurface";
import { PaneEmpty } from "./PaneParts";

const KINDS = [
  { id: "idea", label: "Idea", icon: LightbulbIcon, tone: "text-warning-foreground" },
  { id: "component", label: "Component", icon: PackageIcon, tone: "text-info-foreground" },
  { id: "decision", label: "Decision", icon: ScaleIcon, tone: "text-success-foreground" },
  { id: "question", label: "Question", icon: MessageCircleQuestionIcon, tone: "text-primary" },
  { id: "group", label: "Group", icon: SquareDashedIcon, tone: "text-muted-foreground" },
] as const satisfies ReadonlyArray<{ readonly id: J3BoardNodeKind } & Record<string, unknown>>;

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

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {error ? (
        <p role="alert" className="px-4 py-2 text-xs text-warning-foreground">
          {error}
        </p>
      ) : null}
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
                    <path d="M1 1 7 4 1 7" fill="none" stroke="currentColor" strokeWidth="1.25" />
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
                        <span className="block text-2xs text-muted-foreground">{node.status}</span>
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
    </div>
  );
}
