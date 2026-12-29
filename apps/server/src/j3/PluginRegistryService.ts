// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import -- J3 plugin discovery reads local plugin manifests and assets from disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { J3OperationError, J3PluginManifest, type J3InstalledPlugin } from "@t3tools/contracts";

import * as ProjectService from "../project/ProjectService.ts";

export interface PluginProjectRoot {
  readonly projectId: string;
  readonly workspaceRoot: string;
}

export interface PluginRegistryServiceOptions {
  /** Overrides `~/.j3/plugins`; mainly useful for tests. */
  readonly globalPluginsDir?: string;
  /** Additional project roots to scan when no ProjectService is in context. */
  readonly projectRoots?: ReadonlyArray<PluginProjectRoot>;
}

export interface PluginAsset {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

export interface PluginRegistryServiceShape {
  readonly listPlugins: (options?: {
    readonly projectId?: string | null;
  }) => Effect.Effect<ReadonlyArray<J3InstalledPlugin>, J3OperationError>;
  readonly reload: () => Effect.Effect<ReadonlyArray<J3InstalledPlugin>, J3OperationError>;
  readonly getPlugin: (id: string) => Effect.Effect<J3InstalledPlugin | null, J3OperationError>;
  readonly readPluginAsset: (
    id: string,
    assetPath: string,
  ) => Effect.Effect<PluginAsset, J3OperationError>;
}

export class PluginRegistryService extends Context.Service<
  PluginRegistryService,
  PluginRegistryServiceShape
>()("j3/PluginRegistryService") {}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const decodePluginManifest = Schema.decodeUnknownOption(J3PluginManifest);

const decodeUnknownJson = (raw: unknown): J3PluginManifest | null => {
  const decoded = decodePluginManifest(raw);
  return Option.isNone(decoded) ? null : decoded.value;
};

const resolveInsideRoot = (rootDir: string, relativePath: string): string | null => {
  if (relativePath.length === 0 || relativePath.includes("\0")) return null;
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "..")) return null;
  const root = NodePath.resolve(rootDir);
  const target = NodePath.resolve(root, normalized);
  const relative = NodePath.relative(root, target);
  if (relative.length === 0 || relative === ".." || relative.startsWith(`..${NodePath.sep}`)) {
    return null;
  }
  if (NodePath.isAbsolute(relative)) return null;
  return target;
};

const normalizeEntryPath = (rootDir: string, entry: string | undefined): string | null => {
  if (entry === undefined) return null;
  const cleaned = entry.trim().replace(/^\/+/, "");
  if (cleaned.length === 0) return null;
  return resolveInsideRoot(rootDir, cleaned) === null ? null : cleaned;
};

const normalizeBackendUrl = (raw: string | undefined): string | null => {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:") return null;
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return null;
    if (url.username.length > 0 || url.password.length > 0) return null;
    if (url.search.length > 0 || url.hash.length > 0) return null;
    const pathname = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
};

const BRIDGE_SCRIPT_TEMPLATE = `<script data-j3-bridge>
(function () {
  "use strict";
  var pluginId = __J3_PLUGIN_ID__;
  var root = document.documentElement;
  function readContext() {
    var params = new URLSearchParams(window.location.search);
    return {
      pluginId: pluginId,
      channelId: params.get("channelId"),
      projectId: params.get("projectId")
    };
  }
  function post(message) {
    if (!window.parent || window.parent === window) return;
    var payload = Object.assign({ pluginId: pluginId }, message);
    window.parent.postMessage(payload, "*");
  }
  function applyTheme(data) {
    if (!data || typeof data !== "object") return;
    var source = data.variables || data.cssVariables || data.theme || data;
    if (!source || typeof source !== "object") return;
    Object.keys(source).forEach(function (key) {
      if (key === "type") return;
      var value = source[key];
      if (typeof value === "string") root.style.setProperty(key, value);
    });
  }
  window.j3 = {
    pluginId: pluginId,
    api: function (path, init) {
      var target = String(path == null ? "" : path);
      if (target.charAt(0) !== "/") target = "/" + target;
      if (target.indexOf("/api/j3/") !== 0 && target !== "/api/j3") {
        target = "/api/j3" + target;
      }
      var options = Object.assign({ credentials: "same-origin" }, init || {});
      return fetch(target, options);
    },
    sendToChat: function (text) {
      post({ type: "j3:plugin:sendToChat", text: String(text == null ? "" : text) });
    },
    openRef: function (refUri) {
      post({ type: "j3:plugin:openRef", refUri: String(refUri == null ? "" : refUri) });
    },
    getContext: readContext
  };
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.type !== "j3:theme") return;
    applyTheme(data);
  });
})();
</script>`;

