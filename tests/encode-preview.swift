// Encode actual browser frames as a silent H.264 walkthrough using macOS frameworks.
import AVFoundation
import CoreGraphics
import ImageIO
import Foundation

enum CaptureError: Error { case encoding, frame, verification }
let directory = URL(fileURLWithPath:CommandLine.arguments[1], isDirectory:true)
let destination = directory.appendingPathComponent("walkthrough.mp4")
let list = try String(contentsOf: directory.appendingPathComponent("frames.txt"), encoding: .utf8)
    .split(separator:"\n").map(String.init)
let width=780, height=1688
let fps:Int32=30
let writer=try AVAssetWriter(outputURL:destination, fileType:.mp4)
writer.shouldOptimizeForNetworkUse=true
let input=AVAssetWriterInput(mediaType:.video,outputSettings:[
    AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey:width, AVVideoHeightKey:height,
    AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: 5_000_000, AVVideoExpectedSourceFrameRateKey:Int(fps),
        AVVideoMaxKeyFrameIntervalKey:60, AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel
    ]
])
input.expectsMediaDataInRealTime=false
let adapter=AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:input,sourcePixelBufferAttributes:[
    kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey as String:width, kCVPixelBufferHeightKey as String:height,
    kCVPixelBufferCGImageCompatibilityKey as String:true,
    kCVPixelBufferCGBitmapContextCompatibilityKey as String:true
])
guard writer.canAdd(input) else { throw CaptureError.encoding }
writer.add(input)
guard writer.startWriting(),let pool=adapter.pixelBufferPool else { throw writer.error ?? CaptureError.encoding }
writer.startSession(atSourceTime:.zero)
let colors=CGColorSpace(name:CGColorSpace.sRGB)!
let bitmapInfo=CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
var previous="", saved:CVPixelBuffer?
for (index,name) in list.enumerated() {
    try autoreleasepool {
        let start=Date()
        while !input.isReadyForMoreMediaData {
            guard writer.status == .writing && Date().timeIntervalSince(start)<10 else { throw writer.error ?? CaptureError.encoding }
            Thread.sleep(forTimeInterval:0.003)
        }
        if previous != name {
            let url=directory.appendingPathComponent(name)
            guard let source=CGImageSourceCreateWithURL(url as CFURL,nil),
                  let image=CGImageSourceCreateImageAtIndex(source,0,nil),
                  image.width==width && image.height==height else { throw CaptureError.frame }
            var newBuffer:CVPixelBuffer?
            guard CVPixelBufferPoolCreatePixelBuffer(nil,pool,&newBuffer)==kCVReturnSuccess,
                  let buffer=newBuffer else { throw CaptureError.frame }
            CVPixelBufferLockBaseAddress(buffer,[])
            defer { CVPixelBufferUnlockBaseAddress(buffer,[]) }
            guard let context=CGContext(data:CVPixelBufferGetBaseAddress(buffer), width:width,height:height,
                    bitsPerComponent:8,bytesPerRow:CVPixelBufferGetBytesPerRow(buffer),space:colors,
                    bitmapInfo:bitmapInfo) else { throw CaptureError.frame }
            context.draw(image,in:CGRect(x:0,y:0,width:width,height:height))
            saved=buffer
            previous=name
        }
        guard let pixels=saved, adapter.append(pixels,withPresentationTime:CMTime(value:Int64(index),timescale:fps))
            else { throw writer.error ?? CaptureError.encoding }
    }
}
input.markAsFinished()
writer.endSession(atSourceTime:CMTime(value:Int64(list.count),timescale:fps))
await writer.finishWriting()
guard writer.status == .completed else { throw writer.error ?? CaptureError.encoding }
let movie=AVURLAsset(url:destination)
let sound=try await movie.loadTracks(withMediaType:.audio)
let picture=try await movie.loadTracks(withMediaType:.video)
let duration=try await movie.load(.duration).seconds
guard sound.isEmpty && picture.count==1 && abs(duration-Double(list.count)/Double(fps)) < 0.05 else {
    throw CaptureError.verification
}
print("Verified silent walkthrough",width,"×",height,"at",fps,"fps,",duration,"seconds")
