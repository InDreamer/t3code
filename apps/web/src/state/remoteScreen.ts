import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import { createRemoteScreenEnvironmentAtoms } from "@t3tools/client-runtime/state/remoteScreen";
import { type EnvironmentId, REMOTE_SCREEN_BASE_PATH } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession } from "./session";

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
    .pipe(Atom.withLabel(`remote-screen-access:${environmentId}`)),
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
