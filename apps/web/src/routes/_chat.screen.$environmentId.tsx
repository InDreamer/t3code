import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { RemoteScreenPage } from "../components/remoteScreen/RemoteScreenPage";

export const Route = createFileRoute("/_chat/screen/$environmentId")({
  component: RemoteScreenRoute,
});

function RemoteScreenRoute() {
  const environmentId = EnvironmentId.make(Route.useParams().environmentId);
  return <RemoteScreenPage key={environmentId} environmentId={environmentId} />;
}
