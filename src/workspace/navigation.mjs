import { removeOrphanLinks } from '../domain/tracks.mjs';
import { randomUUID } from 'node:crypto';
import { fail } from '../store.mjs';
const duration = (p) => p.clips.reduce((n, c) => Math.max(n, c.start + c.duration), 0);
function frame(n, max) {
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw fail('帧号超出时间轴范围。');
  return n;
}
export function editMarkers(project, b) {
  const markers = project.markers || [];
  if (b.op === 'remove') {
    if (!markers.some((m) => m.id === b.id)) throw fail('此工程没有该标记。', 404);
    return { ...project, markers: markers.filter((m) => m.id !== b.id) };
  }
  if (!['add', 'update'].includes(b.op)) throw fail('未知标记动作。');
  if (b.op === 'update' && !markers.some((m) => m.id === b.id)) throw fail('找不到要更新的标记。', 404);
  if (b.op === 'add' && markers.length >= 1000) throw fail('标记数量已达上限。');
  const label = b.label ?? '标记 ' + (markers.length + 1),
    color = b.color ?? 'yellow';
  if (typeof label !== 'string' || !label.trim() || label.length > 120 || /[\x00-\x1f]/u.test(label))
    throw fail('标记名称无效。');
  if (!['white', 'yellow', 'green', 'blue', 'purple', 'red'].includes(color)) throw fail('标记颜色无效。');
  const marker = {
    id: b.op === 'add' ? randomUUID() : b.id,
    label: label.trim(),
    color,
    frame: frame(b.frame, project.fps * 60 * 60 * 8),
  };
  return {
    ...project,
    markers: [...markers.filter((m) => m.id !== marker.id), marker].sort((a, b) => a.frame - b.frame),
  };
}
export function changeRange(project, range) {
  if (range.clear === true) return { ...project, inOut: null };
  const max = duration(project),
    start = frame(range.start, max),
    end = frame(range.end, max);
  if (start >= end) throw fail('出点必须在入点之后，出点为不包含的边界帧。');
  return { ...project, inOut: { start, end } };
}
export function restoreNavigation(project, manifest) {
  if (manifest.markers === undefined && !manifest.inOut) return project;
  if (manifest.markers !== undefined && (!Array.isArray(manifest.markers) || manifest.markers.length > 1000))
    throw fail('工程标记列表无效。');
  let p = { ...project, markers: [] };
  const seen = new Set();
  for (const m of manifest.markers || []) {
    if (
      m.id !== undefined &&
      (typeof m.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(m.id) || seen.has(m.id))
    )
      throw fail('工程标记 ID 重复或无效。');
    const previous = new Set(p.markers.map((x) => x.id));
    p = editMarkers(p, { ...m, op: 'add' });
    if (m.id) {
      p.markers.find((x) => !previous.has(x.id)).id = m.id;
      seen.add(m.id);
    }
  }
  return manifest.inOut ? changeRange(p, manifest.inOut) : p;
}
export function boundedNavigation(p) {
  // A plain trim may shorten the tail. Markers are editing notes and survive
  // beyond the tail; only the export range has to fit the remaining picture.
  if (!p.inOut) return p;
  const end = Math.min(duration(p), p.inOut.end);
  return end === p.inOut.end
    ? p
    : { ...p, inOut: end > p.inOut.start ? { start: p.inOut.start, end } : null };
}
export function rangeProject(p) {
  if (!p.inOut) throw fail('请先设置入点和出点。');
  const { start, end } = changeRange(p, p.inOut).inOut;
  const clips = [];
  for (const c of p.clips) {
    const a = Math.max(c.start, start),
      b = Math.min(c.start + c.duration, end);
    if (a >= b) continue;
    const lead = a - c.start,
      clip = { ...c, start: a - start, duration: b - a };
    if (c.assetId && p.assets.find((asset) => asset.id === c.assetId)?.kind !== 'image')
      clip.sourceStart = (c.sourceStart || 0) + lead;
    if ((c.effect === 'pop' || c.keyframes?.length) && lead) clip.motionOffset = (c.motionOffset || 0) + lead;
    clips.push(clip);
  }
  if (!clips.length) throw fail('所选范围内没有可输出的片段。');
  const ids = new Set(clips.map((c) => c.id));
  for (const clip of clips) if (clip.anchorId && !ids.has(clip.anchorId)) delete clip.anchorId;
  const markers = (p.markers || [])
    .filter((m) => m.frame >= start && m.frame < end)
    .map((m) => ({ ...m, frame: m.frame - start }));
  // Engines use the last clip to determine duration. Preserve a selected tail
  // gap as an explicit transparent text clip on any visual lane at the end.
  const last = clips.reduce((n, c) => Math.max(n, c.start + c.duration), 0);
  if (last < end - start)
    clips.push({
      id: randomUUID(),
      kind: 'title',
      track: 'V1',
      start: last,
      duration: end - start - last,
      text: '\u200b',
      effect: 'none',
    });
  return { ...p, clips: removeOrphanLinks(clips), markers, inOut: null };
}
