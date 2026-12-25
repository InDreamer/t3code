import {
  createRemoteScreenViewer,
  type RemoteScreenViewer,
} from "@t3tools/client-runtime/remote-screen/viewer";
import type { DeviceHubAccess } from "@t3tools/client-runtime/device/hub-access";

import type { ScreenStreamConfiguration, ScreenStreamMessage } from "./screen-stream-document";

declare global {
  interface Window {
    ReactNativeWebView: { postMessage: (message: string) => void };
  }
}

function post(message: ScreenStreamMessage) {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- The native WebView bridge takes one string.
  window.ReactNativeWebView.postMessage(JSON.stringify(message));
}

let viewer: RemoteScreenViewer | null = null;
let answerAccess: ((access: DeviceHubAccess | null) => void) | null = null;

export function start({ labels, touchMode }: ScreenStreamConfiguration) {
  viewer = createRemoteScreenViewer({
    container: document.body,
    labels,
    touchMode,
    getAccess: () => {
      answerAccess?.(null);
      return new Promise((resolve) => {
        answerAccess = resolve;
        post({ type: "access" });
      });
    },
    onStatus: (status) => post({ type: "status", status }),
    onEvent: (event) => post({ type: "event", event }),
    onEnd: (reason) => post({ type: "end", reason }),
    onModifiers: (modifiers) => post({ type: "modifiers", modifiers }),
    onClipboard: (text) => post({ type: "clipboard", text }),
    onHeld: () => post({ type: "held" }),
  });
}

export function access(value: DeviceHubAccess | null) {
  answerAccess?.(value);
  answerAccess = null;
}

export type ScreenStreamCommand = {
  [Name in keyof RemoteScreenViewer]: readonly [Name, ...Parameters<RemoteScreenViewer[Name]>];
}[keyof RemoteScreenViewer];

export function command([name, ...args]: ScreenStreamCommand) {
  (viewer?.[name] as ((...args: ReadonlyArray<unknown>) => void) | undefined)?.(...args);
}
