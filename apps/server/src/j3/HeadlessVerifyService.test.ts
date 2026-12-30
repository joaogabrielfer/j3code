// oxlint-disable effecttsgo/node-builtin-import -- Headless verification tests write temp plugins and inspect PNG files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layer as artifactLayer } from "./ArtifactService.ts";
import {
  HeadlessVerifyService,
  findHeadlessBrowserExecutable,
  layer as headlessVerifyLayer,
} from "./HeadlessVerifyService.ts";
import { layer as inboxLayer } from "./InboxActivityService.ts";
import { layerWithOptions as pluginRegistryLayerWithOptions } from "./PluginRegistryService.ts";
import { layer as refGraphLayer } from "./RefGraphService.ts";
import { layerMemory } from "./persistence/J3Database.ts";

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

const makeVerifyLayer = (globalPluginsDir: string) => {
  const baseLayer = Layer.mergeAll(inboxLayer, refGraphLayer).pipe(Layer.provideMerge(layerMemory));
  const artifactTestLayer = artifactLayer.pipe(Layer.provideMerge(baseLayer));
  const pluginTestLayer = pluginRegistryLayerWithOptions({
    globalPluginsDir,
    projectRoots: [],
  });
  return headlessVerifyLayer.pipe(
    Layer.provide(Layer.mergeAll(pluginTestLayer, artifactTestLayer)),
  );
};

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

describe("HeadlessVerifyService", () => {
  it("discovers an installed headless Chromium executable", () => {
    const found = findHeadlessBrowserExecutable();
    if (found === null) {
      // CI runners without chrome-headless-shell skip the real-browser coverage.
      expect(process.env.CI === "true" || process.env.CI === "1").toBe(true);
      return;
    }
    expect(NodeFS.existsSync(found.executable)).toBe(true);
    expect(found.executable.length).toBeGreaterThan(0);
  });

  it.effect("verifies a plugin headlessly, runs actions, and writes a PNG screenshot", () =>
    Effect.gen(function* () {
      if (findHeadlessBrowserExecutable() === null) return;
      const tempDir = makeTempDir("j3-headless-verify-plugin-");
      let screenshotPath: string | null = null;
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        writePlugin(
          globalPluginsDir,
          "hello-verify",
          { id: "hello-verify", name: "Hello Verify", entry: "index.html" },
          {
            "index.html":
              '<!doctype html><html><head><title>Verify</title><style>html,body{margin:0;padding:0}#app{padding:16px;box-sizing:border-box}</style></head><body><div id="app"><h1>Headless Verify Ready</h1><input id="name" /><button id="go" type="button">Go</button><p id="output">idle</p></div><script>document.getElementById("go").addEventListener("click", function () { document.getElementById("output").textContent = "clicked:" + document.getElementById("name").value; }); window.j3.sendToChat("hello from plugin"); window.j3.openRef("art:demo"); window.j3.storage.set("token", "abc");</script></body></html>',
          },
        );

        yield* Effect.gen(function* () {
          const verify = yield* HeadlessVerifyService;
          const result = yield* verify.verify({
            target: "plugin",
            idOrUrl: "hello-verify",
            width: 480,
            height: 640,
            waitMs: 250,
            actions: [{ fill: { selector: "#name", value: "Ada" } }, { click: "#go" }],
          });
          screenshotPath = result.screenshotPath;
          expect(result.ok).toBe(true);
          expect(result.pageErrors).toEqual([]);
          expect(result.consoleErrors).toEqual([]);
          expect(result.viewport).toEqual({ width: 480, height: 640 });
          expect(result.horizontalOverflowPx).toBe(0);
          expect(result.textPreview).toContain("Headless Verify Ready");
          expect(result.textPreview).toContain("clicked:Ada");
          expect(result.emittedMessages).toContain("hello from plugin");
          expect(result.openedRefs).toContain("art:demo");
          expect(NodeFS.existsSync(result.screenshotPath)).toBe(true);
          const file = NodeFS.readFileSync(result.screenshotPath);
          expect(file.subarray(0, PNG_MAGIC.length)).toEqual(Buffer.from(PNG_MAGIC));
        }).pipe(Effect.provide(makeVerifyLayer(globalPluginsDir)));
      } finally {
        if (screenshotPath !== null) NodeFS.rmSync(screenshotPath, { force: true });
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("reports page errors for a plugin that throws while rendering", () =>
    Effect.gen(function* () {
      if (findHeadlessBrowserExecutable() === null) return;
      const tempDir = makeTempDir("j3-headless-verify-error-");
      let screenshotPath: string | null = null;
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        writePlugin(
          globalPluginsDir,
          "broken-verify",
          { id: "broken-verify", name: "Broken Verify", entry: "index.html" },
          {
            "index.html":
              '<!doctype html><html><head><title>Broken</title></head><body><h1>Broken Plugin</h1><script>throw new Error("boom");</script></body></html>',
          },
        );

        yield* Effect.gen(function* () {
          const verify = yield* HeadlessVerifyService;
          const result = yield* verify.verify({
            target: "plugin",
            idOrUrl: "broken-verify",
            width: 420,
            height: 600,
            waitMs: 100,
          });
          screenshotPath = result.screenshotPath;
          expect(result.ok).toBe(false);
          expect(result.pageErrors.length).toBeGreaterThanOrEqual(1);
          expect(result.pageErrors.join("\n")).toContain("boom");
          expect(NodeFS.existsSync(result.screenshotPath)).toBe(true);
        }).pipe(Effect.provide(makeVerifyLayer(globalPluginsDir)));
      } finally {
        if (screenshotPath !== null) NodeFS.rmSync(screenshotPath, { force: true });
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("rejects non-loopback URL targets", () =>
    Effect.gen(function* () {
      const tempDir = makeTempDir("j3-headless-verify-url-");
      try {
        const globalPluginsDir = NodePath.join(tempDir, "global-plugins");
        yield* Effect.gen(function* () {
          const verify = yield* HeadlessVerifyService;
          const error = yield* Effect.flip(
            verify.verify({ target: "url", idOrUrl: "https://example.com" }),
          );
          expect(error.message).toContain("loopback");
        }).pipe(Effect.provide(makeVerifyLayer(globalPluginsDir)));
      } finally {
        NodeFS.rmSync(tempDir, { recursive: true, force: true });
      }
    }),
  );
});
