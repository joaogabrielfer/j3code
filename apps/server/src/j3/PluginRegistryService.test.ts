// oxlint-disable effecttsgo/node-builtin-import -- Plugin registry tests write plugin manifests to temp directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  PluginRegistryService,
  layerWithOptions,
  type PluginRegistryServiceOptions,
} from "./PluginRegistryService.ts";

const makeTempDir = (prefix: string) => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));

const writePlugin = (
  pluginsDir: string,
  folder: string,
  manifest: unknown,
  files: Readonly<Record<string, string>> = {},
): string => {
  const rootDir = NodePath.join(pluginsDir, folder);
  NodeFS.mkdirSync(rootDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(rootDir, "plugin.json"),
    typeof manifest === "string" ? manifest : JSON.stringify(manifest),
  );
  for (const [relativePath, content] of Object.entries(files)) {
    const target = NodePath.join(rootDir, relativePath);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.writeFileSync(target, content);
  }
  return rootDir;
};

const provideRegistry = <A, E>(
  options: PluginRegistryServiceOptions,
  effect: Effect.Effect<A, E, PluginRegistryService>,
) => effect.pipe(Effect.provide(layerWithOptions(options)));

describe("PluginRegistryService", () => {
  it.effect("discovers global and project-local manifests and skips malformed ones", () =>
    Effect.gen(function* () {
      const tempDir = makeTempDir("j3-plugins-discover-");
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        const projectRoot = NodePath.join(tempDir, "projects", "alpha");
        const projectPluginsDir = NodePath.join(projectRoot, ".j3", "plugins");

        const helloRoot = writePlugin(
          globalPluginsDir,
          "hello",
          {
            id: "hello",
            name: "Hello Plugin",
            version: "1.2.3",
            description: "Says hello",
            icon: "icon.svg",
            entry: "index.html",
            backendUrl: "http://127.0.0.1:4173/",
            chatRenderers: ["j3-hello"],
            refs: ["hello"],
          },
          {
            "index.html": "<html><head><title>Hello</title></head><body>hi</body></html>",
          },
        );
        writePlugin(globalPluginsDir, "broken-json", "{ not valid json");
        writePlugin(globalPluginsDir, "invalid-manifest", { id: "", name: "" });

        const alphaRoot = writePlugin(
          projectPluginsDir,
          "alpha-tools",
          {
            id: "alpha-tools",
            name: "Alpha Tools",
            entry: "ui/index.html",
            backendUrl: "http://example.com:4173",
          },
          { "ui/index.html": "<html><head></head><body>alpha</body></html>" },
        );

        const options: PluginRegistryServiceOptions = {
          globalPluginsDir,
          projectRoots: [{ projectId: "project_alpha", workspaceRoot: projectRoot }],
        };

        yield* provideRegistry(
          options,
          Effect.gen(function* () {
            const registry = yield* PluginRegistryService;
            const plugins = yield* registry.listPlugins();
            expect(plugins.map((plugin) => plugin.id).sort()).toEqual(["alpha-tools", "hello"]);

            const hello = plugins.find((plugin) => plugin.id === "hello");
            expect(hello).toEqual({
              id: "hello",
              name: "Hello Plugin",
              version: "1.2.3",
              description: "Says hello",
              icon: "icon.svg",
              scope: "global",
              projectId: null,
              rootDir: helloRoot,
              entryUrl: "/api/j3/plugins/hello/assets/index.html",
              backendUrl: "http://127.0.0.1:4173",
              chatRenderers: ["j3-hello"],
              refs: ["hello"],
            });

            const alpha = plugins.find((plugin) => plugin.id === "alpha-tools");
            expect(alpha).toEqual({
              id: "alpha-tools",
              name: "Alpha Tools",
              version: "0.1.0",
              description: "",
              icon: null,
              scope: "project",
              projectId: "project_alpha",
              rootDir: alphaRoot,
              entryUrl: "/api/j3/plugins/alpha-tools/assets/ui/index.html",
              backendUrl: null,
              chatRenderers: [],
              refs: [],
            });

            const lateRoot = writePlugin(globalPluginsDir, "late", {
              id: "late",
              name: "Late Plugin",
            });
            const reloaded = yield* registry.reload();
            expect(reloaded.map((plugin) => plugin.id).sort()).toEqual([
              "alpha-tools",
              "hello",
              "late",
            ]);
            expect(reloaded.find((plugin) => plugin.id === "late")?.rootDir).toBe(lateRoot);
          }),
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("serves HTML with the window.j3 bridge and blocks path traversal", () =>
    Effect.gen(function* () {
      const tempDir = makeTempDir("j3-plugins-assets-");
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        writePlugin(
          globalPluginsDir,
          "hello",
          { id: "hello", name: "Hello Plugin", entry: "index.html" },
          {
            "index.html":
              "<!doctype html><html><head><title>Hello</title></head><body>hi</body></html>",
            "styles.css": "body { color: red; }",
          },
        );
        NodeFS.writeFileSync(NodePath.join(globalPluginsDir, "secret.txt"), "top secret");

        yield* provideRegistry(
          { globalPluginsDir, projectRoots: [] },
          Effect.gen(function* () {
            const registry = yield* PluginRegistryService;

            const htmlAsset = yield* registry.readPluginAsset("hello", "index.html");
            expect(htmlAsset.contentType).toBe("text/html; charset=utf-8");
            const html = new TextDecoder().decode(htmlAsset.bytes);
            expect(html).toContain("<script data-j3-bridge>");
            expect(html).toContain("window.j3");
            expect(html).toContain('pluginId = "hello"');
            expect(html).toContain("j3:plugin:sendToChat");
            expect(html).toContain("j3:plugin:openRef");
            expect(html).toContain("j3:plugin:storage:get");
            expect(html).toContain("j3:plugin:storage:set");
            expect(html).toContain("j3:plugin:storage:result");
            expect(html).toContain("j3:theme");
            expect(html).toContain("data.vars");
            expect(html).toContain('params.get("refUri")');
            expect(html).toContain("document.documentElement");
            expect(html).toContain("window.parent.postMessage");
            expect(html).toContain("<style data-j3-theme-fallback>");
            expect(html).toContain("--background:#fafafa");
            expect(html).toContain("prefers-color-scheme:dark");
            expect(html.indexOf("<style data-j3-theme-fallback>")).toBeLessThan(
              html.indexOf("</head>"),
            );
            expect(html.indexOf("<script data-j3-bridge>")).toBeLessThan(html.indexOf("</head>"));

            const cssAsset = yield* registry.readPluginAsset("hello", "styles.css");
            expect(cssAsset.contentType).toBe("text/css; charset=utf-8");
            expect(new TextDecoder().decode(cssAsset.bytes)).toBe("body { color: red; }");

            const traversal = yield* Effect.exit(
              registry.readPluginAsset("hello", "../secret.txt"),
            );
            expect(traversal._tag).toBe("Failure");
            const encodedTraversal = yield* Effect.exit(
              registry.readPluginAsset("hello", "..%2Fsecret.txt"),
            );
            expect(encodedTraversal._tag).toBe("Failure");
            const nestedTraversal = yield* Effect.exit(
              registry.readPluginAsset("hello", "sub/../../secret.txt"),
            );
            expect(nestedTraversal._tag).toBe("Failure");
          }),
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("filters project plugins by projectId while keeping global plugins", () =>
    Effect.gen(function* () {
      const tempDir = makeTempDir("j3-plugins-filter-");
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        writePlugin(globalPluginsDir, "global-one", {
          id: "global-one",
          name: "Global One",
        });

        const rootA = NodePath.join(tempDir, "projects", "alpha");
        const rootB = NodePath.join(tempDir, "projects", "beta");
        writePlugin(NodePath.join(rootA, ".j3", "plugins"), "alpha-one", {
          id: "alpha-one",
          name: "Alpha One",
        });
        writePlugin(NodePath.join(rootB, ".j3", "plugins"), "beta-one", {
          id: "beta-one",
          name: "Beta One",
        });

        yield* provideRegistry(
          {
            globalPluginsDir,
            projectRoots: [
              { projectId: "project_alpha", workspaceRoot: rootA },
              { projectId: "project_beta", workspaceRoot: rootB },
            ],
          },
          Effect.gen(function* () {
            const registry = yield* PluginRegistryService;

            const allIds = (yield* registry.listPlugins()).map((plugin) => plugin.id).sort();
            expect(allIds).toEqual(["alpha-one", "beta-one", "global-one"]);

            const alphaPlugins = yield* registry.listPlugins({ projectId: "project_alpha" });
            expect(alphaPlugins.map((plugin) => plugin.id).sort()).toEqual([
              "alpha-one",
              "global-one",
            ]);
            expect(alphaPlugins.find((plugin) => plugin.id === "alpha-one")).toMatchObject({
              scope: "project",
              projectId: "project_alpha",
            });

            const betaPlugins = yield* registry.listPlugins({ projectId: "project_beta" });
            expect(betaPlugins.map((plugin) => plugin.id).sort()).toEqual([
              "beta-one",
              "global-one",
            ]);

            const globalOnly = yield* registry.listPlugins({ projectId: null });
            expect(globalOnly.map((plugin) => plugin.id)).toEqual(["global-one"]);

            expect((yield* registry.getPlugin("alpha-one"))?.projectId).toBe("project_alpha");
            expect(yield* registry.getPlugin("missing")).toBeNull();
          }),
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect(
    "injects the bridge right after <head> even when </head> appears in a comment or script",
    () =>
      Effect.gen(function* () {
        const tempDir = makeTempDir("j3-plugins-bridge-");
        try {
          const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
          writePlugin(
            globalPluginsDir,
            "tricky",
            { id: "tricky", name: "Tricky", entry: "index.html" },
            {
              "index.html":
                '<!doctype html><html><!-- </head> --><head><script>var s = "</head>";</script><title>Tricky</title></head><body>hi</body></html>',
            },
          );

          yield* provideRegistry(
            { globalPluginsDir, projectRoots: [] },
            Effect.gen(function* () {
              const registry = yield* PluginRegistryService;
              const asset = yield* registry.readPluginAsset("tricky", "index.html");
              const html = new TextDecoder().decode(asset.bytes);
              const headEnd = html.indexOf("<head>") + "<head>".length;
              const styleIndex = html.indexOf("<style data-j3-theme-fallback>");
              const scriptIndex = html.indexOf("<script data-j3-bridge>");
              expect(styleIndex).toBe(headEnd);
              expect(scriptIndex).toBeGreaterThan(styleIndex);
              expect(scriptIndex).toBeLessThan(html.indexOf('<script>var s = "</head>";</script>'));
              expect(html).toContain("<!-- </head> -->");
            }),
          );
        } finally {
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect("isolates project-scoped plugins with the same id by projectId", () =>
    Effect.gen(function* () {
      const tempDir = makeTempDir("j3-plugins-scoped-");
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        writePlugin(
          globalPluginsDir,
          "global-one",
          { id: "global-one", name: "Global One", entry: "index.html" },
          { "index.html": "<html><head></head><body>global</body></html>" },
        );

        const rootA = NodePath.join(tempDir, "projects", "alpha");
        const rootB = NodePath.join(tempDir, "projects", "beta");
        const alphaRoot = writePlugin(
          NodePath.join(rootA, ".j3", "plugins"),
          "shared",
          { id: "shared", name: "Shared Alpha", entry: "index.html" },
          { "index.html": "<html><head></head><body>alpha</body></html>" },
        );
        const betaRoot = writePlugin(
          NodePath.join(rootB, ".j3", "plugins"),
          "shared",
          { id: "shared", name: "Shared Beta", entry: "index.html" },
          { "index.html": "<html><head></head><body>beta</body></html>" },
        );

        yield* provideRegistry(
          {
            globalPluginsDir,
            projectRoots: [
              { projectId: "project_alpha", workspaceRoot: rootA },
              { projectId: "project_beta", workspaceRoot: rootB },
            ],
          },
          Effect.gen(function* () {
            const registry = yield* PluginRegistryService;

            const alpha = yield* registry.getPlugin("shared", "project_alpha");
            const beta = yield* registry.getPlugin("shared", "project_beta");
            expect(alpha?.rootDir).toBe(alphaRoot);
            expect(alpha?.projectId).toBe("project_alpha");
            expect(beta?.rootDir).toBe(betaRoot);
            expect(beta?.projectId).toBe("project_beta");

            expect(yield* registry.getPlugin("shared", "project_gamma")).toBeNull();
            expect((yield* registry.getPlugin("global-one", "project_alpha"))?.scope).toBe(
              "global",
            );
            expect((yield* registry.getPlugin("shared"))?.id).toBe("shared");

            const alphaAsset = yield* registry.readPluginAsset(
              "shared",
              "index.html",
              "project_alpha",
            );
            const betaAsset = yield* registry.readPluginAsset(
              "shared",
              "index.html",
              "project_beta",
            );
            expect(new TextDecoder().decode(alphaAsset.bytes)).toContain("alpha");
            expect(new TextDecoder().decode(betaAsset.bytes)).toContain("beta");
            const gammaAsset = yield* Effect.exit(
              registry.readPluginAsset("shared", "index.html", "project_gamma"),
            );
            expect(gammaAsset._tag).toBe("Failure");
          }),
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("serves video and audio assets with their proper MIME types", () =>
    Effect.gen(function* () {
      const tempDir = makeTempDir("j3-plugins-media-");
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        writePlugin(
          globalPluginsDir,
          "media",
          { id: "media", name: "Media Plugin" },
          {
            "clip.mp4": "fake-video",
            "clip.webm": "fake-webm",
            "track.mp3": "fake-audio",
          },
        );

        yield* provideRegistry(
          { globalPluginsDir, projectRoots: [] },
          Effect.gen(function* () {
            const registry = yield* PluginRegistryService;
            expect((yield* registry.readPluginAsset("media", "clip.mp4")).contentType).toBe(
              "video/mp4",
            );
            expect((yield* registry.readPluginAsset("media", "clip.webm")).contentType).toBe(
              "video/webm",
            );
            expect((yield* registry.readPluginAsset("media", "track.mp3")).contentType).toBe(
              "audio/mpeg",
            );
          }),
        );
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );
});
