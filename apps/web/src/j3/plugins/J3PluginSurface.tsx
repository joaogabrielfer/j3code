import type { ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "../../rightPanelStore";
import { boardIdOf, memoryTreeOf } from "../j3Store";
import { ArtifactsPane } from "./ArtifactsPane";
import { BoardPane } from "./BoardPane";
import { ExternalPluginPane } from "./ExternalPluginPane";
import { GraphsPane } from "./GraphsPane";
import { MemoryPane } from "./MemoryPane";
import { QueuePane } from "./QueuePane";
import { customPluginRawId, isCustomPluginId, pluginForRef, type J3PluginId } from "./types";
import { XRayPane } from "./XRayPane";

export interface J3PaneProps {
  readonly channelId: string;
  readonly visible: boolean;
  readonly refUri: string | undefined;
  readonly onOpenRef: (refUri: string) => void;
}

export function openJ3Ref(panelRef: ScopedThreadRef, refUri: string) {
  const plugin = pluginForRef(refUri);
  if (plugin) useRightPanelStore.getState().openJ3Plugin(panelRef, plugin.id, refUri);
}

export function J3PluginSurface(props: {
  /** Whose right panel this is: a thread, or a room's stand-in. */
  readonly panelRef: ScopedThreadRef;
  readonly channelId: string;
  readonly projectId?: string | null;
  readonly pluginId: J3PluginId;
  readonly refUri: string | undefined;
  readonly visible: boolean;
}) {
  const { panelRef, channelId, projectId, pluginId } = props;
  const pane: J3PaneProps = {
    channelId,
    visible: props.visible,
    refUri: props.refUri,
    onOpenRef: (refUri) => openJ3Ref(panelRef, refUri),
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-j3-plugin={pluginId}>
      {pluginId === "artifacts" || pluginId === "adr" ? (
        <ArtifactsPane
          {...pane}
          decisions={pluginId === "adr"}
          onBack={() => useRightPanelStore.getState().clearJ3PluginRef(panelRef, pluginId)}
        />
      ) : pluginId === "board" ? (
        <BoardPane {...pane} boardId={boardIdOf(channelId)} />
      ) : pluginId === "queue" ? (
        <QueuePane {...pane} />
      ) : pluginId === "memory" ? (
        <MemoryPane {...pane} treeId={memoryTreeOf(channelId)} />
      ) : pluginId === "graphs" ? (
        <GraphsPane {...pane} />
      ) : isCustomPluginId(pluginId) ? (
        <ExternalPluginPane
          {...pane}
          panelRef={panelRef}
          projectId={projectId ?? null}
          customId={customPluginRawId(pluginId)}
        />
      ) : (
        <XRayPane {...pane} threadRef={panelRef} />
      )}
    </div>
  );
}
