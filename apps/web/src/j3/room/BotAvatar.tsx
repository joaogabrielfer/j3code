import type { ProjectIconColor } from "@t3tools/contracts";

import { ProjectMonogram } from "../../components/ProjectMonogram";

// Hues far enough apart to tell two bots from each other at a glance.
const COLORS = [
  "blue",
  "orange",
  "emerald",
  "pink",
  "violet",
  "cyan",
  "amber",
  "red",
] as const satisfies ReadonlyArray<ProjectIconColor>;

const hashOf = (id: string) => {
  let hash = 0x811c9dc5;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash ^ (hash >>> 15);
};

/** A bot keeps its colour through renames, since the colour comes from its id. */
export function BotAvatar(props: { readonly id: string; readonly name: string }) {
  return (
    <ProjectMonogram
      text={(props.name.match(/[\p{L}\p{N}]/u)?.[0] ?? "b").toUpperCase()}
      color={COLORS[(hashOf(props.id) >>> 0) % COLORS.length]!}
      className="size-7"
    />
  );
}
