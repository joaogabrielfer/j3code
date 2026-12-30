// oxlint-disable effecttsgo/node-builtin-import effecttsgo/deterministic-keys effecttsgo/global-fetch effecttsgo/global-timers effecttsgo/global-date -- Headless verification drives a local Chromium binary, the Node fetch API, and a lightweight node:http CDP harness.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { J3OperationError, type J3InstalledPlugin } from "@t3tools/contracts";

import { ArtifactService, type ArtifactServiceShape } from "./ArtifactService.ts";
import { PluginRegistryService, type PluginRegistryServiceShape } from "./PluginRegistryService.ts";

export interface HeadlessVerifyAction {
  readonly click?: string | undefined;
  readonly fill?: { readonly selector: string; readonly value: string } | undefined;
  readonly waitMs?: number | undefined;
}

export interface HeadlessVerifyInput {
  readonly target: "plugin" | "artifact" | "url";
  readonly idOrUrl: string;
  readonly projectId?: string | null | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly theme?: "dark" | "light" | undefined;
  readonly waitMs?: number | undefined;
  readonly actions?: ReadonlyArray<HeadlessVerifyAction> | undefined;
}

export interface HeadlessVerifyResult {
  readonly ok: boolean;
  readonly screenshotPath: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly consoleErrors: ReadonlyArray<string>;
  readonly consoleWarnings: ReadonlyArray<string>;
  readonly pageErrors: ReadonlyArray<string>;
  readonly horizontalOverflowPx: number;
  readonly textPreview: string;
  readonly emittedMessages: ReadonlyArray<string>;
  readonly openedRefs: ReadonlyArray<string>;
  readonly durationMs: number;
}

export interface HeadlessBrowserExecutable {
  readonly executable: string;
  readonly isHeadlessShell: boolean;
}

export interface HeadlessVerifyServiceShape {
  readonly verify: (
    input: HeadlessVerifyInput,
  ) => Effect.Effect<HeadlessVerifyResult, J3OperationError>;
}

export class HeadlessVerifyService extends Context.Service<
  HeadlessVerifyService,
  HeadlessVerifyServiceShape
>()("j3/HeadlessVerifyService") {}

const clamp = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
};

const isExecutableFile = (filePath: string): boolean => {
  try {
    const stats = NodeFS.statSync(filePath);
    if (!stats.isFile()) return false;
    NodeFS.accessSync(filePath, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const looksLikeHeadlessShell = (filePath: string): boolean =>
  /headless[-_]?shell/i.test(NodePath.basename(filePath));

const listDirectory = (dirPath: string): ReadonlyArray<string> => {
  try {
    return NodeFS.readdirSync(dirPath);
  } catch {
    return [];
  }
};

const sortVersionDescending = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...values].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

const findBrowserInToolDirectory = (homeDir: string): HeadlessBrowserExecutable | null => {
  const baseDir = NodePath.join(homeDir, ".t3", "tools", "chrome-headless-shell");
  const platformDirs = listDirectory(baseDir);
  const platformOrder = sortVersionDescending(platformDirs);
  for (const platformDir of platformOrder) {
    const platformPath = NodePath.join(baseDir, platformDir);
    for (const versionDir of sortVersionDescending(listDirectory(platformPath))) {
      for (const binaryName of ["chrome-headless-shell", "chrome-headless-shell.exe"]) {
        const candidate = NodePath.join(platformPath, versionDir, binaryName);
        if (isExecutableFile(candidate)) {
          return { executable: candidate, isHeadlessShell: true };
        }
      }
    }
  }
  return null;
};

const isChromiumBinaryName = (name: string): boolean =>
  /^(?:chrome(?:-headless-shell)?|headless_shell)(?:\.exe)?$/i.test(name);

const findBrowserInTree = (rootDir: string, maxDepth: number): string | null => {
  const queue: Array<{ readonly dir: string; readonly depth: number }> = [
    { dir: rootDir, depth: 0 },
  ];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    let entries: ReadonlyArray<NodeFS.Dirent>;
    try {
      entries = NodeFS.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = NodePath.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < maxDepth) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (entry.isFile() && isChromiumBinaryName(entry.name) && isExecutableFile(fullPath)) {
        return fullPath;
      }
    }
  }
  return null;
};

const findBrowserInPlaywrightCache = (homeDir: string): HeadlessBrowserExecutable | null => {
  const cacheDirs = [
    NodePath.join(homeDir, ".cache", "ms-playwright"),
    NodePath.join(homeDir, "Library", "Caches", "ms-playwright"),
  ];
  for (const cacheDir of cacheDirs) {
    const entries = listDirectory(cacheDir);
    const headlessShellDirs = sortVersionDescending(
      entries.filter((entry) => entry.startsWith("chromium_headless_shell-")),
    );
    const chromiumDirs = sortVersionDescending(
      entries.filter((entry) => entry.startsWith("chromium-")),
    );
    for (const entry of headlessShellDirs) {
      const found = findBrowserInTree(NodePath.join(cacheDir, entry), 4);
      if (found !== null) return { executable: found, isHeadlessShell: true };
    }
    for (const entry of chromiumDirs) {
      const found = findBrowserInTree(NodePath.join(cacheDir, entry), 4);
      if (found !== null) return { executable: found, isHeadlessShell: false };
    }
  }
  return null;
};

const SYSTEM_BROWSER_PATHS = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
] as const;

