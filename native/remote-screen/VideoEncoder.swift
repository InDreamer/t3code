import CoreMedia
import Foundation
import VideoToolbox

/// H.264 at one picture size, as Annex B. Each picture builds on the one before it, so every one
/// that was encoded has to reach the viewer.
final class VideoEncoder {
  let width: Int
  let height: Int
  private let session: VTCompressionSession
  private var bitrate = 0

  init?(width: Int, height: Int) {
    self.width = width
    self.height = height
    var session: VTCompressionSession?
    // Made for calls: one picture out for each one in, and a steady size whatever moves.
    let specification = [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true]
    let status = VTCompressionSessionCreate(
      allocator: nil, width: Int32(width), height: Int32(height),
      codecType: kCMVideoCodecType_H264, encoderSpecification: specification as CFDictionary,
      imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil,
      compressionSessionOut: &session)
    guard status == noErr, let session else {
      Output.log("Could not create a video encoder: \(status)")
      return nil
    }
    self.session = session
    let properties: [CFString: Any] = [
      kVTCompressionPropertyKey_RealTime: true,
      kVTCompressionPropertyKey_AllowFrameReordering: false,
      kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_ConstrainedHigh_AutoLevel,
      kVTCompressionPropertyKey_ExpectedFrameRate: ScreenCapture.framesPerSecond,
      // Nothing gets lost on the way, so only a viewer that starts over needs another keyframe.
      kVTCompressionPropertyKey_MaxKeyFrameInterval: Int32.max,
      kVTCompressionPropertyKey_ColorPrimaries: kCMFormatDescriptionColorPrimaries_ITU_R_709_2,
      kVTCompressionPropertyKey_TransferFunction: kCMFormatDescriptionTransferFunction_ITU_R_709_2,
      kVTCompressionPropertyKey_YCbCrMatrix: kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2,
    ]
    for (key, value) in properties {
      let status = VTSessionSetProperty(session, key: key, value: value as CFTypeRef)
      if status != noErr { Output.log("The video encoder refused \(key): \(status)") }
    }
    VTCompressionSessionPrepareToEncodeFrames(session)
  }

  deinit { VTCompressionSessionInvalidate(session) }

  /// Waits for the picture, which takes a few milliseconds. Nil when the encoder skipped it.
  func encode(_ pixels: CVPixelBuffer, bitrate: Int, keyframe: Bool) -> (
    data: Data, keyframe: Bool
  )? {
    if bitrate != self.bitrate {
      self.bitrate = bitrate
      VTSessionSetProperty(
        session, key: kVTCompressionPropertyKey_AverageBitRate, value: bitrate as CFNumber)
    }
    let options = keyframe ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] : nil
    var encoded: CMSampleBuffer?
    let status = VTCompressionSessionEncodeFrame(
      session, imageBuffer: pixels,
      presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()), duration: .invalid,
      frameProperties: options as CFDictionary?, infoFlagsOut: nil
    ) { status, _, sample in
      if status != noErr { Output.log("Could not encode a picture: \(status)") }
      encoded = sample
    }
    guard status == noErr else {
      Output.log("Could not encode a picture: \(status)")
      return nil
    }
    VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
    return encoded.flatMap(Self.annexB)
  }

  private static let startCode = Data([0, 0, 0, 1])

  private static func annexB(_ sample: CMSampleBuffer) -> (data: Data, keyframe: Bool)? {
    guard let buffer = sample.dataBuffer, let bytes = try? buffer.dataBytes() else { return nil }
    let attachments =
      CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
      as? [[CFString: Any]]
    let keyframe = attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool != true
    var data = Data()
    if keyframe, let format = sample.formatDescription {
      for set in format.parameterSets {
        data.append(startCode)
        data.append(set)
      }
    }
    // VideoToolbox puts a 4-byte length where Annex B has a start code.
    var offset = 0
    while offset + 4 <= bytes.count {
      let length = bytes[offset..<offset + 4].reduce(0) { $0 << 8 | Int($1) }
      let end = offset + 4 + length
      guard end <= bytes.count else { return nil }
      data.append(startCode)
      data.append(bytes[(offset + 4)..<end])
      offset = end
    }
    return data.isEmpty ? nil : (data, keyframe)
  }
}
