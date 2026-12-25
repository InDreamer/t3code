import AppKit
import CoreGraphics
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import VideoToolbox

/// Holds the newest picture of the screen and encodes it only when the server asks for one, so a
/// slow link skips pictures instead of queueing them.
final class ScreenCapture: NSObject, SCStreamOutput, SCStreamDelegate {
  private static let framesPerSecond: Int32 = 30
  /// ScreenCaptureKit reports even an unchanged screen, so silence this long is a dead stream.
  private static let silenceLimit: TimeInterval = 4
  private static let restartDelay: TimeInterval = 1

  private struct Picture {
    let pixels: CVPixelBuffer
    let capturedAt: Date
  }
  private struct Request {
    let maxWidth: Int
    let quality: Double
  }

  private let queue = DispatchQueue(label: "t3.remote-screen.capture", qos: .userInteractive)
  private var requested: SourceRequest?
  private var stream: SCStream?
  /// Rises with every start, so a slow start that was overtaken does not install its stream.
  private var generation = 0
  private var display: CGDirectDisplayID = 0
  private var pixelSize = CGSize.zero
  private var maxWidth = 1280
  private var latest: Picture?
  private var latestSent = true
  private var waiting: Request?
  private var sequence: UInt32 = 0
  private var lastSample = Date()
  private var locked = false
  /// Screen recording and accessibility, as last reported.
  private var granted = [Permissions.screenRecording, Permissions.accessibility]
  private var stopped = false

  private let boundsLock = NSLock()
  private var sourceBounds = CGRect.null

  // MARK: - Commands

  func start(_ source: SourceRequest?) {
    queue.async {
      self.requested = source
      self.stopped = false
      self.restart()
    }
  }

  func next(maxWidth: Int, quality: Double) {
    queue.async {
      self.waiting = Request(maxWidth: maxWidth, quality: quality)
      if maxWidth != self.maxWidth {
        self.maxWidth = maxWidth
        self.resize()
      }
      self.sendIfReady()
    }
  }

  /// Fractions of the picture to global points, or nil while there is nothing to point at.
  func point(x: Double, y: Double) -> CGPoint? {
    boundsLock.lock()
    defer { boundsLock.unlock() }
    guard !sourceBounds.isNull, !sourceBounds.isEmpty, x.isFinite, y.isFinite else { return nil }
    // The far edge belongs to the next display.
    return CGPoint(
      x: sourceBounds.minX + min(max(x, 0), 1) * (sourceBounds.width - 1),
      y: sourceBounds.minY + min(max(y, 0), 1) * (sourceBounds.height - 1))
  }

  /// Once a second: notices a lock, a stream that died, and tells the viewer it is still alive.
  func tick() {
    queue.async {
      // Someone may answer macOS while the viewer watches.
      let granted = [Permissions.screenRecording, Permissions.accessibility]
      if granted != self.granted {
        let mayCaptureNow = granted[0] && !self.granted[0]
        self.granted = granted
        Output.event("permission", Permissions.describe())
        if mayCaptureNow { self.restart() }
      }
      let nowLocked = Permissions.screenLocked
      if nowLocked != self.locked {
        self.locked = nowLocked
        Output.event("locked", ["locked": nowLocked])
        if nowLocked {
          RemoteInput.releaseAll()
          self.discard()
        } else {
          self.restart()
        }
      }
      if !self.locked, !self.stopped, self.stream != nil,
        Date().timeIntervalSince(self.lastSample) > Self.silenceLimit
      {
        Output.log("Screen capture went silent; restarting it.")
        self.restart()
      }
      Output.event("pulse", ["sequence": self.sequence])
    }
  }

  func displaysChanged() {
    queue.async {
      Output.event("sources", Sources.list())
      if !self.stopped, self.stream != nil { self.restart() }
    }
  }

  // MARK: - Stream

  private func discard() {
    generation += 1
    stream?.stopCapture { _ in }
    stream = nil
    latest = nil
    boundsLock.withLock { sourceBounds = .null }
  }

