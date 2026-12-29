/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  BlocksIcon,
  BrainIcon,
  FileTextIcon,
  GitBranchIcon,
  ListTodoIcon,
  ScaleIcon,
  ScanIcon,
} from "~/classicIcons";

export type J3PluginId = "artifacts" | "board" | "queue" | "memory" | "xray" | "adr" | "graphs";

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
  readonly id: J3PluginId;
  readonly label: string;
  readonly description: string;
  readonly shortcut: string;
  readonly icon: typeof FileTextIcon;
  readonly refs: ReadonlyArray<string>;
}>;

export function j3Plugin(id: J3PluginId) {
  return J3_PLUGINS.find((plugin) => plugin.id === id) ?? J3_PLUGINS[0];
}

export function pluginForRef(refUri: string) {
  const scheme = refUri.slice(0, refUri.indexOf(":"));
  return J3_PLUGINS.find((plugin) => plugin.refs.some((ref) => ref === scheme)) ?? null;
}
