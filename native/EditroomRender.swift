import AppKit
import AVFoundation
import Foundation

struct RenderFailure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

@main
enum MotionWeaveRender {
    typealias Object = [String: Any]

    static func fields(_ value: Any?, _ allowed: Set<String>) throws -> Object {
        guard let object = value as? Object, Set(object.keys).isSubset(of: allowed)
        else { throw RenderFailure("输入包含不受支持的工程字段") }
        return object
    }

    // Deliberately accepts only the local data layout that writeEditroom emits.
    // In particular, embedded URLs, file bookmarks, external LUTs and effect
    // plugins cannot be referenced by a job.
    static func document(_ room: URL) throws -> Project {
        let bytes = try room.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard bytes > 0, bytes <= 32 * 1024 * 1024 else { throw RenderFailure("工程大小无效") }
        let data = try Data(contentsOf: room)
        let top = try fields(JSONSerialization.jsonObject(with: data), ["version","project"])
        guard top["version"] as? Int == 1 else { throw RenderFailure("工程版本无效") }
        let raw = try fields(top["project"], ["width","height","fps","settingsLocked","videoTracks","audioTracks","clips","assets","markers","inPoint","outPoint"])
        let clipFields: Set<String> = ["id","trackID","kind","start","duration","sourceStart","speed","fadeIn","fadeOut","gainDB","color","text","assetID","linkID","transform","motionweaveOpacity","dropShadow","motionweaveKeys","motionweaveRate","motionweaveOffset"]
        let rgbaFields: Set<String> = ["r","g","b","a"]
        guard let clips = raw["clips"] as? [Object], clips.count <= 10000,
              let assets = raw["assets"] as? [Object], assets.count <= 128
        else { throw RenderFailure("项目片段或素材数量无效") }
        if let list = raw["markers"] {
            guard let markers = list as? [Object], markers.count <= 10000 else { throw RenderFailure("标记数量无效") }
            for mark in markers {
                _ = try fields(mark, ["id","time","name","tint"])
                guard let label = mark["name"] as? String, label.utf16.count <= 1000,
                      let time = mark["time"] as? Double, time.isFinite && time >= 0
                else { throw RenderFailure("标记时间或名称无效") }
            }
        }
        for key in ["videoTracks", "audioTracks"] {
            guard let tracks = raw[key] as? [Object], tracks.count <= 3001 else { throw RenderFailure("轨道上限已达到") }
            for track in tracks {
                _ = try fields(track, ["kind", "id", "muted", "solo", "hidden", "locked"])
                guard ["muted","solo","hidden","locked"].allSatisfy({track[$0]==nil || track[$0] is Bool})
                else { throw RenderFailure("轨道状态无效") }
            }
        }
        for asset in assets {
            _ = try fields(asset, ["id","name","kind","path","relativePath","duration","width","height","fps","hasAudio"])
            guard let path = asset["relativePath"] as? String, path == asset["path"] as? String,
                  path.range(of: #"^assets/(?:media|proxy)-[0-9]+\.(mp4|mov|webm|m4v|mp3|m4a|wav|flac|ogg|png|webp|jpg|jpeg)$"#,
                             options: .regularExpression) != nil
            else { throw RenderFailure("素材路径必须位于工程的 assets 目录中") }
        }
        for clip in clips {
            _ = try fields(clip, clipFields)
            if let rawKeys = clip["motionweaveKeys"] {
                guard clip["kind"] as? String == "text", let keys = rawKeys as? [Object], !keys.isEmpty, keys.count <= 10000,
                      let rate = clip["motionweaveRate"] as? Double, rate >= 1 && rate <= 120,
                      let phase = clip["motionweaveOffset"] as? Int, phase >= 0 else { throw RenderFailure("标题关键帧无效") }
                var last = -1
                for key in keys {
                    _ = try fields(key, ["frame","x","y","scale","opacity","rotation","ease"])
                    guard let frame = key["frame"] as? Int, frame > last, let ease = key["ease"] as? String,
                          ["linear","smooth","hold"].contains(ease),
                          ["x","y","scale","opacity","rotation"].allSatisfy({ (key[$0] as? Double)?.isFinite == true }),
                          (0...1).contains(key["opacity"] as? Double ?? -1),
                          (0.01...20).contains(key["scale"] as? Double ?? -1)
                    else { throw RenderFailure("标题关键帧范围无效") }
                    last = frame
                }
            }
            if let value = clip["dropShadow"] {
                let guardEffect = try fields(value, ["on","color","opacity","blur","distance"])
                _ = try fields(guardEffect["color"], rgbaFields)
                guard guardEffect["on"] as? Bool == true,
                      ["opacity","blur","distance"].allSatisfy({ guardEffect[$0] as? Double == 0 })
                else { throw RenderFailure("透明视频的合成提示无效") }
            }
            if let opacity = clip["motionweaveOpacity"] {
                guard let v = opacity as? Double, (0...1).contains(v) else { throw RenderFailure("透明度超出范围") }
            }
            let text = try fields(clip["text"], ["string","fontName","bold","size","x","y","color","outline","shadow"])
            _ = try fields(clip["color"], rgbaFields)
            _ = try fields(text["color"], rgbaFields)
            guard let family = text["fontName"] as? String, family.count <= 80,
                  let height = raw["height"] as? Int, height >= 64 else { throw RenderFailure("标题字体参数无效") }
            let unit = 1080.0 / Double(height)
            if let rawOutline = text["outline"] {
                let o = try fields(rawOutline, ["on","color","width"])
                guard o["on"] is Bool, let v = o["width"] as? Double, (0...(30*unit+1e-6)).contains(v)
                else { throw RenderFailure("标题描边参数无效") }
                _ = try fields(o["color"], rgbaFields)
            }
            if let rawShadow = text["shadow"] {
                let s = try fields(rawShadow, ["on","color","opacity","blur","distance"])
                guard s["on"] is Bool, let v = s["opacity"] as? Double, (0...1).contains(v),
                      ["blur","distance"].allSatisfy({ (0...(80*unit+1e-6)).contains(s[$0] as? Double ?? -1) })
                else { throw RenderFailure("标题阴影参数无效") }
                _ = try fields(s["color"], rgbaFields)
            }
            guard let words = text["string"] as? String, words.utf16.count <= 2000,
                  let size = text["size"] as? Double, size.isFinite, (0.1...9000).contains(size),
                  clip["kind"] as? String != "text" || (5.999999...512.000001).contains(size / unit)
            else { throw RenderFailure("文字参数无效") }
            if let transform = clip["transform"] {
                let tf = try fields(transform, ["scale","x","y","zoom","xMove","yMove","freePosition"])
                guard let scale = tf["scale"] as? Double, (0.1...4).contains(scale),
                      let x = tf["x"] as? Double, abs(x) <= 4, let y = tf["y"] as? Double, abs(y) <= 4
                else { throw RenderFailure("弹字缩放或位置无效") }
                for k in ["zoom","xMove","yMove"] where tf[k] != nil {
                    let curve = try fields(tf[k], ["mode","p1","p2","p3","p4","smooth","from"])
                    guard curve["mode"] as? String == "in",
                          ["p1","p2","p3","p4"].allSatisfy({ n in
                              guard let v = curve[n] as? Double else { return false }; return (-28800...28800).contains(v)
                          }), let from = curve["from"] as? Double, abs(from) <= 4 else { throw RenderFailure("未知弹字曲线") }
                }
            }
        }
        let p = try JSONDecoder().decode(SavedDocument.self, from: data).project
        guard (2...4096).contains(p.width), (2...4096).contains(p.height), (1...60).contains(p.fps),
              p.width % 2 == 0, p.height % 2 == 0, p.duration > 0, p.duration <= 28800,
              Set(p.assets.map(\.id)).count == p.assets.count, Set(p.clips.map(\.id)).count == p.clips.count,
              Set((p.videoTracks + p.audioTracks).map(\.id)).count == p.videoTracks.count + p.audioTracks.count
        else { throw RenderFailure("分辨率、帧率、时长或标识无效") }
        let tracks = Dictionary(uniqueKeysWithValues: (p.videoTracks + p.audioTracks).map { ($0.id, $0.kind) })
        let assetsById = Dictionary(uniqueKeysWithValues: p.assets.map { ($0.id, $0) })
        for clip in p.clips {
            guard clip.start.isFinite, clip.duration.isFinite, clip.sourceStart.isFinite,
                  clip.start >= 0, clip.duration > 0, clip.sourceStart >= 0,
                  clip.speed == 1, tracks[clip.trackID] == (clip.kind == .audio ? .audio : .video)
            else { throw RenderFailure("工程中的片段范围无效") }
            if clip.kind.usesSource || clip.kind == .image {
                guard let id = clip.assetID, let asset = assetsById[id],
                      clip.kind == .audio ? asset.hasAudio : asset.kind.rawValue == clip.kind.rawValue
                else { throw RenderFailure("片段引用了无效的素材") }
            }
        }
        return p
    }

