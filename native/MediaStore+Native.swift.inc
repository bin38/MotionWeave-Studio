
// Compiled into MediaStore.swift's own file to reach its file-private caches.
// Only hydrate what CompositionBuilder reads. Avoid the interactive library's
// thumbnail, transcription, analysis, recovery and disk cache jobs.
extension MediaStore {
    func hydrateForMotionWeave(_ item: MediaAsset, url: URL) async throws {
        if item.kind == .image {
            let opts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 4096
            ]
            guard let image = CGImageSourceCreateWithURL(url as CFURL, nil),
                  let pixels = CGImageSourceCreateThumbnailAtIndex(image, 0, opts as CFDictionary)
            else { throw RenderFailure("无法解码项目内的图片") }
            stills[item.id] = pixels
            return
        }
        guard let (runtime, _) = await Self.probe(url),
              item.kind == .audio ? runtime.audioTrack != nil : runtime.videoTrack != nil
        else { throw RenderFailure("AVFoundation 无法解码所选素材，请使用系统支持的格式") }
        runtimes[item.id] = runtime
    }
}
