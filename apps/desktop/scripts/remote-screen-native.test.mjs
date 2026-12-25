import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll, describe, expect, it } from "vite-plus/test";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The Swift helper only builds on an actual Mac.
const hostPlatform = process.platform;

// Compiled while the file loads: a Swift build has no place in a hook's time limit.
const directory =
  hostPlatform === "darwin"
    ? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-remote-screen-test-"))
    : "";
const helper = NodePath.join(directory, "resources", "remote-screen", "t3-remote-screen");
if (directory) {
  NodeChildProcess.execFileSync(process.execPath, [
    NodeURL.fileURLToPath(new URL("./build-remote-screen.mjs", import.meta.url)),
    "--output",
    helper,
  ]);
}

describe.skipIf(!directory)("remote screen helper", () => {
  afterAll(() => {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  });

  it("is signed under its own identifier, so macOS recognises it after a rebuild", () => {
    NodeChildProcess.execFileSync("codesign", ["--verify", "--strict", helper]);
    const signature = NodeChildProcess.spawnSync("codesign", ["-dv", helper], { encoding: "utf8" });
    expect(signature.stderr).toContain("Identifier=com.t3tools.t3code.remote-screen");
  });

  it("reports permissions and displays, survives bad input, and ends with its viewer", () => {
    const result = NodeChildProcess.spawnSync(helper, ["serve"], {
      input: 'not json\n{"type":"unknown"}\n{"type":"pointer","action":"down"}\n',
    });
    expect(result.status).toBe(0);
    const events = [];
    for (let offset = 0; offset < result.stdout.length;) {
      const length = result.stdout.readUInt32BE(offset);
      expect(result.stdout[offset + 4]).toBe(0);
      events.push(JSON.parse(result.stdout.toString("utf8", offset + 5, offset + 4 + length)));
      offset += 4 + length;
    }
    expect(events.slice(0, 2)).toEqual([
      {
        type: "permission",
        screenRecording: expect.any(Boolean),
        accessibility: expect.any(Boolean),
        locked: expect.any(Boolean),
        app: expect.anything(),
      },
      { type: "sources", displays: expect.any(Array), windows: expect.any(Array) },
    ]);
    expect(NodeChildProcess.spawnSync(helper, []).status).toBe(64);
  });
});