export const findHeadlessBrowserExecutable = (): HeadlessBrowserExecutable | null => {
  const configured = process.env.J3_HEADLESS_BROWSER_PATH?.trim();
  if (configured !== undefined && configured.length > 0 && isExecutableFile(configured)) {
    return { executable: configured, isHeadlessShell: looksLikeHeadlessShell(configured) };
  }

  const homeDir = NodeOS.homedir();
  const toolBrowser = findBrowserInToolDirectory(homeDir);
  if (toolBrowser !== null) return toolBrowser;

  const playwrightBrowser = findBrowserInPlaywrightCache(homeDir);
  if (playwrightBrowser !== null) return playwrightBrowser;

  for (const candidate of SYSTEM_BROWSER_PATHS) {
    if (isExecutableFile(candidate)) {
      return { executable: candidate, isHeadlessShell: false };
    }
  }
  return null;
};

const LIGHT_THEME_VARS =
  "--background:#fafafa;--foreground:#18181b;--card:#ffffff;--card-foreground:#18181b;" +
  "--muted:#f4f4f5;--muted-foreground:#71717a;--border:#e4e4e7;--primary:#4f46e5;" +
  "--primary-foreground:#ffffff;--info:#2563eb;--success:#16a34a;--warning:#d97706;" +
  "--destructive:#dc2626;";

const DARK_THEME_VARS =
  "--background:#000000;--foreground:#f1f3f7;--card:#09090b;--card-foreground:#f1f3f7;" +
  "--muted:#18181b;--muted-foreground:#a1a1aa;--border:rgba(255,255,255,0.08);" +
  "--primary:#5b5bd6;--primary-foreground:#ffffff;--info:#60a5fa;--success:#4ade80;" +
  "--warning:#fbbf24;--destructive:#f87171;";

const buildThemeStyle = (theme: "dark" | "light"): string => {
  const vars = theme === "dark" ? DARK_THEME_VARS : LIGHT_THEME_VARS;
  return (
    `<style data-j3-verify-theme>:root{color-scheme:${theme};${vars}}` +
    `body{background:var(--background);color:var(--foreground)}</style>`
  );
};

const injectIntoHead = (html: string, injection: string): string => {
  const headOpen = /<head[^>]*>/i.exec(html);
  if (headOpen === null) return `${injection}${html}`;
  const insertAt = headOpen.index + headOpen[0].length;
  return `${html.slice(0, insertAt)}${injection}${html.slice(insertAt)}`;
};

const escapeHtmlAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeHtmlText = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const buildPluginPreloadScript = (pluginId: string, projectId: string | null): string => {
  const safePluginId = JSON.stringify(pluginId).replace(/</g, "\\u003c");
  const safeProjectId = JSON.stringify(projectId).replace(/</g, "\\u003c");
  return `<script data-j3-verify-preload>
(function () {
  window.__J3_VERIFY_LOG__ = window.__J3_VERIFY_LOG__ || { emittedMessages: [], openedRefs: [] };
  window.__J3_PLUGIN_CONTEXT__ = window.__J3_PLUGIN_CONTEXT__ || {
    pluginId: ${safePluginId},
    channelId: null,
    projectId: ${safeProjectId},
    refUri: null
  };
})();
</script>`;
};

const buildPluginVerifyShim = (pluginId: string, projectId: string | null): string => {
  const safePluginId = JSON.stringify(pluginId).replace(/</g, "\\u003c");
  const safeProjectId = JSON.stringify(projectId).replace(/</g, "\\u003c");
  return `<script data-j3-verify-shim>
(function () {
  var LOG = window.__J3_VERIFY_LOG__ = window.__J3_VERIFY_LOG__ || { emittedMessages: [], openedRefs: [] };
  var pluginId = ${safePluginId};
  var previous = window.j3 || {};
  var memory = {};
  function keyOf(key) {
    return "j3:plugin:" + pluginId + ":" + String(key == null ? "" : key);
  }
  var j3 = Object.assign({}, previous);
  j3.pluginId = pluginId;
  j3.sendToChat = function (text) {
    LOG.emittedMessages.push(String(text == null ? "" : text));
  };
  j3.openRef = function (refUri) {
    LOG.openedRefs.push(String(refUri == null ? "" : refUri));
  };
  j3.storage = {
    get: function (key) {
      var scoped = keyOf(key);
      return Promise.resolve(Object.prototype.hasOwnProperty.call(memory, scoped) ? memory[scoped] : null);
    },
    set: function (key, value) {
      var scoped = keyOf(key);
      if (value === undefined || value === null) {
        delete memory[scoped];
      } else {
        try { memory[scoped] = JSON.parse(JSON.stringify(value)); } catch (error) { memory[scoped] = value; }
      }
      return Promise.resolve(value);
    }
  };
  j3.api = function (path, init) {
    var target = String(path == null ? "" : path);
    if (target.charAt(0) !== "/") target = "/" + target;
    if (target.indexOf("/api/j3/") !== 0 && target !== "/api/j3") target = "/api/j3" + target;
    var options = init || {};
    return fetch("/__j3_verify/plugin-api?path=" + encodeURIComponent(target), {
      method: options.method || "GET",
      headers: options.headers || {},
      body: options.body
    });
  };
  if (typeof previous.getContext === "function") {
    j3.getContext = previous.getContext.bind(previous);
  } else {
    j3.getContext = function () {
      return { pluginId: pluginId, channelId: null, projectId: ${safeProjectId}, refUri: null };
    };
  }
  window.j3 = j3;
})();
</script>`;
};

const buildPluginTargetHtml = (options: {
  readonly html: string;
  readonly pluginId: string;
  readonly projectId: string | null;
  readonly entryPath: string;
  readonly theme: "dark" | "light";
}): string => {
  const entryDir = NodePath.posix.dirname(options.entryPath);
  const dirPrefix = entryDir === "." || entryDir === "/" ? "" : `${entryDir}/`;
  const baseHref = `/api/j3/plugins/${encodeURIComponent(options.pluginId)}/assets/${dirPrefix}`;
  const injection = `${buildThemeStyle(options.theme)}${buildPluginPreloadScript(options.pluginId, options.projectId)}<base href="${baseHref}" />`;
  const shim = buildPluginVerifyShim(options.pluginId, options.projectId);
  let html = options.html;
  const bridgeIndex = html.indexOf("<script data-j3-bridge>");
  if (bridgeIndex !== -1) {
    const closeIndex = html.indexOf("</script>", bridgeIndex);
    if (closeIndex !== -1) {
      const insertAt = closeIndex + "</script>".length;
      html = `${html.slice(0, insertAt)}${shim}${html.slice(insertAt)}`;
    } else {
      html = injectIntoHead(html, shim);
    }
  } else {
    html = injectIntoHead(html, shim);
  }
  return injectIntoHead(html, injection);
};

