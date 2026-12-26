import type { RemoteScreenFrame } from "@t3tools/contracts";

import { RemoteScreenVideo } from "./videoDecoder.ts";

export interface RemoteScreenPainter {
  readonly paint: (frame: RemoteScreenFrame) => void;
  /** The connection is gone; the next one starts over with a keyframe and a new decoder. */
  readonly disconnected: () => void;
  readonly stop: () => void;
}

interface Picture {
  readonly image: ImageBitmap | VideoFrame;
  readonly frame: RemoteScreenFrame;
}

/** Decodes pictures and draws the newest one each time the page repaints. */
export function createRemoteScreenPainter(
  canvas: HTMLCanvasElement,
  events: {
    readonly onResize: () => void;
    readonly onDrawn: (sequence: number) => void;
    /** H.264 does not work here after all. */
    readonly onVideoFailed: () => void;
  },
): RemoteScreenPainter {
  const context = canvas.getContext("2d", { alpha: false });
  let stopped = false;
  let decoding = false;
  let waiting: RemoteScreenFrame | null = null;
  let decoded: Picture | null = null;
  let repaint: number | null = null;

  // Drawing and acking only as fast as the page repaints: WebKit queues canvas drawing in another
  // process, and a queue it cannot keep up with delays the picture by seconds.
  const show = (image: Picture["image"], frame: RemoteScreenFrame) => {
    decoded?.image.close();
    decoded = null;
    if (stopped) return image.close();
    decoded = { image, frame };
    repaint ??= requestAnimationFrame(draw);
  };

  const draw = () => {
    repaint = null;
    const picture = decoded;
    decoded = null;
    if (picture === null || context === null) return;
    const { image, frame } = picture;
    if (canvas.width !== frame.width || canvas.height !== frame.height) {
      canvas.width = frame.width;
      canvas.height = frame.height;
      events.onResize();
    }
    context.drawImage(image, 0, 0, frame.width, frame.height);
    image.close();
    events.onDrawn(frame.sequence);
  };

  const decode = (frame: RemoteScreenFrame) => {
    decoding = true;
    void createImageBitmap(new Blob([frame.data as BlobPart], { type: "image/jpeg" }))
      .then((bitmap) => show(bitmap, frame))
      // A picture that does not decode is never acked, so the server moves on without it.
      .catch(() => undefined)
      .finally(() => {
        decoding = false;
        const next = waiting;
        waiting = null;
        if (next !== null && !stopped) decode(next);
      });
  };

  const video = new RemoteScreenVideo(show, events.onVideoFailed);

  return {
    paint: (frame) => {
      if (stopped) return;
      if (frame.codec === "h264") video.decode(frame);
      else if (decoding) waiting = frame;
      else decode(frame);
    },
    disconnected: () => video.stop(),
    stop: () => {
      stopped = true;
      waiting = null;
      video.stop();
      if (repaint !== null) cancelAnimationFrame(repaint);
      decoded?.image.close();
      decoded = null;
    },
  };
}
