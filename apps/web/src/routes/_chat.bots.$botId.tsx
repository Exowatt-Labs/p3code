import { createFileRoute } from "@tanstack/react-router";

import { ExowattBotChat } from "../components/exowatt/ExowattBotChat";

// exowatt: chat with a pinned FluxBot (the Bots sidebar section).
function BotChatRoute() {
  const { botId } = Route.useParams();
  return <ExowattBotChat botId={botId} />;
}

export const Route = createFileRoute("/_chat/bots/$botId")({
  component: BotChatRoute,
});