const buildArtifactBridgeScript = (meta: {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly version: number;
}): string => {
  const safeMeta = JSON.stringify(meta).replace(/</g, "\\u003c");
  return `<script data-j3-artifact-bridge>
(function () {
  var meta = ${safeMeta};
  var pending = {};
  var seq = 0;
  function request(action, payload) {
    return new Promise(function (resolve, reject) {
      var requestId = "r" + (++seq);
      if (window.parent && window.parent !== window) {
        pending[requestId] = { resolve: resolve, reject: reject };
        window.parent.postMessage({ type: "j3:state:request", requestId: requestId, action: action, payload: payload }, "*");
        setTimeout(function () {
          if (pending[requestId]) {
            delete pending[requestId];
            reject(new Error("State request timed out"));
          }
        }, 5000);
        return;
      }
      fetch("/state", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: action, payload: payload })
      }).then(function (response) {
        return response.json();
      }).then(function (data) {
        if (data && data.ok) resolve(data.state);
        else reject(new Error(data && data.error ? data.error : "State request failed"));
      }).catch(reject);
    });
  }
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type !== "j3:state:response" || typeof data.requestId !== "string") return;
    var entry = pending[data.requestId];
    if (!entry) return;
    delete pending[data.requestId];
    if (data.ok) entry.resolve(data.state);
    else entry.reject(new Error(typeof data.error === "string" ? data.error : "State request failed"));
  });
  window.j3 = Object.assign({}, window.j3 || {}, {
    artifact: meta,
    state: {
      get: function () { return request("get"); },
      set: function (patch) { return request("set", patch); },
      submit: function (payload) { return request("submit", payload); }
    }
  });
})();
</script>`;
};

const buildArtifactTargetHtml = (options: {
  readonly html: string;
  readonly meta: {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly version: number;
  };
  readonly theme: "dark" | "light";
}): string => {
  const isHtmlDocument = /<html[\s>]/i.test(options.html) || /^\s*<!doctype/i.test(options.html);
  const injection = `${buildThemeStyle(options.theme)}${buildArtifactBridgeScript(options.meta)}`;
  if (isHtmlDocument) {
    return injectIntoHead(options.html, injection);
  }
  return (
    `<!doctype html><html><head><meta charset="utf-8" />${injection}` +
    `<style html,body{margin:0}</style></head>` +
    `<body>${escapeHtmlText(options.html)}</body></html>`
  );
};

const PLUGIN_HOST_BRIDGE_SCRIPT = `<script data-j3-verify-host>
(function () {
  var LOG = window.__J3_VERIFY_LOG__ = window.__J3_VERIFY_LOG__ || { emittedMessages: [], openedRefs: [] };
  var memory = {};
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object") return;
    var source = event.source;
    function reply(message) {
      if (source) source.postMessage(message, "*");
    }
    if (data.type === "j3:plugin:sendToChat") {
      LOG.emittedMessages.push(String(data.text == null ? "" : data.text));
      return;
    }
    if (data.type === "j3:plugin:openRef") {
      LOG.openedRefs.push(String(data.refUri == null ? "" : data.refUri));
      return;
    }
    if (data.type === "j3:plugin:storage:get" && typeof data.requestId === "string") {
      var key = String(data.key == null ? "" : data.key);
      reply({
        type: "j3:plugin:storage:result",
        requestId: data.requestId,
        value: Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null
      });
      return;
    }
    if (data.type === "j3:plugin:storage:set" && typeof data.requestId === "string") {
      var storageKey = String(data.key == null ? "" : data.key);
      if (data.value === null || data.value === undefined) delete memory[storageKey];
      else memory[storageKey] = data.value;
      reply({ type: "j3:plugin:storage:result", requestId: data.requestId, ok: true });
      return;
    }
    if (data.type === "j3:plugin:api:request" && typeof data.requestId === "string" && typeof data.path === "string") {
      fetch("/__j3_verify/plugin-api?path=" + encodeURIComponent(data.path), {
        method: data.method || "GET",
        headers: data.headers || {},
        body: data.body
      }).then(function (response) {
        return response.text().then(function (bodyText) {
          var headers = {};
          response.headers.forEach(function (value, key) { headers[key] = value; });
          reply({
            type: "j3:plugin:api:result",
            requestId: data.requestId,
            status: response.status,
            statusText: response.statusText,
            headers: headers,
            bodyText: bodyText
          });
        });
      }).catch(function (error) {
        reply({
          type: "j3:plugin:api:result",
          requestId: data.requestId,
          error: error && error.message ? error.message : String(error)
        });
      });
    }
  });
})();
</script>`;

const buildPluginHarnessHtml = (options: {
  readonly targetHtml: string;
  readonly theme: "dark" | "light";
}): string =>
  `<!doctype html><html><head><meta charset="utf-8" />${buildThemeStyle(options.theme)}` +
  `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}#j3-target{display:block;width:100vw;height:100vh;border:0}</style>` +
  `</head><body>` +
  `<iframe id="j3-target" sandbox="allow-scripts allow-forms allow-downloads" srcdoc="${escapeHtmlAttribute(options.targetHtml)}"></iframe>` +
  `${PLUGIN_HOST_BRIDGE_SCRIPT}</body></html>`;

