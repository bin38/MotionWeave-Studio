import { fail } from '../store.mjs';
export function assertAssetReplacement(snapshot, asset) {
  for (const entry of [snapshot.project, ...snapshot.undo, ...snapshot.redo]) {
    const clips = Array.isArray(entry) ? entry : entry.clips,
      board = entry.board?.cards || [];
    const fps = entry.fps || snapshot.project.fps;
    const cap = Math.round((asset.durationSeconds ?? asset.durationFrames / snapshot.project.fps) * fps);
    if (
      clips.some((c) => c.assetId === asset.id && (c.sourceStart || 0) + c.duration > cap) ||
      board.some((c) => c.assetId === asset.id && (c.sourceStart || 0) + c.frames > cap)
    )
      throw fail('新素材短于时间轴、分镜卡或撤销记录引用的区间。');
  }
  if (
    snapshot.project.clips.some(
      (c) => c.assetId === asset.id && snapshot.project.trackStates?.[c.track]?.locked
    )
  )
    throw fail('该素材有片段在已锁定轨道，请先解锁。', 409);
}
