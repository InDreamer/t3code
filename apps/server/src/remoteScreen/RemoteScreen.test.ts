import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type RemoteScreenInput,
  type ServerSettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as RemoteScreen from "./RemoteScreen.ts";
import { makeHelperMessageReader } from "./RemoteScreenHelper.ts";

const encode = (kind: 0 | 1, payload: Uint8Array) => {
  const message = Buffer.alloc(5 + payload.byteLength);
  message.writeUInt32BE(1 + payload.byteLength);
  message[4] = kind;
  message.set(payload, 5);
  return new Uint8Array(message);
};
const event = (value: object) => encode(0, Buffer.from(JSON.stringify(value)));
const frame = (sequence: number, codec: "jpeg" | "h264" = "jpeg") => {
  const payload = Buffer.alloc(19);
  payload.writeUInt8(codec === "h264" ? 2 : 1, 0);
  payload.writeUInt16BE(1920, 2);
  payload.writeUInt16BE(1080, 4);
  payload.writeUInt32BE(sequence, 6);
  return encode(1, payload);
};

/** A helper whose stdin and stdout the test holds. */
const makeHelper = Effect.gen(function* () {
  const commands = yield* Queue.unbounded<Record<string, unknown>>();
  const output = yield* Queue.unbounded<Uint8Array>();
  const ended = yield* Deferred.make<void>();
  yield* Effect.addFinalizer(() => Deferred.succeed(ended, undefined));
  const handle = ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.never,
    isRunning: Effect.succeed(true),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.forEach((chunk: Uint8Array) =>
      Queue.offerAll(
        commands,
        Buffer.from(chunk)
          .toString()
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      ),
    ),
    stdout: Stream.fromQueue(output),
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
  return { commands, output, ended, handle };
});

const setup = Effect.fnUntraced(function* (enableRemoteScreen = true) {
  const helpers = yield* Queue.unbounded<Effect.Success<typeof makeHelper>>();
  const settings: ServerSettings = { ...DEFAULT_SERVER_SETTINGS, enableRemoteScreen };
  const changes = yield* PubSub.unbounded<ServerSettings>();
  const context = yield* RemoteScreen.layer.pipe(
    Layer.provide([
      Layer.mock(ServerSettingsService, {
        getSettings: Effect.succeed(settings),
        subscribeChanges: PubSub.subscribe(changes).pipe(Effect.map(Stream.fromSubscription)),
      }),
      Layer.effect(
        ServerConfig.ServerConfig,
        ServerConfig.ServerConfig.pipe(
          Effect.map((config) => ({ ...config, remoteScreenHelperPath: import.meta.filename })),
        ),
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-remote-screen-" }))),
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          makeHelper.pipe(
            Effect.tap((helper) => Queue.offer(helpers, helper)),
            Effect.map((helper) => helper.handle),
          ),
        ),
      ),
    ]),
    Layer.provide(NodeServices.layer),
    Layer.build,
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.KernelRelease, "25.0.0"),
  );
  const screen = Context.get(context, RemoteScreen.RemoteScreen);
  /** Starts a viewer; `inputs` is what it sends and `sent` what it gets. */
  const connect = Effect.gen(function* () {
    const inputs = yield* Queue.unbounded<RemoteScreenInput>();
    const sent = yield* Queue.unbounded<string | Uint8Array>();
    const session = yield* screen
      .view({
        maxWidth: 1000,
        receive: Queue.take(inputs).pipe(Effect.map((input) => [input])),
        send: (message) => Queue.offer(sent, message),
      })
      .pipe(Effect.forkScoped);
    const helper = yield* Queue.take(helpers);
    return { inputs, sent, session, helper };
  });
  return { screen, connect, settings, changes };
});