const ARTIFACT_HOST_BRIDGE_SCRIPT = `<script data-j3-verify-host>
(function () {
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type !== "j3:state:request" || typeof data.requestId !== "string") return;
    var source = event.source;
    function reply(message) {
      if (source) source.postMessage(message, "*");
    }
    fetch("/state", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: data.action, payload: data.payload })
    }).then(function (response) {
      return response.json();
    }).then(function (result) {
      if (result && result.ok) {
        reply({ type: "j3:state:response", requestId: data.requestId, ok: true, state: result.state });
      } else {
        reply({
          type: "j3:state:response",
          requestId: data.requestId,
          ok: false,
          error: result && result.error ? result.error : "State request failed"
        });
      }
    }).catch(function (error) {
      reply({
        type: "j3:state:response",
        requestId: data.requestId,
        ok: false,
        error: error && error.message ? error.message : String(error)
      });
    });
  });
})();
</script>`;

const buildArtifactHarnessHtml = (options: {
  readonly targetHtml: string;
  readonly theme: "dark" | "light";
}): string =>
  `<!doctype html><html><head><meta charset="utf-8" />${buildThemeStyle(options.theme)}` +
  `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}#j3-target{display:block;width:100vw;height:100vh;border:0}</style>` +
  `</head><body>` +
  `<iframe id="j3-target" sandbox="allow-scripts allow-forms" srcdoc="${escapeHtmlAttribute(options.targetHtml)}"></iframe>` +
  `${ARTIFACT_HOST_BRIDGE_SCRIPT}</body></html>`;

const parseLoopbackUrl = (raw: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (
    parsed.protocol !== "http:" ||
    (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw new Error(
      `Refusing to verify non-loopback URL: ${raw}. Only http://127.0.0.1:* and http://localhost:* are allowed.`,
    );
  }
  return parsed.toString();
};

const isLoopbackHttpUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
};

const extractPluginEntryPath = (plugin: J3InstalledPlugin): string | null => {
  if (plugin.entryUrl === null) return null;
  const prefix = `/api/j3/plugins/${encodeURIComponent(plugin.id)}/assets/`;
  if (!plugin.entryUrl.startsWith(prefix)) return null;
  const entryPath = plugin.entryUrl.slice(prefix.length);
  return entryPath.length > 0 ? entryPath : null;
};

type RunPromise = <A, E>(effect: Effect.Effect<A, E, never>) => Promise<A>;

interface HarnessServerOptions {
  readonly targetHtml: string;
  readonly harnessHtml: string;
  readonly plugin?:
    | { readonly id: string; readonly projectId: string | null | undefined }
    | undefined;
  readonly plugins?: PluginRegistryServiceShape | undefined;
  readonly artifactSlug?: string | undefined;
  readonly artifacts?: ArtifactServiceShape | undefined;
  readonly runPromise: RunPromise;
}

const sendJson = (response: NodeHttp.ServerResponse, status: number, body: unknown): void => {
  response.statusCode = status;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(body));
};

const sendHtml = (response: NodeHttp.ServerResponse, html: string): void => {
  response.statusCode = 200;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  response.end(html);
};

const readRequestBody = (request: NodeHttp.IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });

const handleStateRequest = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  options: HarnessServerOptions,
): Promise<void> => {
  let parsedBody: unknown = null;
  try {
    const raw = (await readRequestBody(request)).toString("utf8");
    parsedBody = raw.length > 0 ? JSON.parse(raw) : {};
  } catch {
    sendJson(response, 200, { ok: false, error: "Invalid JSON state request" });
    return;
  }
  const body =
    parsedBody !== null && typeof parsedBody === "object" && !Array.isArray(parsedBody)
      ? (parsedBody as Record<string, unknown>)
      : {};
  const action = typeof body.action === "string" ? body.action : "";
  const payload = body.payload;
  const artifacts = options.artifacts;
  const slug = options.artifactSlug;
  if (artifacts === undefined || slug === undefined) {
    sendJson(response, 200, { ok: false, error: "Artifact state harness not configured" });
    return;
  }
  try {
    if (action === "get") {
      const record = await options.runPromise(artifacts.getArtifactState(slug));
      sendJson(response, 200, { ok: true, state: record.state });
      return;
    }
    if (action === "set") {
      const patch =
        payload !== null && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      const record = await options.runPromise(artifacts.patchArtifactState(slug, { patch }));
      sendJson(response, 200, { ok: true, state: record.state });
      return;
    }
    if (action === "submit") {
      const record = await options.runPromise(
        artifacts.patchArtifactState(slug, { event: payload }),
      );
      sendJson(response, 200, { ok: true, state: record.state });
      return;
    }
    sendJson(response, 200, { ok: false, error: `Unsupported state action: ${action}` });
  } catch (cause) {
    sendJson(response, 200, {
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }
};

const handlePluginApiRequest = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  requestUrl: URL,
  options: HarnessServerOptions,
): Promise<void> => {
  const targetPath = requestUrl.searchParams.get("path") ?? "";
  let parsedTarget: URL;
  try {
    parsedTarget = new URL(targetPath, "http://127.0.0.1");
  } catch {
    sendJson(response, 400, { error: "Invalid plugin API path" });
    return;
  }
  const pathname = parsedTarget.pathname;
  if (pathname !== "/api/j3" && !pathname.startsWith("/api/j3/")) {
    sendJson(response, 400, { error: "Plugin API requests must target /api/j3/." });
    return;
  }
  const proxyMatch = /^\/api\/j3\/plugins\/([^/]+)\/proxy(?:\/(.*))?$/.exec(pathname);
  const plugin = options.plugin;
  if (proxyMatch !== null && plugin !== undefined) {
    let pluginId: string;
    try {
      pluginId = decodeURIComponent(proxyMatch[1] ?? "");
    } catch {
      pluginId = "";
    }
    const subpath = (proxyMatch[2] ?? "")
      .split("/")
      .filter((segment) => segment.length > 0)
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return segment;
        }
      })
      .join("/");
    const registeredPlugin =
      options.plugins === undefined
        ? null
        : await options
            .runPromise(options.plugins.getPlugin(plugin.id, plugin.projectId ?? undefined))
            .catch(() => null);
    const backendUrl = registeredPlugin?.backendUrl ?? null;
    if (pluginId === plugin.id && backendUrl !== null && isLoopbackHttpUrl(backendUrl)) {
      const method = (request.method ?? "GET").toUpperCase();
      const base = backendUrl.replace(/\/+$/, "");
      const upstreamUrl = `${base}/${subpath}${parsedTarget.search}`;
      const headers: Record<string, string> = {};
      const dropped = new Set([
        "host",
        "connection",
        "content-length",
        "accept-encoding",
        "cookie",
        "authorization",
        "origin",
        "referer",
      ]);
      for (const [name, value] of Object.entries(request.headers)) {
        const lower = name.toLowerCase();
        if (value === undefined || dropped.has(lower)) continue;
        headers[lower] = Array.isArray(value) ? value.join(", ") : value;
      }
      const bodyBuffer =
        method === "GET" || method === "HEAD" ? null : await readRequestBody(request);
      try {
        const upstream = await fetch(upstreamUrl, {
          method,
          headers,
          ...(bodyBuffer !== null ? { body: bodyBuffer } : {}),
        });
        const bytes = Buffer.from(await upstream.arrayBuffer());
        response.statusCode = upstream.status;
        const contentType = upstream.headers.get("content-type");
        if (contentType !== null) response.setHeader("content-type", contentType);
        response.setHeader("cache-control", "no-store");
        response.end(bytes);
      } catch (cause) {
        sendJson(response, 502, {
          error: `Plugin backend unreachable: ${cause instanceof Error ? cause.message : String(cause)}`,
        });
      }
      return;
    }
  }
  sendJson(response, 200, {});
};

