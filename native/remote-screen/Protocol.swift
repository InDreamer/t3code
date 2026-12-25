import CoreGraphics
import Foundation

// The server writes one JSON command per line to stdin. The helper answers on stdout with
// length-prefixed messages: a big-endian UInt32 byte count, one kind byte, then the payload.
// Keep in step with apps/server/src/remoteScreen/RemoteScreenHelper.ts.

struct SourceRequest: Decodable {
  let kind: String
  let id: UInt32
}

struct Command: Decodable {
  let type: String
  var source: SourceRequest?
  /// `next`: the picture asked for.
  var maxWidth: Int?
  var quality: Double?
  /// `h264`, or JPEG.
  var codec: String?
  var bitrate: Int?
  var keyframe: Bool?
  /// `pointer` and `wheel`: fractions (0...1) of the picture.
  var x: Double?
  var y: Double?
  var action: String?
  var button: String?
  var clicks: Int?
  var deltaX: Double?
  var deltaY: Double?
  /// Alt 1, Control 2, Meta 4, Shift 8, as in the browser preview stream.
  var modifiers: Int?
  /// `key`: DOM `KeyboardEvent.code` and `key`.
  var code: String?
  var key: String?
  var text: String?
}

enum Codec: UInt8 {
  case jpeg = 1
  /// Annex B, in the order it was encoded.
  case h264 = 2
}

enum Output {
  private enum Kind: UInt8 {
    case event = 0
    case frame = 1
  }

  private static let queue = DispatchQueue(label: "t3.remote-screen.output")

  static func event(_ type: String, _ fields: [String: Any] = [:]) {
    var object = fields
    object["type"] = type
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    write(.event, [data])
  }

  /// Codec, flags, width, height, sequence and capture time, then the encoded picture.
  static func frame(
    _ codec: Codec, keyframe: Bool, width: Int, height: Int, sequence: UInt32, capturedAt: Date,
    data: Data
  ) {
    var header = Data([codec.rawValue, keyframe ? 1 : 0])
    header.appendBigEndian(UInt16(clamping: width))
    header.appendBigEndian(UInt16(clamping: height))
    header.appendBigEndian(sequence)
    header.appendBigEndian((capturedAt.timeIntervalSince1970 * 1000).bitPattern)
    write(.frame, [header, data])
  }

  static func log(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
  }

  private static func write(_ kind: Kind, _ parts: [Data]) {
    queue.sync {
      var message = Data()
      message.appendBigEndian(UInt32(1 + parts.reduce(0) { $0 + $1.count }))
      message.append(kind.rawValue)
      parts.forEach { message.append($0) }
      do {
        try FileHandle.standardOutput.write(contentsOf: message)
      } catch {
        // The server is gone, so nobody can release a held button later.
        RemoteInput.releaseAll()
        exit(0)
      }
    }
  }
}

extension Data {
  fileprivate mutating func appendBigEndian<T: FixedWidthInteger>(_ value: T) {
    Swift.withUnsafeBytes(of: value.bigEndian) { append(contentsOf: $0) }
  }
}