const buildBridgeScript = (pluginId: string): string => {
  const encodedPluginId = JSON.stringify(pluginId).replace(/</g, "\\u003c");
  return BRIDGE_SCRIPT_TEMPLATE.replace("__J3_PLUGIN_ID__", encodedPluginId);
};

const injectBridgeIntoHtml = (html: string, pluginId: string): string => {
  const script = buildBridgeScript(pluginId);
  const headCloseIndex = html.toLowerCase().indexOf("</head>");
  if (headCloseIndex === -1) return `${script}${html}`;
  return `${html.slice(0, headCloseIndex)}${script}${html.slice(headCloseIndex)}`;
};

const decodeAssetPath = (assetPath: string): string => {
  try {
    return decodeURIComponent(assetPath);
  } catch {
    return assetPath;
  }
};

const listDirectoryEntries = (baseDir: string): ReadonlyArray<NodeFS.Dirent> => {
  try {
    return NodeFS.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }
};

const tryReadTextFile = (filePath: string): string | null => {
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
};

const tryParseJson = (
  rawText: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly cause: unknown } => {
  try {
    return { ok: true, value: JSON.parse(rawText) };
  } catch (cause) {
    return { ok: false, cause };
  }
};

const tryRealpath = (targetPath: string): string | null => {
  try {
    return NodeFS.realpathSync(targetPath);
  } catch {
    return null;
  }
};

const tryStat = (targetPath: string): NodeFS.Stats | null => {
  try {
    return NodeFS.statSync(targetPath);
  } catch {
    return null;
  }
};

const readPluginFromDirectory = Effect.fn("PluginRegistryService.readPluginFromDirectory")(
  function* (rootDir: string, scope: "global" | "project", projectId: string | null) {
    const manifestPath = NodePath.join(rootDir, "plugin.json");
    const rawText = tryReadTextFile(manifestPath);
    if (rawText === null) return null;
    const parsed = tryParseJson(rawText);
    if (!parsed.ok) {
      yield* Effect.logWarning(`Skipping plugin manifest with invalid JSON: ${manifestPath}`, {
        cause: parsed.cause,
      });
      return null;
    }
    const manifest = decodeUnknownJson(parsed.value);
    if (manifest === null) {
      yield* Effect.logWarning(`Skipping invalid plugin manifest: ${manifestPath}`);
      return null;
    }
    const entry = normalizeEntryPath(rootDir, manifest.entry);
    const backendUrl = normalizeBackendUrl(manifest.backendUrl);
    const entryUrl =
      entry === null ? null : `/api/j3/plugins/${encodeURIComponent(manifest.id)}/assets/${entry}`;
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version ?? "0.1.0",
      description: manifest.description ?? "",
      icon: manifest.icon ?? null,
      scope,
      projectId,
      rootDir,
      entryUrl,
      backendUrl,
      chatRenderers: [...(manifest.chatRenderers ?? [])],
      refs: [...(manifest.refs ?? [])],
    } satisfies J3InstalledPlugin;
  },
);

const scanPluginsDirectory = Effect.fn("PluginRegistryService.scanPluginsDirectory")(function* (
  baseDir: string,
  scope: "global" | "project",
  projectId: string | null,
) {
  const entries = listDirectoryEntries(baseDir);
  const plugins: Array<J3InstalledPlugin> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const plugin = yield* readPluginFromDirectory(
      NodePath.resolve(baseDir, entry.name),
      scope,
      projectId,
    );
    if (plugin !== null) plugins.push(plugin);
  }
  return plugins;
});

const resolveProjectRoots = Effect.fn("PluginRegistryService.resolveProjectRoots")(function* (
  options: PluginRegistryServiceOptions,
) {
  const roots = new Map<string, PluginProjectRoot>();
  for (const root of options.projectRoots ?? []) {
    roots.set(`${root.projectId}\0${root.workspaceRoot}`, root);
  }
  const projectServiceOption = yield* Effect.serviceOption(ProjectService.ProjectService);
  if (Option.isSome(projectServiceOption)) {
    const shells = yield* projectServiceOption.value
      .listShells()
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to list projects for plugin discovery", { cause }).pipe(
            Effect.as([]),
          ),
        ),
      );
    for (const shell of shells) {
      const root: PluginProjectRoot = {
        projectId: String(shell.id),
        workspaceRoot: shell.workspaceRoot,
      };
      roots.set(`${root.projectId}\0${root.workspaceRoot}`, root);
    }
  }
  return [...roots.values()];
});

