import { assertUnlocked, removeOrphanLinks, validateLinkGroups } from './tracks.mjs';
import { typographyStyle } from './title-style.mjs';
import { validatedKeys } from './keyframes.mjs';
// These functions operate on JSON values only. Persistence, history and transport
// are owned by the project store.
export const MAX_FRAME = 24 * 60 * 60 * 8;
const MAX_CLIPS = 3000;
const visualTracks = Array.from({ length: 8 }, (_, i) => 'V' + (i + 1));
const audioTracks = Array.from({ length: 4 }, (_, i) => 'A' + (i + 1));

export function fail(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

export function objectWithKeys(input, allowed, label = '操作') {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    fail(`${label}需要 JSON 对象`);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) fail(`${label}包含不支持的字段“${key}”`);
  }
}

export function stringValue(value, label, limit, multiline = false) {
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u;
  if (typeof value !== 'string' || !value.trim() || value.length > limit || controls.test(value)) {
    fail(`${label}需要 1 至 ${limit} 个有效字符`);
  }
  return value.trim();
}

function identifier(value, label) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)) {
    fail(`${label}无效`);
  }
  return value;
}

function number(value, label, min, max, integer = false) {
  if (!Number.isFinite(value) || (integer && !Number.isSafeInteger(value)) || value < min || value > max) {
    fail(`${label}需要 ${min} 至 ${max} 范围内的${integer ? '整数' : '数值'}`);
  }
  return value;
}

const timingKeys = ['start', 'duration'];
const audioProperties = ['volume', 'muted'];
const pictureProperties = ['opacity', 'scale', 'x', 'y'];
const mediaProperties = [...audioProperties, ...pictureProperties];
const styleKeys = ['color', 'x', 'y', 'fontSize', 'effect', 'pop', 'typography'];
export const DEFAULT_POP = Object.freeze({ from: 0.75, peak: 1.18, peakFrame: 3, settleFrame: 7 });

function checkPop(curve) {
  objectWithKeys(curve, Object.keys(DEFAULT_POP), '弹字曲线');
  if (!Object.keys(curve).length) fail('请指定要修改的弹字参数');
  for (const key of ['from', 'peak']) {
    if (key in curve) number(curve[key], key === 'from' ? '起始倍率' : '峰值倍率', 0.1, 4);
  }
  for (const key of ['peakFrame', 'settleFrame']) {
    if (key in curve) number(curve[key], key === 'peakFrame' ? '峰值帧' : '回落帧', 1, MAX_FRAME, true);
  }
  if (curve.settleFrame <= curve.peakFrame) fail('回落帧须晚于峰值帧');
}
const opFields = new Map(
  Object.entries({
    move: ['clipId', 'start', 'track'],
    trim: ['clipId', ...timingKeys, 'sourceStart'],
    remove: ['clipId'],
    split: ['clipId', 'at'],
    duplicate: ['clipId', 'start'],
    rippleDelete: ['clipId'],
    closeGap: ['clipId'],
    mediaStyle: ['clipId', ...mediaProperties],
    setText: ['clipId', 'text'],
    style: ['clipId', ...styleKeys],
    keyframes: ['clipId', 'keys'],
    addTitle: ['text', 'track', ...timingKeys, ...styleKeys],
    addMotion: ['text', 'track', ...timingKeys, ...styleKeys],
    addAsset: ['assetId', 'track', ...timingKeys, 'sourceStart'],
  })
);

