import screenStreamScript from "@t3tools/mobile-screen-stream";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { Platform } from "react-native";
import { WebView } from "react-native-webview";

import { readRemoteScreenAccess } from "../../state/remote-screen";
import type { ScreenStreamCommand } from "./screen-stream.browser";
import {
  screenStreamDocument,
  type ScreenStreamConfiguration,
  type ScreenStreamMessage,
} from "./screen-stream-document";

export interface RemoteScreenRef {
  readonly command: (...command: ScreenStreamCommand) => void;
}

/** The shared viewer in a WebView. It connects, reconnects and draws by itself. */
export function RemoteScreenWebView({
  ref,
  environmentId,
  touchMode,
  onMessage,
}: {
  readonly ref: Ref<RemoteScreenRef>;
  readonly environmentId: EnvironmentId;
  readonly touchMode: ScreenStreamConfiguration["touchMode"];
  readonly onMessage: (message: Exclude<ScreenStreamMessage, { type: "access" }>) => void;
}) {
  const gt = useGT();
  const webView = useRef<WebView<object>>(null);
  const [starts, setStarts] = useState(0);
  // Later mode changes go through `command`; a new document would drop the connection.
  const [initialTouchMode] = useState(touchMode);
  const run = (call: string) => webView.current?.injectJavaScript(`${call}; true;`);
  useImperativeHandle(ref, () => ({
    command: (...command) => run(`window.T3ScreenStream?.command(${JSON.stringify(command)})`),
  }));
  // iOS stops WebViews it runs short of memory for.
  const restart = () => {
    onMessage({ type: "status", status: "connecting" });
    setStarts((current) => current + 1);
  };
  const baseUrl = Platform.OS === "android" ? "https://localhost/" : "file:///";
  return (
    <WebView<object>
      key={starts}
      ref={webView}
      source={{
        html: screenStreamDocument(
          {
            touchMode: initialTouchMode,
            labels: { screen: gt("The Mac's screen"), keyboard: gt("Type on the Mac") },
          },
          screenStreamScript,
        ),
        baseUrl,
      }}
      originWhitelist={["*"]}
      scrollEnabled={false}
      bounces={false}
      mixedContentMode="always"
      allowUniversalAccessFromFileURLs
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustContentInsets={false}
      setSupportMultipleWindows={false}
      hideKeyboardAccessoryView
      keyboardDisplayRequiresUserAction={false}
      style={{ flex: 1, backgroundColor: "black" }}
      onContentProcessDidTerminate={restart}
      onRenderProcessGone={restart}
      onShouldStartLoadWithRequest={(request) =>
        request.url === "about:blank" || request.url === baseUrl
      }
      onMessage={(event) => {
        const message = JSON.parse(event.nativeEvent.data) as ScreenStreamMessage;
        if (message.type !== "access") {
          onMessage(message);
          return;
        }
        void readRemoteScreenAccess(environmentId).then((access) =>
          run(`window.T3ScreenStream?.access(${JSON.stringify(access)})`),
        );
      }}
    />
  );
}
