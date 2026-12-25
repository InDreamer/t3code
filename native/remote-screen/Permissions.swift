import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

enum Permissions {
  static var screenRecording: Bool { CGPreflightScreenCaptureAccess() }
  static var accessibility: Bool { AXIsProcessTrusted() }

  static var screenLocked: Bool {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    return session?["CGSSessionScreenIsLocked"] as? Bool ?? false
  }

  static func describe() -> [String: Any] {
    [
      "screenRecording": screenRecording,
      "accessibility": accessibility,
      "locked": screenLocked,
      "app": responsibleAppName() ?? NSNull(),
    ]
  }

  /// Adds the app to the list in System Settings, asks where macOS still would, and opens the pane.
  static func request(_ permission: String) -> Bool {
    let pane: String
    switch permission {
    case "screenRecording":
      _ = CGRequestScreenCaptureAccess()
      pane = "Privacy_ScreenCapture"
    case "accessibility":
      let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
      _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
      pane = "Privacy_Accessibility"
    default:
      return false
    }
    let url = "x-apple.systempreferences:com.apple.preference.security?\(pane)"
    return NSWorkspace.shared.open(URL(string: url)!)
  }

  /// macOS grants a helper's permissions to the app that started it, so that is the name a
  /// person finds in System Settings.
  private static func responsibleAppName() -> String? {
    typealias ResponsiblePid = @convention(c) (pid_t) -> pid_t
    guard
      let symbol = dlsym(
        UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid")
    else { return nil }
    let pid = unsafeBitCast(symbol, to: ResponsiblePid.self)(getpid())
    guard pid > 0 else { return nil }
    if let name = NSRunningApplication(processIdentifier: pid)?.localizedName { return name }
    var path = [CChar](repeating: 0, count: 4096)
    guard proc_pidpath(pid, &path, UInt32(path.count)) > 0 else { return nil }
    return URL(fileURLWithPath: String(cString: path)).lastPathComponent
  }
}
