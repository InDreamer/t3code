import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthScreenOperateScope,
  AuthTerminalOperateScope,
  RemoteScreenUnavailableError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as RemoteScreenHttp from "./http.ts";
import * as RemoteScreen from "./RemoteScreen.ts";

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-remote-screen-http-" });
const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const serve = Effect.fnUntraced(function* (view: RemoteScreen.RemoteScreen["Service"]["view"]) {
  const services = yield* HttpRouter.serve(RemoteScreenHttp.routeLayer, {
    disableListenLog: true,
  }).pipe(
    Layer.provide(Layer.mock(RemoteScreen.RemoteScreen, { view })),
    Layer.provideMerge(NodeHttpServer.layerTest),
    Layer.provideMerge(layerAuth),
    Layer.build,
  );
  const origin = HttpServer.formatAddress(
    Context.get(services, HttpServer.HttpServer).address,
  ).replace(/^http/, "ws");
  /** How a connection with `headers` ended: the refused upgrade's status, or the close code. */
  const outcome = (headers: Record<string, string>, query = "") =>
    Effect.acquireRelease(
      Effect.sync(
        () => new NodeWS.WebSocket(`${origin}/api/remote-screen/ws${query}`, { headers }),
      ),
      (socket) => Effect.sync(() => socket.terminate()),
    ).pipe(
      Effect.flatMap((socket) =>
        Effect.promise(
          () =>
            new Promise<number | undefined>((resolve, reject) => {
              socket.on("unexpected-response", (_request, response) =>
                resolve(response.statusCode),
              );
              socket.on("close", (code) => resolve(code));
              socket.on("error", reject);
            }),
        ),
      ),
    );
  return { auth: Context.get(services, EnvironmentAuth.EnvironmentAuth), outcome };
});

it.effect("only a paired client holding screen:operate gets in", () =>
  Effect.gen(function* () {
    let viewers = 0;
    const { auth, outcome } = yield* serve(() =>
      Effect.sync(() => {
        viewers += 1;
        return "stopped" as const;
      }),
    );
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

    const shell = yield* auth.issueSession({
      scopes: [AuthOrchestrationReadScope, AuthTerminalOperateScope],
    });
    expect(yield* outcome(bearer(shell.token))).toBe(403);
    // Linked environments and outside agents, at their broadest.
    const link = yield* auth.issueMcpClientSession({
      label: "Box",
      access: "full-access",
      peerLink: true,
      client: { deviceType: "bot" },
    });
    expect(yield* outcome(bearer(link.token))).toBe(401);
    // A guest link's token, in either place a client could put one.
    const guest = "share-1.c2lnbmF0dXJl";
    expect(yield* outcome(bearer(guest))).toBe(401);
    expect(yield* outcome({}, `?wsTicket=${guest}`)).toBe(401);
    expect(viewers).toBe(0);

    const phone = yield* auth.issueSession({ scopes: [AuthScreenOperateScope] });
    expect(yield* outcome(bearer(phone.token))).toBe(4410);
    expect(viewers).toBe(1);
  }),
);

it.effect("tells a viewer the screen is turned off, so it stops retrying", () =>
  Effect.gen(function* () {
    const { auth, outcome } = yield* serve(() =>
      Effect.fail(new RemoteScreenUnavailableError({ reason: "disabled" })),
    );
    const phone = yield* auth.issueSession({ scopes: [AuthScreenOperateScope] });
    expect(yield* outcome({ authorization: `Bearer ${phone.token}` })).toBe(4403);
  }),
);
