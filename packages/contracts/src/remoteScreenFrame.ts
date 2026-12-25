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
