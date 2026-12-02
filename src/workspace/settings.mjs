import { validateInterchangeTimeline } from '../domain/index.mjs';
import { fail } from '../store.mjs';

const rates = [24, 25, 30, 48, 50, 60];
export function canvasSettings({ width, height, fps }) {
  if (
    ![width, height].every((n) => Number.isInteger(n) && n >= 64 && n <= 4096 && n % 2 === 0) ||
    width * height > 4096 * 2160
  )
    throw fail('画布两边须为 64–4096 之间的偶数，面积不超过 4096×2160。');
  if (!rates.includes(fps)) throw fail('支持的帧率为 ' + rates.join('、') + ' fps。');
  return { width, height, fps };
}
function durationAt(asset, from, to) {
  if (!Number.isFinite(asset.durationFrames)) return asset;
  const durationSeconds = asset.durationSeconds ?? asset.durationFrames / from;
  return { ...asset, durationSeconds, durationFrames: Math.max(1, Math.round(durationSeconds * to)) };
}
export function timelineSnapshot(p) {
  return {
    width: p.width,
    height: p.height,
    fps: p.fps,
    trackStates: p.trackStates || {},
    board: p.board || { cards: [] },
    markers: p.markers || [],
    inOut: p.inOut ?? null,
    clips: structuredClone(p.clips),
  };
}
export function restoreTimeline(p, saved) {
  if (Array.isArray(saved)) return { ...p, clips: saved }; // Before variable canvas settings.
  const settings = canvasSettings(saved);
  return {
    ...p,
    ...settings,
    assets: p.assets.map((a) => durationAt(a, p.fps, settings.fps)),
    clips: saved.clips,
    trackStates: saved.trackStates || {},
    board: saved.board || { cards: [] },
    markers: saved.markers || [],
    inOut: saved.inOut ?? null,
  };
}
export function changeSettings(project, input) {
  const settings = canvasSettings(input);
  if (project.fps === settings.fps) return { ...project, ...settings };
  const at = (n) => Math.round((n * settings.fps) / project.fps);
  const next = {
    ...project,
    ...settings,
    assets: project.assets.map((a) => durationAt(a, project.fps, settings.fps)),
  };
  const clips = project.clips.map((c) => {
    const start = at(c.start),
      end = at(c.start + c.duration);
    if (end <= start) throw fail('转换帧率将丢失短于一帧的片段，请先调整或复制工程。');
    const clip = { ...c, start, duration: end - start };
    if (c.sourceStart != null) clip.sourceStart = at(c.sourceStart);
    if (c.motionOffset != null) clip.motionOffset = at(c.motionOffset);
    if (c.keyframes) clip.keyframes = c.keyframes.map((k) => ({ ...k, frame: at(k.frame) }));
    if (c.effect === 'pop' || c.pop) {
      const curve = { from: 0.75, peak: 1.18, peakFrame: 3, settleFrame: 7, ...c.pop };
      const peakFrame = Math.max(1, at(curve.peakFrame));
      clip.pop = { ...curve, peakFrame, settleFrame: Math.max(peakFrame + 1, at(curve.settleFrame)) };
    }
    return clip;
  });
  next.clips = validateInterchangeTimeline(next, clips);
  if (project.board)
    next.board = {
      cards: project.board.cards.map((c) => ({
        ...c,
        sourceStart: at(c.sourceStart || 0),
        frames: Math.max(1, at(c.frames)),
      })),
    };
  if (project.markers) next.markers = project.markers.map((m) => ({ ...m, frame: at(m.frame) }));
  if (project.inOut) {
    next.inOut = { start: at(project.inOut.start), end: at(project.inOut.end) };
    if (next.inOut.end <= next.inOut.start) throw fail('转换帧率将使选区短于一帧。');
  }
  return next;
}
