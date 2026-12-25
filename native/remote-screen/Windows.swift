// Adapted from Alma's computer-use/src/WindowList.swift and FocusStealth.swift
// (https://github.com/yetone/alma). Copyright (c) 2025-2026 yetone. MIT License; see
// third-party-licenses.config.json.
import CoreGraphics
import Foundation

@_silgen_name("GetProcessForPID")
private func getProcessForPID(_ pid: pid_t, _ psn: UnsafeMutablePointer<ProcessSerialNumber>)
  -> OSStatus
@_silgen_name("SetFrontProcessWithOptions")
private func setFrontProcess(_ psn: UnsafePointer<ProcessSerialNumber>, _ options: UInt32)
  -> OSStatus

enum Windows {
  struct Info {
    let id: CGWindowID
    let pid: pid_t
    let layer: Int
    let bounds: CGRect
  }

  /// What a click at `point` hits: menus and panels before the window under them, but not the
  /// click-through sheets the Dock and Notification Center lay over a whole display.
  static func top(at point: CGPoint) -> Info? {
    var display: CGDirectDisplayID = 0
    var count: UInt32 = 0
    CGGetDisplaysWithPoint(point, 1, &display, &count)
    let screen = count > 0 ? CGDisplayBounds(display) : .null
    // The pointer itself is a window, and it is always at the point.
    let pointer = Int(CGWindowLevelForKey(.cursorWindow))
    return onScreen().first { window in
      window.layer < pointer && window.bounds.contains(point)
        && !(window.layer != 0 && !screen.isNull && window.bounds.contains(screen))
    }
  }

  /// `NSRunningApplication.activate` is ignored from a process that is not itself in front.
  static func activate(_ pid: pid_t) {
    var psn = ProcessSerialNumber()
    guard getProcessForPID(pid, &psn) == noErr else { return }
    _ = setFrontProcess(&psn, 0)
  }

  /// Front to back, without nearly transparent ones.
  private static func onScreen() -> [Info] {
    let options: CGWindowListOption = [.excludeDesktopElements, .optionOnScreenOnly]
    let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
    return list.compactMap(info)
  }

  private static func info(_ window: [String: Any]) -> Info? {
    guard let id = window[kCGWindowNumber as String] as? CGWindowID,
      let pid = window[kCGWindowOwnerPID as String] as? pid_t,
      let rect = window[kCGWindowBounds as String] as? NSDictionary,
      let bounds = CGRect(dictionaryRepresentation: rect),
      (window[kCGWindowAlpha as String] as? Double ?? 1) >= 0.05
    else { return nil }
    return Info(
      id: id, pid: pid, layer: window[kCGWindowLayer as String] as? Int ?? 0, bounds: bounds)
  }
}
