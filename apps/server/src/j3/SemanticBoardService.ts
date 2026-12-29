/* oxlint-disable t3code/prefer-effect-fn, effecttsgo/effect-fn-opportunity, effecttsgo/global-date-in-effect, effecttsgo/node-builtin-import, effecttsgo/deterministic-keys -- pre-existing J3 service conventions */
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3BoardAddNodeInput,
  type J3BoardCompiledLayout,
  type J3BoardConnectInput,
  type J3BoardEdge,
  type J3BoardLayoutNode,
  type J3BoardNode,
  type J3BoardNodeKind,
  type J3BoardPinPositionInput,
  type J3BoardUpdateNodeInput,
} from "@t3tools/contracts";

import { InboxActivityService } from "./InboxActivityService.ts";
import { J3Database } from "./persistence/J3Database.ts";

export interface SemanticBoardServiceShape {
  readonly listBoards: () => Effect.Effect<ReadonlyArray<string>, J3OperationError>;
  readonly addNode: (input: J3BoardAddNodeInput) => Effect.Effect<J3BoardNode, J3OperationError>;
  readonly updateNode: (
    input: J3BoardUpdateNodeInput,
  ) => Effect.Effect<J3BoardNode, J3OperationError>;
  readonly pinNodePosition: (
    input: J3BoardPinPositionInput,
  ) => Effect.Effect<J3BoardNode, J3OperationError>;
  readonly removeNode: (id: string) => Effect.Effect<void, J3OperationError>;
  readonly connect: (input: J3BoardConnectInput) => Effect.Effect<J3BoardEdge, J3OperationError>;
  readonly updateEdge: (input: {
    readonly id: string;
    readonly label: string | null;
  }) => Effect.Effect<J3BoardEdge, J3OperationError>;
  readonly disconnect: (edgeId: string) => Effect.Effect<void, J3OperationError>;
  readonly compileLayout: (
    boardId: string,
  ) => Effect.Effect<J3BoardCompiledLayout, J3OperationError>;
}

export class SemanticBoardService extends Context.Service<
  SemanticBoardService,
  SemanticBoardServiceShape
>()("j3/SemanticBoardService") {}

interface BoardNodeRow {
  readonly id: string;
  readonly board_id: string;
  readonly label: string;
  readonly kind: J3BoardNodeKind;
  readonly parent_group_id: string | null;
  readonly status: string | null;
  readonly ref_uri: string | null;
  readonly pinned_x: number | null;
  readonly pinned_y: number | null;
  readonly updated_at: string;
}

interface BoardEdgeRow {
  readonly id: string;
  readonly board_id: string;
  readonly from_node_id: string;
  readonly to_node_id: string;
  readonly label: string | null;
}

const mapNodeRow = (row: BoardNodeRow): J3BoardNode => ({
  id: row.id,
  boardId: row.board_id,
  label: row.label,
  kind: row.kind,
  parentGroupId: row.parent_group_id,
  status: row.status,
  refUri: row.ref_uri,
  pinnedX: row.pinned_x,
  pinnedY: row.pinned_y,
  updatedAt: row.updated_at,
});

const mapEdgeRow = (row: BoardEdgeRow): J3BoardEdge => ({
  id: row.id,
  boardId: row.board_id,
  fromNodeId: row.from_node_id,
  toNodeId: row.to_node_id,
  label: row.label,
});

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const NODE_WIDTH = 208;
const WIDE_NODE_WIDTH = 264;
const NODE_HEIGHT = 56;
const HORIZONTAL_GAP = 56;
const VERTICAL_GAP = 64;
const NOTE_GAP = 28;
const GROUP_PADDING_X = 24;
const GROUP_PADDING_BOTTOM = 24;
const GROUP_HEADER_HEIGHT = 40;
/** Two columns for edge-less boards; layered graphs place each rank on one centered row. */
const COLUMNS = 2;

function estimateNodeDimensions(node: J3BoardNode): {
  readonly width: number;
  readonly height: number;
} {
  const width = node.label.length > 52 ? WIDE_NODE_WIDTH : NODE_WIDTH;
  const charsPerLine = Math.max(16, Math.floor((width - 56) / 7.8));
  let lines = 0;
  for (const segment of node.label.split("\n")) {
    lines += Math.max(1, Math.ceil(segment.length / charsPerLine));
  }
  const statusHeight = node.status ? 16 : 0;
  if (lines <= 1 && statusHeight === 0) {
    return { width, height: NODE_HEIGHT };
  }
  return {
    width,
    height: Math.max(NODE_HEIGHT, 24 + lines * 20 + statusHeight),
  };
}

