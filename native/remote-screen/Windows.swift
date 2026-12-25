// Adapted from Alma's computer-use/src/WindowList.swift, RemoteWindows.swift and FocusStealth.swift
// (https://github.com/yetone/alma). Copyright (c) 2025-2026 yetone. MIT License; see
// third-party-licenses.config.json.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

@_silgen_name("GetProcessForPID")
private func getProcessForPID(_ pid: pid_t, _ psn: UnsafeMutablePointer<ProcessSerialNumber>)
  -> OSStatus
@_silgen_name("SetFrontProcessWithOptions")
private func setFrontProcess(_ psn: UnsafePointer<ProcessSerialNumber>, _ options: UInt32)
  -> OSStatus
@_silgen_name("GetFrontProcess")
private func getFrontProcess(_ psn: UnsafeMutablePointer<ProcessSerialNumber>) -> OSStatus
@_silgen_name("GetProcessPID")
private func getProcessPID(_ psn: UnsafePointer<ProcessSerialNumber>, _ pid: UnsafeMutablePointer<pid_t>)
  -> OSStatus
@_silgen_name("_AXUIElementGetWindow")
private func windowID(_ element: AXUIElement, _ id: UnsafeMutablePointer<CGWindowID>) -> AXError

enum Windows {
  struct Info {
    let id: CGWindowID
    let pid: pid_t
    let layer: Int
    let bounds: CGRect
    let app: String
    let title: String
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

  /// What a person would call a window, front to back: not a menu, a panel or the desktop.
  static func list() -> [Info] {
    onScreen().filter { window in
      window.layer == 0 && window.bounds.width >= 120 && window.bounds.height >= 80
        && NSRunningApplication(processIdentifier: window.pid)?.activationPolicy == .regular
    }
  }

  /// Nil once the window is closed, minimized or hidden.
  static func find(_ id: CGWindowID) -> Info? {
    let list = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]]
    guard let window = list?.first, window[kCGWindowIsOnscreen as String] as? Bool == true else {
      return nil
    }
    return info(window)
  }

  /// The window that was accepted as being in front of `id`: a sheet or dialog of the same app.
  private static var attached: (id: CGWindowID, above: CGWindowID)?

  /// Puts the window above every other one, so that input reaches it. False when it cannot be.
  static func bringForward(_ id: CGWindowID) -> Bool {
    guard let window = find(id) else { return false }
    func above() -> Info? { list().first { $0.bounds.intersects(window.bounds) } }
    func isForward() -> Bool {
      guard isActive(window.pid), let top = above() else { return false }
      return top.id == id || (attached.map { $0.id == id && $0.above == top.id } ?? false)
    }
    if isForward() { return true }
    activate(window.pid)
    raise(window)
    let deadline = Date().addingTimeInterval(0.4)
    while !isForward(), Date() < deadline { usleep(10_000) }
    if !isForward() {
      guard isActive(window.pid), let top = above(), top.pid == window.pid else { return false }
      attached = (id, top.id)
    }
    // The app's own key window settles before input reaches it.
    usleep(30_000)
    return true
  }

  /// Whether a click at `point` reaches the app of this window.
  static func receives(_ id: CGWindowID, at point: CGPoint) -> Bool {
    guard let window = find(id) else { return false }
    return top(at: point)?.pid == window.pid
  }

  private static func raise(_ window: Info) {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(
      AXUIElementCreateApplication(window.pid), kAXWindowsAttribute as CFString, &value)
    for element in value as? [AXUIElement] ?? [] {
      var id: CGWindowID = 0
      guard windowID(element, &id) == .success, id == window.id else { continue }
      AXUIElementPerformAction(element, kAXRaiseAction as CFString)
      AXUIElementSetAttributeValue(element, kAXMainAttribute as CFString, kCFBooleanTrue)
    }
  }

  /// Asks the window server. `NSRunningApplication.isActive` can be half a second behind.
  static func isActive(_ pid: pid_t) -> Bool {
    var psn = ProcessSerialNumber()
    var front: pid_t = 0
    return getFrontProcess(&psn) == noErr && getProcessPID(&psn, &front) == noErr && front == pid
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
      id: id, pid: pid, layer: window[kCGWindowLayer as String] as? Int ?? 0, bounds: bounds,
      app: window[kCGWindowOwnerName as String] as? String ?? "",
      title: window[kCGWindowName as String] as? String ?? "")
  }
}
