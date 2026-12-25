import AppKit
import CoreGraphics
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import VideoToolbox

/// Holds the newest picture of a display or window and encodes it only when the server asks for
/// one, so a slow link skips pictures instead of queueing them.
final class ScreenCapture: NSObject, SCStreamOutput, SCStreamDelegate {
  static let framesPerSecond: Int32 = 30
  /// ScreenCaptureKit reports even an unchanged screen, so silence this long is a dead stream.
  private static let silenceLimit: TimeInterval = 4
  private static let restartDelay: TimeInterval = 0.5
  /// A moving screen leaves few bits for each picture. Once it is still, this many more passes
  /// over the same one sharpen it.
  private static let sharpenings = 5
  private static let sharpenDelay: TimeInterval = 0.12

  private struct Picture {
    let pixels: CVPixelBuffer
    let capturedAt: Date
  }
  struct Request {
    let maxWidth: Int
    /// For JPEG.
    let quality: Double
    let video: Bool
    let bitrate: Int
    let keyframe: Bool
  }

  private let queue = DispatchQueue(label: "t3.remote-screen.capture", qos: .userInteractive)
  private var requested: SourceRequest?
  private var stream: SCStream?
  /// Rises with every start, so a slow start that was overtaken does not install its stream.
  private var generation = 0
  private var pixelSize = CGSize.zero
  private var maxWidth = 1280
  private var latest: Picture?
  private var latestSent = true
  private var sharpened = 0
  private var waiting: Request?
  private var encoder: VideoEncoder?
  private var encoderFailed = false
  private var sources: NSDictionary = [:]
  private var sequence: UInt32 = 0
  private var lastSample = Date()
  private var locked = false
  /// Screen recording and accessibility, as last reported.
  private var granted = [Permissions.screenRecording, Permissions.accessibility]
  /// Nothing to show until the server asks, nor after someone at the Mac pressed Stop Sharing.
  private var stopped = true

  private let boundsLock = NSLock()
  private var sourceBounds = CGRect.null
  private var shownWindow: CGWindowID?

  // MARK: - Commands

  /// What can be shown, before anything is.
  func open() { queue.sync(execute: reportSources) }

  func start(_ source: SourceRequest?) {
    queue.async {
      self.requested = source
      self.stopped = false
      self.restart()
    }
  }

  func next(_ request: Request) {
    queue.async {
      self.waiting = request
      if request.maxWidth != self.maxWidth {
        self.maxWidth = request.maxWidth
        self.resize()
      }
      // A viewer that starts over has nothing to build on, even while the screen is still.
      if request.keyframe, self.latest != nil { self.latestSent = false }
      self.sendIfReady()
    }
  }

  /// The one window shown, or nil for a whole display.
  var window: CGWindowID? { boundsLock.withLock { shownWindow } }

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

  /// Once a second: notices a lock, a stream that died, and windows that came, went or changed,
  /// and tells the viewer it is still alive.
  func tick() {
    queue.async {
      self.reportSources()
      self.followWindow()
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
      // Also when a start never came to anything: macOS drops those calls while it recovers.
      if !self.locked, !self.stopped, granted[0],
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
      self.reportSources()
      if !self.stopped { self.restart() }
    }
  }

  private func reportSources() {
    let current = Sources.list()
    guard !sources.isEqual(current) else { return }
    sources = current as NSDictionary
    Output.event("sources", current)
  }

  /// A window can move and change size, and it can go away: then its display is shown instead.
  private func followWindow() {
    guard let id = window, stream != nil else { return }
    guard let bounds = Windows.find(id)?.bounds else {
      requested = nil
      restart()
      return
    }
    let old = boundsLock.withLock {
      defer { sourceBounds = bounds }
      return sourceBounds
    }
    guard old.size != bounds.size, old.width > 0 else { return }
    let scale = pixelSize.width / old.width
    pixelSize = CGSize(width: bounds.width * scale, height: bounds.height * scale)
    resize()
    reportSource("window", id, bounds)
  }

  private func reportSource(_ kind: String, _ id: UInt32, _ bounds: CGRect) {
    Output.event(
      "source",
      [
        "kind": kind, "id": Int(id), "width": Int(bounds.width), "height": Int(bounds.height),
      ])
  }

  // MARK: - Stream

