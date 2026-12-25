import type { RemoteScreenEnd } from "@t3tools/client-runtime/remote-screen/session";
import type { RemoteScreenModifier } from "@t3tools/client-runtime/remote-screen/viewer";
import type { RemoteScreenEvent } from "@t3tools/contracts";

export interface ScreenStreamConfiguration {
  readonly touchMode: "direct" | "trackpad";
  /** Translated in React Native: the WebView cannot load the catalogs. */
  readonly labels: { readonly screen: string; readonly keyboard: string };
}

export type ScreenStreamMessage =
  /** Answered with `T3ScreenStream.access`. */
  | { readonly type: "access" }
  | { readonly type: "status"; readonly status: "connecting" | "live" }
  | { readonly type: "event"; readonly event: RemoteScreenEvent }
  | { readonly type: "end"; readonly reason: RemoteScreenEnd }
  | { readonly type: "modifiers"; readonly modifiers: ReadonlyArray<RemoteScreenModifier> }
  | { readonly type: "clipboard"; readonly text: string }
  | { readonly type: "held" };

export function screenStreamDocument(configuration: ScreenStreamConfiguration, script: string) {
  const safeConfiguration = JSON.stringify(configuration).replace(/</g, "\\u003c");
  const safeScript = script.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
  html, body { height: 100%; margin: 0; overflow: hidden; background: #000; }
  body { position: fixed; inset: 0; }
</style></head><body><script>${safeScript}</script><script>T3ScreenStream.start(${safeConfiguration})</script></body></html>`;
}
