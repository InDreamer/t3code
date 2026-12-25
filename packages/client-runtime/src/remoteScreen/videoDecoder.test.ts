import { expect, it } from "vite-plus/test";

import { readH264Codec } from "./videoDecoder.ts";

it("reads the codec from a keyframe, whichever start code it uses", () => {
  const picture = [0, 0, 1, 0x65, 0x88];
  expect(readH264Codec(new Uint8Array([0, 0, 0, 1, 0x27, 0x64, 0x0c, 0x28, 9, ...picture]))).toBe(
    "avc1.640c28",
  );
  expect(readH264Codec(new Uint8Array([0, 0, 1, 0x67, 0x42, 0xe0, 0x1f, 9, ...picture]))).toBe(
    "avc1.42e01f",
  );
  expect(readH264Codec(new Uint8Array(picture))).toBeNull();
});