const handlePluginAssetRequest = async (
  requestUrl: URL,
  response: NodeHttp.ServerResponse,
  options: HarnessServerOptions,
): Promise<void> => {
  const match = /^\/api\/j3\/plugins\/([^/]+)\/assets\/(.*)$/.exec(requestUrl.pathname);
  if (match === null || options.plugins === undefined || options.plugin === undefined) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }
  let pluginId: string;
  try {
    pluginId = decodeURIComponent(match[1] ?? "");
  } catch {
    pluginId = "";
  }
  const assetPath = match[2] ?? "";
  if (pluginId !== options.plugin.id || assetPath.length === 0) {
    sendJson(response, 404, { error: "Not found" });
    return;
  }
  try {
    const asset = await options.runPromise(
      options.plugins.readPluginAsset(pluginId, assetPath, options.plugin.projectId),
    );
    response.statusCode = 200;
    response.setHeader("content-type", asset.contentType);
    response.setHeader("cache-control", "no-store");
    response.end(Buffer.from(asset.bytes));
  } catch (cause) {
    sendJson(response, 404, {
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }
};

const handleHarnessRequest = async (
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  options: HarnessServerOptions,
): Promise<void> => {
  const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
  const method = (request.method ?? "GET").toUpperCase();
  if (requestUrl.pathname === "/favicon.ico") {
    response.statusCode = 204;
    response.end();
    return;
  }
  if (requestUrl.pathname === "/harness.html" && method === "GET") {
    sendHtml(response, options.harnessHtml);
    return;
  }
  if (requestUrl.pathname === "/target.html" && method === "GET") {
    sendHtml(response, options.targetHtml);
    return;
  }
  if (requestUrl.pathname === "/state" && method === "POST") {
    await handleStateRequest(request, response, options);
    return;
  }
  if (requestUrl.pathname === "/__j3_verify/plugin-api") {
    await handlePluginApiRequest(request, response, requestUrl, options);
    return;
  }
  if (
    requestUrl.pathname.startsWith("/api/j3/plugins/") &&
    requestUrl.pathname.includes("/assets/")
  ) {
    await handlePluginAssetRequest(requestUrl, response, options);
    return;
  }
  sendJson(response, 404, { error: "Not found" });
};

const startHarnessServer = async (
  options: HarnessServerOptions,
): Promise<{ readonly origin: string; readonly close: () => Promise<void> }> => {
  const server = NodeHttp.createServer((request, response) => {
    void handleHarnessRequest(request, response, options).catch((cause: unknown) => {
      if (!response.headersSent) {
        response.statusCode = 500;
        response.setHeader("content-type", "application/json; charset=utf-8");
      }
      response.end(
        JSON.stringify({ error: cause instanceof Error ? cause.message : String(cause) }),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Failed to bind ephemeral harness server");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};

interface CdpResponse {
  readonly id?: number;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly message?: string };
}

type CdpListener = (params: unknown) => void;

class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  private readonly listeners = new Map<string, Set<CdpListener>>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event: MessageEvent) => {
      const raw = typeof event.data === "string" ? event.data : String(event.data);
      let message: CdpResponse;
      try {
        message = JSON.parse(raw) as CdpResponse;
      } catch {
        return;
      }
      if (typeof message.id === "number") {
        const entry = this.pending.get(message.id);
        if (entry === undefined) return;
        this.pending.delete(message.id);
        if (message.error !== undefined) {
          entry.reject(new Error(message.error.message ?? "CDP command failed"));
        } else {
          entry.resolve(message.result);
        }
        return;
      }
      if (typeof message.method === "string") {
        const listeners = this.listeners.get(message.method);
        if (listeners === undefined) return;
        for (const listener of listeners) listener(message.params);
      }
    });
    const closeAll = () => {
      this.closed = true;
      for (const entry of this.pending.values()) {
        entry.reject(new Error("CDP connection closed"));
      }
      this.pending.clear();
    };
    ws.addEventListener("close", closeAll);
    ws.addEventListener("error", closeAll);
  }

  static async connect(wsUrl: string, timeoutMs: number): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Timed out connecting to CDP WebSocket"));
      }, timeoutMs);
      ws.addEventListener(
        "open",
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error("Failed to connect to CDP WebSocket"));
        },
        { once: true },
      );
    });
    return new CdpClient(ws);
  }

  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("CDP connection is closed"));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      this.ws.send(JSON.stringify({ id, method, ...(params !== undefined ? { params } : {}) }));
    });
  }

  on(method: string, listener: CdpListener): () => void {
    let listeners = this.listeners.get(method);
    if (listeners === undefined) {
      listeners = new Set();
      this.listeners.set(method, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  close(): void {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // ignore close failures
    }
  }
}

const formatRemoteArgument = (arg: unknown): string => {
  if (arg === null || typeof arg !== "object") return String(arg);
  const record = arg as {
    readonly value?: unknown;
    readonly description?: unknown;
    readonly type?: unknown;
  };
  if (record.value !== undefined) return String(record.value);
  if (typeof record.description === "string") return record.description;
  if (typeof record.type === "string") return record.type;
  return "";
};

const delay = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

interface BrowserRunOptions {
  readonly executable: string;
  readonly isHeadlessShell: boolean;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly theme: "dark" | "light";
  readonly waitMs: number;
  readonly actions: ReadonlyArray<HeadlessVerifyAction>;
}

interface BrowserRunResult {
  readonly ok: boolean;
  readonly screenshotPath: string;
  readonly consoleErrors: ReadonlyArray<string>;
  readonly consoleWarnings: ReadonlyArray<string>;
  readonly pageErrors: ReadonlyArray<string>;
  readonly horizontalOverflowPx: number;
  readonly textPreview: string;
  readonly emittedMessages: ReadonlyArray<string>;
  readonly openedRefs: ReadonlyArray<string>;
}

const waitForDevToolsUrl = (
  child: NodeChildProcess.ChildProcess,
  timeoutMs: number,
): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null, url?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error !== null) reject(error);
      else resolve(url ?? "");
    };
    const timer = setTimeout(() => {
      finish(
        new Error(
          `Timed out waiting for headless Chromium DevTools endpoint. stderr: ${stderr.slice(-500)}`,
        ),
      );
    }, timeoutMs);
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match !== null) finish(null, match[1]);
    });
    child.once("error", (error) => finish(error));
    child.once("exit", (code, signal) => {
      finish(
        new Error(
          `Headless Chromium exited before DevTools was ready (code ${code ?? "null"}, signal ${signal ?? "null"}): ${stderr.slice(-500)}`,
        ),
      );
    });
  });

