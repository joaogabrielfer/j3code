import type { CSSProperties } from "react";

const FIRST_RAIL = 18;
const STEP = 18;
const RAIL_TO_ROW = 4;

/** Room for the guides left of a nested row; its own surface starts after them. */
export const treeIndent = (depth: number): CSSProperties | undefined =>
  depth === 0 ? undefined : { paddingInlineStart: FIRST_RAIL + STEP * (depth - 1) + RAIL_TO_ROW };

/** One guide per level, each under the mark of the row it hangs from. Needs a `relative` parent. */
export function SidebarTreeRails(props: { readonly depth: number }) {
  return Array.from({ length: props.depth }, (_, level) => (
    <span
      key={level}
      aria-hidden
      className="pointer-events-none absolute -top-px bottom-0 w-px bg-sidebar-foreground/12"
      style={{ insetInlineStart: FIRST_RAIL + STEP * level }}
    />
  ));
}