    @MainActor
    static func render() async throws {
        let args = CommandLine.arguments
        guard args.count == 3, args[1].hasPrefix("/"), args[2].hasPrefix("/") else {
            throw RenderFailure("用法：EditroomRender /完整路径/Timeline.room /完整路径/成片.mp4")
        }
        let room = URL(fileURLWithPath: args[1]).standardizedFileURL
        let output = URL(fileURLWithPath: args[2]).standardizedFileURL
        let fm = FileManager.default
        guard room.pathExtension.lowercased() == "room", output.pathExtension.lowercased() == "mp4",
              !fm.fileExists(atPath: output.path) else { throw RenderFailure("请输入 .room 工程和一个新的 MP4 文件名") }
        let p = try document(room)
        let parent = room.deletingLastPathComponent().resolvingSymlinksInPath()
        let media = MediaStore()
        for a in p.assets {
            let src = parent.appendingPathComponent(a.path)
            guard src.resolvingSymlinksInPath().path == src.standardizedFileURL.path,
                  try src.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
            else { throw RenderFailure("素材需为工程内普通文件") }
            try await media.hydrateForMotionWeave(a, url: src)
        }
        await BaseVideo.load()
        guard BaseVideo.track != nil else { throw RenderFailure("缺少原生导出依赖 Base.mp4") }
        let temporary = output.deletingLastPathComponent().appendingPathComponent(".render-\(UUID().uuidString).mp4")
        defer { try? fm.removeItem(at: temporary) }
        let renderer = Exporter()
        renderer.start(project: p, media: media, settings: ExportSettings(), url: temporary)
        while renderer.state == .running { try await Task.sleep(nanoseconds: 10_000_000) }
        switch renderer.state {
        case .done:
            try fm.moveItem(at: temporary, to: output)
        case .failed(let message): throw RenderFailure(message)
        default: throw RenderFailure("原生导出没有完成")
        }
    }

    static func main() async {
        do { try await render() }
        catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }
}