const findPageTarget = async (devtoolsWsUrl: string): Promise<string> => {
  const endpoint = new URL(devtoolsWsUrl);
  const baseHttp = `http://${endpoint.host}`;
  const listResponse = await fetch(`${baseHttp}/json/list`);
  if (listResponse.ok) {
    const targets = (await listResponse.json()) as unknown;
    if (Array.isArray(targets)) {
      for (const target of targets) {
        if (target === null || typeof target !== "object") continue;
        const record = target as {
          readonly type?: unknown;
          readonly webSocketDebuggerUrl?: unknown;
        };
        if (record.type === "page" && typeof record.webSocketDebuggerUrl === "string") {
          return record.webSocketDebuggerUrl;
        }
      }
    }
  }
  for (const method of ["PUT", "GET"]) {
    const created = await fetch(`${baseHttp}/json/new?about:blank`, { method });
    if (!created.ok) continue;
    const target = (await created.json()) as unknown;
    if (target !== null && typeof target === "object") {
      const record = target as { readonly webSocketDebuggerUrl?: unknown };
      if (typeof record.webSocketDebuggerUrl === "string") return record.webSocketDebuggerUrl;
    }
  }
  throw new Error("No debuggable page target found in headless Chromium");
};

const evaluateExpression = async (client: CdpClient, expression: string): Promise<unknown> => {
  const response = await client.send<{
    readonly result?: { readonly value?: unknown; readonly description?: unknown };
    readonly exceptionDetails?: {
      readonly text?: unknown;
      readonly exception?: { readonly description?: unknown };
    };
  }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails !== undefined) {
    const details = response.exceptionDetails;
    const description =
      details.exception?.description ?? details.text ?? "Runtime evaluation failed";
    throw new Error(String(description));
  }
  return response.result?.value;
};

const buildFillExpression = (selector: string, value: string): string => {
  const selectorJson = JSON.stringify(selector);
  const valueJson = JSON.stringify(value);
  return `(() => {
    const el = document.querySelector(${selectorJson});
    if (!el) return { ok: false, error: "Fill target not found: " + ${selectorJson} };
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && typeof descriptor.set === "function") descriptor.set.call(el, ${valueJson});
    else el.value = ${valueJson};
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  })()`;
};

const buildClickExpression = (selector: string): string => {
  const selectorJson = JSON.stringify(selector);
  return `(() => {
    const el = document.querySelector(${selectorJson});
    if (!el) return { ok: false, error: "Click target not found: " + ${selectorJson} };
    if (typeof el.click === "function") el.click();
    else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    return { ok: true };
  })()`;
};

const INSPECT_EXPRESSION = `(() => {
  const scrollWidth = document.documentElement ? document.documentElement.scrollWidth : 0;
  const log = window.__J3_VERIFY_LOG__ || {};
  return {
    horizontalOverflowPx: Math.max(0, Math.round(scrollWidth - window.innerWidth)),
    textPreview: ((document.body && document.body.innerText) || "").trim().slice(0, 1200),
    emittedMessages: Array.isArray(log.emittedMessages) ? log.emittedMessages : [],
    openedRefs: Array.isArray(log.openedRefs) ? log.openedRefs : []
  };
})()`;

