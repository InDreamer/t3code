import {
  createRemoteScreenViewer,
  type RemoteScreenViewerOptions,
} from "@t3tools/client-runtime/remote-screen/viewer";
import type { RemoteScreenInput } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static current: FakeSocket;
  readyState = 1;
  binaryType = "";
  readonly sent: RemoteScreenInput[] = [];
  constructor() {
    super();
    FakeSocket.current = this;
  }
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  close() {
    this.readyState = 3;
  }
}

async function pictureMessage(sequence: number): Promise<ArrayBuffer> {
  const canvas = new OffscreenCanvas(400, 200);
  canvas.getContext("2d")!.fillRect(0, 0, 400, 200);
  const blob = await canvas.convertToBlob({ type: "image/jpeg" });
  const data = new Uint8Array(await blob.arrayBuffer());
  const message = new Uint8Array(18 + data.byteLength);
  const header = new DataView(message.buffer);
  message[0] = 1;
  header.setUint16(2, 400);
  header.setUint16(4, 200);
  header.setUint32(6, sequence);
  message.set(data, 18);
  return message.buffer;
}

async function connect(options: Partial<RemoteScreenViewerOptions> = {}) {
  vi.stubGlobal("WebSocket", FakeSocket);
  const container = document.createElement("div");
  // Wider than the picture: it fits at 400x200 with 100px bars at the sides.
  container.style.cssText = "position:fixed;left:0;top:0;width:600px;height:200px";
  document.body.append(container);
  const onStatus = vi.fn();
  const viewer = createRemoteScreenViewer({
    container,
    labels: { screen: "Screen", keyboard: "Keyboard" },
    touchMode: "direct",
    onStatus,
    onEvent: vi.fn(),
    onEnd: vi.fn(),
    getAccess: () =>
      Promise.resolve({
        httpBase: "http://mac.test",
        wsBase: "ws://mac.test",
        query: {},
        credentials: true,
      }),
    ...options,
  });
  await vi.waitFor(() => expect(FakeSocket.current).toBeDefined());
  const socket = FakeSocket.current;
  socket.dispatchEvent(new Event("open"));
  socket.dispatchEvent(new MessageEvent("message", { data: await pictureMessage(1) }));
  await vi.waitFor(() => expect(onStatus).toHaveBeenLastCalledWith("live"));
  const canvas = container.querySelector("canvas")!;
  const input = container.querySelector("textarea")!;
  const take = () => socket.sent.splice(0);
  return {
    viewer,
    canvas,
    input,
    take,
    [Symbol.dispose]: () => {
      viewer.stop();
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("acks a picture once drawn, and clicks where the pointer is on the Mac", async () => {
  using screen = await connect();
  const { canvas, input, take } = screen;
  expect(take()).toEqual([{ type: "ack", sequence: 1 }]);
  const at = { bubbles: true, pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 50 };
  canvas.setPointerCapture = () => undefined;
  canvas.dispatchEvent(new PointerEvent("pointerdown", { ...at, button: 0, buttons: 1 }));
  canvas.dispatchEvent(new PointerEvent("pointerup", { ...at, button: 0, buttons: 0 }));
  expect(take()).toMatchObject([
    { type: "pointer", action: "down", x: 0.25, y: 0.25, button: "left", clicks: 1 },
    { type: "pointer", action: "up", x: 0.25, y: 0.25, button: "left", clicks: 1 },
  ]);
  expect(document.activeElement).toBe(input);
  // The bar beside the picture is not the Mac's screen.
  canvas.dispatchEvent(
    new PointerEvent("pointerdown", { ...at, clientX: 20, button: 0, buttons: 1 }),
  );
  expect(take()).toEqual([]);
});

it("sends keys as keys, and text the keyboard composed as text", async () => {
  using screen = await connect();
  const { input, take } = screen;
  take();
  input.focus();
  const key = (type: string, init: KeyboardEventInit) =>
    input.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  const outer = vi.fn();
  document.addEventListener("keydown", outer, { once: true });
  key("keydown", { code: "KeyA", key: "A", shiftKey: true });
  key("keyup", { code: "KeyA", key: "A", shiftKey: true });
  expect(take()).toEqual([
    { type: "key", action: "down", code: "KeyA", key: "A", modifiers: 8 },
    { type: "key", action: "up", code: "KeyA", key: "A", modifiers: 8 },
  ]);
  expect(outer).not.toHaveBeenCalled();
  document.removeEventListener("keydown", outer);

  // An emoji picker edits the field after a key was pressed; that key's own edit is ignored.
  await vi.waitFor(() => {
    document.execCommand("insertText", false, "你好😀");
    expect(take()).toEqual([{ type: "text", text: "你好😀" }]);
  });

  // Phone keyboards report Backspace only as an edit.
  document.execCommand("delete");
  expect(take()).toEqual([
    { type: "key", action: "down", code: "Backspace", key: "Backspace", modifiers: 0 },
    { type: "key", action: "up", code: "Backspace", key: "Backspace", modifiers: 0 },
  ]);
});

it("applies an armed modifier to the next key only", async () => {
  const onModifiers = vi.fn();
  using screen = await connect({ onModifiers });
  const { viewer, input, take } = screen;
  take();
  input.focus();
  viewer.toggleModifier("meta");
  expect(onModifiers).toHaveBeenLastCalledWith(["meta"]);
  document.execCommand("insertText", false, "c");
  document.execCommand("insertText", false, "d");
  expect(take()).toEqual([
    { type: "key", action: "down", code: "", key: "c", modifiers: 4 },
    { type: "key", action: "up", code: "", key: "c", modifiers: 4 },
    { type: "text", text: "d" },
  ]);
  expect(onModifiers).toHaveBeenLastCalledWith([]);
});

it("lets go of a held key and button when the viewer loses focus or stops", async () => {
  using screen = await connect();
  const { viewer, canvas, input, take } = screen;
  take();
  canvas.setPointerCapture = () => undefined;
  const at = { bubbles: true, pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 50 };
  canvas.dispatchEvent(new PointerEvent("pointerdown", { ...at, button: 0, buttons: 1 }));
  input.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowDown", key: "ArrowDown" }));
  take();
  input.blur();
  expect(take()).toMatchObject([{ type: "key", action: "up", code: "ArrowDown" }]);
  viewer.stop();
  expect(take()).toMatchObject([{ type: "pointer", action: "up", button: "left" }]);
});
