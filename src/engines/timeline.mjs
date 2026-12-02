export const stageColor = '#10131b';

export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

export function colorOf(clip) {
  return /^#[\da-f]{6}$/i.test(clip.color) ? clip.color : '#ffffff';
}

export function durationFrames(project) {
  return Math.max(0, ...project.clips.map((clip) => clip.start + clip.duration));
}

export function isTitle(clip) {
  return clip.kind === 'title' || clip.kind === 'motion';
}

// Overlapping clips need separate native tracks. Later clips on the same source
// track stay above earlier clips, including when three intervals intersect.
export function lanes(project) {
  const grouped = new Map();
  for (const [index, clip] of project.clips.entries()) {
    if (!/^(?:V[1-8]|A[1-4])$/.test(clip.track)) throw new Error('未知时间轴轨道');
    if (!grouped.has(clip.track)) grouped.set(clip.track, []);
    grouped.get(clip.track).push({ index, clip });
  }
  for (const [track, state] of Object.entries(project.trackStates ?? {})) {
    if (!grouped.has(track) && Object.values(state).some(Boolean)) grouped.set(track, []);
  }
  const tracks = [...grouped.keys()].sort((a, b) => {
    if (a[0] !== b[0]) return a[0] === 'V' ? -1 : 1;
    return Number(a.slice(1)) - Number(b.slice(1));
  });
  const result = [];
  for (const track of tracks) {
    const placed = [];
    const rows = [];
    for (const item of grouped.get(track)) {
      const { clip } = item;
      let level = 0;
      for (const previous of placed) {
        if (clip.start < previous.end && previous.start < clip.start + clip.duration) {
          level = Math.max(level, previous.level + 1);
        }
      }
      (rows[level] ??= []).push(item);
      placed.push({ start: clip.start, end: clip.start + clip.duration, level });
    }
    if (!rows.length) rows.push([]);
    rows.forEach((items, level) => result.push({ track, level, items }));
  }
  return result;
}

export function position(clip) {
  const x = Number.isFinite(clip.x) ? clip.x : 0.5;
  const y = Number.isFinite(clip.y) ? clip.y : 0.5;
  return { x, y };
}

export function textSize(clip) {
  return Math.max(1, Number(clip.fontSize) || 64);
}

export function popOf(clip) {
  const { from = 0.75, peak = 1.18, peakFrame = 3, settleFrame = 7 } = clip.pop ?? {};
  const curve = { from, peak, peakFrame, settleFrame };
  if (
    ![curve.from, curve.peak].every((n) => Number.isFinite(n) && n >= 0.1 && n <= 4) ||
    !Number.isSafeInteger(curve.peakFrame) ||
    curve.peakFrame < 1 ||
    !Number.isSafeInteger(curve.settleFrame) ||
    curve.settleFrame <= curve.peakFrame
  ) {
    throw new Error('弹词曲线的缩放或帧位置无效');
  }
  return curve;
}

// This pure function is embedded in both HTML formats. A trim clips the
// curve in time, preserving every earlier frame even on very short clips.
export function popScale(f, { from, peak, peakFrame, settleFrame }) {
  const ease = (t) => t * t * (3 - 2 * t);
  if (f < peakFrame) return from + (peak - from) * ease(Math.max(0, f) / peakFrame);
  if (f < settleFrame) return peak + (1 - peak) * ease((f - peakFrame) / (settleFrame - peakFrame));
  return 1;
}
