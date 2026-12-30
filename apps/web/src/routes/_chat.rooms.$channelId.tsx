import { createFileRoute } from "@tanstack/react-router";

import { RoomView } from "../j3/room/RoomView";

function RoomRoute() {
  const { channelId } = Route.useParams();
  return <RoomView key={channelId} channelId={channelId} />;
}

export const Route = createFileRoute("/_chat/rooms/$channelId")({ component: RoomRoute });