const toStringArray = (value: unknown): ReadonlyArray<string> => {
  if (!Array.isArray(value)) return [];
  const out: Array<string> = [];
  for (const item of value) {
    if (typeof item === "string") out.push(item);
    else if (item !== null && item !== undefined) out.push(String(item));
  }
  return out;
};

const readActionOutcome = (
  value: unknown,
): { readonly ok: boolean; readonly error: string | null } => {
  if (value === null || typeof value !== "object") {
    return { ok: false, error: "Action returned no result" };
  }
  const record = value as { readonly ok?: unknown; readonly error?: unknown };
  if (record.ok === true) return { ok: true, error: null };
  return {
    ok: false,
    error: typeof record.error === "string" ? record.error : "Action failed",
  };
};

const runBrowserVerification = async (options: BrowserRunOptions): Promise<BrowserRunResult> => {
  const profileDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "j3-verify-profile-"));
  const args = [
    ...(options.isHeadlessShell ? [] : ["--headless=new"]),
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "about:blank",
  ];
  let child: NodeChildProcess.ChildProcess | null = null;
  let client: CdpClient | null = null;
  try {
    child = NodeChildProcess.spawn(options.executable, args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    const devtoolsUrl = await waitForDevToolsUrl(child, 10_000);
    const pageWsUrl = await findPageTarget(devtoolsUrl);
    const cdp = await CdpClient.connect(pageWsUrl, 10_000);
    client = cdp;

    const consoleErrors: Array<string> = [];
    const consoleWarnings: Array<string> = [];
    const pageErrors: Array<string> = [];

    cdp.on("Runtime.exceptionThrown", (params) => {
      const details =
        params !== null && typeof params === "object"
          ? (
              params as {
                readonly exceptionDetails?: {
                  readonly text?: unknown;
                  readonly exception?: { readonly description?: unknown };
                };
              }
            ).exceptionDetails
          : undefined;
      const description = details?.exception?.description ?? details?.text ?? "Uncaught exception";
      pageErrors.push(String(description));
    });
    cdp.on("Runtime.consoleAPICalled", (params) => {
      const record =
        params !== null && typeof params === "object"
          ? (params as { readonly type?: unknown; readonly args?: unknown })
          : {};
      const text = Array.isArray(record.args)
        ? record.args.map((arg) => formatRemoteArgument(arg)).join(" ")
        : "";
      if (record.type === "error") consoleErrors.push(text);
      else if (record.type === "warning") consoleWarnings.push(text);
    });
    cdp.on("Log.entryAdded", (params) => {
      const entry =
        params !== null && typeof params === "object"
          ? (
              params as {
                readonly entry?: {
                  readonly level?: unknown;
                  readonly text?: unknown;
                  readonly url?: unknown;
                };
              }
            ).entry
          : undefined;
      if (entry === undefined) return;
      const text = typeof entry.text === "string" ? entry.text : "";
      const suffix = typeof entry.url === "string" && entry.url.length > 0 ? ` (${entry.url})` : "";
      if (entry.level === "error") consoleErrors.push(`${text}${suffix}`);
      else if (entry.level === "warning") consoleWarnings.push(`${text}${suffix}`);
    });

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: options.width,
      height: options.height,
      deviceScaleFactor: 1,
      mobile: options.width <= 480,
    });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: options.theme }],
    });

    let unsubscribeLoad = () => {};
    const loadPromise = new Promise<void>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer !== null) clearTimeout(timer);
        unsubscribeLoad();
        resolve();
      };
      timer = setTimeout(finish, 10_000);
      unsubscribeLoad = cdp.on("Page.loadEventFired", finish);
    });
    const navigation = await cdp.send<{ readonly errorText?: unknown }>("Page.navigate", {
      url: options.url,
    });
    if (typeof navigation?.errorText === "string" && navigation.errorText.length > 0) {
      throw new Error(`Navigation failed: ${navigation.errorText}`);
    }
    await loadPromise;
    await delay(options.waitMs);

    for (const action of options.actions) {
      if (typeof action.fill?.selector === "string") {
        const outcome = readActionOutcome(
          await evaluateExpression(
            cdp,
            buildFillExpression(action.fill.selector, action.fill.value),
          ),
        );
        if (!outcome.ok) pageErrors.push(`Action error: ${outcome.error ?? "fill failed"}`);
      }
      if (typeof action.click === "string") {
        const outcome = readActionOutcome(
          await evaluateExpression(cdp, buildClickExpression(action.click)),
        );
        if (!outcome.ok) pageErrors.push(`Action error: ${outcome.error ?? "click failed"}`);
      }
      if (typeof action.waitMs === "number" && Number.isFinite(action.waitMs)) {
        await delay(clamp(action.waitMs, 0, 10_000));
      }
    }

    const inspectionValue = await evaluateExpression(cdp, INSPECT_EXPRESSION);
    const inspection =
      inspectionValue !== null && typeof inspectionValue === "object"
        ? (inspectionValue as Record<string, unknown>)
        : {};
    const horizontalOverflowPx =
      typeof inspection.horizontalOverflowPx === "number" ? inspection.horizontalOverflowPx : 0;
    const textPreview = typeof inspection.textPreview === "string" ? inspection.textPreview : "";
    const emittedMessages = toStringArray(inspection.emittedMessages);
    const openedRefs = toStringArray(inspection.openedRefs);

    const screenshot = await cdp.send<{ readonly data?: unknown }>("Page.captureScreenshot", {
      format: "png",
    });
    if (typeof screenshot?.data !== "string" || screenshot.data.length === 0) {
      throw new Error("Headless Chromium returned no screenshot data");
    }
    const screenshotDir = NodePath.join(NodeOS.tmpdir(), "j3-verify");
    await NodeFSP.mkdir(screenshotDir, { recursive: true });
    const screenshotPath = NodePath.join(
      screenshotDir,
      `${Date.now()}-${NodeCrypto.randomUUID().slice(0, 8)}.png`,
    );
    await NodeFSP.writeFile(screenshotPath, Buffer.from(screenshot.data, "base64"));

    return {
      ok: pageErrors.length === 0 && consoleErrors.length === 0,
      screenshotPath,
      consoleErrors,
      consoleWarnings,
      pageErrors,
      horizontalOverflowPx,
      textPreview,
      emittedMessages,
      openedRefs,
    };
  } finally {
    client?.close();
    if (child !== null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore kill failures
      }
    }
    await NodeFSP.rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

