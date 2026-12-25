// Adapted from Alma's computer-use/src/RemoteControl.swift (https://github.com/yetone/alma).
// Copyright (c) 2025-2026 yetone. MIT License; see third-party-licenses.config.json.
import AppKit
import Carbon
import CoreGraphics
import Foundation

/// The mouse and keyboard of the person watching. Events go through the global HID tap and move
/// the real pointer, so they land where the same action at the Mac would.
enum RemoteInput {
  private enum Button: String {
    case left, right, middle

    var cgButton: CGMouseButton {
      switch self {
      case .left: return .left
      case .right: return .right
      case .middle: return .center
      }
    }
    var down: CGEventType {
      switch self {
      case .left: return .leftMouseDown
      case .right: return .rightMouseDown
      case .middle: return .otherMouseDown
      }
    }
    var up: CGEventType {
      switch self {
      case .left: return .leftMouseUp
      case .right: return .rightMouseUp
      case .middle: return .otherMouseUp
      }
    }
    var dragged: CGEventType {
      switch self {
      case .left: return .leftMouseDragged
      case .right: return .rightMouseDragged
      case .middle: return .otherMouseDragged
      }
    }
  }

  private static let lock = NSRecursiveLock()
  private static var lastPoint = CGPoint.zero
  private static var heldButton: (button: Button, clicks: Int64)?
  private static var heldKeys: [String: CGKeyCode] = [:]

  /// Everything still down goes up: the viewer left, or the screen locked.
  static func releaseAll() {
    lock.lock()
    defer { lock.unlock() }
    if let held = heldButton {
      heldButton = nil
      mouse(held.button.up, held.button, at: lastPoint, clicks: held.clicks, flags: [])
    }
    for keyCode in heldKeys.values { key(keyCode, down: false, flags: []) }
    heldKeys = [:]
  }

  // MARK: - Pointer

  static func pointer(
    action: String, button name: String?, clicks: Int?, modifiers: Int?, at point: CGPoint
  ) {
    lock.lock()
    defer { lock.unlock() }
    let button = Button(rawValue: name ?? "left") ?? .left
    let clicks = Int64(min(max(clicks ?? 1, 1), 3))
    let flags = eventFlags(modifiers)
    switch action {
    case "move":
      move(to: point, flags: flags)
    case "down":
      // A press whose release never came would swallow this one.
      if let held = heldButton {
        heldButton = nil
        mouse(held.button.up, held.button, at: lastPoint, clicks: held.clicks, flags: [])
      }
      activateApp(under: point)
      move(to: point, flags: flags)
      mouse(button.down, button, at: point, clicks: clicks, flags: flags)
      heldButton = (button, clicks)
    case "up":
      guard let held = heldButton else { return }
      move(to: point, flags: flags)
      heldButton = nil
      mouse(held.button.up, held.button, at: point, clicks: held.clicks, flags: flags)
    default:
      break
    }
  }

  /// Deltas are points in the DOM's direction: positive shows what is further down.
  static func wheel(deltaX: Double, deltaY: Double, modifiers: Int?, at point: CGPoint) {
    lock.lock()
    defer { lock.unlock() }
    if heldButton == nil, hypot(point.x - lastPoint.x, point.y - lastPoint.y) > 1 {
      move(to: point, flags: [])
    }
    guard
      let event = CGEvent(
        scrollWheelEvent2Source: source(), units: .pixel, wheelCount: 2,
        wheel1: Int32(clamping: Int((-deltaY).rounded())),
        wheel2: Int32(clamping: Int((-deltaX).rounded())), wheel3: 0)
    else { return }
    event.location = point
    event.flags = eventFlags(modifiers)
    // Apps scroll by the pixel, without acceleration, for a trackpad-style event.
    event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
    // Mouse utilities such as Mos smooth and reverse wheels, but leave trackpads alone. They tell
    // the two apart by this count.
    event.setIntegerValueField(.scrollWheelEventScrollCount, value: 1)
    event.post(tap: .cghidEventTap)
  }