// Validate literal arguments both when installing a macro and when a command is executed.
export function validateOp(op, template = false) {
  const fields = opFields.get(op?.type);
  if (!fields) fail('不支持的时间轴操作');
  objectWithKeys(op, ['type', ...fields]);
  if (fields.includes('clipId')) {
    if (template) {
      if (op.clipId !== '$selected') fail('技能模板的片段目标必须为 $selected');
    } else {
      identifier(op.clipId, '片段 ID');
    }
  }
  if (op.type === 'addAsset') identifier(op.assetId, '素材 ID');
  if (['addTitle', 'addMotion', 'setText'].includes(op.type)) stringValue(op.text, '文字', 2000, true);
  if (op.type === 'split') number(op.at, '分割帧', 1, MAX_FRAME - 1, true);
  if (op.type === 'mediaStyle') {
    if (!mediaProperties.some((key) => key in op)) fail('请选择要修改的媒体属性');
    if ('volume' in op) number(op.volume, '音量倍率', 0, 2);
    if ('muted' in op && typeof op.muted !== 'boolean') fail('静音应为布尔值');
    if ('opacity' in op) number(op.opacity, '不透明度', 0, 1);
    if ('scale' in op) number(op.scale, '缩放倍率', 0.1, 4);
  }
  if ('start' in op) number(op.start, '起始帧', 0, MAX_FRAME - 1, true);
  if ('duration' in op) number(op.duration, '时长', 1, MAX_FRAME, true);
  if ('sourceStart' in op) number(op.sourceStart, '源起始帧', 0, MAX_FRAME - 1, true);
  if ('track' in op && ![...visualTracks, ...audioTracks].includes(op.track))
    fail('轨道范围为 V1 至 V8、A1 至 A4');
  if ('color' in op && (typeof op.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(op.color)))
    fail('颜色请使用六位十六进制色值');
  if (op.type === 'keyframes') validatedKeys(op.keys);
  if ('pop' in op) checkPop(op.pop);
  if ('typography' in op) typographyStyle(op.typography);
  if ('fontSize' in op) number(op.fontSize, '字号', 6, 512);
  if ('x' in op) number(op.x, '水平位置', 0, 1);
  if ('y' in op) number(op.y, '垂直位置', 0, 1);
  if ('effect' in op && !['none', 'pop'].includes(op.effect)) fail('未知文字动效');
  if (op.type === 'style' && !styleKeys.some((key) => key in op)) fail('请选择要修改的样式');
  if (op.type === 'move' && !('start' in op || 'track' in op)) fail('请指定新的位置或轨道');
  if (op.type === 'trim' && !['start', 'duration', 'sourceStart'].some((key) => key in op))
    fail('请指定要修剪的范围');
  return op;
}

export function isText(clip) {
  return clip.kind === 'title' || clip.kind === 'motion';
}

function checkPlacement(project, clip) {
  number(clip.start, '起始帧', 0, MAX_FRAME - 1, true);
  number(clip.duration, '时长', 1, MAX_FRAME, true);
  if (clip.start + clip.duration > MAX_FRAME) fail('片段超过工程时长上限');
  if ((clip.motionOffset ?? 0) + clip.duration > MAX_FRAME) fail('动画源帧超出可编辑范围');
  if (clip.kind === 'audio' ? !audioTracks.includes(clip.track) : !visualTracks.includes(clip.track)) {
    fail('音频应放在 A1 至 A4，画面应放在 V1 至 V8');
  }
  if (clip.assetId) {
    const asset = project.assets.find((item) => item.id === clip.assetId);
    if (!asset) fail('素材不在当前工程中');
    const sourceStart = clip.sourceStart ?? 0;
    number(sourceStart, '源起始帧', 0, MAX_FRAME - 1, true);
    if (asset.kind === 'image' && sourceStart !== 0) fail('静态图片没有源入点');
    if (
      asset.kind !== 'image' &&
      Number.isFinite(asset.durationFrames) &&
      sourceStart + clip.duration > asset.durationFrames
    )
      fail('片段超过源素材时长');
  }
  const overlap = project.clips.find(
    (other) =>
      other.id !== clip.id &&
      other.track === clip.track &&
      clip.start < other.start + other.duration &&
      other.start < clip.start + clip.duration
  );
  if (overlap) fail(`${clip.track} 轨道的这个区间已有片段，请换轨或调整起始帧`);
}

function nextId(clips) {
  const taken = new Set(clips.map((c) => c.id));
  let index = clips.length + 1;
  while (taken.has('clip-' + index)) index++;
  return 'clip-' + index;
}

function styled(base, op) {
  const result = { ...base };
  for (const key of styleKeys) if (key in op) result[key] = op[key];
  if (op.typography) result.typography = typographyStyle(op.typography, base.typography);
  if (op.pop || result.effect === 'pop') {
    result.pop = { ...DEFAULT_POP, ...base.pop, ...op.pop };
    checkPop(result.pop);
  }
  if (result.effect === 'pop') result.kind = 'motion';
  return result;
}

