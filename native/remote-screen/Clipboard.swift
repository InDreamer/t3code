import AppKit
import Foundation

/// Text copied on either side reaches the other. Only what is copied while someone watches: what
/// was on the clipboard before is nobody's business.
enum Clipboard {
  /// Keep in step with packages/contracts/src/remoteScreenFrame.ts.
  private static let longest = 200_000

  /// `TransientPaste` borrows the clipboard, so everything that touches it takes turns here.
  static let queue = DispatchQueue(label: "t3.remote-screen.clipboard")
  private static var seen = NSPasteboard.general.changeCount
  private static var timer: DispatchSourceTimer?

  /// The current content is not news. On `queue`.
  static func markSeen() { seen = NSPasteboard.general.changeCount }

  static func watch() {
    queue.async { markSeen() }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: 0.3)
    timer.setEventHandler { poll() }
    timer.resume()
    self.timer = timer
  }

  static func set(_ text: String) {
    queue.async {
      let pasteboard = NSPasteboard.general
      pasteboard.clearContents()
      pasteboard.setString(text, forType: .string)
      markSeen()
    }
  }

  private static func poll() {
    let pasteboard = NSPasteboard.general
    guard pasteboard.changeCount != seen else { return }
    markSeen()
    guard !Permissions.screenLocked else { return }
    // Password managers mark what they copy, and ask that it is kept nowhere else.
    let secret = pasteboard.availableType(
      from: [TransientPaste.transientType, TransientPaste.concealedType])
    let text = secret == nil ? pasteboard.string(forType: .string) : nil
    let sendable = text.flatMap { $0.isEmpty || $0.utf16.count > longest ? nil : $0 }
    Output.event("clipboard", ["text": sendable ?? NSNull()])
  }
}
