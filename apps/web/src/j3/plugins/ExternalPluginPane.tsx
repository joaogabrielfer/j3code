/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { J3InstalledPlugin, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { Plug2Icon, RefreshCwIcon } from "~/classicIcons";
import { useComposerDraftStore } from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { j3Api } from "../j3Api";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { PaneEmpty, PaneHeader } from "./PaneParts";
import { registerInstalledJ3Plugins } from "./types";

const THEME_VARS = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--muted",
  "--muted-foreground",
  "--border",
  "--primary",
  "--primary-foreground",
  "--info",
  "--success",
  "--warning",
  "--destructive",
] as const;

export function useInstalledJ3Plugins(
  projectId?: string | null,
  visible = true,
): {
  readonly plugins: ReadonlyArray<J3InstalledPlugin>;
  readonly loading: boolean;
  readonly reload: () => Promise<void>;
} {
  const query = useJ3Query(
    `j3-plugins:${projectId ?? "all"}`,
    async () => {
      const list = await j3Api.listPlugins(projectId);
      registerInstalledJ3Plugins(list);
      return list;
    },
    { visible },
  );
  return {
    plugins: query.data ?? [],
    loading: query.loading,
    reload: async () => {
      const list = await j3Api.reloadPlugins();
      registerInstalledJ3Plugins(list);
      await query.reload();
    },
  };
}

function readThemeVariables(): Record<string, string> {
  const computed = window.getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const name of THEME_VARS) {
    const value = computed.getPropertyValue(name).trim();
    if (value) vars[name] = value;
  }
  return vars;
}

export function ExternalPluginPane(
  props: J3PaneProps & {
    readonly customId: string;
    readonly panelRef?: ScopedThreadRef;
    readonly projectId?: string | null;
  },
) {
  const { customId, channelId, panelRef, projectId, refUri, visible, onOpenRef } = props;
  const { plugins, loading, reload } = useInstalledJ3Plugins(projectId, visible);
  const plugin = plugins.find((candidate) => candidate.id === customId) ?? null;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  const sendThemeToIframe = () => {
    setLoadError(null);
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage({ type: "j3:theme", vars: readThemeVariables() }, "*");
    } catch {
      // ignore cross-origin postMessage errors
    }
  };

  // Listen for window.j3 bridge messages from the plugin iframe (openRef, sendToChat, storage).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to postMessage events from the hosted plugin iframe
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const data = event.data as {
        readonly type?: string;
        readonly pluginId?: string;
        readonly refUri?: string;
        readonly text?: string;
        readonly requestId?: string;
        readonly key?: string;
        readonly value?: unknown;
      } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "j3:plugin:openRef" && typeof data.refUri === "string") {
        onOpenRef(data.refUri);
      } else if (data.type === "j3:plugin:sendToChat" && typeof data.text === "string") {
        if (panelRef && !String(panelRef.threadId).startsWith("room:")) {
          const store = useComposerDraftStore.getState();
          const current = store.draftsByThreadKey[scopedThreadKey(panelRef)]?.prompt ?? "";
          const next = current.trim().length > 0 ? `${current}\n\n${data.text}` : data.text;
          store.setPrompt(panelRef, next);
          toastManager.add({
            type: "success",
            title: `Inserted into chat from ${plugin?.name ?? customId}`,
          });
        } else {
          void navigator.clipboard.writeText(data.text).catch(() => undefined);
          toastManager.add({
            type: "info",
            title: `${plugin?.name ?? customId} copied note to clipboard`,
            description: data.text.slice(0, 120),
          });
        }
      } else if (
        data.type === "j3:plugin:storage:get" &&
        typeof data.requestId === "string" &&
        typeof data.key === "string"
      ) {
        let value: unknown = null;
        try {
          const raw = window.localStorage.getItem(`j3:plugin-storage:${customId}:${data.key}`);
          value = raw === null ? null : (JSON.parse(raw) as unknown);
        } catch {
          value = null;
        }
        win.postMessage(
          { type: "j3:plugin:storage:result", requestId: data.requestId, value },
          "*",
        );
      } else if (
        data.type === "j3:plugin:storage:set" &&
        typeof data.requestId === "string" &&
        typeof data.key === "string"
      ) {
        try {
          window.localStorage.setItem(
            `j3:plugin-storage:${customId}:${data.key}`,
            JSON.stringify(data.value ?? null),
          );
        } catch {
          // ignore storage quota errors
        }
        win.postMessage(
          { type: "j3:plugin:storage:result", requestId: data.requestId, ok: true },
          "*",
        );
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [customId, onOpenRef, panelRef, plugin?.name]);

  if (!plugin) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PaneHeader>
          <span className="text-xs font-medium text-muted-foreground">{customId}</span>
          <Button size="xs" variant="ghost-muted" className="ms-auto" onClick={() => void reload()}>
            <RefreshCwIcon className="size-3" />
            Reload
          </Button>
        </PaneHeader>
        <PaneEmpty
          icon={<Plug2Icon />}
          title={loading ? "Loading plugin..." : "Plugin not found"}
          description={
            loading
              ? "Discovering installed J3 plugins."
              : `No plugin manifest with id "${customId}" was found in ~/.j3/plugins or .j3/plugins.`
          }
        />
      </div>
    );
  }

  const baseSrc =
    plugin.entryUrl ??
    (plugin.backendUrl ? `/api/j3/plugins/${encodeURIComponent(plugin.id)}/proxy/` : null);
  const iframeSrc = baseSrc
    ? `${baseSrc}?channelId=${encodeURIComponent(channelId)}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ""}${refUri ? `&refUri=${encodeURIComponent(refUri)}` : ""}&v=${reloadNonce}`
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <PaneHeader>
        <Plug2Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate text-xs font-medium text-foreground">{plugin.name}</span>
        <span className="rounded bg-foreground/[0.06] px-1.5 py-0.5 text-2xs text-muted-foreground">
          {plugin.scope === "project" ? "Project" : "Global"} · v{plugin.version}
        </span>
        <Button
          size="xs"
          variant="ghost-muted"
          className="ms-auto"
          onClick={() => {
            setReloadNonce((n) => n + 1);
            void reload();
          }}
        >
          <RefreshCwIcon className="size-3" />
          Reload
        </Button>
      </PaneHeader>
      {loadError ? (
        <PaneEmpty
          icon={<Plug2Icon />}
          title={`Could not load ${plugin.name}`}
          description={loadError}
        />
      ) : iframeSrc ? (
        <iframe
          ref={iframeRef}
          key={`${plugin.id}:${reloadNonce}`}
          title={plugin.name}
          src={iframeSrc}
          sandbox="allow-scripts allow-forms allow-downloads"
          onLoad={sendThemeToIframe}
          onError={() =>
            setLoadError("Plugin iframe failed to load. Check plugin.json and entry file.")
          }
          className="min-h-0 flex-1 border-0 bg-background"
        />
      ) : (
        <PaneEmpty
          icon={<Plug2Icon />}
          title={plugin.name}
          description={plugin.description || "This plugin has no UI entry or backend URL."}
        />
      )}
    </div>
  );
}
