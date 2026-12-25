import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The Swift compiler targets the actual host; this script has no Effect runtime.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- These helpers need the macOS SDK.
const hostPlatform = process.platform;

// Builds a Swift command-line helper from `native/<directory>` when its sources are newer.
export function buildSwiftHelper(helper) {
  const { values } = NodeUtil.parseArgs({
    options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
  });
  // Packaging passes --output and must not ship without the helper; dev builds only lose the option.
  const required = values.output !== undefined;
  if (hostPlatform !== "darwin") {
    if (required) throw new Error(`The ${helper.name} helper can only be built on macOS.`);
    return;
  }
  const targets = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
    values.arch
  ];
  if (targets === undefined) throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  const root = NodeURL.fileURLToPath(
    new URL(`../../../native/${helper.directory}/`, import.meta.url),
  );
  const sources = NodeFS.readdirSync(root)
    .filter((file) => file.endsWith(".swift"))
    .map((file) => NodePath.join(root, file));
  const output = values.output ?? NodePath.join(root, "build", values.arch, helper.binary);
  const inputs = [...sources, NodeURL.fileURLToPath(import.meta.url), process.argv[1]];
  try {
    const builtAt = NodeFS.statSync(output).mtimeMs;
    if (inputs.every((input) => NodeFS.statSync(input).mtimeMs <= builtAt)) return;
  } catch {}
  NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
  const temporary = `${output}.${process.pid}.tmp`;
  const slices = targets.map((target) => `${temporary}.${target}`);
  try {
    targets.forEach((target, index) =>
      NodeChildProcess.execFileSync(
        "xcrun",
        [
          "swiftc",
          "-O",
          "-swift-version",
          "5",
          ...(helper.compilerArgs ?? []),
          "-target",
          `${target}-apple-macos${helper.minimumMacOS}`,
          ...sources,
          "-o",
          slices[index],
        ],
        { stdio: "inherit" },
      ),
    );
    NodeChildProcess.execFileSync("xcrun", ["lipo", "-create", ...slices, "-output", temporary], {
      stdio: "inherit",
    });
    helper.sign?.(temporary);
    NodeFS.renameSync(temporary, output);
  } catch (cause) {
    if (required)
      throw new Error(`Building the ${helper.name} helper requires ${helper.requirement}.`, {
        cause,
      });
    console.warn(
      `Skipping the ${helper.name} helper (needs ${helper.requirement}); ${helper.withoutIt} is unavailable in this build.`,
    );
  } finally {
    for (const file of [temporary, ...slices]) NodeFS.rmSync(file, { force: true });
  }
}
