import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

const HELPER = "t3-remote-screen";
/** macOS 14, the first with everything the helper uses. */
const MINIMUM_DARWIN = 23;

/** The Swift program in `native/remote-screen`: from the desktop app, or built in a checkout. */
export const resolveRemoteScreenHelper = Effect.fn("remoteScreen.resolveHelper")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const kernel = Number.parseInt(yield* HostProcess.KernelRelease, 10);
  if ((yield* HostProcess.Platform) !== "darwin" || !(kernel >= MINIMUM_DARWIN)) {
    return Option.none<string>();
  }
  const built = path.join("native/remote-screen/build", yield* HostProcess.Architecture, HELPER);
  for (const candidate of [
    ...(config.remoteScreenHelperPath === undefined ? [] : [config.remoteScreenHelperPath]),
    // From source, then from `dist`.
    path.resolve(import.meta.dirname, "../../../..", built),
    path.resolve(import.meta.dirname, "../../..", built),
  ]) {
    if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return Option.some(candidate);
    }
  }
  return Option.none<string>();
});

export type HelperMessage =
  | { readonly type: "event"; readonly json: string }
  | { readonly type: "frame"; readonly data: Uint8Array };

const decoder = new TextDecoder();

/** Splits the helper's output into messages; see `native/remote-screen/Protocol.swift`. */
export function makeHelperMessageReader(): (chunk: Uint8Array) => ReadonlyArray<HelperMessage> {
  let chunks: Uint8Array[] = [];
  let length = 0;
  let needed = 4;
  return (chunk) => {
    chunks.push(chunk);
    length += chunk.byteLength;
    // A picture spans many chunks; join them once it is whole.
    if (length < needed) return [];
    const buffer = Buffer.concat(chunks, length);
    const messages: HelperMessage[] = [];
    let offset = 0;
    needed = 4;
    while (buffer.byteLength - offset >= 4) {
      const end = offset + 4 + buffer.readUInt32BE(offset);
      if (buffer.byteLength < end) {
        needed = end - offset;
        break;
      }
      const payload = buffer.subarray(offset + 5, end);
      messages.push(
        buffer[offset + 4] === 1
          ? { type: "frame", data: payload }
          : { type: "event", json: decoder.decode(payload) },
      );
      offset = end;
    }
    chunks = [buffer.subarray(offset)];
    length = buffer.byteLength - offset;
    return messages;
  };
}
