import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createRemoteScreenEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:remote-screen:status",
      tag: WS_METHODS.remoteScreenStatus,
    }),
    requestPermission: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:remote-screen:request-permission",
      tag: WS_METHODS.remoteScreenRequestPermission,
    }),
  };
}