export const layer = Layer.effect(
  HeadlessVerifyService,
  Effect.gen(function* () {
    const plugins = yield* PluginRegistryService;
    const artifacts = yield* ArtifactService;
    const context = yield* Effect.context<never>();
    const runPromise: RunPromise = (effect) => Effect.runPromiseWith(context)(effect);

    const verify: HeadlessVerifyServiceShape["verify"] = Effect.fn("HeadlessVerifyService.verify")(
      function* (input) {
        const startedAt = yield* Clock.currentTimeMillis;
        const width = clamp(input.width ?? 460, 280, 1920);
        const height = clamp(input.height ?? 800, 280, 1440);
        const theme = input.theme ?? "dark";
        const waitMs = clamp(input.waitMs ?? 600, 0, 10_000);
        const actions = input.actions ?? [];

        let targetUrl: string | null = null;
        let targetHtml: string | null = null;
        let harnessHtml: string | null = null;
        let pluginConfig:
          | {
              readonly pluginId: string;
              readonly projectId: string | null | undefined;
              readonly backendUrl: string | null;
            }
          | undefined;
        let artifactSlug: string | undefined;

        if (input.target === "plugin") {
          yield* plugins.reload();
          const plugin = yield* plugins.getPlugin(input.idOrUrl, input.projectId);
          if (plugin === null) {
            return yield* new J3OperationError({
              message: `Plugin not found: ${input.idOrUrl}`,
            });
          }
          const entryPath = extractPluginEntryPath(plugin);
          if (entryPath === null) {
            return yield* new J3OperationError({
              message: `Plugin has no HTML entry: ${plugin.id}`,
            });
          }
          const asset = yield* plugins.readPluginAsset(plugin.id, entryPath, input.projectId);
          if (!asset.contentType.startsWith("text/html")) {
            return yield* new J3OperationError({
              message: `Plugin entry is not an HTML file: ${entryPath}`,
            });
          }
          const pluginHtml = new TextDecoder().decode(asset.bytes);
          targetHtml = buildPluginTargetHtml({
            html: pluginHtml,
            pluginId: plugin.id,
            projectId: input.projectId ?? null,
            entryPath,
            theme,
          });
          harnessHtml = buildPluginHarnessHtml({ targetHtml, theme });
          pluginConfig = {
            pluginId: plugin.id,
            projectId: input.projectId,
            backendUrl: plugin.backendUrl,
          };
        } else if (input.target === "artifact") {
          const artifact = yield* artifacts.getArtifact(input.idOrUrl);
          if (artifact === null) {
            return yield* new J3OperationError({
              message: `Artifact not found: ${input.idOrUrl}`,
            });
          }
          targetHtml = buildArtifactTargetHtml({
            html: artifact.content,
            meta: {
              id: artifact.id,
              slug: artifact.slug,
              title: artifact.title,
              version: artifact.version,
            },
            theme,
          });
          harnessHtml = buildArtifactHarnessHtml({ targetHtml, theme });
          artifactSlug = artifact.slug;
        } else {
          targetUrl = yield* Effect.try({
            try: () => parseLoopbackUrl(input.idOrUrl),
            catch: (cause) =>
              new J3OperationError({
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          });
        }

        const browser = findHeadlessBrowserExecutable();
        if (browser === null) {
          return yield* new J3OperationError({
            message:
              "No headless Chromium binary found. Install chrome-headless-shell or set J3_HEADLESS_BROWSER_PATH to a headless Chromium executable.",
          });
        }

        const runResult = yield* Effect.tryPromise({
          try: async (): Promise<BrowserRunResult> => {
            if (targetUrl !== null) {
              return await runBrowserVerification({
                executable: browser.executable,
                isHeadlessShell: browser.isHeadlessShell,
                url: targetUrl,
                width,
                height,
                theme,
                waitMs,
                actions,
              });
            }
            if (targetHtml === null || harnessHtml === null) {
              throw new Error("Target HTML was not prepared");
            }
            const server = await startHarnessServer({
              targetHtml,
              harnessHtml,
              ...(pluginConfig !== undefined
                ? {
                    plugin: { id: pluginConfig.pluginId, projectId: pluginConfig.projectId },
                    plugins,
                  }
                : {}),
              ...(artifactSlug !== undefined ? { artifactSlug, artifacts } : {}),
              runPromise,
            });
            try {
              return await runBrowserVerification({
                executable: browser.executable,
                isHeadlessShell: browser.isHeadlessShell,
                url: `${server.origin}/target.html`,
                width,
                height,
                theme,
                waitMs,
                actions,
              });
            } finally {
              await server.close();
            }
          },
          catch: (cause) =>
            new J3OperationError({
              message: `Headless verification failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            }),
        });

        const finishedAt = yield* Clock.currentTimeMillis;
        return {
          ...runResult,
          viewport: { width, height },
          durationMs: Math.max(0, Math.round(finishedAt - startedAt)),
        };
      },
    );

    return HeadlessVerifyService.of({ verify });
  }),
);