  private func discard() {
    generation += 1
    stream?.stopCapture { _ in }
    stream = nil
    latest = nil
    boundsLock.withLock {
      sourceBounds = .null
      shownWindow = nil
    }
  }

  private func restart() {
    discard()
    lastSample = Date()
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
    let window =
      requested?.kind == "window" ? content.windows.first { $0.windowID == requested?.id } : nil
    let filter: SCContentFilter
    let bounds: CGRect
    let source: (kind: String, id: UInt32)
    if let window {
      filter = SCContentFilter(desktopIndependentWindow: window)
      bounds = window.frame
      let scale = CGFloat(filter.pointPixelScale)
      pixelSize = CGSize(width: bounds.width * scale, height: bounds.height * scale)
      source = ("window", window.windowID)
    } else {
      let main = CGMainDisplayID()
      let display =
        content.displays.first { requested?.kind == "display" && $0.displayID == requested?.id }
        ?? content.displays.first { $0.displayID == main } ?? content.displays[0]
      filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
      bounds = CGDisplayBounds(display.displayID)
      let mode = CGDisplayCopyDisplayMode(display.displayID)
      pixelSize = CGSize(
        width: mode?.pixelWidth ?? Int(bounds.width),
        height: mode?.pixelHeight ?? Int(bounds.height))
      source = ("display", display.displayID)
    }
    boundsLock.withLock {
      sourceBounds = bounds
      shownWindow = window?.windowID
    }
    let configuration = self.configuration()
    let size = (width: configuration.width, height: configuration.height)
    let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
    do {
      try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    } catch {
      Output.log("Could not add the capture output: \(error)")
      retry()
      return
    }
    self.stream = stream
    stream.startCapture { error in
      guard let error else { return }
      self.queue.async {
        guard generation == self.generation else { return }
        Output.log("Could not start screen capture: \(error)")
        self.stream = nil
        self.retry()
      }
    }
    reportSource(source.kind, source.id, bounds)
    // Getting an encoder can take longer than the first picture does.
    if waiting?.video == true { _ = videoEncoder(size.width, size.height) }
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
    configuration.ignoreShadowsSingleWindow = true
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
    sharpened = 0
    sendIfReady()
  }

  // MARK: - Encoding

  private func sendIfReady() {
    guard let request = waiting, !latestSent, let picture = latest else { return }
    let width = CVPixelBufferGetWidth(picture.pixels)
    let height = CVPixelBufferGetHeight(picture.pixels)
    let codec: Codec
    let encoded: (data: Data, keyframe: Bool)
    if request.video, let encoder = videoEncoder(width, height) {
      guard
        let video = encoder.encode(
          picture.pixels, bitrate: request.bitrate, keyframe: request.keyframe)
      else { return sharpenLater() }
      (codec, encoded) = (.h264, video)
    } else {
      guard let data = jpeg(picture.pixels, quality: request.quality) else { return }
      (codec, encoded) = (.jpeg, (data, true))
    }
    waiting = nil
    latestSent = true
    sequence &+= 1
    Output.frame(
      codec, keyframe: encoded.keyframe, width: width, height: height, sequence: sequence,
      capturedAt: picture.capturedAt, data: encoded.data)
    if codec == .h264 { sharpenLater() }
  }

  /// Without a working encoder everything goes out as JPEG, which every viewer can show.
  private func videoEncoder(_ width: Int, _ height: Int) -> VideoEncoder? {
    if encoderFailed { return nil }
    if let encoder, encoder.width == width, encoder.height == height { return encoder }
    encoder = VideoEncoder(width: width, height: height)
    encoderFailed = encoder == nil
    return encoder
  }

  private func sharpenLater() {
    guard sharpened < Self.sharpenings, let pixels = latest?.pixels else { return }
    queue.asyncAfter(deadline: .now() + Self.sharpenDelay) {
      guard let latest = self.latest, latest.pixels === pixels else { return }
      self.sharpened += 1
      self.latest = Picture(pixels: pixels, capturedAt: Date())
      self.latestSent = false
      self.sendIfReady()
    }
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
      },
      "windows": Windows.list().prefix(50).map { window in
        ["id": Int(window.id), "app": window.app, "title": String(window.title.prefix(200))]
          as [String: Any]
      },
    ]
  }
}
