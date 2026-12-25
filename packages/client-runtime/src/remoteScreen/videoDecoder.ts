import type { RemoteScreenFrame } from "@t3tools/contracts";

const H264 = "avc1.64002a";
const SEQUENCE_PARAMETERS = 7;

/** Whether this page can show H.264. Browsers offer the decoder only on secure pages. */
export async function supportsRemoteScreenVideo(): Promise<boolean> {
  if (typeof VideoDecoder === "undefined") return false;
  try {
    const { supported } = await VideoDecoder.isConfigSupported({ codec: H264 });
    return supported === true;
  } catch {
    return false;
  }
}

/** The codec string a decoder needs, from the parameters that open every keyframe. */
export function readH264Codec(data: Uint8Array): string | null {
  for (let at = 0; at + 7 < data.byteLength; at++) {
    if (data[at] !== 0 || data[at + 1] !== 0 || data[at + 2] !== 1) continue;
    if ((data[at + 3]! & 0x1f) !== SEQUENCE_PARAMETERS) continue;
    const profile = data.subarray(at + 4, at + 7);
    return `avc1.${Array.from(profile, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  }
  return null;
}

/** Decodes every picture in order, since each one builds on the last. */
export class RemoteScreenVideo {
  private decoder: VideoDecoder | null = null;
  private codec: string | null = null;
  private readonly waiting = new Map<number, RemoteScreenFrame>();
  private readonly onPicture: (picture: VideoFrame, frame: RemoteScreenFrame) => void;
  private readonly onFailed: () => void;

  constructor(
    onPicture: (picture: VideoFrame, frame: RemoteScreenFrame) => void,
    onFailed: () => void,
  ) {
    this.onPicture = onPicture;
    this.onFailed = onFailed;
  }

  decode(frame: RemoteScreenFrame): void {
    try {
      if (frame.keyframe) this.start(readH264Codec(frame.data));
      // Left over from before a decoder failed; the keyframe asked for is on its way.
      if (this.decoder === null) return;
      this.waiting.set(frame.sequence, frame);
      this.decoder.decode(
        new EncodedVideoChunk({
          type: frame.keyframe ? "key" : "delta",
          timestamp: frame.sequence,
          data: frame.data as BufferSource,
        }),
      );
    } catch {
      this.fail();
    }
  }

  stop(): void {
    const decoder = this.decoder;
    this.decoder = null;
    this.codec = null;
    this.waiting.clear();
    if (decoder !== null && decoder.state !== "closed") decoder.close();
  }

  private start(codec: string | null): void {
    if (this.decoder !== null && codec === this.codec) return;
    this.stop();
    if (codec === null) throw new Error("A keyframe came without its parameters.");
    const decoder = new VideoDecoder({
      output: (picture) => {
        const frame = this.waiting.get(picture.timestamp);
        this.waiting.delete(picture.timestamp);
        if (frame === undefined || decoder !== this.decoder) picture.close();
        else this.onPicture(picture, frame);
      },
      error: () => {
        if (decoder === this.decoder) this.fail();
      },
    });
    decoder.configure({ codec, optimizeForLatency: true });
    this.decoder = decoder;
    this.codec = codec;
  }

  private fail(): void {
    this.stop();
    this.onFailed();
  }
}
