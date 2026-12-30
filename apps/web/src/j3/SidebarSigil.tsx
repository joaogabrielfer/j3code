import { AtSignIcon, HashIcon } from "~/classicIcons";
import { cn } from "../lib/utils";

/** The mark before a sidebar name: `#` for a room, `@` for a chat with one agent. */
export function SidebarSigil(props: {
  readonly kind: "room" | "chat";
  readonly className?: string;
}) {
  const Icon = props.kind === "room" ? HashIcon : AtSignIcon;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground",
        props.className,
      )}
    >
      <Icon className="size-3.5" />
    </span>
  );
}
