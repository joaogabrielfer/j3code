import { createFileRoute } from "@tanstack/react-router";

import { InboxView } from "../j3/InboxView";

function InboxRoute() {
  return <InboxView />;
}

export const Route = createFileRoute("/_chat/inbox")({ component: InboxRoute });
