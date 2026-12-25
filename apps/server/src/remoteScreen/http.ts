import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  AuthScreenOperateScope,
  REMOTE_SCREEN_BASE_PATH,
  RemoteScreenClose,
  RemoteScreenInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import * as RemoteScreen from "./RemoteScreen.ts";

const DEFAULT_MAX_WIDTH = 1920;
const MAX_WIDTH = 3840;

const decodeInput = Schema.decodeUnknownOption(Schema.fromJsonString(RemoteScreenInput));
const textDecoder = new TextDecoder();

// Request middleware owns tracing, including for a connection that lasts hours.
const makeHandler = Effect.fnUntraced(function* (
  remoteScreen: RemoteScreen.RemoteScreen["Service"],
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url) || request.headers.upgrade?.toLowerCase() !== "websocket") {
    return HttpServerResponse.text("Bad Request", { status: 400 });
  }
  // Only a paired client's own session passes: guest tokens are no session, and agents and linked
  // environments sign in as MCP clients, which this refuses.
  const session = yield* authenticateMediaRequest(AuthScreenOperateScope);
  const sessions = yield* SessionStore.SessionStore;
  const asked = Number(url.value.searchParams.get("maxWidth"));

  return yield* Effect.gen(function* () {
    const incoming = NodeHttpServerRequest.toIncomingMessage(request);
    // Pictures are compressed already, and a deflate queue would hide what waits to be sent.
    delete incoming.headers["sec-websocket-extensions"];
    const transport = incoming.socket;
    const socket = yield* request.upgrade;
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    const close = (code: number, reason: string) =>
      writer.write(new Socket.CloseEvent(code, reason));
    yield* Effect.raceFirst(
      remoteScreen.view({
        maxWidth:
          Number.isFinite(asked) && asked > 0
            ? Math.min(Math.round(asked), MAX_WIDTH)
            : DEFAULT_MAX_WIDTH,
        send: writer.write,
        receive: reader.pull.pipe(
          Effect.map((chunks) =>
            chunks.flatMap((chunk) =>
              Option.toArray(
                decodeInput(typeof chunk === "string" ? chunk : textDecoder.decode(chunk)),
              ),
            ),
          ),
        ),
      }),
      // Revoking the client's access ends a session it already opened.
      sessions
        .awaitInvalidation(session.sessionId, session.proofKeyThumbprint)
        .pipe(Effect.as("gone" as const)),
    ).pipe(
      Effect.flatMap((reason) =>
        reason === "gone" ? close(1012, "reconnect") : close(RemoteScreenClose[reason], reason),
      ),
      Effect.catchTags({
        RemoteScreenUnavailableError: (error) =>
          error.reason === "helper-failed"
            ? close(1011, error.reason)
            : close(
                RemoteScreenClose[error.reason === "disabled" ? "disabled" : "unavailable"],
                error.reason,
              ),
      }),
      Effect.ignore,
      Effect.onInterrupt(() => Effect.sync(() => transport.destroy())),
    );
    return HttpServerResponse.empty();
  }).pipe(Effect.scoped);
});

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const remoteScreen = yield* RemoteScreen.RemoteScreen;
    yield* router.add("GET", `${REMOTE_SCREEN_BASE_PATH}/ws`, makeHandler(remoteScreen));
  }),
);
