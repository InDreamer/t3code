import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";

/** Serves the Mac's screen to one viewer, and takes that viewer's mouse and keyboard. */
export const REMOTE_SCREEN_BASE_PATH = "/api/remote-screen";

/** Why the server closed a viewer that was connected. Any other code means "try again". */
export const RemoteScreenClose = {
  /** The setting is off, or was turned off while someone watched. */
  disabled: 4403,
  /** The host has no helper, or macOS is too old for it. */
  unavailable: 4404,
  /** Another device started watching; two viewers would fight over one pointer. */
  replaced: 4409,
  /** Someone at the Mac pressed Stop Sharing. */
  stopped: 4410,
} as const;

export const RemoteScreenPermission = Schema.Literals(["screenRecording", "accessibility"]);
export type RemoteScreenPermission = typeof RemoteScreenPermission.Type;

export const RemoteScreenPermissions = Schema.Struct({
  screenRecording: Schema.Boolean,
  accessibility: Schema.Boolean,
  locked: Schema.Boolean,
  /** The app macOS lists for both permissions, when it could be named. */
  app: Schema.NullOr(Schema.String),
});
export type RemoteScreenPermissions = typeof RemoteScreenPermissions.Type;

export const RemoteScreenRequestPermissionInput = Schema.Struct({
  permission: RemoteScreenPermission,
});
export type RemoteScreenRequestPermissionInput = typeof RemoteScreenRequestPermissionInput.Type;

export class RemoteScreenUnavailableError extends Schema.TaggedError<RemoteScreenUnavailableError>()(
  "RemoteScreenUnavailableError",
  { reason: Schema.Literals(["disabled", "helper-missing", "helper-failed"]) },
) {
  override get message(): string {
    switch (this.reason) {
      case "disabled":
        return "Remote screen is turned off for this environment.";
      case "helper-missing":
        return "This server has no screen helper. Remote screen needs the T3 Code app on macOS 14 or later.";
      case "helper-failed":
        return "The screen helper did not answer.";
    }
  }
}

export const RemoteScreenSource = Schema.Struct({
  kind: Schema.Literal("display"),
  id: NonNegativeInt,
});
export type RemoteScreenSource = typeof RemoteScreenSource.Type;

const Fraction = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
/** Alt 1, Control 2, Meta 4, Shift 8. */
const Modifiers = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15 }));
const WheelDelta = Schema.Finite.check(Schema.isBetween({ minimum: -10_000, maximum: 10_000 }));

/** What a viewer sends. Positions are fractions of the picture, so they hold at any size. */
export const RemoteScreenInput = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ack"), sequence: NonNegativeInt }),
  /** Answers a pulse, so the server can tell a silent viewer from one that is gone. */
  Schema.Struct({ type: Schema.Literal("pong") }),
  Schema.Struct({ type: Schema.Literal("source"), source: RemoteScreenSource }),
  Schema.Struct({
    type: Schema.Literal("pointer"),
    action: Schema.Literals(["move", "down", "up"]),
    x: Fraction,
    y: Fraction,
    button: Schema.Literals(["left", "middle", "right"]),
    clicks: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
    modifiers: Modifiers,
  }),
  Schema.Struct({
    type: Schema.Literal("wheel"),
    x: Fraction,
    y: Fraction,
    /** Points of the Mac's screen, in the DOM's direction. */
    deltaX: WheelDelta,
    deltaY: WheelDelta,
    modifiers: Modifiers,
  }),
  Schema.Struct({
    type: Schema.Literal("key"),
    action: Schema.Literals(["down", "up"]),
    /** DOM `KeyboardEvent.code` and `KeyboardEvent.key`. */
    code: Schema.String.check(Schema.isMaxLength(32)),
    key: Schema.String.check(Schema.isMaxLength(32)),
    modifiers: Modifiers,
  }),
  /** Text the viewer's keyboard already composed. */
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.String.check(Schema.isMaxLength(10_000)),
  }),
]);
export type RemoteScreenInput = typeof RemoteScreenInput.Type;

/** What a viewer receives as text. Pictures arrive as binary messages, see `readRemoteScreenFrame`. */
export const RemoteScreenEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("permission"), ...RemoteScreenPermissions.fields }),
  Schema.Struct({ type: Schema.Literal("locked"), locked: Schema.Boolean }),
  Schema.Struct({
    type: Schema.Literal("sources"),
    displays: Schema.Array(
      Schema.Struct({
        id: NonNegativeInt,
        name: Schema.String,
        width: NonNegativeInt,
        height: NonNegativeInt,
        main: Schema.Boolean,
      }),
    ),
  }),
  /** What is shown now. Sizes are points. */
  Schema.Struct({
    type: Schema.Literal("source"),
    ...RemoteScreenSource.fields,
    width: NonNegativeInt,
    height: NonNegativeInt,
  }),
  /** Once a second, with the last picture sent: silence means the connection is gone. */
  Schema.Struct({ type: Schema.Literal("pulse"), sequence: NonNegativeInt }),
]);
export type RemoteScreenEvent = typeof RemoteScreenEvent.Type;

export interface RemoteScreenFrame {
  readonly codec: "jpeg";
  readonly keyframe: boolean;
  readonly width: number;
  readonly height: number;
  readonly sequence: number;
  /** The Mac's clock, in milliseconds. */
  readonly capturedAt: number;
  readonly data: Uint8Array;
}

const FRAME_HEADER_BYTES = 18;

/** Reads the header the helper writes in `native/remote-screen/Protocol.swift`. */
export function readRemoteScreenFrame(message: Uint8Array): RemoteScreenFrame | null {
  if (message.byteLength <= FRAME_HEADER_BYTES || message[0] !== 1) return null;
  const header = new DataView(message.buffer, message.byteOffset, FRAME_HEADER_BYTES);
  return {
    codec: "jpeg",
    keyframe: (header.getUint8(1) & 1) !== 0,
    width: header.getUint16(2),
    height: header.getUint16(4),
    sequence: header.getUint32(6),
    capturedAt: header.getFloat64(10),
    data: message.subarray(FRAME_HEADER_BYTES),
  };
}
