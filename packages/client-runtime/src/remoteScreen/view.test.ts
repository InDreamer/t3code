import { describe, expect, it } from "vite-plus/test";

import {
  clampView,
  FIT_VIEW,
  followPointer,
  keepPictureSize,
  pinchView,
  toFraction,
} from "./view.ts";

const picture = { width: 1600, height: 900 };
const phone = { width: 400, height: 800 };

describe("remote screen view", () => {
  it("maps the letterboxed picture, not the bars around it", () => {
    expect(toFraction(phone, picture, FIT_VIEW, { x: 200, y: 400 }, "ignore")).toEqual({
      x: 0.5,
      y: 0.5,
    });
    expect(toFraction(phone, picture, FIT_VIEW, { x: 200, y: 100 }, "ignore")).toBeNull();
    // A drag that leaves the picture keeps going along its edge.
    expect(toFraction(phone, picture, FIT_VIEW, { x: 200, y: 100 }, "nearest")).toEqual({
      x: 0.5,
      y: 0,
    });
  });

  it("keeps the point under the fingers in place while pinching", () => {
    const focal = { x: 120, y: 380 };
    const before = toFraction(phone, picture, FIT_VIEW, focal, "ignore")!;
    // Tall enough to fill the phone, so the edges do not push the picture back.
    const view = pinchView(phone, picture, FIT_VIEW, { focal, factor: 5, dx: 0, dy: 0 });
    const after = toFraction(phone, picture, view, focal, "ignore")!;
    expect(view.zoom).toBe(5);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it("moves with the fingers but never past the picture's edge", () => {
    const zoomed = { zoom: 5, center: { x: 0.5, y: 0.5 } };
    const pinch = { focal: { x: 0, y: 0 }, factor: 1 };
    const moved = pinchView(phone, picture, zoomed, { ...pinch, dx: 200, dy: 0 });
    expect(moved.center.x).toBeCloseTo(0.4);
    const edge = pinchView(phone, picture, zoomed, { ...pinch, dx: 9_000, dy: 0 });
    expect(edge.center.x).toBeCloseTo(0.1);
  });

  it("centers the picture and stops at the zoom limits", () => {
    expect(clampView(phone, picture, { zoom: 0.2, center: { x: 0, y: 1 } })).toEqual(FIT_VIEW);
    expect(clampView(phone, picture, { zoom: 99, center: { x: 0.5, y: 0.5 } }).zoom).toBe(6);
  });

  it("follows a trackpad pointer only once it nears the edge", () => {
    const zoomed = { zoom: 5, center: { x: 0.5, y: 0.5 } };
    expect(followPointer(phone, picture, zoomed, { x: 0.55, y: 0.5 })).toEqual(zoomed);
    expect(followPointer(phone, picture, zoomed, { x: 0.8, y: 0.5 }).center.x).toBeCloseTo(0.72);
  });

  it("keeps the picture's size around the pointer while a keyboard is up", () => {
    const sideways = { width: 800, height: 360 };
    const strip = { width: 800, height: 120 };
    const typing = keepPictureSize(sideways, strip, picture, FIT_VIEW, { x: 0.5, y: 0.9 });
    expect(typing.zoom).toBeCloseTo(3);
    expect(typing.center.y).toBeCloseTo(0.9 - 0.8 / 6);
    expect(keepPictureSize(strip, sideways, picture, typing, { x: 0.5, y: 0.9 })).toEqual(FIT_VIEW);
  });
});
