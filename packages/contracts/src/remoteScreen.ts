import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";
import { REMOTE_SCREEN_CLIPBOARD_MAX_LENGTH } from "./remoteScreenFrame.ts";

/** Serves the Mac's screen to one viewer, and takes that viewer's mouse and keyboard. */
export const REMOTE_SCREEN_BASE_PATH = "/api/remote-screen";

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
  kind: Schema.Literals(["display", "window"]),
  id: NonNegativeInt,
});
export type RemoteScreenSource = typeof RemoteScreenSource.Type;

const Fraction = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
/** Alt 1, Control 2, Meta 4, Shift 8. */
const Modifiers = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15 }));
const WheelDelta = Schema.Finite.check(Schema.isBetween({ minimum: -10_000, maximum: 10_000 }));

const ClipboardText = Schema.String.check(Schema.isMaxLength(REMOTE_SCREEN_CLIPBOARD_MAX_LENGTH));

/** What a viewer sends. Positions are fractions of the picture, so they hold at any size. */
export const RemoteScreenInput = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ack"), sequence: NonNegativeInt }),
  /** Answers a pulse, so the server can tell a silent viewer from one that is gone. */
  Schema.Struct({ type: Schema.Literal("pong") }),
  Schema.Struct({ type: Schema.Literal("source"), source: RemoteScreenSource }),
  /** What the viewer can show; JPEG until it says. H.264 starts over with a keyframe. */
  Schema.Struct({
    type: Schema.Literal("codec"),
    codec: Schema.Literals(["jpeg", "h264"]),
  }),
  /** Replaces the Mac's clipboard. */
  Schema.Struct({ type: Schema.Literal("clipboard"), text: ClipboardText }),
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
    /** Front to back. */
    windows: Schema.Array(
      Schema.Struct({ id: NonNegativeInt, app: Schema.String, title: Schema.String }),
    ),
  }),
  /** What is shown now. Sizes are points. */
  Schema.Struct({
    type: Schema.Literal("source"),
    ...RemoteScreenSource.fields,
    width: NonNegativeInt,
    height: NonNegativeInt,
  }),
  /** Someone copied something on the Mac. Null for anything but text, and for what must stay there. */
  Schema.Struct({ type: Schema.Literal("clipboard"), text: Schema.NullOr(ClipboardText) }),
  /** Once a second, with the last picture sent: silence means the connection is gone. */
  Schema.Struct({ type: Schema.Literal("pulse"), sequence: NonNegativeInt }),
]);
export type RemoteScreenEvent = typeof RemoteScreenEvent.Type;