function appended(project, op) {
  if (project.clips.length >= MAX_CLIPS) fail('工程片段数量已达上限');
  let clip;
  if (op.type === 'addAsset') {
    const asset = project.assets.find((item) => item.id === op.assetId);
    if (!asset) fail('素材不在当前工程中');
    if (!['video', 'image', 'audio'].includes(asset.kind)) fail('素材类型无效');
    const audio = asset.kind === 'audio';
    const sourceStart = op.sourceStart ?? 0;
    const remaining =
      asset.kind !== 'image' && Number.isFinite(asset.durationFrames)
        ? asset.durationFrames - sourceStart
        : 3 * project.fps;
    clip = {
      kind: audio ? 'audio' : 'video',
      track: op.track ?? (audio ? 'A1' : 'V1'),
      assetId: asset.id,
      sourceStart,
      duration: op.duration ?? remaining,
    };
  } else {
    const motion = op.type === 'addMotion';
    clip = styled(
      {
        kind: motion ? 'motion' : 'title',
        track: op.track ?? 'V2',
        text: stringValue(op.text, '文字', 2000, true),
        x: 0.5,
        y: 0.5,
        color: motion ? '#B7F552' : '#FFFFFF',
        fontSize: motion ? 90 : 64,
        effect: motion ? 'pop' : 'none',
        duration: op.duration ?? 2 * project.fps,
      },
      op
    );
  }
  clip.id = nextId(project.clips);
  clip.start =
    op.start ??
    project.clips.reduce(
      (end, other) => (other.track === clip.track ? Math.max(end, other.start + other.duration) : end),
      0
    );
  checkPlacement(project, clip);
  return { ...project, clips: [...project.clips, clip] };
}

function checkAnchor(project, clip) {
  if (!clip.anchorId) return;
  const parent = project.clips.find((c) => c.id === clip.anchorId);
  const asset = parent && project.assets.find((a) => a.id === parent.assetId);
  if (!isText(clip) || !asset || !['audio', 'video'].includes(asset.kind))
    fail('绑定目标必须是当前工程的音视频片段');
  if (clip.start < parent.start || clip.start + clip.duration > parent.start + parent.duration) {
    fail('绑定的字幕或弹字超出源片段区间');
  }
}

function retimeAnchors(project, before, after) {
  // A cue is stored in timeline frames. Remove the change in source in-point
  // when mapping to the new timeline so that a left trim keeps it on the word.
  const offset = after.start - before.start - ((after.sourceStart ?? 0) - (before.sourceStart ?? 0));
  const affected = new Set([after.id]);
  const clips = [];
  for (const clip of project.clips) {
    if (clip.id === before.id) {
      clips.push(after);
      continue;
    }
    if (clip.anchorId !== before.id) {
      clips.push(clip);
      continue;
    }
    const oldStart = clip.start + offset;
    const start = Math.max(oldStart, after.start);
    const end = Math.min(oldStart + clip.duration, after.start + after.duration);
    if (start >= end) continue;
    if (
      start > oldStart &&
      (clip.keyframes?.length ||
        clip.effect === 'pop' ||
        (clip.kind === 'motion' && clip.effect === undefined))
    ) {
      fail('左裁切穿过已绑定弹字，请先调整弹字范围或将剪点移到弹字外');
    }
    clips.push({ ...clip, start, duration: end - start });
    affected.add(clip.id);
  }
  const next = { ...project, clips };
  for (const clip of clips) {
    if (affected.has(clip.id)) {
      checkPlacement(next, clip);
      checkAnchor(next, clip);
    }
  }
  return next;
}

function setMediaProperties(project, clip, op) {
  const asset = project.assets.find((a) => a.id === clip.assetId);
  if (!asset || isText(clip)) fail('请选择视频、图片或音频片段');
  if (asset.kind === 'image' && audioProperties.some((key) => key in op)) fail('图片没有音轨');
  if (asset.kind === 'audio' && pictureProperties.some((key) => key in op)) fail('音频没有画面');
  const result = { ...clip };
  for (const key of mediaProperties) if (key in op) result[key] = op[key];
  return result;
}

function idAllocator(clips) {
  const used = new Set(clips.map((clip) => clip.id));
  let serial = clips.length + 1;
  return () => {
    while (used.has('clip-' + serial)) serial++;
    const id = 'clip-' + serial++;
    used.add(id);
    return id;
  };
}

function checkedBatch(project, clips, changed) {
  if (clips.length > MAX_CLIPS) fail('工程片段数量已达上限');
  const next = { ...project, clips };
  for (const clip of clips)
    if (changed.has(clip.id)) {
      checkPlacement(next, clip);
      checkAnchor(next, clip);
    }
  return next;
}

function divided(project, clip, at, rightId) {
  const offset = at - clip.start;
  const left = { ...clip, duration: offset };
  const right = { ...clip, id: rightId, start: at, duration: clip.duration - offset };
  delete right.linkGroup; // An individual cut keeps only the left member in its original pair.
  if (clip.assetId && project.assets.find((a) => a.id === clip.assetId)?.kind !== 'image') {
    right.sourceStart = (clip.sourceStart ?? 0) + offset;
  }
  if (
    clip.keyframes?.length ||
    clip.effect === 'pop' ||
    (clip.kind === 'motion' && clip.effect === undefined)
  ) {
    right.motionOffset = (clip.motionOffset ?? 0) + offset;
  }
  return [left, right];
}

