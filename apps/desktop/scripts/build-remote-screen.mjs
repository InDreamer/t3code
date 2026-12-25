import * as NodeChildProcess from "node:child_process";

import { buildSwiftHelper } from "./swift-helper.mjs";

const IDENTIFIER = "com.t3tools.t3code.remote-screen";

/**
 * A development certificate gives the helper the same identity after every rebuild, so macOS keeps
 * what a person allowed it. Release packaging signs over this with the app's own certificate.
 */
function developmentIdentity() {
  const identities = NodeChildProcess.execFileSync(
    "security",
    ["find-identity", "-v", "-p", "codesigning"],
    { encoding: "utf8" },
  );
  return /\b([0-9A-F]{40}) "Apple Development: /.exec(identities)?.[1];
}

buildSwiftHelper({
  name: "remote screen",
  directory: "remote-screen",
  binary: "t3-remote-screen",
  minimumMacOS: "14.0",
  requirement: "Xcode 16 or later",
  withoutIt: "viewing and controlling this Mac's screen",
  sign: (file) => {
    const sign = (identity) =>
      NodeChildProcess.execFileSync(
        "codesign",
        ["--force", "--options", "runtime", "--identifier", IDENTIFIER, "--sign", identity, file],
        // A locked keychain asks for its password in a window; nobody may be there to answer.
        { stdio: "pipe", timeout: 30_000 },
      );
    const identity = developmentIdentity();
    if (identity !== undefined) {
      try {
        sign(identity);
        return;
      } catch (cause) {
        console.warn("Could not use the Apple Development certificate; signing ad hoc.", cause);
      }
    }
    sign("-");
  },
});
