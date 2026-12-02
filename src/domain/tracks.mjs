import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
export { trackEffects } from '../../web/track-effects.js';

const trackPattern = /^(?:V[1-8]|A[1-4])$/;
const identifier = /^[a-zA-Z0-9][\w-]{0,127}$/;
const flags = ['muted', 'solo', 'locked', 'hidden'];
export const trackActions = ['trackState', 'linkClips', 'unlinkClips', 'moveLinked'];
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
function fields(value, keys, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    fail(label + '含有未知字段或无效参数');
}
function trackFlags(track, input) {
  if (!trackPattern.test(track)) fail('未知轨道编号');
  fields(input, flags, '轨道状态');
  if (track[0] === 'A' && Object.hasOwn(input, 'hidden')) fail('只有视觉轨可以隐藏画面');
  for (const v of Object.values(input)) if (typeof v !== 'boolean') fail('轨道开关必须为布尔值');
  return Object.fromEntries(Object.entries(input).filter(([, on]) => on));
}
export function validateTrackStates(value) {
  if (value === undefined) return {};
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    fail('轨道状态格式无效');
  const states = {};
  for (const [track, raw] of Object.entries(value)) {
    const state = trackFlags(track, raw);
    if (Object.keys(state).length) states[track] = state;
  }
  return states;
}

export function assertUnlocked(before, after) {
  const locked = Object.entries(before.trackStates || {})
    .filter(([, s]) => s.locked)
    .map(([id]) => id);
  if (!locked.length) return after;
  const a = new Map(before.clips.map((c) => [c.id, c])),
    b = new Map(after.clips.map((c) => [c.id, c]));
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const previous = a.get(id),
      current = b.get(id);
    const track = locked.find((t) => t === previous?.track || t === current?.track);
    if (track && !isDeepStrictEqual(previous, current)) fail(track + ' 轨道已锁定，请先解锁。', 409);
  }
  return after;
}
function linkedKinds(project, clips) {
  if (clips.length !== 2) return false;
  const assets = new Map(project.assets.map((a) => [a.id, a.kind]));
  return (
    clips.some((c) => c.kind === 'video' && assets.get(c.assetId) === 'video') &&
    clips.some((c) => c.kind === 'audio' && assets.get(c.assetId) === 'audio')
  );
}
export function validateLinkGroups(project) {
  const groups = new Map();
  for (const c of project.clips) {
    if (c.linkGroup === undefined) continue;
    if (typeof c.linkGroup !== 'string' || !identifier.test(c.linkGroup)) fail('音画链接标识无效');
    const members = groups.get(c.linkGroup) || [];
    members.push(c);
    groups.set(c.linkGroup, members);
  }
  for (const members of groups.values())
    if (!linkedKinds(project, members)) fail('每组音画链接必须有一个视频片段和一个独立音频片段');
  return project;
}
export function removeOrphanLinks(clips) {
  const counts = new Map();
  for (const c of clips) if (c.linkGroup) counts.set(c.linkGroup, (counts.get(c.linkGroup) || 0) + 1);
  if (![...counts.values()].includes(1)) return clips;
  return clips.map((c) => {
    if (c.linkGroup && counts.get(c.linkGroup) === 1) {
      const { linkGroup, ...rest } = c;
      return rest;
    }
    return c;
  });
}
function selected(project, ids) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > project.clips.length ||
    new Set(ids).size !== ids.length
  )
    fail('请选择不同的有效片段');
  const byId = new Map(project.clips.map((c) => [c.id, c]));
  return ids.map((id) => {
    const c = byId.get(id);
    if (!c) fail('链接中的片段不属于当前工程');
    return c;
  });
}
export function editTracks(project, op, validateTimeline) {
  if (op.type === 'trackState') {
    fields(op, ['type', 'track', ...flags], '轨道指令');
    const { track, type, ...changes } = op;
    if (!Object.keys(changes).length) fail('请指定轨道开关');
    trackFlags(track, changes);
    return {
      ...project,
      trackStates: validateTrackStates({
        ...project.trackStates,
        [track]: { ...project.trackStates?.[track], ...changes },
      }),
    };
  }
  let clips;
  if (op.type === 'moveLinked') {
    fields(op, ['type', 'clipId', 'start'], '链接移动');
    const [c] = selected(project, [op.clipId]);
    if (!c.linkGroup) fail('请先链接视频与独立音频片段');
    if (!Number.isSafeInteger(op.start) || op.start < 0) fail('链接组起点须为非负整数帧');
    const delta = op.start - c.start;
    const moving = new Set(
      project.clips.filter((other) => other.linkGroup === c.linkGroup).map((other) => other.id)
    );
    clips = project.clips.map((other) =>
      moving.has(other.id) || moving.has(other.anchorId) ? { ...other, start: other.start + delta } : other
    );
    validateTimeline(project, clips);
  } else {
    fields(op, ['type', 'clipIds'], '音画链接');
    const chosen = selected(project, op.clipIds);
    if (op.type === 'linkClips') {
      if (!linkedKinds(project, chosen)) fail('请选择一个视频片段和一个独立音频片段');
      if (chosen.some((c) => c.linkGroup)) {
        if (chosen[0].linkGroup && chosen[0].linkGroup === chosen[1].linkGroup) return project;
        fail('所选片段已有其他链接，请先解除链接');
      }
      const linkGroup = randomUUID(),
        ids = new Set(op.clipIds);
      clips = project.clips.map((c) => (ids.has(c.id) ? { ...c, linkGroup } : c));
    } else if (op.type === 'unlinkClips') {
      const groups = new Set(chosen.map((c) => c.linkGroup).filter(Boolean));
      if (!groups.size) fail('所选片段没有音画链接');
      clips = project.clips.map((c) => {
        if (!groups.has(c.linkGroup)) return c;
        const { linkGroup, ...rest } = c;
        return rest;
      });
    } else fail('未知轨道操作');
  }
  return assertUnlocked(project, validateLinkGroups({ ...project, clips }));
}
