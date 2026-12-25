import {
  RemoteScreenEvent,
  type RemoteScreenInput,
  type RemoteScreenPermission,
  RemoteScreenPermissions,
  RemoteScreenUnavailableError,
  readRemoteScreenFrame,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { SocketError } from "effect/socket/Socket";

import * as ServerSettings from "../serverSettings.ts";
import { type FlowTier, FrameFlow } from "./frameFlow.ts";
import { makeHelperMessageReader, resolveRemoteScreenHelper } from "./RemoteScreenHelper.ts";

const STATUS_TIMEOUT = Duration.seconds(10);
/** A viewer answers a pulse every second. One this quiet is gone, whatever its socket says. */
const VIEWER_SILENCE_MS = 10_000;
/** Longer than it takes to kill a helper that ignores SIGTERM. */
const HELPER_EXIT_TIMEOUT = Duration.seconds(4);

/** Why a viewer's session ended. `gone`: it left, or the helper did. */
export type RemoteScreenEnd = "disabled" | "replaced" | "stopped" | "gone";

export interface RemoteScreenViewer {
  /** The widest picture worth sending, in pixels. */
  readonly maxWidth: number;
  /** The next inputs. Fails, or is interrupted, when the viewer leaves. */
  readonly receive: Effect.Effect<ReadonlyArray<RemoteScreenInput>, SocketError>;
  readonly send: (message: string | Uint8Array) => Effect.Effect<void, SocketError>;
}

export class RemoteScreen extends Context.Service<
  RemoteScreen,
  {
    readonly status: Effect.Effect<RemoteScreenPermissions, RemoteScreenUnavailableError>;
    /** Has macOS ask on the host's own screen, and opens the pane where a person answers. */
    readonly requestPermission: (
      permission: RemoteScreenPermission,
    ) => Effect.Effect<RemoteScreenPermissions, RemoteScreenUnavailableError>;
    /**
     * Shows the screen to one viewer until the session ends. A later viewer replaces the current
     * one. Agents have no way in on purpose: this control bypasses every approval they need.
     */
    readonly view: (
      viewer: RemoteScreenViewer,
    ) => Effect.Effect<RemoteScreenEnd, RemoteScreenUnavailableError>;
  }
>()("t3/remoteScreen/RemoteScreen") {}

const decodePermissions = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RemoteScreenPermissions),
);
const HelperEvent = Schema.Union([
  ...RemoteScreenEvent.members,
  Schema.Struct({ type: Schema.Literal("stopped") }),
]);
const decodeHelperEvent = Schema.decodeUnknownOption(Schema.fromJsonString(HelperEvent));

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const helperPath = yield* resolveRemoteScreenHelper();
  const current = yield* Ref.make<{
    readonly ended: Deferred.Deferred<RemoteScreenEnd>;
    readonly helperGone: Deferred.Deferred<void>;
  } | null>(null);

  // Unreadable settings fail closed.
  const enabled = settings.getSettings.pipe(
    Effect.map((value) => value.enableRemoteScreen),
    Effect.orElseSucceed(() => false),
  );

  const helper = Effect.gen(function* () {
    if (Option.isNone(helperPath)) {
      return yield* new RemoteScreenUnavailableError({ reason: "helper-missing" });
    }
    if (!(yield* enabled)) return yield* new RemoteScreenUnavailableError({ reason: "disabled" });
    return helperPath.value;
  });

  const helperFailed = Effect.fnUntraced(function* (cause: unknown) {
    yield* Effect.logWarning("remote screen helper failed", { cause });
    return yield* new RemoteScreenUnavailableError({ reason: "helper-failed" });
  });

  const run = (executable: string, args: ReadonlyArray<string>) =>
    spawner
      .string(ChildProcess.make(executable, args, { stdin: "ignore" }))
      .pipe(Effect.timeout(STATUS_TIMEOUT));

  const readStatus = (executable: string) =>
    run(executable, ["status"]).pipe(Effect.flatMap(decodePermissions), Effect.catch(helperFailed));

  const status = helper.pipe(Effect.flatMap(readStatus), Effect.withSpan("RemoteScreen.status"));

  const requestPermission: RemoteScreen["Service"]["requestPermission"] = Effect.fn(
    "RemoteScreen.requestPermission",
  )(function* (permission) {
    const executable = yield* helper;
    yield* run(executable, ["request", permission]).pipe(Effect.catch(helperFailed));
    return yield* readStatus(executable);
  });

  const view: RemoteScreen["Service"]["view"] = Effect.fn("RemoteScreen.view")(function* (viewer) {
    // Subscribed before the setting is read, so turning it off in between is not missed.
    const changes = yield* settings.subscribeChanges;
    const executable = yield* helper;
    const ended = yield* Deferred.make<RemoteScreenEnd>();
    const end = (reason: RemoteScreenEnd) => Deferred.succeed(ended, reason);
    const helperGone = yield* Deferred.make<void>();
    // Runs last, after the helper below is gone.
    yield* Effect.addFinalizer(() => Deferred.succeed(helperGone, undefined));
    const previous = yield* Ref.getAndSet(current, { ended, helperGone });
    if (previous !== null) {
      yield* Deferred.succeed(previous.ended, "replaced");
      // macOS lets one of our helpers capture at a time. Two keep interrupting each other.
      yield* Deferred.await(previous.helperGone).pipe(Effect.timeoutOption(HELPER_EXIT_TIMEOUT));
    }

    // Its stdin closing, or SIGTERM, makes the helper let go of every held button and key.
    const child = yield* spawner
      .spawn(
        ChildProcess.make(executable, ["serve"], {
          stdin: { stream: "pipe", endOnDone: true },
          stdout: "pipe",
          stderr: "pipe",
          killSignal: "SIGTERM",
          forceKillAfter: Duration.seconds(2),
        }),
      )
      .pipe(Effect.catch(helperFailed));
    const commands = yield* Queue.unbounded<string>();
    const command = (value: object) => Queue.offer(commands, `${JSON.stringify(value)}\n`);

    const flow = new FrameFlow();
    let requested: FlowTier | null = null;
    let needsKeyframe = true;
    let heardAt = yield* Clock.currentTimeMillis;
    // The helper keeps only the newest picture until asked, so nothing old is ever queued.
    const requestFrame = Effect.gen(function* () {
      if (!flow.canSend(yield* Clock.currentTimeMillis)) return;
      const tier = flow.tier();
      if (requested === tier) return;
      requested = tier;
      yield* command({
        type: "next",
        maxWidth: Math.min(tier.maxWidth, viewer.maxWidth),
        quality: tier.quality,
        ...(flow.video ? { codec: "h264", bitrate: tier.bitrate, keyframe: needsKeyframe } : {}),
      });
    });

    const readMessages = makeHelperMessageReader();
    const fromHelper = child.stdout.pipe(
      Stream.map(readMessages),
      Stream.runForEach((messages) =>
        Effect.forEach(
          messages,
          Effect.fnUntraced(function* (message) {
            if (message.type === "frame") {
              const frame = readRemoteScreenFrame(message.data);
              if (frame === null) return;
              requested = null;
              if (frame.codec === "h264") needsKeyframe = false;
              flow.sent(frame.sequence, message.data.byteLength, yield* Clock.currentTimeMillis);
              yield* viewer.send(message.data);
              return yield* requestFrame;
            }
            const event = decodeHelperEvent(message.json);
            if (Option.isNone(event)) {
              return yield* Effect.logWarning("remote screen helper sent an unknown event");
            }
            if (event.value.type === "stopped") return yield* end("stopped");
            yield* viewer.send(message.json);
            if (event.value.type !== "pulse") return;
            if ((yield* Clock.currentTimeMillis) - heardAt > VIEWER_SILENCE_MS) {
              return yield* end("gone");
            }
            yield* requestFrame;
          }),
          { discard: true },
        ),
      ),
    );

    const fromViewer = viewer.receive.pipe(
      Effect.flatMap((inputs) =>
        Effect.forEach(
          inputs,
          Effect.fnUntraced(function* (input) {
            heardAt = yield* Clock.currentTimeMillis;
            switch (input.type) {
              case "pong":
                return;
              case "ack":
                flow.acked(input.sequence, heardAt);
                return yield* requestFrame;
              case "codec":
                flow.video = input.codec === "h264";
                needsKeyframe = true;
                // The helper may still hold a request in the other format; this one replaces it.
                requested = null;
                return yield* requestFrame;
              case "source":
                return yield* command({ type: "start", source: input.source });
              case "pointer":
              case "wheel":
              case "key":
              case "text":
              case "clipboard":
                return yield* command(input);
            }
          }),
          { discard: true },
        ),
      ),
      Effect.forever,
    );

    yield* Effect.logInfo("remote screen viewer connected");
    yield* command({ type: "start" });
    yield* requestFrame;
    const reason = yield* Effect.raceAllFirst([
      Deferred.await(ended),
      changes.pipe(
        Stream.filter((value) => !value.enableRemoteScreen),
        Stream.runHead,
        Effect.flatMap((change) =>
          Option.isSome(change) ? Effect.succeed("disabled" as const) : Effect.never,
        ),
      ),
      fromHelper.pipe(Effect.as("gone" as const)),
      fromViewer,
      Stream.fromQueue(commands).pipe(
        Stream.encodeText,
        Stream.run(child.stdin),
        Effect.andThen(Effect.never),
      ),
      child.stderr.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => Effect.logInfo("remote screen helper", { line })),
        Effect.andThen(Effect.never),
      ),
    ]).pipe(Effect.orElseSucceed(() => "gone" as const));
    yield* Ref.update(current, (value) => (value?.ended === ended ? null : value));
    yield* Effect.logInfo("remote screen viewer left", { reason, ...flow.summary() });
    return reason;
  }, Effect.scoped);

  return RemoteScreen.of({ status, requestPermission, view });
});

export const layer = Layer.effect(RemoteScreen, make);
