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

/** An H.264 decoder; test browsers come without one. `fails` breaks on the first picture. */
const fakeDecoder = (fails: boolean) => {
  const configured: string[] = [];
  return class FakeDecoder {
    static isConfigSupported = () => Promise.resolve({ supported: true });
    static readonly configured = configured;
    /** The system takes the decoder away, as iOS does from an app in the background. */
    static takeAway = () => undefined as void;
    state = "unconfigured";
    private readonly callbacks: VideoDecoderInit;
    constructor(callbacks: VideoDecoderInit) {
      this.callbacks = callbacks;
      FakeDecoder.takeAway = () => {
        if (this.state === "closed") return;
        this.state = "closed";
        callbacks.error(new DOMException("gone", "OperationError"));
      };
    }
    configure({ codec }: VideoDecoderConfig) {
      this.state = "configured";
      configured.push(codec);
    }
    decode(chunk: EncodedVideoChunk) {
      if (fails) {
        this.state = "closed";
        this.callbacks.error(new DOMException("no", "EncodingError"));
        return;
      }
      const canvas = new OffscreenCanvas(400, 200);
      canvas.getContext("2d");
      this.callbacks.output(new VideoFrame(canvas, { timestamp: chunk.timestamp }));
    }
    close() {
      this.state = "closed";
    }
  };
};

function videoMessage(sequence: number, keyframe: boolean): ArrayBuffer {
  const parameters = [0, 0, 0, 1, 0x67, 0x64, 0x0c, 0x28, 1];
  const data = keyframe ? [...parameters, 0, 0, 0, 1, 0x65, 1] : [0, 0, 0, 1, 0x41, 1];
  const message = new Uint8Array(18 + data.length);
  const header = new DataView(message.buffer);
  message.set([2, keyframe ? 1 : 0]);
  header.setUint16(2, 400);
  header.setUint16(4, 200);
  header.setUint32(6, sequence);
  message.set(data, 18);
  return message.buffer;
}

async function connect(
  options: Partial<RemoteScreenViewerOptions> = {},
  decoder?: ReturnType<typeof fakeDecoder>,
) {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("VideoDecoder", decoder);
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
    socket,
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
  canvas.parentElement!.setPointerCapture = () => undefined;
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

it("takes trackpad taps beside the picture too", async () => {
  using screen = await connect({ touchMode: "trackpad" });
  const { take } = screen;
  take();
  const beside = document.elementFromPoint(20, 50)!;
  beside.setPointerCapture = () => undefined;
  const at = { bubbles: true, pointerId: 1, pointerType: "touch", clientX: 20, clientY: 50 };
  beside.dispatchEvent(new PointerEvent("pointerdown", at));
  beside.dispatchEvent(new PointerEvent("pointerup", at));
  expect(take()).toMatchObject([
    { type: "pointer", action: "down", x: 0.5, y: 0.5, button: "left" },
    { type: "pointer", action: "up", x: 0.5, y: 0.5, button: "left" },
  ]);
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
  canvas.parentElement!.setPointerCapture = () => undefined;
  const at = { bubbles: true, pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 50 };
  canvas.dispatchEvent(new PointerEvent("pointerdown", { ...at, button: 0, buttons: 1 }));
  input.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowDown", key: "ArrowDown" }));
  take();
  input.blur();
  expect(take()).toMatchObject([{ type: "key", action: "up", code: "ArrowDown" }]);
  viewer.stop();
  expect(take()).toMatchObject([{ type: "pointer", action: "up", button: "left" }]);
});

it("asks for video where it can be decoded, and draws every picture of it", async () => {
  const decoder = fakeDecoder(false);
  using screen = await connect({}, decoder);
  const { socket, take } = screen;
  const sent: RemoteScreenInput[] = [];
  await vi.waitFor(() => {
    sent.push(...take());
    expect(sent).toContainEqual({ type: "codec", codec: "h264" });
  });
  socket.dispatchEvent(new MessageEvent("message", { data: videoMessage(2, true) }));
  await vi.waitFor(() => expect(take()).toEqual([{ type: "ack", sequence: 2 }]));
  socket.dispatchEvent(new MessageEvent("message", { data: videoMessage(3, false) }));
  await vi.waitFor(() => expect(take()).toEqual([{ type: "ack", sequence: 3 }]));
  expect(decoder.configured).toEqual(["avc1.640c28"]);
});

it("goes back to JPEG when the decoder fails", async () => {
  using screen = await connect({}, fakeDecoder(true));
  const { socket, take } = screen;
  await vi.waitFor(() => expect(take()).toContainEqual({ type: "codec", codec: "h264" }));
  take();
  socket.dispatchEvent(new MessageEvent("message", { data: videoMessage(2, true) }));
  expect(take()).toEqual([{ type: "codec", codec: "jpeg" }]);
  socket.dispatchEvent(new MessageEvent("message", { data: videoMessage(3, false) }));
  socket.dispatchEvent(new MessageEvent("message", { data: await pictureMessage(4) }));
  await vi.waitFor(() => expect(take()).toEqual([{ type: "ack", sequence: 4 }]));
});

it.each(["before", "after"])(
  "asks for video again when the decoder was lost just %s the page was hidden",
  async (order) => {
    const decoder = fakeDecoder(false);
    using screen = await connect({}, decoder);
    const { socket, take } = screen;
    await vi.waitFor(() => expect(take()).toContainEqual({ type: "codec", codec: "h264" }));
    socket.dispatchEvent(new MessageEvent("message", { data: videoMessage(2, true) }));
    await vi.waitFor(() => expect(take()).toEqual([{ type: "ack", sequence: 2 }]));

    using hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    if (order === "before") decoder.takeAway();
    document.dispatchEvent(new Event("visibilitychange"));
    if (order === "after") decoder.takeAway();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(FakeSocket.current).not.toBe(socket));

    const next = FakeSocket.current;
    next.dispatchEvent(new Event("open"));
    expect(next.sent).toEqual([{ type: "codec", codec: "h264" }]);
    next.dispatchEvent(new MessageEvent("message", { data: videoMessage(1, true) }));
    await vi.waitFor(() => expect(next.sent).toContainEqual({ type: "ack", sequence: 1 }));
  },
);

it("pastes this device's clipboard, unless the Mac's copy is newer", async () => {
  const onClipboard = vi.fn();
  using screen = await connect({ onClipboard });
  const { socket, input, take } = screen;
  take();
  const paste = (text: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true }));
  };
  const press = [
    { type: "key", action: "down", code: "KeyV", key: "v", modifiers: 4 },
    { type: "key", action: "up", code: "KeyV", key: "v", modifiers: 4 },
  ];
  paste("from here");
  expect(take()).toEqual([{ type: "clipboard", text: "from here" }, ...press]);
  // An image copied on the Mac, while this device still holds older text.
  const copied = (text: string | null) =>
    socket.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify({ type: "clipboard", text }) }),
    );
  copied(null);
  paste("older");
  expect(take()).toEqual(press);
  expect(onClipboard).not.toHaveBeenCalled();
  copied("from there");
  expect(onClipboard).toHaveBeenCalledWith("from there");
  window.dispatchEvent(new Event("blur"));
  paste("from there");
  expect(take()).toEqual(press);
  paste("copied elsewhere");
  expect(take()).toEqual([{ type: "clipboard", text: "copied elsewhere" }, ...press]);
});
