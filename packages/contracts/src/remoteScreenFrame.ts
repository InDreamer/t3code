// No schemas here: phones load this into a WebView, which should not carry all of Effect.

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

/** Longer text stays where it was copied. Keep in step with `native/remote-screen/Clipboard.swift`. */
export const REMOTE_SCREEN_CLIPBOARD_MAX_LENGTH = 200_000;

export interface RemoteScreenFrame {
  /** `h264` is Annex B: every picture needs the ones since the last keyframe. */
  readonly codec: "jpeg" | "h264";
  readonly keyframe: boolean;
  readonly width: number;
  readonly height: number;
  readonly sequence: number;
  /** The Mac's clock, in milliseconds. */
  readonly capturedAt: number;
  readonly data: Uint8Array;
}

const FRAME_HEADER_BYTES = 18;
const CODECS = [undefined, "jpeg", "h264"] as const;

/** Reads the header the helper writes in `native/remote-screen/Protocol.swift`. */
export function readRemoteScreenFrame(message: Uint8Array): RemoteScreenFrame | null {
  const codec = CODECS[message[0] ?? 0];
  if (message.byteLength <= FRAME_HEADER_BYTES || codec === undefined) return null;
  const header = new DataView(message.buffer, message.byteOffset, FRAME_HEADER_BYTES);
  return {
    codec,
    keyframe: (header.getUint8(1) & 1) !== 0,
    width: header.getUint16(2),
    height: header.getUint16(4),
    sequence: header.getUint32(6),
    capturedAt: header.getFloat64(10),
    data: message.subarray(FRAME_HEADER_BYTES),
  };
}
