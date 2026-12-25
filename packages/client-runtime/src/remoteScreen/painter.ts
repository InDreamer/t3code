import type { RemoteScreenFrame } from "@t3tools/contracts";

export interface RemoteScreenPainter {
  readonly paint: (frame: RemoteScreenFrame) => void;
  readonly stop: () => void;
}

/** Decodes one picture at a time and draws it, keeping only the newest while it is busy. */
export function createRemoteScreenPainter(
  canvas: HTMLCanvasElement,
  events: { readonly onResize: () => void; readonly onDrawn: (sequence: number) => void },
): RemoteScreenPainter {
  const context = canvas.getContext("2d", { alpha: false });
  let stopped = false;
  let busy = false;
  let waiting: RemoteScreenFrame | null = null;

  const draw = (image: CanvasImageSource, frame: RemoteScreenFrame) => {
    if (stopped || context === null) return;
    if (canvas.width !== frame.width || canvas.height !== frame.height) {
      canvas.width = frame.width;
      canvas.height = frame.height;
      events.onResize();
    }
    context.drawImage(image, 0, 0, frame.width, frame.height);
    events.onDrawn(frame.sequence);
  };

  const decode = (frame: RemoteScreenFrame) => {
    busy = true;
    void createImageBitmap(new Blob([frame.data as BlobPart], { type: "image/jpeg" }))
      .then(async (bitmap) => {
        // Drawing and acking only as fast as the page repaints: WebKit queues canvas drawing in
        // another process, and a queue it cannot keep up with delays the picture by seconds.
        await new Promise(requestAnimationFrame);
        draw(bitmap, frame);
        bitmap.close();
      })
      // A picture that does not decode is never acked, so the server moves on without it.
      .catch(() => undefined)
      .finally(() => {
        busy = false;
        const next = waiting;
        waiting = null;
        if (next !== null && !stopped) decode(next);
      });
  };

  return {
    paint: (frame) => {
      if (stopped) return;
      if (busy) waiting = frame;
      else decode(frame);
    },
    stop: () => {
      stopped = true;
      waiting = null;
    },
  };
}