describe("RemoteScreen", () => {
  it.effect("asks for a picture only as earlier ones are drawn", () =>
    Effect.gen(function* () {
      const { connect } = yield* setup();
      const { helper, inputs, sent } = yield* connect;
      expect(yield* Queue.take(helper.commands)).toEqual({ type: "start" });
      const next = { type: "next", maxWidth: 1000, quality: 0.6 };
      expect(yield* Queue.take(helper.commands)).toEqual(next);

      yield* Queue.offer(helper.output, frame(1));
      expect(yield* Queue.take(sent)).toBeInstanceOf(Uint8Array);
      expect(yield* Queue.take(helper.commands)).toEqual(next);
      yield* Queue.offer(helper.output, frame(2));
      yield* Queue.take(sent);
      // Two are on their way. The third waits for an ack, and input passes it.
      yield* Queue.offer(inputs, { type: "text", text: "hi" });
      expect(yield* Queue.take(helper.commands)).toEqual({ type: "text", text: "hi" });
      yield* Queue.offer(inputs, { type: "ack", sequence: 2 });
      expect(yield* Queue.take(helper.commands)).toEqual(next);
    }),
  );

  it.effect("sends video on request, starting it over with a keyframe each time", () =>
    Effect.gen(function* () {
      const { connect } = yield* setup();
      const { helper, inputs } = yield* connect;
      yield* Queue.take(helper.commands);
      yield* Queue.take(helper.commands);
      const next = {
        type: "next",
        maxWidth: 1000,
        quality: 0.6,
        codec: "h264",
        bitrate: 8_000_000,
      };
      yield* Queue.offer(inputs, { type: "codec", codec: "h264" });
      expect(yield* Queue.take(helper.commands)).toEqual({ ...next, keyframe: true });
      yield* Queue.offer(helper.output, frame(1, "h264"));
      expect(yield* Queue.take(helper.commands)).toEqual({ ...next, keyframe: false });
      yield* Queue.offer(inputs, { type: "codec", codec: "h264" });
      expect(yield* Queue.take(helper.commands)).toEqual({ ...next, keyframe: true });
      yield* Queue.offer(inputs, { type: "codec", codec: "jpeg" });
      expect(yield* Queue.take(helper.commands)).toEqual({
        type: "next",
        maxWidth: 1000,
        quality: 0.6,
      });
    }),
  );

  it.effect("a new viewer replaces the current one, once its helper is gone", () =>
    Effect.gen(function* () {
      const { connect } = yield* setup();
      const first = yield* connect;
      const second = yield* connect;
      // Two helpers at once would interrupt each other's capture.
      expect(yield* Deferred.isDone(first.helper.ended)).toBe(true);
      expect(yield* Fiber.join(first.session)).toBe("replaced");
      yield* Queue.offer(second.helper.output, event({ type: "pulse", sequence: 0 }));
      expect(yield* Queue.take(second.sent)).toBe('{"type":"pulse","sequence":0}');
    }),
  );

  it.effect("ends a session when the setting turns off or someone at the Mac stops it", () =>
    Effect.gen(function* () {
      const { connect, changes, settings } = yield* setup();
      const first = yield* connect;
      yield* PubSub.publish(changes, { ...settings, enableRemoteScreen: false });
      expect(yield* Fiber.join(first.session)).toBe("disabled");

      const second = yield* connect;
      yield* Queue.offer(second.helper.output, event({ type: "stopped" }));
      expect(yield* Fiber.join(second.session)).toBe("stopped");
    }),
  );

  it.effect("drops a viewer that stopped answering, so no button stays held", () =>
    Effect.gen(function* () {
      const { connect } = yield* setup();
      const { helper, inputs, sent, session } = yield* connect;
      yield* TestClock.adjust("9 seconds");
      yield* Queue.offer(inputs, { type: "pong" });
      yield* TestClock.adjust("9 seconds");
      yield* Queue.offer(helper.output, event({ type: "pulse", sequence: 0 }));
      yield* Queue.take(sent);
      yield* TestClock.adjust("2 seconds");
      yield* Queue.offer(helper.output, event({ type: "pulse", sequence: 0 }));
      expect(yield* Fiber.join(session)).toBe("gone");
      yield* Deferred.await(helper.ended);
    }),
  );

  it.effect("starts nothing while it is off", () =>
    Effect.gen(function* () {
      const { screen } = yield* setup(false);
      const viewer = { maxWidth: 1000, receive: Effect.never, send: () => Effect.void };
      for (const use of [
        screen.view(viewer).pipe(Effect.asVoid),
        screen.status.pipe(Effect.asVoid),
        screen.requestPermission("accessibility").pipe(Effect.asVoid),
      ]) {
        expect(yield* Effect.flip(use)).toMatchObject({ reason: "disabled" });
      }
    }),
  );
});

it("reads helper messages split anywhere", () => {
  const bytes = Buffer.concat([event({ type: "pulse", sequence: 7 }), frame(8), frame(9)]);
  for (const size of [1, 3, 40, bytes.byteLength]) {
    const read = makeHelperMessageReader();
    const messages = [];
    for (let offset = 0; offset < bytes.byteLength; offset += size) {
      messages.push(...read(new Uint8Array(bytes.subarray(offset, offset + size))));
    }
    expect(messages).toMatchObject([
      { type: "event", json: '{"type":"pulse","sequence":7}' },
      { type: "frame" },
      { type: "frame" },
    ]);
  }
});