function splitClip(project, source, at) {
  if (at <= source.start || at >= source.start + source.duration) fail('分割点必须在片段内部');
  const newId = idAllocator(project.clips);
  const [left, right] = divided(project, source, at, newId());
  const changed = new Set([left.id, right.id]);
  const clips = [];
  for (const clip of project.clips) {
    if (clip.id === source.id) {
      clips.push(left, right);
    } else if (clip.anchorId !== source.id || clip.start + clip.duration <= at) {
      clips.push(clip);
    } else if (clip.start >= at) {
      clips.push({ ...clip, anchorId: right.id });
      changed.add(clip.id);
    } else {
      const [first, second] = divided(project, clip, at, newId());
      second.anchorId = right.id;
      clips.push(first, second);
      changed.add(first.id);
      changed.add(second.id);
    }
  }
  return checkedBatch(project, clips, changed);
}

function duplicateClip(project, source, requestedStart) {
  const newId = idAllocator(project.clips);
  const start =
    requestedStart ??
    project.clips.reduce(
      (end, clip) => (clip.track === source.track ? Math.max(end, clip.start + clip.duration) : end),
      0
    );
  const copy = { ...source, id: newId(), start };
  delete copy.linkGroup;
  const delta = start - source.start;
  const copies = [
    copy,
    ...project.clips
      .filter((clip) => clip.anchorId === source.id)
      .map((clip) => ({ ...clip, id: newId(), anchorId: copy.id, start: clip.start + delta })),
  ];
  return checkedBatch(project, [...project.clips, ...copies], new Set(copies.map((clip) => clip.id)));
}

// Ripple is a selected-track edit. Attached subtitles move together with each
// affected source. All new positions are checked before returning the project.
function compactTrack(project, source, remove) {
  const cut = remove ? source.start + source.duration : source.start;
  const previousEnd = remove
    ? source.start
    : project.clips.reduce(
        (end, clip) =>
          clip.track === source.track && clip.start < source.start
            ? Math.max(end, clip.start + clip.duration)
            : end,
        0
      );
  const amount = cut - previousEnd;
  if (!amount) fail('所选片段前没有空隙');
  const moving = new Set(
    project.clips.filter((clip) => clip.track === source.track && clip.start >= cut).map((clip) => clip.id)
  );
  const changed = new Set();
  const clips = [];
  for (const clip of project.clips) {
    if (remove && (clip.id === source.id || clip.anchorId === source.id)) continue;
    if (moving.has(clip.id) || moving.has(clip.anchorId)) {
      clips.push({ ...clip, start: clip.start - amount });
      changed.add(clip.id);
    } else {
      clips.push(clip);
    }
  }
  return checkedBatch(project, clips, changed);
}

export function editTimeline(project, op) {
  const next = editUnlockedTimeline(project, op);
  if (op.type === 'remove' || op.type === 'rippleDelete') next.clips = removeOrphanLinks(next.clips);
  return assertUnlocked(project, next);
}
function editUnlockedTimeline(project, op) {
  validateOp(op);
  if (op.type.startsWith('add')) return appended(project, op);
  const before = project.clips.find((clip) => clip.id === op.clipId);
  if (!before) fail('当前工程找不到这个片段');
  if (op.type === 'remove')
    return { ...project, clips: project.clips.filter((c) => c.id !== before.id && c.anchorId !== before.id) };
  switch (op.type) {
    case 'split':
      return splitClip(project, before, op.at);
    case 'duplicate':
      return duplicateClip(project, before, op.start);
    case 'rippleDelete':
      return compactTrack(project, before, true);
    case 'closeGap':
      return compactTrack(project, before, false);
  }
  let after = { ...before };
  switch (op.type) {
    case 'move':
      after.start = op.start ?? before.start;
      after.track = op.track ?? before.track;
      break;
    case 'trim': {
      const delta = (op.start ?? before.start) - before.start;
      after.start += delta;
      after.duration = op.duration ?? before.duration - delta;
      const asset = before.assetId && project.assets.find((a) => a.id === before.assetId);
      if (asset && asset.kind !== 'image')
        after.sourceStart = op.sourceStart ?? (before.sourceStart ?? 0) + delta;
      else if (op.sourceStart) fail('只有音视频片段支持源入点');
      break;
    }
    case 'mediaStyle':
      after = setMediaProperties(project, before, op);
      break;
    case 'keyframes':
      if (!isText(before)) fail('请选择文字或关键词动效。');
      if (op.keys.length) after.keyframes = validatedKeys(op.keys);
      else delete after.keyframes;
      break;
    case 'setText':
      if (!isText(before)) fail('请选择文字或动效片段');
      after.text = stringValue(op.text, '文字', 2000, true);
      break;
    case 'style':
      if (!isText(before)) fail('请选择文字或动效片段');
      after = styled(before, op);
      break;
  }
  if ((op.type === 'move' || op.type === 'trim') && project.clips.some((c) => c.anchorId === before.id)) {
    return retimeAnchors(project, before, after);
  }
  checkPlacement(project, after);
  checkAnchor(project, after);
  return { ...project, clips: project.clips.map((clip) => (clip.id === before.id ? after : clip)) };
}

