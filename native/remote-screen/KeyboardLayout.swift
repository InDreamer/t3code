// Adapted from Alma's computer-use/src/EventDispatch.swift (https://github.com/yetone/alma).
// Copyright (c) 2025-2026 yetone. MIT License; see third-party-licenses.config.json.
import Carbon
import CoreGraphics
import Foundation

struct KeyPress {
  let keyCode: CGKeyCode
  let flags: CGEventFlags
}

/// Finds the keys that type a character on the Mac's current layout.
enum KeyboardLayout {
  private static let modifiers: [(carbon: UInt32, flags: CGEventFlags)] = [
    (0, []),
    (UInt32(shiftKey >> 8), [.maskShift]),
    (UInt32(optionKey >> 8), [.maskAlternate]),
    (UInt32((shiftKey | optionKey) >> 8), [.maskShift, .maskAlternate]),
  ]

  /// Nil for a character the layout cannot type.
  static func keyPresses(for text: String) -> [KeyPress?] {
    guard let data = currentLayout() else { return Array(repeating: nil, count: text.count) }
    return data.withUnsafeBytes { raw in
      guard let layout = raw.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else {
        return Array(repeating: nil, count: text.count)
      }
      return text.map { keyPress(for: String($0), layout: layout) }
    }
  }

  /// True when the selected input source is an input method rather than a plain layout.
  static func inputMethodActive() -> Bool {
    onMain {
      guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
        let raw = TISGetInputSourceProperty(source, kTISPropertyInputSourceType)
      else { return false }
      let type = Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue()
      return CFEqual(type, kTISTypeKeyboardInputMode)
        || CFEqual(type, kTISTypeKeyboardInputMethodWithoutModes)
        || CFEqual(type, kTISTypeKeyboardInputMethodModeEnabled)
    }
  }

  private static func currentLayout() -> Data? {
    onMain {
      guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
        let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
      else { return nil }
      return Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
    }
  }

  /// Carbon's Text Input Source API runs on the main thread only.
  private static func onMain<T>(_ body: () -> T) -> T {
    Thread.isMainThread ? body() : DispatchQueue.main.sync(execute: body)
  }

  private static func keyPress(
    for character: String, layout: UnsafePointer<UCKeyboardLayout>
  ) -> KeyPress? {
    switch character {
    case "\n", "\r", "\r\n": return KeyPress(keyCode: CGKeyCode(kVK_Return), flags: [])
    case "\t": return KeyPress(keyCode: CGKeyCode(kVK_Tab), flags: [])
    default: break
    }
    for modifier in modifiers {
      for keyCode in CGKeyCode(0)..<CGKeyCode(128)
      where translate(keyCode, modifier.carbon, layout) == character {
        return KeyPress(keyCode: keyCode, flags: modifier.flags)
      }
    }
    return nil
  }

  private static func translate(
    _ keyCode: CGKeyCode, _ modifier: UInt32, _ layout: UnsafePointer<UCKeyboardLayout>
  ) -> String? {
    var deadKeyState: UInt32 = 0
    var length = 0
    var characters = [UniChar](repeating: 0, count: 8)
    let status = UCKeyTranslate(
      layout, UInt16(keyCode), UInt16(kUCKeyActionDisplay), modifier, UInt32(LMGetKbdType()),
      OptionBits(kUCKeyTranslateNoDeadKeysBit), &deadKeyState, characters.count, &length,
      &characters)
    guard status == noErr, length > 0 else { return nil }
    return String(utf16CodeUnits: characters, count: length)
  }
}

/// macOS virtual key codes by DOM `KeyboardEvent.code`.
let keyCodesByDomCode: [String: CGKeyCode] = {
  var codes: [String: Int] = [
    "Enter": kVK_Return, "NumpadEnter": kVK_ANSI_KeypadEnter, "Tab": kVK_Tab, "Space": kVK_Space,
    "Backspace": kVK_Delete, "Delete": kVK_ForwardDelete, "Escape": kVK_Escape,
    "ArrowLeft": kVK_LeftArrow, "ArrowRight": kVK_RightArrow, "ArrowUp": kVK_UpArrow,
    "ArrowDown": kVK_DownArrow, "Home": kVK_Home, "End": kVK_End, "PageUp": kVK_PageUp,
    "PageDown": kVK_PageDown, "Insert": kVK_Help, "CapsLock": kVK_CapsLock,
    "Minus": kVK_ANSI_Minus, "Equal": kVK_ANSI_Equal, "BracketLeft": kVK_ANSI_LeftBracket,
    "BracketRight": kVK_ANSI_RightBracket, "Backslash": kVK_ANSI_Backslash,
    "Semicolon": kVK_ANSI_Semicolon, "Quote": kVK_ANSI_Quote, "Backquote": kVK_ANSI_Grave,
    "Comma": kVK_ANSI_Comma, "Period": kVK_ANSI_Period, "Slash": kVK_ANSI_Slash,
    "IntlBackslash": kVK_ISO_Section, "NumpadDecimal": kVK_ANSI_KeypadDecimal,
    "NumpadAdd": kVK_ANSI_KeypadPlus, "NumpadSubtract": kVK_ANSI_KeypadMinus,
    "NumpadMultiply": kVK_ANSI_KeypadMultiply, "NumpadDivide": kVK_ANSI_KeypadDivide,
    "NumpadEqual": kVK_ANSI_KeypadEquals, "NumLock": kVK_ANSI_KeypadClear,
  ]
  let letters = [
    kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C, kVK_ANSI_D, kVK_ANSI_E, kVK_ANSI_F, kVK_ANSI_G,
    kVK_ANSI_H, kVK_ANSI_I, kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L, kVK_ANSI_M, kVK_ANSI_N,
    kVK_ANSI_O, kVK_ANSI_P, kVK_ANSI_Q, kVK_ANSI_R, kVK_ANSI_S, kVK_ANSI_T, kVK_ANSI_U,
    kVK_ANSI_V, kVK_ANSI_W, kVK_ANSI_X, kVK_ANSI_Y, kVK_ANSI_Z,
  ]
  for (letter, code) in zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", letters) { codes["Key\(letter)"] = code }
  let digits = [
    kVK_ANSI_0, kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6,
    kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9,
  ]
  let keypad = [
    kVK_ANSI_Keypad0, kVK_ANSI_Keypad1, kVK_ANSI_Keypad2, kVK_ANSI_Keypad3, kVK_ANSI_Keypad4,
    kVK_ANSI_Keypad5, kVK_ANSI_Keypad6, kVK_ANSI_Keypad7, kVK_ANSI_Keypad8, kVK_ANSI_Keypad9,
  ]
  for digit in 0...9 {
    codes["Digit\(digit)"] = digits[digit]
    codes["Numpad\(digit)"] = keypad[digit]
  }
  let functions = [
    kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11,
    kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20,
  ]
  for (index, code) in functions.enumerated() { codes["F\(index + 1)"] = code }
  return codes.mapValues { CGKeyCode($0) }
}()
