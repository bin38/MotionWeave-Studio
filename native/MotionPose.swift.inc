// MotionWeave-specific title animation for the private headless compositor.
struct MotionWeaveKey: Codable, Hashable {
    var frame: Int
    var x, y, scale, opacity, rotation: Double
    var ease: String
}

enum MotionWeaveAnimation {
    static func sample(_ keys: [MotionWeaveKey]?, frame: Double) -> MotionWeaveKey? {
        guard let keys, let first = keys.first, let last = keys.last else { return nil }
        if frame <= Double(first.frame) { return first }
        if frame >= Double(last.frame) { return last }
        var low = 0, high = keys.count - 1
        while high - low > 1 {
            let middle = (low + high) / 2
            if Double(keys[middle].frame) <= frame { low = middle } else { high = middle }
        }
        let left = keys[low], right = keys[high]
        var t = (frame - Double(left.frame)) / Double(right.frame - left.frame)
        if left.ease == "hold" { t = 0 }
        if left.ease == "smooth" { t = t * t * (3 - 2 * t) }
        func lerp(_ a: Double, _ b: Double) -> Double { a + (b - a) * t }
        return MotionWeaveKey(frame: left.frame,
                              x: lerp(left.x, right.x), y: lerp(left.y, right.y),
                              scale: lerp(left.scale, right.scale), opacity: lerp(left.opacity, right.opacity),
                              rotation: lerp(left.rotation, right.rotation), ease: left.ease)
    }
}