export function newProject({ id, name, demo = false }) {
  const project = {
    id: identifier(id, '工程 ID'),
    name: stringValue(name, '工程名称', 100),
    width: 1280,
    height: 720,
    fps: 24,
    revision: 0,
    clips: [],
    assets: [],
    skillIds: [],
    installedSkills: [],
    messages: [],
    canUndo: false,
  };
  if (!demo) return project;
  return [
    {
      type: 'addTitle',
      text: '光的轨迹',
      start: 0,
      duration: 62,
      fontSize: 100,
      color: '#F5FAFF',
      x: 0.32,
      y: 0.55,
    },
    {
      type: 'addMotion',
      text: '色彩交织',
      start: 72,
      duration: 64,
      fontSize: 96,
      color: '#BCF35B',
      x: 0.32,
      y: 0.55,
    },
  ].reduce(editTimeline, project);
}

// Media URLs, skills, revision and chat history come from the destination
// project. Only the whitelisted timeline data is accepted from an interchange.
export function validateInterchangeTimeline(project, clips) {
  if (!Array.isArray(clips) || clips.length > MAX_CLIPS) fail('导入的片段列表无效或过大');
  const accepted = [];
  const ids = new Set();
  for (const item of clips) {
    if (!item || typeof item !== 'object') fail('片段定义无效');
    const text = isText(item);
    if (!text && !['video', 'audio'].includes(item.kind)) fail('工程包含不支持的片段类型');
    const mediaKeys = ['assetId', 'sourceStart', 'linkGroup', ...mediaProperties];
    objectWithKeys(
      item,
      [
        'id',
        'kind',
        'track',
        'start',
        'duration',
        ...(text ? ['text', 'anchorId', 'motionOffset', 'keyframes', ...styleKeys] : mediaKeys),
      ],
      '片段'
    );
    const id = identifier(item.id, '片段 ID');
    if (ids.has(id)) fail('导入的工程有重复的片段 ID');
    let clip = { id, kind: item.kind, track: item.track, start: item.start, duration: item.duration };
    if (text) {
      const op = { type: item.kind === 'motion' ? 'addMotion' : 'addTitle', text: item.text };
      for (const key of styleKeys) if (key in item) op[key] = item[key];
      validateOp(op);
      clip = styled(
        {
          ...clip,
          text: stringValue(item.text, '文字', 2000, true),
          effect: item.kind === 'motion' ? 'pop' : 'none',
        },
        op
      );
      if ('motionOffset' in item)
        clip.motionOffset = number(item.motionOffset, '动画源帧', 0, MAX_FRAME - 1, true);
      if (item.keyframes?.length) clip.keyframes = validatedKeys(item.keyframes);
      else if (item.keyframes !== undefined) validatedKeys(item.keyframes);
      if ('anchorId' in item) clip.anchorId = identifier(item.anchorId, '字幕绑定 ID');
    } else {
      const assetId = identifier(item.assetId, '素材 ID');
      const asset = project.assets.find((a) => a.id === assetId);
      if (
        !asset ||
        !['video', 'audio', 'image'].includes(asset.kind) ||
        (item.kind === 'audio') !== (asset.kind === 'audio')
      )
        fail('片段引用的工程素材无效');
      clip.assetId = assetId;
      if (item.linkGroup !== undefined) clip.linkGroup = identifier(item.linkGroup, '音画链接 ID');
      const properties = Object.fromEntries(
        mediaProperties.filter((key) => key in item).map((key) => [key, item[key]])
      );
      if (Object.keys(properties).length) {
        const op = validateOp({ type: 'mediaStyle', clipId: id, ...properties });
        clip = setMediaProperties(project, clip, op);
      }
      clip.sourceStart =
        'sourceStart' in item ? number(item.sourceStart, '源起始帧', 0, MAX_FRAME - 1, true) : 0;
    }
    checkPlacement({ ...project, clips: accepted }, clip);
    ids.add(id);
    accepted.push(clip);
  }
  const next = { ...project, clips: accepted };
  for (const clip of accepted) checkAnchor(next, clip);
  validateLinkGroups(next);
  return accepted;
}
