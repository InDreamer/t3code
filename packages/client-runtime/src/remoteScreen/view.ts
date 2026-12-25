export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** How far the picture is enlarged past fitting its box, and which part of it is centered. */
export interface View {
  readonly zoom: number;
  readonly center: Point;
}

export const FIT_VIEW: View = { zoom: 1, center: { x: 0.5, y: 0.5 } };
const MAX_ZOOM = 6;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The picture's size on screen, before any cropping by the box. */
export function pictureSize(box: Size, picture: Size, zoom: number): Size {
  const fit = Math.min(box.width / picture.width, box.height / picture.height) * zoom;
  return { width: picture.width * fit, height: picture.height * fit };
}

/** Where the picture's top left corner sits in the box. */
export function pictureOrigin(box: Size, picture: Size, view: View): Point {
  const size = pictureSize(box, picture, view.zoom);
  return {
    x: box.width / 2 - view.center.x * size.width,
    y: box.height / 2 - view.center.y * size.height,
  };
}

/** Keeps the picture filling the box where it can, and centered where it cannot. */
export function clampView(box: Size, picture: Size, view: View): View {
  const zoom = clamp(view.zoom, 1, MAX_ZOOM);
  const size = pictureSize(box, picture, zoom);
  const axis = (center: number, inside: number, whole: number) => {
    const half = inside / whole / 2;
    return half >= 0.5 ? 0.5 : clamp(center, half, 1 - half);
  };
  return {
    zoom,
    center: {
      x: axis(view.center.x, box.width, size.width),
      y: axis(view.center.y, box.height, size.height),
    },
  };
}

/** A point of the box as a fraction of the picture; outside it, null or the nearest edge. */
export function toFraction(
  box: Size,
  picture: Size,
  view: View,
  point: Point,
  outside: "ignore" | "nearest",
): Point | null {
  const size = pictureSize(box, picture, view.zoom);
  const origin = pictureOrigin(box, picture, view);
  const x = (point.x - origin.x) / size.width;
  const y = (point.y - origin.y) / size.height;
  if (outside === "ignore" && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
}

/** Zooms around `focal`, then moves the picture with the fingers. */
export function pinchView(
  box: Size,
  picture: Size,
  view: View,
  pinch: {
    readonly focal: Point;
    readonly factor: number;
    readonly dx: number;
    readonly dy: number;
  },
): View {
  const zoom = clamp(view.zoom * pinch.factor, 1, MAX_ZOOM);
  const before = pictureSize(box, picture, view.zoom);
  const after = pictureSize(box, picture, zoom);
  const origin = pictureOrigin(box, picture, view);
  const axis = (
    focal: number,
    start: number,
    from: number,
    to: number,
    move: number,
    inside: number,
  ) => (inside / 2 - (focal + move - ((focal - start) / from) * to)) / to;
  return clampView(box, picture, {
    zoom,
    center: {
      x: axis(pinch.focal.x, origin.x, before.width, after.width, pinch.dx, box.width),
      y: axis(pinch.focal.y, origin.y, before.height, after.height, pinch.dy, box.height),
    },
  });
}

/** The smallest move that brings `pointer` back inside the visible part. */
export function followPointer(box: Size, picture: Size, view: View, pointer: Point): View {
  const size = pictureSize(box, picture, view.zoom);
  const axis = (center: number, at: number, inside: number, whole: number) => {
    // A tenth of the box ahead of the pointer stays in sight.
    const reach = (inside / whole / 2) * 0.8;
    return clamp(center, at - reach, at + reach);
  };
  return clampView(box, picture, {
    zoom: view.zoom,
    center: {
      x: axis(view.center.x, pointer.x, box.width, size.width),
      y: axis(view.center.y, pointer.y, box.height, size.height),
    },
  });
}

/** The view that shows the picture as large in `after` as it was in `before`, around `pointer`. */
export function keepPictureSize(
  before: Size,
  after: Size,
  picture: Size,
  view: View,
  pointer: Point,
): View {
  const zoom = pictureSize(before, picture, view.zoom).width / pictureSize(after, picture, 1).width;
  const next = clampView(after, picture, { zoom, center: view.center });
  return followPointer(after, picture, next, pointer);
}