  private func restart() {
    discard()
    guard !locked else { return }
    guard Permissions.screenRecording else {
      Output.event("permission", Permissions.describe())
      return
    }
    let generation = self.generation
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) {
      content, error in
      self.queue.async {
        guard generation == self.generation else { return }
        guard let content, !content.displays.isEmpty else {
          Output.log("Could not list displays: \(String(describing: error))")
          self.retry()
          return
        }
        self.begin(content, generation)
      }
    }
  }

  private func begin(_ content: SCShareableContent, _ generation: Int) {
    let main = CGMainDisplayID()
    let target =
      content.displays.first { $0.displayID == requested?.id }
      ?? content.displays.first { $0.displayID == main } ?? content.displays[0]
    display = target.displayID
    let bounds = CGDisplayBounds(display)
    let mode = CGDisplayCopyDisplayMode(display)
    pixelSize = CGSize(
      width: mode?.pixelWidth ?? Int(bounds.width), height: mode?.pixelHeight ?? Int(bounds.height))
    boundsLock.withLock { sourceBounds = bounds }
    let filter = SCContentFilter(
      display: target, excludingApplications: [], exceptingWindows: [])
    let stream = SCStream(filter: filter, configuration: configuration(), delegate: self)
    do {
      try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    } catch {
      Output.log("Could not add the capture output: \(error)")
      retry()
      return
    }
    self.stream = stream
    lastSample = Date()
    stream.startCapture { error in
      guard let error else { return }
      self.queue.async {
        guard generation == self.generation else { return }
        Output.log("Could not start screen capture: \(error)")
        self.stream = nil
        self.retry()
      }
    }
    Output.event(
      "source",
      [
        "kind": "display", "id": Int(display), "width": Int(bounds.width),
        "height": Int(bounds.height),
      ])
  }

  private func retry() {
    let generation = self.generation
    queue.asyncAfter(deadline: .now() + Self.restartDelay) {
      if generation == self.generation, !self.stopped { self.restart() }
    }
  }

  private func configuration() -> SCStreamConfiguration {
    let configuration = SCStreamConfiguration()
    let scale = min(1, CGFloat(maxWidth) / max(pixelSize.width, 1))
    // Video encoders take even sizes only.
    configuration.width = max(2, Int(pixelSize.width * scale) & ~1)
    configuration.height = max(2, Int(pixelSize.height * scale) & ~1)
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: Self.framesPerSecond)
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    configuration.colorSpaceName = CGColorSpace.sRGB
    configuration.queueDepth = 4
    configuration.showsCursor = true
    return configuration
  }

  private func resize() {
    let generation = self.generation
    stream?.updateConfiguration(configuration()) { error in
      guard let error else { return }
      self.queue.async {
        guard generation == self.generation else { return }
        Output.log("Could not resize screen capture: \(error)")
        self.restart()
      }
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    queue.async {
      guard stream === self.stream else { return }
      self.stream = nil
      self.latest = nil
      if (error as? SCStreamError)?.code == .userStopped {
        // Someone at the Mac pressed Stop Sharing. Only they, or a new viewer, may start again.
        self.stopped = true
        self.boundsLock.withLock { self.sourceBounds = .null }
        RemoteInput.releaseAll()
        Output.event("stopped")
        return
      }
      Output.log("Screen capture stopped: \(error)")
      self.retry()
    }
  }

  func stream(
    _ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType
  ) {
    guard stream === self.stream else { return }
    lastSample = Date()
    guard
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]],
      let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue,
      let pixels = sample.imageBuffer
    else { return }
    latest = Picture(pixels: pixels, capturedAt: Date())
    latestSent = false
    sendIfReady()
  }

  // MARK: - Encoding

  private func sendIfReady() {
    guard let request = waiting, !latestSent, let picture = latest else { return }
    guard let data = jpeg(picture.pixels, quality: request.quality) else { return }
    waiting = nil
    latestSent = true
    sequence &+= 1
    Output.frame(
      .jpeg, keyframe: true, width: CVPixelBufferGetWidth(picture.pixels),
      height: CVPixelBufferGetHeight(picture.pixels), sequence: sequence,
      capturedAt: picture.capturedAt, data: data)
  }

  private func jpeg(_ pixels: CVPixelBuffer, quality: Double) -> Data? {
    var image: CGImage?
    VTCreateCGImageFromCVPixelBuffer(pixels, options: nil, imageOut: &image)
    let data = NSMutableData()
    guard let image,
      let destination = CGImageDestinationCreateWithData(
        data, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    let options = [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.1), 0.95)]
    CGImageDestinationAddImage(destination, image, options as CFDictionary)
    return CGImageDestinationFinalize(destination) ? data as Data : nil
  }
}

enum Sources {
  static func list() -> [String: Any] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var count: UInt32 = 0
    CGGetActiveDisplayList(UInt32(ids.count), &ids, &count)
    let names = Dictionary(
      NSScreen.screens.compactMap { screen in
        (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID)
          .map { ($0, screen.localizedName) }
      }, uniquingKeysWith: { first, _ in first })
    return [
      "displays": ids.prefix(Int(count)).map { id in
        let bounds = CGDisplayBounds(id)
        return [
          "id": Int(id), "name": names[id] ?? "", "width": Int(bounds.width),
          "height": Int(bounds.height), "main": id == CGMainDisplayID(),
        ] as [String: Any]
      }
    ]
  }
}
