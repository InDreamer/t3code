// t3-remote-screen status                                          -> one JSON line
// t3-remote-screen request <screenRecording|accessibility>         -> one JSON line
// t3-remote-screen serve    commands on stdin, events and pictures on stdout (Protocol.swift)
//
// One `serve` process belongs to one viewer. It ends when the server closes stdin.
import AppKit
import Foundation
import IOKit.pwr_mgt

func printStatus() {
  guard let data = try? JSONSerialization.data(withJSONObject: Permissions.describe()) else {
    exit(1)
  }
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}

func finish() -> Never {
  RemoteInput.releaseAll()
  TransientPaste.finish()
  exit(0)
}

func serve() -> Never {
  let capture = ScreenCapture()
  // Typing sleeps between keys, so input runs apart from the picture.
  let input = DispatchQueue(label: "t3.remote-screen.input", qos: .userInteractive)

  // A dark display has nothing to capture. Both assertions end with this process.
  var assertion: IOPMAssertionID = 0
  IOPMAssertionDeclareUserActivity(
    "T3 Code remote screen" as CFString, kIOPMUserActiveLocal, &assertion)
  IOPMAssertionCreateWithName(
    kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
    IOPMAssertionLevel(kIOPMAssertionLevelOn), "T3 Code remote screen" as CFString, &assertion)

  func handle(_ command: Command) {
    switch command.type {
    case "start":
      capture.start(command.source)
    case "next":
      capture.next(
        ScreenCapture.Request(
          maxWidth: min(max(command.maxWidth ?? 1280, 160), 3840),
          quality: command.quality ?? 0.55, video: command.codec == "h264",
          bitrate: min(max(command.bitrate ?? 4_000_000, 100_000), 50_000_000),
          keyframe: command.keyframe ?? false))
    case "pointer", "wheel", "key", "text", "clipboard":
      input.async { handleInput(command) }
    default:
      break
    }
  }

  func handleInput(_ command: Command) {
    // Unlocking the Mac from here is deliberately impossible.
    guard Permissions.accessibility, !Permissions.screenLocked else { return }
    if command.type == "clipboard" {
      if let text = command.text { Clipboard.set(text) }
      return
    }
    // Moving the pointer and letting go need nothing in front.
    if let window = capture.window, command.action != "move", command.action != "up",
      !Windows.bringForward(window)
    {
      return
    }
    switch command.type {
    case "pointer":
      guard let point = capture.point(x: command.x ?? .nan, y: command.y ?? .nan) else { return }
      // Something else may float above the one window the viewer sees. It must not take the click.
      if command.action == "down", let window = capture.window, !Windows.receives(window, at: point)
      {
        return
      }
      RemoteInput.pointer(
        action: command.action ?? "", button: command.button, clicks: command.clicks,
        modifiers: command.modifiers, at: point)
    case "wheel":
      guard let point = capture.point(x: command.x ?? .nan, y: command.y ?? .nan) else { return }
      if let window = capture.window, !Windows.receives(window, at: point) { return }
      RemoteInput.wheel(
        deltaX: command.deltaX ?? 0, deltaY: command.deltaY ?? 0, modifiers: command.modifiers,
        at: point)
    case "key":
      RemoteInput.key(
        action: command.action ?? "", code: command.code ?? "", character: command.key,
        modifiers: command.modifiers)
    default:
      if let text = command.text { RemoteInput.text(text) }
    }
  }

  Output.event("permission", Permissions.describe())
  capture.open()
  NotificationCenter.default.addObserver(
    forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
  ) { _ in capture.displaysChanged() }
  Clipboard.watch()
  let timer = Timer(timeInterval: 1, repeats: true) { _ in capture.tick() }
  RunLoop.main.add(timer, forMode: .common)

  Thread.detachNewThread {
    let decoder = JSONDecoder()
    while let line = readLine() {
      if let command = try? decoder.decode(Command.self, from: Data(line.utf8)) { handle(command) }
    }
    // Let queued input finish, so a press that was already sent gets its release.
    input.sync {}
    finish()
  }
  // Screen changes and input source changes reach a process through its application event loop.
  NSApplication.shared.setActivationPolicy(.prohibited)
  NSApplication.shared.run()
  finish()
}

signal(SIGPIPE, SIG_IGN)
let terminated = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
signal(SIGTERM, SIG_IGN)
terminated.setEventHandler { finish() }
terminated.resume()

switch Array(CommandLine.arguments.dropFirst()) {
case ["status"]:
  printStatus()
case ["request", "screenRecording"], ["request", "accessibility"]:
  exit(Permissions.request(CommandLine.arguments[2]) ? 0 : 1)
case ["serve"]:
  serve()
default:
  Output.log("Usage: t3-remote-screen status | request <permission> | serve")
  exit(64)
}
