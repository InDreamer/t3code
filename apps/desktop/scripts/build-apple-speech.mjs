import { buildSwiftHelper } from "./swift-helper.mjs";

buildSwiftHelper({
  name: "Apple Speech",
  directory: "apple-speech",
  binary: "t3-apple-speech",
  minimumMacOS: "26.0",
  compilerArgs: ["-parse-as-library"],
  requirement: "Xcode 26 or later",
  withoutIt: "on-device Mac dictation",
});