export const layerWithOptions = (options: PluginRegistryServiceOptions = {}) =>
  Layer.effect(
    PluginRegistryService,
    Effect.gen(function* () {
      const globalPluginsDir =
        options.globalPluginsDir ?? NodePath.join(NodeOS.homedir(), ".j3", "plugins");
      let installedPlugins: ReadonlyArray<J3InstalledPlugin> = [];

      const discover = Effect.fn("PluginRegistryService.discover")(function* () {
        const discovered: Array<J3InstalledPlugin> = [];
        const globalPlugins = yield* scanPluginsDirectory(globalPluginsDir, "global", null);
        discovered.push(...globalPlugins);
        const projectRoots = yield* resolveProjectRoots(options);
        for (const projectRoot of projectRoots) {
          const pluginsDir = NodePath.join(projectRoot.workspaceRoot, ".j3", "plugins");
          const projectPlugins = yield* scanPluginsDirectory(
            pluginsDir,
            "project",
            projectRoot.projectId,
          );
          discovered.push(...projectPlugins);
        }
        installedPlugins = discovered;
        return [...installedPlugins];
      });

      const listPlugins: PluginRegistryServiceShape["listPlugins"] = Effect.fn(
        "PluginRegistryService.listPlugins",
      )(function* (filter) {
        return yield* Effect.sync(() => {
          if (filter?.projectId === undefined) return [...installedPlugins];
          const projectId = filter.projectId;
          return installedPlugins.filter(
            (plugin) => plugin.scope === "global" || plugin.projectId === projectId,
          );
        });
      });

      const reload: PluginRegistryServiceShape["reload"] = Effect.fn(
        "PluginRegistryService.reload",
      )(function* () {
        return yield* discover();
      });

      const getPlugin: PluginRegistryServiceShape["getPlugin"] = Effect.fn(
        "PluginRegistryService.getPlugin",
      )(function* (id) {
        return yield* Effect.sync(
          () => installedPlugins.find((plugin) => plugin.id === id) ?? null,
        );
      });

      const readPluginAsset: PluginRegistryServiceShape["readPluginAsset"] = Effect.fn(
        "PluginRegistryService.readPluginAsset",
      )(function* (id, assetPath) {
        const plugin = yield* getPlugin(id);
        if (plugin === null) {
          return yield* new J3OperationError({ message: `Plugin not found: ${id}` });
        }
        const decodedPath = decodeAssetPath(assetPath);
        const fullPath = resolveInsideRoot(plugin.rootDir, decodedPath);
        if (fullPath === null) {
          return yield* new J3OperationError({
            message: `Invalid plugin asset path: ${assetPath}`,
          });
        }
        const realRoot = tryRealpath(NodePath.resolve(plugin.rootDir));
        const realTarget = tryRealpath(fullPath);
        if (realRoot === null || realTarget === null) {
          return yield* new J3OperationError({
            message: `Plugin asset not found: ${assetPath}`,
          });
        }
        const realRelative = NodePath.relative(realRoot, realTarget);
        if (
          realRelative.length === 0 ||
          realRelative === ".." ||
          realRelative.startsWith(`..${NodePath.sep}`) ||
          NodePath.isAbsolute(realRelative)
        ) {
          return yield* new J3OperationError({
            message: `Invalid plugin asset path: ${assetPath}`,
          });
        }
        const stats = tryStat(realTarget);
        if (stats === null || !stats.isFile()) {
          return yield* new J3OperationError({
            message: `Plugin asset not found: ${assetPath}`,
          });
        }
        const extension = NodePath.extname(realTarget).toLowerCase();
        const contentType = CONTENT_TYPES[extension] ?? "application/octet-stream";
        const bytes = yield* Effect.try({
          try: () => new Uint8Array(NodeFS.readFileSync(realTarget)),
          catch: (cause) =>
            new J3OperationError({
              message: `Failed to read plugin asset: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        });
        if (extension === ".html" || extension === ".htm") {
          const html = new TextDecoder().decode(bytes);
          return {
            bytes: new TextEncoder().encode(injectBridgeIntoHtml(html, plugin.id)),
            contentType,
          };
        }
        return { bytes, contentType };
      });

      yield* discover();

      return PluginRegistryService.of({
        listPlugins,
        reload,
        getPlugin,
        readPluginAsset,
      });
    }),
  );

export const layer = layerWithOptions();