const seedFrom = (input: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 2147483647;
};

const insertSorted = (items: Array<string>, value: string): void => {
  let index = 0;
  while (index < items.length && (items[index] ?? "") < value) {
    index += 1;
  }
  items.splice(index, 0, value);
};

const kindColors: Record<J3BoardNodeKind, { stroke: string; background: string }> = {
  idea: { stroke: "#4c6ef5", background: "#1e2433" },
  component: { stroke: "#2f9e44", background: "#1c2a20" },
  decision: { stroke: "#f08c00", background: "#2d2416" },
  question: { stroke: "#ae3ec9", background: "#2a1e2e" },
  group: { stroke: "#868e96", background: "#1d2128" },
};

const compileLayoutForBoard = (
  boardId: string,
  nodes: ReadonlyArray<J3BoardNode>,
  edges: ReadonlyArray<J3BoardEdge>,
): J3BoardCompiledLayout => {
  const nodeById = new Map<string, J3BoardNode>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
  }

  const pinnedById = new Map<string, { readonly x: number; readonly y: number }>();
  for (const node of nodes) {
    if (node.pinnedX !== null && node.pinnedY !== null) {
      pinnedById.set(node.id, { x: node.pinnedX, y: node.pinnedY });
    }
  }

  // Deterministic longest-path layering via Kahn's algorithm.
  const outgoing = new Map<string, Array<string>>();
  const indegree = new Map<string, number>();
  const rank = new Map<string, number>();
  const sortedNodeIds = nodes.map((node) => node.id).sort();
  for (const id of sortedNodeIds) {
    outgoing.set(id, []);
    indegree.set(id, 0);
    rank.set(id, 0);
  }

  const seenPairs = new Set<string>();
  for (const edge of edges) {
    if (!nodeById.has(edge.fromNodeId) || !nodeById.has(edge.toNodeId)) continue;
    if (edge.fromNodeId === edge.toNodeId) continue;
    const pairKey = `${edge.fromNodeId}->${edge.toNodeId}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    outgoing.get(edge.fromNodeId)?.push(edge.toNodeId);
    indegree.set(edge.toNodeId, (indegree.get(edge.toNodeId) ?? 0) + 1);
  }
  for (const nextList of outgoing.values()) {
    nextList.sort();
  }

  const queue: Array<string> = sortedNodeIds.filter((id) => (indegree.get(id) ?? 0) === 0);
  const processed = new Set<string>();
  let maxRank = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (processed.has(current)) continue;
    processed.add(current);

    const currentRank = rank.get(current) ?? 0;
    if (currentRank > maxRank) maxRank = currentRank;

    for (const next of outgoing.get(current) ?? []) {
      const candidateRank = currentRank + 1;
      if (candidateRank > (rank.get(next) ?? 0)) {
        rank.set(next, candidateRank);
        if (candidateRank > maxRank) maxRank = candidateRank;
      }
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) {
        insertSorted(queue, next);
      }
    }
  }

  // Nodes trapped in cycles (never reached by Kahn) land deterministically in one trailing layer.
  if (processed.size < sortedNodeIds.length) {
    const cycleRank = maxRank + 1;
    for (const id of sortedNodeIds) {
      if (!processed.has(id)) {
        rank.set(id, cycleRank);
      }
    }
    maxRank = cycleRank;
  }

  // Group children near their parent group (at least the same layer, never earlier).
  for (const id of sortedNodeIds) {
    const node = nodeById.get(id);
    if (!node || !node.parentGroupId) continue;
    if (node.parentGroupId === id) continue;
    if (!nodeById.has(node.parentGroupId)) continue;
    const parentRank = rank.get(node.parentGroupId) ?? 0;
    if (parentRank > (rank.get(id) ?? 0)) {
      rank.set(id, parentRank);
      maxRank = Math.max(maxRank, parentRank);
    }
  }

  const layers = new Map<number, Array<string>>();
  for (const id of sortedNodeIds) {
    const layer = rank.get(id) ?? 0;
    const list = layers.get(layer);
    if (list) {
      list.push(id);
    } else {
      layers.set(layer, [id]);
    }
  }

  const dimensionsById = new Map<string, { readonly width: number; readonly height: number }>();
  for (const node of nodes) {
    dimensionsById.set(node.id, estimateNodeDimensions(node));
  }

  const connectedIds = new Set<string>();
  for (const edge of edges) {
    if (!nodeById.has(edge.fromNodeId) || !nodeById.has(edge.toNodeId)) continue;
    if (edge.fromNodeId === edge.toNodeId) continue;
    connectedIds.add(edge.fromNodeId);
    connectedIds.add(edge.toNodeId);
  }

  const layoutById = new Map<string, J3BoardLayoutNode>();
  const addedAt = new Map(nodes.map((node, index) => [node.id, index]));
  const hasEdges = connectedIds.size > 0;

  if (!hasEdges) {
    // Edge-less boards stay a clean 2-column grid with per-row height accumulation.
    const ordered = [...sortedNodeIds].toSorted(
      (a, b) => (addedAt.get(a) ?? 0) - (addedAt.get(b) ?? 0),
    );
    let cursorY = 0;
    for (let rowStart = 0; rowStart < ordered.length; rowStart += COLUMNS) {
      const rowIds = ordered.slice(rowStart, rowStart + COLUMNS);
      let cursorX = 0;
      let rowHeight = NODE_HEIGHT;
      for (const id of rowIds) {
        const node = nodeById.get(id);
        if (!node) continue;
        const dims = dimensionsById.get(id) ?? { width: NODE_WIDTH, height: NODE_HEIGHT };
        const pin = pinnedById.get(id);
        layoutById.set(id, {
          node,
          x: pin ? pin.x : cursorX,
          y: pin ? pin.y : cursorY,
          width: dims.width,
          height: dims.height,
          isPinned: Boolean(pin),
        });
        cursorX += dims.width + HORIZONTAL_GAP;
        if (dims.height > rowHeight) rowHeight = dims.height;
      }
      cursorY += rowHeight + NOTE_GAP;
    }
  } else {
    // Connected nodes get centered Sugiyama topological rows; isolated note/group cards
    // sit in a tidy side column so they never collide with the diagram's top layer.
    const connectedLayers = new Map<number, Array<string>>();
    const isolatedIds: Array<string> = [];
    for (const id of sortedNodeIds) {
      if (!connectedIds.has(id)) {
        isolatedIds.push(id);
        continue;
      }
      const layer = rank.get(id) ?? 0;
      const list = connectedLayers.get(layer);
      if (list) list.push(id);
      else connectedLayers.set(layer, [id]);
    }
    isolatedIds.sort((a, b) => (addedAt.get(a) ?? 0) - (addedAt.get(b) ?? 0));

    const layerKeys = [...connectedLayers.keys()].sort((a, b) => a - b);
    const orderedRows = layerKeys.map((layerIndex) => {
      const ids = (connectedLayers.get(layerIndex) ?? []).toSorted(
        (a, b) => (addedAt.get(a) ?? 0) - (addedAt.get(b) ?? 0),
      );
      const totalWidth =
        ids.reduce((acc, id) => acc + (dimensionsById.get(id)?.width ?? NODE_WIDTH), 0) +
        Math.max(0, ids.length - 1) * HORIZONTAL_GAP;
      const rowHeight = ids.reduce(
        (acc, id) => Math.max(acc, dimensionsById.get(id)?.height ?? NODE_HEIGHT),
        NODE_HEIGHT,
      );
      return { ids, totalWidth, rowHeight };
    });

    const maxRowWidth = orderedRows.reduce((acc, row) => Math.max(acc, row.totalWidth), NODE_WIDTH);
    let cursorY = 0;
    for (const row of orderedRows) {
      let cursorX = Math.round((maxRowWidth - row.totalWidth) / 2);
      for (const id of row.ids) {
        const node = nodeById.get(id);
        if (!node) continue;
        const dims = dimensionsById.get(id) ?? { width: NODE_WIDTH, height: NODE_HEIGHT };
        const pin = pinnedById.get(id);
        layoutById.set(id, {
          node,
          x: pin ? pin.x : cursorX,
          y: pin ? pin.y : cursorY,
          width: dims.width,
          height: dims.height,
          isPinned: Boolean(pin),
        });
        cursorX += dims.width + HORIZONTAL_GAP;
      }
      cursorY += row.rowHeight + VERTICAL_GAP;
    }

    if (isolatedIds.length > 0) {
      const notesX = maxRowWidth + HORIZONTAL_GAP;
      let notesY = 0;
      for (const id of isolatedIds) {
        const node = nodeById.get(id);
        if (!node) continue;
        const dims = dimensionsById.get(id) ?? { width: NODE_WIDTH, height: NODE_HEIGHT };
        const pin = pinnedById.get(id);
        layoutById.set(id, {
          node,
          x: pin ? pin.x : notesX,
          y: pin ? pin.y : notesY,
          width: dims.width,
          height: dims.height,
          isPinned: Boolean(pin),
        });
        notesY += dims.height + NOTE_GAP;
      }
    }
  }

  // Unpinned groups frame their direct members with room for the header.
  for (const id of sortedNodeIds) {
    const groupNode = nodeById.get(id);
    if (!groupNode || groupNode.kind !== "group") continue;
    const groupLayout = layoutById.get(id);
    if (!groupLayout || groupLayout.isPinned) continue;
    const memberLayouts: Array<J3BoardLayoutNode> = [];
    for (const node of nodes) {
      if (node.id === id || node.parentGroupId !== id) continue;
      const memberLayout = layoutById.get(node.id);
      if (memberLayout) memberLayouts.push(memberLayout);
    }
    if (memberLayouts.length === 0) continue;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const member of memberLayouts) {
      minX = Math.min(minX, member.x);
      minY = Math.min(minY, member.y);
      maxX = Math.max(maxX, member.x + member.width);
      maxY = Math.max(maxY, member.y + member.height);
    }
    layoutById.set(id, {
      ...groupLayout,
      x: minX - GROUP_PADDING_X,
      y: minY - GROUP_HEADER_HEIGHT,
      width: maxX - minX + GROUP_PADDING_X * 2,
      height: maxY - minY + GROUP_HEADER_HEIGHT + GROUP_PADDING_BOTTOM,
    });
  }

  const layoutNodes: Array<J3BoardLayoutNode> = [];
  for (const id of sortedNodeIds) {
    const layout = layoutById.get(id);
    if (layout) layoutNodes.push(layout);
  }

  const layoutByIdFinal = new Map<string, J3BoardLayoutNode>();
  for (const layout of layoutNodes) {
    layoutByIdFinal.set(layout.node.id, layout);
  }

  const validEdges = edges.filter(
    (edge) => layoutByIdFinal.has(edge.fromNodeId) && layoutByIdFinal.has(edge.toNodeId),
  );

  const elements: Array<Record<string, unknown>> = [];
  for (const layout of layoutNodes) {
    const node = layout.node;
    const colors = kindColors[node.kind];
    const boundArrowIds = validEdges
      .filter((edge) => edge.fromNodeId === node.id || edge.toNodeId === node.id)
      .map((edge) => ({ id: edge.id, type: "arrow" }));
    const textId = `${node.id}_text`;
    const fontSize = 16;
    const lineHeight = 1.25;
    const textHeight = fontSize * lineHeight;

    elements.push({
      id: node.id,
      type: "rectangle",
      x: layout.x,
      y: layout.y,
      width: layout.width,
      height: layout.height,
      angle: 0,
      strokeColor: colors.stroke,
      backgroundColor: colors.background,
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: { type: 3 },
      seed: seedFrom(node.id),
      version: 1,
      versionNonce: seedFrom(`${node.id}:nonce`),
      isDeleted: false,
      boundElements: [{ id: textId, type: "text" }, ...boundArrowIds],
      updated: 1,
      link: node.refUri,
      locked: false,
    });

    elements.push({
      id: textId,
      type: "text",
      x: layout.x + 12,
      y: layout.y + (layout.height - textHeight) / 2,
      width: layout.width - 24,
      height: textHeight,
      angle: 0,
      strokeColor: "#e6edf3",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 1,
      strokeStyle: "solid",
      roughness: 0,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: null,
      seed: seedFrom(textId),
      version: 1,
      versionNonce: seedFrom(`${textId}:nonce`),
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
      text: node.label,
      fontSize,
      fontFamily: 1,
      textAlign: "center",
      verticalAlign: "middle",
      containerId: node.id,
      originalText: node.label,
      autoResize: true,
      lineHeight,
    });
  }

  for (const edge of validEdges) {
    const from = layoutByIdFinal.get(edge.fromNodeId);
    const to = layoutByIdFinal.get(edge.toNodeId);
    if (!from || !to) continue;
    const startX = from.x + from.width / 2;
    const startY = from.y + from.height / 2;
    const dx = to.x + to.width / 2 - startX;
    const dy = to.y + to.height / 2 - startY;

    elements.push({
      id: edge.id,
      type: "arrow",
      x: startX,
      y: startY,
      width: dx,
      height: dy,
      angle: 0,
      strokeColor: "#8b949e",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeWidth: 2,
      strokeStyle: "solid",
      roughness: 1,
      opacity: 100,
      groupIds: [],
      frameId: null,
      roundness: { type: 2 },
      seed: seedFrom(edge.id),
      version: 1,
      versionNonce: seedFrom(`${edge.id}:nonce`),
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
      startBinding: { elementId: edge.fromNodeId, focus: 0, gap: 8 },
      endBinding: { elementId: edge.toNodeId, focus: 0, gap: 8 },
      lastCommittedPoint: null,
      startArrowhead: null,
      endArrowhead: "arrow",
      points: [
        [0, 0],
        [dx, dy],
      ],
    });
  }

  const excalidrawJson = JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "j3-code",
    elements,
    appState: { viewBackgroundColor: "#0f1117" },
    files: {},
  });

  return {
    boardId,
    nodes: layoutNodes,
    edges: validEdges,
    excalidrawJson,
  };
};

export const layer = Layer.effect(
  SemanticBoardService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;
    const activity = yield* InboxActivityService;

    const getNodeById = (id: string) =>
      Effect.gen(function* () {
        const rows = yield* sql<BoardNodeRow>`
          SELECT * FROM j3_board_nodes WHERE id = ${id} LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to get board node")));
        return rows[0] ? mapNodeRow(rows[0]) : null;
      });

    const listBoards: SemanticBoardServiceShape["listBoards"] = () =>
      sql<{ readonly board_id: string }>`
        SELECT DISTINCT board_id FROM j3_board_nodes ORDER BY board_id ASC
      `.pipe(
        Effect.map((rows) => rows.map((row) => row.board_id)),
        Effect.mapError(toOpError("Failed to list boards")),
      );

    const addNode: SemanticBoardServiceShape["addNode"] = (input) =>
      Effect.gen(function* () {
        const id = `node_${NodeCrypto.randomUUID().slice(0, 10)}`;
        const now = new Date().toISOString();
        const kind = input.kind ?? "idea";
        const parentGroupId = input.parentGroupId ?? null;
        const status = input.status ?? null;
        const refUri = input.refUri ?? null;

        yield* sql`
          INSERT INTO j3_board_nodes (
            id, board_id, label, kind, parent_group_id, status, ref_uri,
            pinned_x, pinned_y, updated_at
          ) VALUES (
            ${id}, ${input.boardId}, ${input.label}, ${kind}, ${parentGroupId}, ${status},
            ${refUri}, NULL, NULL, ${now}
          )
        `.pipe(Effect.mapError(toOpError("Failed to add board node")));

        yield* activity.recordActivity({
          actor: "j3",
          eventType: "board_node_added",
          summary: `Added node "${input.label}" to board ${input.boardId}`,
          refUri: `j3://board/${input.boardId}/node/${id}`,
        });

        return {
          id,
          boardId: input.boardId,
          label: input.label,
          kind,
          parentGroupId,
          status,
          refUri,
          pinnedX: null,
          pinnedY: null,
          updatedAt: now,
        };
      });

    const updateNode: SemanticBoardServiceShape["updateNode"] = (input) =>
      Effect.gen(function* () {
        const existing = yield* getNodeById(input.id);
        if (!existing) {
          return yield* new J3OperationError({ message: `Board node not found: ${input.id}` });
        }
        const now = new Date().toISOString();
        const label = input.label ?? existing.label;
        const kind = input.kind ?? existing.kind;
        const parentGroupId =
          input.parentGroupId !== undefined ? input.parentGroupId : existing.parentGroupId;
        const status = input.status !== undefined ? input.status : existing.status;
        const refUri = input.refUri !== undefined ? input.refUri : existing.refUri;

        yield* sql`
          UPDATE j3_board_nodes
          SET label = ${label},
              kind = ${kind},
              parent_group_id = ${parentGroupId},
              status = ${status},
              ref_uri = ${refUri},
              updated_at = ${now}
          WHERE id = ${input.id}
        `.pipe(Effect.mapError(toOpError("Failed to update board node")));

        return {
          ...existing,
          label,
          kind,
          parentGroupId,
          status,
          refUri,
          updatedAt: now,
        };
      });

    const pinNodePosition: SemanticBoardServiceShape["pinNodePosition"] = (input) =>
      Effect.gen(function* () {
        const existing = yield* getNodeById(input.id);
        if (!existing) {
          return yield* new J3OperationError({ message: `Board node not found: ${input.id}` });
        }
        const now = new Date().toISOString();
        const pinnedX = input.x;
        const pinnedY = input.y;

        yield* sql`
          UPDATE j3_board_nodes
          SET pinned_x = ${pinnedX},
              pinned_y = ${pinnedY},
              updated_at = ${now}
          WHERE id = ${input.id}
        `.pipe(Effect.mapError(toOpError("Failed to pin board node position")));

        return {
          ...existing,
          pinnedX,
          pinnedY,
          updatedAt: now,
        };
      });

    const removeNode: SemanticBoardServiceShape["removeNode"] = (id) =>
      Effect.gen(function* () {
        yield* sql`
          DELETE FROM j3_board_edges
          WHERE from_node_id = ${id} OR to_node_id = ${id}
        `.pipe(Effect.mapError(toOpError("Failed to remove incident board edges")));
        yield* sql`
          DELETE FROM j3_board_nodes WHERE id = ${id}
        `.pipe(Effect.mapError(toOpError("Failed to remove board node")));
      });

    const connect: SemanticBoardServiceShape["connect"] = (input) =>
      Effect.gen(function* () {
        const fromRows = yield* sql<{ readonly id: string }>`
          SELECT id FROM j3_board_nodes
          WHERE id = ${input.fromNodeId} AND board_id = ${input.boardId}
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to validate board edge source")));
        if (!fromRows[0]) {
          return yield* new J3OperationError({
            message: `Board node not found on board ${input.boardId}: ${input.fromNodeId}`,
          });
        }
        const toRows = yield* sql<{ readonly id: string }>`
          SELECT id FROM j3_board_nodes
          WHERE id = ${input.toNodeId} AND board_id = ${input.boardId}
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to validate board edge target")));
        if (!toRows[0]) {
          return yield* new J3OperationError({
            message: `Board node not found on board ${input.boardId}: ${input.toNodeId}`,
          });
        }

        const id = `edge_${NodeCrypto.randomUUID().slice(0, 10)}`;
        const label = input.label ?? null;
        yield* sql`
          INSERT INTO j3_board_edges (id, board_id, from_node_id, to_node_id, label)
          VALUES (${id}, ${input.boardId}, ${input.fromNodeId}, ${input.toNodeId}, ${label})
        `.pipe(Effect.mapError(toOpError("Failed to connect board nodes")));

        return {
          id,
          boardId: input.boardId,
          fromNodeId: input.fromNodeId,
          toNodeId: input.toNodeId,
          label,
        };
      });

    const updateEdge: SemanticBoardServiceShape["updateEdge"] = (input) =>
      Effect.gen(function* () {
        const rows = yield* sql<BoardEdgeRow>`
          SELECT * FROM j3_board_edges WHERE id = ${input.id} LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to get board edge")));
        const existing = rows[0] ? mapEdgeRow(rows[0]) : null;
        if (!existing) {
          return yield* new J3OperationError({ message: `Board edge not found: ${input.id}` });
        }
        yield* sql`
          UPDATE j3_board_edges
          SET label = ${input.label}
          WHERE id = ${input.id}
        `.pipe(Effect.mapError(toOpError("Failed to update board edge")));
        return { ...existing, label: input.label };
      });

    const disconnect: SemanticBoardServiceShape["disconnect"] = (edgeId) =>
      sql`
        DELETE FROM j3_board_edges WHERE id = ${edgeId}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to disconnect board edge")));

    const compileLayout: SemanticBoardServiceShape["compileLayout"] = (boardId) =>
      Effect.gen(function* () {
        const nodeRows = yield* sql<BoardNodeRow>`
          SELECT * FROM j3_board_nodes
          WHERE board_id = ${boardId}
          ORDER BY rowid ASC
        `.pipe(Effect.mapError(toOpError("Failed to load board nodes")));
        const edgeRows = yield* sql<BoardEdgeRow>`
          SELECT * FROM j3_board_edges
          WHERE board_id = ${boardId}
          ORDER BY id ASC
        `.pipe(Effect.mapError(toOpError("Failed to load board edges")));

        return compileLayoutForBoard(boardId, nodeRows.map(mapNodeRow), edgeRows.map(mapEdgeRow));
      });

    return {
      listBoards,
      addNode,
      updateNode,
      pinNodePosition,
      removeNode,
      connect,
      updateEdge,
      disconnect,
      compileLayout,
    };
  }),
);
