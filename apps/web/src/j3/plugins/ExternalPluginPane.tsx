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

function injectPluginBootstrap(
  html: string,
  context: {
    readonly pluginId: string;
    readonly channelId: string;
    readonly projectId: string | null;
    readonly refUri: string | null;
  },
  themeVars: Record<string, string>,
): string {
  const encodedContext = JSON.stringify(context).replace(/</g, "\\u003c");
  const encodedVars = JSON.stringify(themeVars).replace(/</g, "\\u003c");
  const bootstrap = `<script data-j3-plugin-bootstrap>window.__J3_PLUGIN_CONTEXT__=${encodedContext};(function(){var vars=${encodedVars};var r=document.documentElement;Object.keys(vars).forEach(function(k){r.style.setProperty(k,vars[k]);});})();</script>`;
  const headOpen = /<head[^>]*>/i.exec(html);
  if (headOpen !== null) {
    const idx = headOpen.index + headOpen[0].length;
    return `${html.slice(0, idx)}${bootstrap}${html.slice(idx)}`;
  }
  return `${bootstrap}${html}`;
}

function postThemeToIframe(iframe: HTMLIFrameElement | null) {
  const win = iframe?.contentWindow;
  if (!win) return;
  try {
    win.postMessage({ type: "j3:theme", vars: readThemeVariables() }, "*");
  } catch {
    // ignore cross-origin postMessage errors
  }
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

  const rawSrc = plugin
    ? (plugin.entryUrl ??
      (plugin.backendUrl ? `/api/j3/plugins/${encodeURIComponent(plugin.id)}/proxy/` : null))
    : null;
  const baseSrc =
    rawSrc && projectId
      ? `${rawSrc}${rawSrc.includes("?") ? "&" : "?"}projectId=${encodeURIComponent(projectId)}`
      : rawSrc;

  // Fetch plugin HTML with J3 desktop/web auth credentials so sandboxed iframes (opaque origin)
  // never hit EnvironmentAuthInvalidError.
  const htmlQuery = useJ3Query(
    `j3-plugin-html:${plugin?.id ?? customId}:${baseSrc ?? "none"}:${reloadNonce}`,
    async () => {
      if (!baseSrc) return null;
      return j3Api.fetchPluginHtml(baseSrc);
    },
    { visible: visible && baseSrc !== null },
  );

  const sendThemeToIframe = () => {
    postThemeToIframe(iframeRef.current);
  };

  // Keep plugin iframe theme in sync when the user switches light/dark mode.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to root theme attribute mutations to notify the hosted iframe
  useEffect(() => {
    const observer = new MutationObserver(() => {
      postThemeToIframe(iframeRef.current);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "style"],
    });
    return () => observer.disconnect();
  }, []);

  // Listen for window.j3 bridge messages from the plugin iframe (openRef, sendToChat, storage, api).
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
        readonly path?: string;
        readonly method?: string;
        readonly headers?: Record<string, string>;
        readonly body?: string;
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
        const storageKey = data.key.startsWith(`j3:plugin:${customId}:`)
          ? data.key
          : `j3:plugin:${customId}:${data.key}`;
        let value: unknown = null;
        try {
          const raw = window.localStorage.getItem(storageKey);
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
        const storageKey = data.key.startsWith(`j3:plugin:${customId}:`)
          ? data.key
          : `j3:plugin:${customId}:${data.key}`;
        try {
          if (data.value === null || data.value === undefined) {
            window.localStorage.removeItem(storageKey);
          } else {
            window.localStorage.setItem(storageKey, JSON.stringify(data.value));
          }
        } catch {
          // ignore storage quota errors
        }
        win.postMessage(
          { type: "j3:plugin:storage:result", requestId: data.requestId, ok: true },
          "*",
        );
      } else if (
        data.type === "j3:plugin:api:request" &&
        typeof data.requestId === "string" &&
        typeof data.path === "string"
      ) {
        const requestId = data.requestId;
        const target = data.path;
        if (!target.startsWith("/api/j3/") && target !== "/api/j3") {
          win.postMessage(
            {
              type: "j3:plugin:api:result",
              requestId,
              error: "Plugin API requests must target /api/j3/.",
            },
            "*",
          );
          return;
        }
        void j3Api
          .rawFetch(target, {
            method: data.method ?? "GET",
            ...(data.headers ? { headers: data.headers } : {}),
            ...(data.body !== undefined ? { body: data.body } : {}),
          })
          .then(async (response) => {
            const bodyText = await response.text();
            const headers: Record<string, string> = {};
            response.headers.forEach((value, key) => {
              headers[key] = value;
            });
            win.postMessage(
              {
                type: "j3:plugin:api:result",
                requestId,
                status: response.status,
                statusText: response.statusText,
                headers,
                bodyText,
              },
              "*",
            );
          })
          .catch((error: unknown) => {
            win.postMessage(
              {
                type: "j3:plugin:api:result",
                requestId,
                error: error instanceof Error ? error.message : String(error),
              },
              "*",
            );
          });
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

  const srcDoc =
    htmlQuery.data !== null && htmlQuery.data !== undefined
      ? injectPluginBootstrap(
          htmlQuery.data,
          {
            pluginId: plugin.id,
            channelId,
            projectId: projectId ?? null,
            refUri: refUri ?? null,
          },
          readThemeVariables(),
        )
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
      {htmlQuery.error ? (
        <PaneEmpty
          icon={<Plug2Icon />}
          title={`Could not load ${plugin.name}`}
          description={htmlQuery.error}
        />
      ) : srcDoc !== null ? (
        <iframe
          ref={iframeRef}
          key={`${plugin.id}:${reloadNonce}`}
          title={plugin.name}
          srcDoc={srcDoc}
          sandbox="allow-scripts allow-forms allow-downloads"
          onLoad={sendThemeToIframe}
          className="min-h-0 flex-1 border-0 bg-background"
        />
      ) : baseSrc ? (
        <PaneEmpty
          icon={<Plug2Icon />}
          title={`Loading ${plugin.name}...`}
          description="Fetching plugin interface."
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
