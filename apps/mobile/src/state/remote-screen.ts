import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import { createRemoteScreenEnvironmentAtoms } from "@t3tools/client-runtime/state/remoteScreen";
import {
  AuthScreenOperateScope,
  type EnvironmentId,
  REMOTE_SCREEN_BASE_PATH,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { serverEnvironment } from "./server";
import { environmentSession, useEnvironmentScope } from "./session";

export const remoteScreenEnvironment = createRemoteScreenEnvironmentAtoms(connectionAtomRuntime);

const accessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: REMOTE_SCREEN_BASE_PATH });
    })
    .pipe(Atom.withLabel(`mobile-remote-screen-access:${environmentId}`)),
);

/** Fresh every time, since a ticket may have expired; null while the environment is unreachable. */
export function readRemoteScreenAccess(
  environmentId: EnvironmentId,
): Promise<DeviceHubAccess | null> {
  const atom = accessAtom(environmentId);
  appAtomRegistry.refresh(atom);
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }).pipe(
      Effect.timeout("10 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  );
}

/** `off`: the environment has a screen, but its setting hides it. Null: nothing to offer. */
export function useRemoteScreenState(
  environmentId: EnvironmentId,
): "available" | "off" | "not-permitted" | null {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthScreenOperateScope);
  if (config?.environment.capabilities.remoteScreen !== true) return null;
  if (!allowed) return "not-permitted";
  return config.settings.enableRemoteScreen ? "available" : "off";
}
