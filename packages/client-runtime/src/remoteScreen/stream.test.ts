import { RemoteScreenClose } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createRemoteScreenStream } from "./stream.ts";

class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "";
  readonly sent: Array<Record<string, unknown>> = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  /** A dead connection reports nothing, as when Wi-Fi drops. */
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  end(code: number) {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
  event(value: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) }));
  }
  frame(sequence: number) {
    const message = new Uint8Array(19);
    const header = new DataView(message.buffer);
    message[0] = 1;
    header.setUint16(2, 640);
    header.setUint16(4, 360);
    header.setUint32(6, sequence);
    this.dispatchEvent(new MessageEvent("message", { data: message.buffer }));
  }
}

describe("remote screen stream", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    FakeSocket.all = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const connect = () => {
    const events = {
      onFrame: vi.fn(),
      onEvent: vi.fn(),
      onConnectedChange: vi.fn(),
      onEnd: vi.fn(),
      onFrozen: vi.fn(),
      onUnauthorized: vi.fn(),
    };
    const stream = createRemoteScreenStream(
      {
        access: {
          httpBase: "http://mac.test/api/remote-screen",
          wsBase: "ws://mac.test/api/remote-screen",
          query: { wsTicket: "ticket" },
          credentials: false,
        },
        maxWidth: 1280,
      },
      events,
    );
    return { stream, events, socket: () => FakeSocket.all.at(-1)! };
  };

  it("acks a picture only once it was drawn, and answers pulses", () => {
    const { stream, events, socket } = connect();
    expect(socket().url).toBe("ws://mac.test/api/remote-screen/ws?maxWidth=1280&wsTicket=ticket");
    socket().open();
    socket().frame(1);
    expect(events.onFrame).toHaveBeenCalledOnce();
    expect(socket().sent).toEqual([]);
    stream.drawn(1);
    socket().event({ type: "pulse", sequence: 1 });
    expect(socket().sent).toEqual([{ type: "ack", sequence: 1 }, { type: "pong" }]);
    stream.stop();
  });

  it("starts over when the server goes silent, without waiting for a close", () => {
    const { stream, events, socket } = connect();
    socket().open();
    socket().frame(1);
    vi.advanceTimersByTime(7_000);
    expect(FakeSocket.all).toHaveLength(2);
    expect(events.onConnectedChange.mock.calls).toEqual([[true], [false]]);
    socket().open();
    socket().frame(1);
    expect(events.onFrame).toHaveBeenCalledTimes(2);
    stream.stop();
  });

  it("starts over when pictures stop reaching the screen, but not on a still one", () => {
    const { stream, socket } = connect();
    socket().open();
    socket().frame(1);
    stream.drawn(1);
    for (let second = 0; second < 20; second++) {
      socket().event({ type: "pulse", sequence: 1 });
      vi.advanceTimersByTime(1_000);
    }
    expect(FakeSocket.all).toHaveLength(1);
    // The server sent picture 2, which never arrived.
    for (let second = 0; second < 9; second++) {
      socket().event({ type: "pulse", sequence: 2 });
      vi.advanceTimersByTime(1_000);
    }
    expect(FakeSocket.all).toHaveLength(2);
    stream.stop();
  });

  it("keeps a busy stream, which is always a picture behind", () => {
    const { stream, socket } = connect();
    socket().open();
    socket().frame(1);
    for (let sequence = 2; sequence < 40; sequence++) {
      socket().frame(sequence);
      stream.drawn(sequence - 1);
      vi.advanceTimersByTime(500);
    }
    expect(FakeSocket.all).toHaveLength(1);
    stream.stop();
  });

  it("reports why the server ended it, and does not fight its way back", () => {
    const { events, socket } = connect();
    socket().open();
    socket().end(RemoteScreenClose.replaced);
    vi.advanceTimersByTime(60_000);
    expect(events.onEnd).toHaveBeenCalledWith("replaced");
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("asks for fresh access when the upgrade is refused", () => {
    const { events, socket } = connect();
    socket().end(1006);
    expect(events.onUnauthorized).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