  private static func move(to point: CGPoint, flags: CGEventFlags) {
    // A release where the press was must not read as a drag.
    if heldButton != nil, point == lastPoint { return }
    if let held = heldButton {
      mouse(held.button.dragged, held.button, at: point, clicks: held.clicks, flags: flags)
    } else {
      mouse(.mouseMoved, .left, at: point, clicks: nil, flags: flags)
    }
    lastPoint = point
  }

  private static func mouse(
    _ type: CGEventType, _ button: Button, at point: CGPoint, clicks: Int64?, flags: CGEventFlags
  ) {
    guard
      let event = CGEvent(
        mouseEventSource: source(), mouseType: type, mouseCursorPosition: point,
        mouseButton: button.cgButton)
    else { return }
    event.flags = flags
    if let clicks { event.setIntegerValueField(.mouseEventClickState, value: clicks) }
    event.post(tap: .cghidEventTap)
  }

  /// A Mac takes the first click on another app's window as "come forward", and most views never
  /// see it. From a phone that is a tap that did nothing, so the app comes forward first.
  private static func activateApp(under point: CGPoint) {
    guard let window = Windows.top(at: point), window.layer == 0,
      let app = NSRunningApplication(processIdentifier: window.pid), !app.isActive
    else { return }
    Windows.activate(window.pid)
    let deadline = Date().addingTimeInterval(0.3)
    while !app.isActive, Date() < deadline { usleep(5_000) }
    // The app's own key window and first responder settle before the press reaches it.
    usleep(30_000)
  }

  // MARK: - Keyboard

  /// One key of a physical keyboard. A shortcut goes out whole on its press, with its modifiers
  /// really held, so a lost release cannot leave Command down.
  static func key(action: String, code: String, character: String?, modifiers: Int?) {
    lock.lock()
    defer { lock.unlock() }
    guard action == "down" else {
      if let keyCode = heldKeys.removeValue(forKey: code) {
        key(keyCode, down: false, flags: eventFlags(modifiers))
      }
      return
    }
    let flags = eventFlags(modifiers)
    let printable = character.flatMap { $0.count == 1 ? $0 : nil }
    // Command-A is the key that types "a" on this Mac's layout, not the one in that position on
    // the viewer's keyboard: on AZERTY those are A and Q.
    let typed = printable.flatMap { KeyboardLayout.keyPresses(for: $0.lowercased())[0] }
    guard let keyCode = typed?.keyCode ?? keyCodesByDomCode[code] else {
      if let printable, flags.isDisjoint(with: [.maskCommand, .maskControl]) { text(printable) }
      return
    }
    if !flags.isDisjoint(with: [.maskCommand, .maskControl]) {
      press(keyCode, holding: flags)
      return
    }
    heldKeys[code] = keyCode
    key(keyCode, down: true, flags: flags, characters: printable)
  }

  /// Text the viewer's own keyboard already composed.
  static func text(_ text: String) {
    lock.lock()
    defer { lock.unlock() }
    // An input method on the Mac would compose it a second time: "ls" turns into candidates.
    // Secure fields turn input methods off, and a password must not reach the clipboard.
    if KeyboardLayout.inputMethodActive(), !IsSecureEventInputEnabled() {
      TransientPaste.paste(text)
      return
    }
    for (character, press) in zip(text, KeyboardLayout.keyPresses(for: text)) {
      let characters = press?.keyCode == CGKeyCode(kVK_Return) ? nil : String(character)
      let keyCode = press?.keyCode ?? 0
      let flags = press?.flags ?? []
      key(keyCode, down: true, flags: flags, characters: characters)
      key(keyCode, down: false, flags: flags, characters: characters)
      usleep(3_000)
    }
  }

  private static let modifierKeys: [(flag: CGEventFlags, keyCode: Int)] = [
    (.maskCommand, kVK_Command), (.maskControl, kVK_Control), (.maskAlternate, kVK_Option),
    (.maskShift, kVK_Shift),
  ]

