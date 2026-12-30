/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3InstalledPlugin } from "@t3tools/contracts";

import {
  BlocksIcon,
  BrainIcon,
  FileTextIcon,
  GitBranchIcon,
  ListTodoIcon,
  Plug2Icon,
  ScaleIcon,
  ScanIcon,
} from "~/classicIcons";

export type J3BuiltinPluginId =
  | "artifacts"
  | "board"
  | "queue"
  | "memory"
  | "xray"
  | "adr"
  | "graphs";

export type J3CustomPluginId = `ext:${string}`;
export type J3PluginId = J3BuiltinPluginId | J3CustomPluginId;

export function isCustomPluginId(id: J3PluginId): id is J3CustomPluginId {
  return id.startsWith("ext:");
}

export function customPluginRawId(id: J3CustomPluginId): string {
  return id.slice("ext:".length);
}

/** Each plugin is a right-panel surface of its own, listed beside Browser, Terminal and Files. */
export const J3_PLUGINS = [
  {
    id: "artifacts",
    label: "Artifacts",
    description: "Specs, plans & versioned docs",
    shortcut: "N",
    icon: FileTextIcon,
    refs: ["art"],
  },
  {
    id: "adr",
    label: "Decisions",
    description: "Architecture & design records",
    shortcut: "E",
    icon: ScaleIcon,
    refs: ["adr"],
  },
  {
    id: "board",
    label: "Board",
    description: "Spatial ideas & node canvas",
    shortcut: "O",
    icon: BlocksIcon,
    refs: ["board", "node"],
  },
  {
    id: "queue",
    label: "Queue",
    description: "Tasks & agent handoffs",
    shortcut: "Q",
    icon: ListTodoIcon,
    refs: ["task"],
  },
  {
    id: "memory",
    label: "Memory",
    description: "OptMem notes & recall",
    shortcut: "Y",
    icon: BrainIcon,
    refs: ["mem"],
  },
  {
    id: "graphs",
    label: "Graphs",
    description: "Routines & pipeline graphs",
    shortcut: "G",
    icon: GitBranchIcon,
    refs: ["flow"],
  },
  {
    id: "xray",
    label: "X-Ray",
    description: "Context window & budget",
    shortcut: "X",
    icon: ScanIcon,
    refs: ["xray"],
  },
] as const satisfies ReadonlyArray<{
  readonly id: J3BuiltinPluginId;
  readonly label: string;
  readonly description: string;
  readonly shortcut: string;
  readonly icon: typeof FileTextIcon;
  readonly refs: ReadonlyArray<string>;
}>;

const customPluginCache = new Map<string, J3InstalledPlugin>();

export function registerInstalledJ3Plugins(plugins: ReadonlyArray<J3InstalledPlugin>) {
  // Merge by id so project-scoped fetches in one tab do not evict plugins registered for another project.
  for (const plugin of plugins) {
    customPluginCache.set(plugin.id, plugin);
  }
}

export function j3Plugin(id: J3PluginId) {
  if (isCustomPluginId(id)) {
    const rawId = customPluginRawId(id);
    const installed = customPluginCache.get(rawId);
    return {
      id,
      label: installed?.name ?? rawId,
      description: installed?.description || "Custom J3 plugin",
      shortcut: "",
      icon: Plug2Icon,
      refs: installed?.refs ?? [],
    };
  }
  return J3_PLUGINS.find((plugin) => plugin.id === id) ?? J3_PLUGINS[0];
}

export function pluginForRef(refUri: string) {
  const scheme = refUri.slice(0, refUri.indexOf(":"));
  const builtin = J3_PLUGINS.find((plugin) => plugin.refs.some((ref) => ref === scheme));
  if (builtin) return builtin;
  for (const plugin of customPluginCache.values()) {
    if (plugin.refs.some((ref) => ref === scheme)) {
      return j3Plugin(`ext:${plugin.id}`);
    }
  }
  return null;
}
