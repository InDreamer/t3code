// @effect-diagnostics globalTimers:off globalDate:off - This browser and WebView transport runs without an Effect runtime.
import type { RemoteScreenEvent, RemoteScreenInput } from "@t3tools/contracts";
import {
  readRemoteScreenFrame,
  RemoteScreenClose,
  type RemoteScreenFrame,
} from "@t3tools/contracts/remote-screen-frame";

import { type DeviceHubAccess, withDeviceHubQuery } from "../device/hubAccess.ts";

/** The server pulses every second, so this much silence means the connection is dead. */
const SILENCE_MS = 5_000;
/** The server sent newer pictures this long ago and none was drawn: start over. */
const FROZEN_MS = 6_000;
const WATCH_INTERVAL_MS = 1_000;
const MAX_RETRY_MS = 10_000;

/** A session the server ended for a reason that retrying would not change. */
export type RemoteScreenEnd = keyof typeof RemoteScreenClose;

export interface RemoteScreenStreamEvents {
  readonly onFrame: (frame: RemoteScreenFrame) => void;
  readonly onEvent: (event: RemoteScreenEvent) => void;
  readonly onConnectedChange: (connected: boolean) => void;
  /** Pictures arrived but none reached the screen; the stream starts over. */
  readonly onFrozen: () => void;
  readonly onEnd: (reason: RemoteScreenEnd) => void;
  /** The upgrade was refused; get fresh access and start a new stream. */
  readonly onUnauthorized: () => void;
}

export interface RemoteScreenStream {
  readonly send: (input: RemoteScreenInput) => boolean;
  /** Frame `sequence` is on screen: the next one may leave the Mac. */
  readonly drawn: (sequence: number) => void;
  readonly stop: () => void;
}

const endByCode = new Map<number, RemoteScreenEnd>(
  Object.entries(RemoteScreenClose).map(([reason, code]) => [code, reason as RemoteScreenEnd]),
);

export function createRemoteScreenStream(
  target: { readonly access: DeviceHubAccess; readonly maxWidth: number },
  events: RemoteScreenStreamEvents,
): RemoteScreenStream {
  const url = withDeviceHubQuery(
    `${target.access.wsBase}/ws?maxWidth=${Math.max(1, Math.round(target.maxWidth))}`,
    target.access,
  );
  let stopped = false;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;

  let heardAt = 0;
  let sentSequence = 0;
  let drawnSequence = 0;
  let behindSince: number | null = null;

  const send = (input: RemoteScreenInput) => {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(input));
    return true;
  };

  const retry = () => {
    timer = setTimeout(connect, Math.min(500 * 2 ** failures++, MAX_RETRY_MS));
  };

  /** A dead TCP connection can take minutes to report `close`, so this does not wait for it. */
  const drop = () => {
    const dead = socket;
    socket = null;
    dead?.close();
    events.onConnectedChange(false);
    retry();
  };

  const watch = () => {
    const now = Date.now();
    if (now - heardAt > SILENCE_MS) return drop();
    if (drawnSequence >= sentSequence) behindSince = null;
    else behindSince ??= now;
    if (behindSince !== null && now - behindSince > FROZEN_MS) {
      events.onFrozen();
      return drop();
    }
    timer = setTimeout(watch, WATCH_INTERVAL_MS);
  };

  const connect = () => {
    if (stopped) return;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    socket = ws;
    let opened = false;
    heardAt = Date.now();
    sentSequence = drawnSequence = 0;
    behindSince = null;
    timer = setTimeout(() => {
      if (socket === ws && !opened) drop();
    }, MAX_RETRY_MS);
    ws.addEventListener("open", () => {
      if (socket !== ws) return;
      opened = true;
      heardAt = Date.now();
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(watch, WATCH_INTERVAL_MS);
      events.onConnectedChange(true);
    });
    ws.addEventListener("message", (message) => {
      if (socket !== ws) return;
      heardAt = Date.now();
      if (message.data instanceof ArrayBuffer) {
        const frame = readRemoteScreenFrame(new Uint8Array(message.data));
        if (frame === null) return;
        failures = 0;
        sentSequence = frame.sequence;
        events.onFrame(frame);
        return;
      }
      if (typeof message.data !== "string") return;
      const event = JSON.parse(message.data) as RemoteScreenEvent;
      if (event.type === "pulse") {
        sentSequence = event.sequence;
        send({ type: "pong" });
        return;
      }
      events.onEvent(event);
    });
    ws.addEventListener("close", (event) => {
      if (socket !== ws) return;
      socket = null;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (opened) events.onConnectedChange(false);
      const end = endByCode.get(event.code);
      if (end !== undefined) {
        stopped = true;
        events.onEnd(end);
        return;
      }
      // A refused upgrade reads as 1006 before open, for cookies and tickets alike.
      if (!opened) {
        stopped = true;
        events.onUnauthorized();
        return;
      }
      retry();
    });
    ws.addEventListener("error", () => ws.close());
  };

  connect();

  return {
    send,
    drawn: (sequence) => {
      // Decoded for the connection before this one, which counted further.
      if (sequence > sentSequence) return;
      drawnSequence = Math.max(drawnSequence, sequence);
      // A busy stream is always one picture behind; only standing still counts as frozen.
      behindSince = null;
      send({ type: "ack", sequence });
    },
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      const open = socket;
      socket = null;
      open?.close();
    },
  };
}