  static func press(_ keyCode: CGKeyCode, holding flags: CGEventFlags) {
    lock.lock()
    defer { lock.unlock() }
    var held: CGEventFlags = []
    let modifiers = modifierKeys.filter { flags.contains($0.flag) }
    for modifier in modifiers {
      held.insert(modifier.flag)
      key(CGKeyCode(modifier.keyCode), down: true, flags: held)
    }
    key(keyCode, down: true, flags: held)
    key(keyCode, down: false, flags: held)
    for modifier in modifiers.reversed() {
      held.remove(modifier.flag)
      key(CGKeyCode(modifier.keyCode), down: false, flags: held)
    }
  }

  private static func key(
    _ keyCode: CGKeyCode, down: Bool, flags: CGEventFlags, characters: String? = nil
  ) {
    guard let event = CGEvent(keyboardEventSource: source(), virtualKey: keyCode, keyDown: down)
    else { return }
    // Always stated: a new event inherits whatever modifiers the session last saw. Arrow and
    // function keys carry the flags the system gave them.
    event.flags = event.flags.intersection([.maskSecondaryFn, .maskNumericPad]).union(flags)
    // Characters were worked out when the event was created, from that same stale state.
    if let characters {
      let utf16 = Array(characters.utf16)
      event.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
    }
    event.post(tap: .cghidEventTap)
  }

  // MARK: - Events

  private static func source() -> CGEventSource? { CGEventSource(stateID: .combinedSessionState) }

  private static func eventFlags(_ modifiers: Int?) -> CGEventFlags {
    let bits = modifiers ?? 0
    var flags: CGEventFlags = []
    if bits & 1 != 0 { flags.insert(.maskAlternate) }
    if bits & 2 != 0 { flags.insert(.maskControl) }
    if bits & 4 != 0 { flags.insert(.maskCommand) }
    if bits & 8 != 0 { flags.insert(.maskShift) }
    return flags
  }
}

/// Types text by pasting it, then gives the Mac its clipboard back.
enum TransientPaste {
  static let transientType = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
  static let concealedType = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")

  private static let queue = DispatchQueue(label: "t3.remote-screen.paste")
  private static var saved: [[NSPasteboard.PasteboardType: Data]]?
  private static var pastedChangeCount = 0
  private static var restore: DispatchWorkItem?

  static func paste(_ text: String) {
    queue.sync {
      let pasteboard = NSPasteboard.general
      restore?.cancel()
      if saved == nil || pasteboard.changeCount != pastedChangeCount {
        saved = (pasteboard.pasteboardItems ?? []).map { item in
          item.types.reduce(into: [:]) { copy, type in copy[type] = item.data(forType: type) }
        }
      }
      pasteboard.clearContents()
      // Clipboard managers skip these types, so typing does not fill their history.
      pasteboard.declareTypes([.string, transientType, concealedType], owner: nil)
      pasteboard.setString(text, forType: .string)
      pasteboard.setData(Data(), forType: transientType)
      pasteboard.setData(Data(), forType: concealedType)
      pastedChangeCount = pasteboard.changeCount
      RemoteInput.press(CGKeyCode(kVK_ANSI_V), holding: .maskCommand)
      // The app reads the clipboard before the next paste replaces it.
      usleep(40_000)
      let work = DispatchWorkItem { restoreClipboard() }
      restore = work
      queue.asyncAfter(deadline: .now() + 0.8, execute: work)
    }
  }

  /// Also called as the helper exits, so a viewer who leaves mid-word loses nothing.
  static func finish() {
    queue.sync {
      restore?.cancel()
      restoreClipboard()
    }
  }

  private static func restoreClipboard() {
    restore = nil
    guard let items = saved else { return }
    saved = nil
    let pasteboard = NSPasteboard.general
    // Someone copied something in the meantime; theirs stays.
    guard pasteboard.changeCount == pastedChangeCount else { return }
    pasteboard.clearContents()
    pasteboard.writeObjects(
      items.map { types in
        let item = NSPasteboardItem()
        for (type, data) in types { item.setData(data, forType: type) }
        return item
      })
  }
}
