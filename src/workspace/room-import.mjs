import { typographyStyle } from '../domain/title-style.mjs';
import path from 'node:path';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify, isDeepStrictEqual } from 'node:util';
import {
  newProject,
  validateInterchangeTimeline,
  validateTrackStates,
  removeOrphanLinks,
} from '../domain/index.mjs';
import { changeRange, editMarkers } from './navigation.mjs';
import { canvasSettings } from './settings.mjs';
import { receiveAsset } from '../media.mjs';

const exec = promisify(execFile);
const limit = 512 * 1024 * 1024;
const identity = /^[a-zA-Z0-9][\w-]{0,127}$/;
const stageHex = '#10131b';

function issue(message, code = 'ROOM_UNSUPPORTED', status = 422) {
  throw Object.assign(new Error(message), { code, status });
}
const unsupported = (detail) => issue('原工程已保留。当前无法原样回流：' + detail);
const invalid = (detail) => issue('Editroom 工程无效：' + detail, 'ROOM_INVALID', 400);
function list(value, cap, label) {
  if (!Array.isArray(value) || value.length > cap) invalid(label);
  return value;
}
function allowed(obj, names, label) {
  if (!obj || Array.isArray(obj) || typeof obj !== 'object') invalid(label);
  const unknown = Object.keys(obj).find((k) => !names.includes(k) && obj[k] != null);
  if (unknown) unsupported(label + '含有字段 ' + unknown);
}
function checkIds(array, label) {
  const ids = new Set();
  for (const row of array) {
    if (!row || typeof row.id !== 'string' || !identity.test(row.id) || ids.has(row.id))
      invalid(label + '标识重复或无效');
    ids.add(row.id);
  }
}
function finite(value, label) {
  if (!Number.isFinite(value)) invalid(label);
  return value;
}
function frames(seconds, fps) {
  const exact = finite(seconds, '片段时间') * fps,
    nearest = Math.round(exact);
  if (nearest < 0 || Math.abs(exact - nearest) > 0.001) unsupported('时间不在工程帧边界上');
  return nearest;
}
function hex(color) {
  if (!color || (color.a ?? 1) !== 1) unsupported('带透明度的原生颜色');
  return (
    '#' +
    ['r', 'g', 'b']
      .map((k) => {
        const n = finite(color[k], '颜色');
        if (n < 0 || n > 1) unsupported('HDR 色值');
        return Math.round(n * 255)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
  );
}
function trueOrValue(o, defaults, label) {
  for (const [key, neutral] of Object.entries(defaults)) {
    if (o[key] != null && o[key] !== neutral) unsupported(label + '的 ' + key);
  }
}

async function containedFile(root, input, bytes) {
  if (typeof input !== 'string' || !input || /[\\\0\r\n]/.test(input) || input.split('/').includes('..'))
    issue('原生素材或工程路径超出托管目录。', 'ROOM_PATH', 400);
  const absolute = path.resolve(root, input),
    rel = path.relative(root, absolute);
  if (!rel || rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel))
    issue('原生素材或工程路径超出托管目录。', 'ROOM_PATH', 400);
  let location = root;
  for (const part of rel.split(path.sep)) {
    location = path.join(location, part);
    const st = await lstat(location);
    if (st.isSymbolicLink()) issue('托管工程内不能跟随符号链接。', 'ROOM_PATH', 400);
  }
  const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > bytes) invalid('文件类型或大小超限');
    if ((await realpath(location)) !== location) issue('托管目录发生变化。', 'ROOM_PATH', 400);
    return handle;
  } catch (e) {
    await handle.close();
    throw e;
  }
}
async function jsonFile(root, name, bytes, optional = false) {
  let handle;
  try {
    handle = await containedFile(root, name, bytes);
  } catch (e) {
    if (optional && e.code === 'ENOENT') return null;
    throw e;
  }
  try {
    return JSON.parse(await handle.readFile('utf8'));
  } catch {
    invalid(path.basename(name) + ' 不是有效 JSON');
  } finally {
    await handle.close();
  }
}
async function copyAsset(stage, p, root, asset) {
  const pth = asset.relativePath || asset.path;
  let handle;
  try {
    // An old absolute location can accompany a portable relative path. Never
    // resolve that saved location or its security-scoped bookmark.
    handle = await containedFile(root, pth, limit);
    const name = asset.name || path.basename(pth);
    const stream = handle.createReadStream({ autoClose: false });
    stream.headers = {};
    const added = await receiveAsset(stream, { dir: () => stage }, p, name);
    if (added.kind !== asset.kind) invalid('素材类型与实际文件不符：' + name);
    p.assets.push(added);
    return added;
  } finally {
    await handle?.close();
  }
}

function validateSourceRoom(doc) {
  if (doc?.version !== 1) unsupported('未知的 .room 格式版本');
  const p = doc.project;
  allowed(
    p,
    [
      'width',
      'height',
      'fps',
      'hdr',
      'settingsLocked',
      'videoTracks',
      'audioTracks',
      'clips',
      'assets',
      'exportName',
      'exportDir',
      'markers',
      'inPoint',
      'outPoint',
      'magicHistory',
      'captions',
      'captionFixes',
      'folders',
      'hiddenMedia',
    ],
    '工程'
  );
  if (p.hdr || p.captions || Object.keys(p.captionFixes || {}).length) unsupported('HDR 或原生转写字幕轨');
  if (p.folders?.length || p.hiddenMedia?.length) unsupported('链接素材文件夹或隐藏媒体');
  checkIds(list(p.clips, 10000, '片段数量'), '片段');
  checkIds(list(p.assets, 128, '素材数量'), '素材');
  const tracks = [...list(p.videoTracks, 32, '视频轨道'), ...list(p.audioTracks, 32, '音频轨道')];
  checkIds(tracks, '轨道');
  for (const [kind, rows] of [
    ['video', p.videoTracks],
    ['audio', p.audioTracks],
  ])
    for (const t of rows) {
      allowed(
        t,
        ['id', 'kind', 'hidden', 'muted', 'locked', 'solo', 'gainDB', 'duckDB', 'duckUnder'],
        '轨道'
      );
      if (t.kind !== kind) invalid('轨道类型');
      trueOrValue(t, { gainDB: 0 }, '轨道');
      for (const key of ['locked', 'hidden', 'muted', 'solo'])
        if (t[key] != null && typeof t[key] !== 'boolean') invalid('轨道开关无效');
      if (t.duckUnder) unsupported('自动闪避');
    }
  const assets = new Set(p.assets.map((a) => a.id)),
    tv = new Set(p.videoTracks.map((t) => t.id)),
    ta = new Set(p.audioTracks.map((t) => t.id));
  for (const c of p.clips) {
    allowed(
      c,
      [
        'id',
        'trackID',
        'kind',
        'assetID',
        'start',
        'duration',
        'sourceStart',
        'speed',
        'fadeIn',
        'fadeOut',
        'fadeInCurve',
        'fadeOutCurve',
        'gainDB',
        'linkID',
        'color',
        'text',
        'transform',
        'dropShadow',
        'reversed',
        'freeze',
        'captioned',
      ],
      '片段'
    );
    if (!['video', 'audio', 'image', 'solid', 'text'].includes(c.kind)) unsupported('片段类型 ' + c.kind);
    if (!(c.kind === 'audio' ? ta : tv).has(c.trackID)) invalid('片段轨道');
    if (['video', 'audio', 'image'].includes(c.kind) && !assets.has(c.assetID)) invalid('素材引用丢失');
    trueOrValue(
      c,
      { speed: 1, fadeIn: 0, fadeOut: 0, freeze: false, reversed: false, captioned: false },
      '片段'
    );
    if (c.dropShadow != null) {
      const fx = c.dropShadow;
      if (
        !(
          fx.on === true &&
          fx.opacity === 0 &&
          fx.blur === 0 &&
          fx.distance === 0 &&
          fx.color?.r === 0 &&
          fx.color?.g === 0 &&
          fx.color?.b === 0 &&
          fx.color?.a === 1
        )
      )
        unsupported('原生阴影效果');
    }
    if (c.duration <= 0) invalid('片段时长');
  }
  return p;
}
function staticText(c, height) {
  const t = c.text;
  allowed(t, ['string', 'fontName', 'bold', 'size', 'color', 'x', 'y', 'outline', 'shadow'], '标题');
  const factor = height / 1080;
  const patch = { fontFamily: t.fontName === '' ? 'system-ui' : t.fontName, bold: t.bold };
  if (t.outline) {
    allowed(t.outline, ['on', 'color', 'width'], '标题描边');
    patch.outlineWidth = t.outline.on ? finite(t.outline.width, '描边宽度') * factor : 0;
    patch.outlineColor = hex(t.outline.color).toUpperCase();
  }
  if (t.shadow) {
    allowed(t.shadow, ['on', 'color', 'opacity', 'blur', 'distance'], '标题阴影');
    patch.shadowOpacity = t.shadow.on ? finite(t.shadow.opacity, '阴影强度') : 0;
    patch.shadowColor = hex(t.shadow.color).toUpperCase();
    patch.shadowBlur = finite(t.shadow.blur, '阴影模糊') * factor;
    patch.shadowOffsetY = finite(t.shadow.distance, '阴影偏移') * factor;
  }
  const typography = typographyStyle(patch);
  return {
    text: t.string,
    ...(t.outline || t.shadow || t.fontName !== 'PingFang SC' || !t.bold ? { typography } : {}),
    fontSize: (finite(t.size, '字号') * height) / 1080,
    color: hex(t.color).toUpperCase(),
    x: t.x,
    y: t.y,
  };
}
function gain(db) {
  const v = finite(db ?? 0, '增益');
  if (v > 20 * Math.log10(2) + 1e-8 || v < -60) unsupported('音频增益超出工作台范围');
  return v <= -60 ? { muted: true } : v === 0 ? {} : { volume: Math.min(2, 10 ** (v / 20)) };
}
function transform(c) {
  const t = c.transform;
  if (!t) return {};
  allowed(t, ['x', 'y', 'scale'], '媒体空间变换');
  return { scale: t.scale ?? 1, x: 0.5 + (t.x ?? 0), y: 0.5 + (t.y ?? 0) };
}
function placeTracks(tracks, used, hints, prefix, max) {
  const active = tracks.filter((t) => used.has(t.id));
  if (active.length > max) unsupported('超过 ' + max + ' 条 ' + prefix + ' 轨');
  const hintsFor = active.map((t) => hints?.[t.id]);
  const preserve = hintsFor.every(
    (s, i) =>
      typeof s === 'string' &&
      s[0] === prefix &&
      Number.isInteger(Number(s.slice(1))) &&
      Number(s.slice(1)) >= 1 &&
      Number(s.slice(1)) <= max &&
      (!i || Number(s.slice(1)) > Number(hintsFor[i - 1].slice(1)))
  );
  return new Map(active.map((t, i) => [t.id, preserve ? hintsFor[i] : prefix + (i + 1)]));
}
function linkedAudio(p, meta) {
  const links = new Map();
  for (const c of p.clips)
    if (c.linkID) {
      const group = links.get(c.linkID) || [];
      group.push(c);
      links.set(c.linkID, group);
    }
  const linked = new Map(),
    folded = new Set(),
    external = new Map();
  for (const group of links.values()) {
    const video = group.find((c) => c.kind === 'video'),
      audio = group.find((c) => c.kind === 'audio');
    if (
      video &&
      audio &&
      group.length === 2 &&
      p.assets.find((a) => a.id === audio.assetID)?.kind === 'audio'
    ) {
      const groupId = meta?.externalLinks?.[audio.linkID] || audio.linkID;
      external.set(video.id, groupId);
      external.set(audio.id, groupId);
      continue;
    }
    const proxy = meta?.proxies?.[video?.assetID];
    const sameSource =
      audio &&
      video &&
      (audio.assetID === video.assetID || (proxy && meta.assets[audio.assetID] === proxy.assetId));
    const expectedIn = (video?.sourceStart ?? 0) + (proxy?.sourceStart ?? 0) / p.fps;
    if (
      group.length !== 2 ||
      !sameSource ||
      Math.abs((audio.sourceStart ?? 0) - expectedIn) > 1e-7 ||
      ['start', 'duration'].some((k) => Math.abs(audio[k] - video[k]) > 1e-7)
    )
      unsupported('链接音画具有独立的入点、时长或帧位置');
    linked.set(video.id, audio);
    folded.add(audio.id);
  }
  return { linked, folded, external };
}
function recoveredMotion(parts, snap, meta, room, tracks, anchoredId) {
  const original = meta.original.clips
    .filter((c) => meta.clips[c.id] === snap.id)
    .sort((a, b) => a.start - b.start);
  const ordered = parts.toSorted((a, b) => a.start - b.start);
  if (!ordered.length || original.length !== ordered.length) unsupported('弹词被拆成无法对应的动画片段');
  const delta = ordered[0].start - original[0].start;
  for (const [i, c] of ordered.entries()) {
    const old = original[i];
    if (
      c.id !== old.id ||
      Math.abs(c.start - old.start - delta) > 1e-7 ||
      !isDeepStrictEqual(c.transform, old.transform) ||
      c.trackID !== ordered[0].trackID ||
      !isDeepStrictEqual(c.text, ordered[0].text) ||
      (i !== ordered.length - 1 && Math.abs(c.duration - old.duration) > 1e-7)
    )
      unsupported('弹词各段的变换、文字或位置不一致');
  }
  const first = ordered[0],
    last = ordered.at(-1),
    style = staticText(first, room.height);
  if (parts.some((c) => c.transform) && (style.x !== snap.x || style.y !== snap.y))
    unsupported('弹词分别修改了文字中心和缩放中心');
  return {
    ...snap,
    ...style,
    id: anchoredId,
    start: frames(first.start, room.fps),
    duration: frames(last.start + last.duration - first.start, room.fps),
    track: tracks.get(first.trackID),
  };
}

async function readRoom({ store, rootDirectory, roomFile = 'Timeline.room', name }) {
  if (!path.isAbsolute(rootDirectory)) invalid('来源须为托管工程绝对目录');
  if ((await lstat(rootDirectory)).isSymbolicLink()) issue('不能使用链接的托管目录。', 'ROOM_PATH', 400);
  const root = await realpath(rootDirectory);
  if (path.isAbsolute(roomFile)) roomFile = path.relative(rootDirectory, roomFile);
  if (path.extname(roomFile).toLowerCase() !== '.room') invalid('工程扩展名');
  const room = validateSourceRoom(await jsonFile(root, roomFile, 8 * 1024 * 1024));
  const meta = await jsonFile(root, 'motionweave-room-map.json', 16 * 1024 * 1024, true);
  const snapshot = meta ? await jsonFile(root, 'motionweave.json', 4 * 1024 * 1024) : null;
  if (
    meta &&
    (meta.version !== 1 ||
      !meta.original ||
      !Array.isArray(meta.original.clips) ||
      !meta.clips ||
      !snapshot ||
      !Array.isArray(snapshot.clips))
  )
    invalid('外部编辑映射不完整');
  const sourceAssets = new Map(room.assets.map((a) => [a.id, a]));
  const snapClips = new Map((snapshot?.clips || []).map((c) => [c.id, c]));
  const prefix = path.basename(roomFile, path.extname(roomFile));
  const p = {
    ...newProject({ id: randomUUID(), name: name ?? (snapshot?.name ? snapshot.name + ' · 回流' : prefix) }),
    ...canvasSettings(room),
  };
  const stage = await mkdtemp(path.join(store.root, 'room-import-'));
  await mkdir(path.join(stage, 'media'));
  try {
    const proxies = meta?.proxies || {},
      titleProxies = meta?.titleProxies || {};
    const imported = new Map();
    let total = 0;
    if (
      snapshot?.fps &&
      snapshot.fps !== room.fps &&
      (Object.keys(proxies).length ||
        Object.keys(titleProxies).length ||
        [...snapClips.values()].some((c) => c.kind === 'motion'))
    )
      unsupported('同时修改原生帧率与已有弹词或代理，无法唯一还原帧级动画');
    for (const a of room.assets) {
      const sizeCheck = await containedFile(root, a.relativePath || a.path, limit);
      try {
        total += (await sizeCheck.stat()).size;
        if (total > limit) invalid('素材总大小超过 512 MB');
        const generated = proxies[a.id] || titleProxies[a.id];
        if (generated) {
          const proof = generated.sha256;
          if (!/^[a-f0-9]{64}$/.test(proof ?? ''))
            unsupported('代理缺少原始校验信息，请重新从工作台打开工程');
          const hash = createHash('sha256');
          for await (const chunk of sizeCheck.createReadStream({ autoClose: false })) hash.update(chunk);
          if (hash.digest('hex') !== proof)
            unsupported('原生代理已被替换，无法将新像素还原为旧的透明度或几何参数');
        }
      } finally {
        await sizeCheck.close();
      }
      if (!proxies[a.id] && !titleProxies[a.id]) imported.set(a.id, await copyAsset(stage, p, root, a));
    }
    const primaryFor = new Map();
    for (const [nativeId, projectId] of Object.entries(meta?.assets || {}))
      if (!proxies[nativeId] && imported.has(nativeId)) primaryFor.set(projectId, nativeId);
    const verified = new Map();
    for (const proxy of Object.values(proxies)) {
      const nativeId = primaryFor.get(proxy.assetId),
        original = imported.get(nativeId);
      if (!original || !/^[a-f0-9]{64}$/.test(proxy.sourceSha256 ?? ''))
        unsupported('代理缺少原素材校验信息，请重新生成源工作区');
      if (!verified.has(nativeId)) {
        const h = await open(path.join(stage, 'media', path.basename(original.url)), 'r');
        try {
          const hash = createHash('sha256');
          for await (const chunk of h.createReadStream({ autoClose: false })) hash.update(chunk);
          verified.set(nativeId, hash.digest('hex'));
        } finally {
          await h.close();
        }
      }
      if (verified.get(nativeId) !== proxy.sourceSha256)
        unsupported('代理与原素材已不匹配，请先在原生工程中更新代理');
    }
    const { linked, folded, external } = linkedAudio(room, meta);
    const end = room.clips.reduce((max, c) => Math.max(max, frames(c.start + c.duration, room.fps)), 0);
    const bg = room.clips.find(
      (c) =>
        c.kind === 'solid' &&
        c.trackID === room.videoTracks[0]?.id &&
        c.start === 0 &&
        frames(c.duration, room.fps) >= end &&
        !c.transform &&
        hex(c.color) === stageHex
    );
    const visible = room.clips.filter((c) => !folded.has(c.id) && c.id !== bg?.id);
    const vidUsed = new Set(visible.filter((c) => c.kind !== 'audio').map((c) => c.trackID));
    const audUsed = new Set(visible.filter((c) => c.kind === 'audio').map((c) => c.trackID));
    const childTracks = new Map();
    for (const [vid, audio] of linked) {
      const parent = room.clips.find((c) => c.id === vid);
      if (childTracks.has(audio.trackID) && childTracks.get(audio.trackID) !== parent.trackID)
        unsupported('多条视频轨共用同一个链接声音通道');
      childTracks.set(audio.trackID, parent.trackID);
    }
    for (const t of room.videoTracks)
      if (t.id !== bg?.trackID && (t.muted || t.solo || t.hidden || t.locked)) vidUsed.add(t.id);
    for (const t of room.audioTracks)
      if (!childTracks.has(t.id) && !meta?.tracks?.[t.id]?.startsWith('V') && (t.muted || t.solo || t.locked))
        audUsed.add(t.id);
    const tracks = new Map([
      ...placeTracks(room.videoTracks, vidUsed, meta?.tracks, 'V', bg ? 8 : 7),
      ...placeTracks(room.audioTracks, audUsed, meta?.tracks, 'A', 4),
    ]);
    // Native empty areas are black. Keep this as an actual source-colour layer when no full-length workspace backing is present.
    if (!bg)
      room.videoTracks.filter((t) => vidUsed.has(t.id)).forEach((t, i) => tracks.set(t.id, 'V' + (i + 2)));
    const flags = {};
    const flagsOf = (t) =>
      Object.fromEntries(
        ['muted', 'solo', 'locked', 'hidden'].filter((k) => t[k] === true).map((k) => [k, true])
      );
    for (const t of [...room.videoTracks, ...room.audioTracks])
      if (tracks.has(t.id)) flags[tracks.get(t.id)] = flagsOf(t);
    // The native linked audio lane carries the actual audible state of a video.
    const overrides = new Map();
    for (const t of room.audioTracks) {
      const parent = childTracks.get(t.id),
        lane = parent ? tracks.get(parent) : meta?.tracks?.[t.id];
      if (!lane?.startsWith('V')) continue;
      const state = { muted: !!t.muted, solo: !!t.solo };
      if (overrides.has(lane) && !isDeepStrictEqual(overrides.get(lane), state))
        unsupported('同一视频轨的链接声音轨开关不一致');
      overrides.set(lane, state);
      flags[lane] = { ...flags[lane], ...state };
    }
    if (snapshot?.trackStates)
      for (const [name, state] of Object.entries(snapshot.trackStates)) {
        if (!Object.hasOwn(flags, name) && !Object.values(meta.tracks ?? {}).includes(name))
          flags[name] = state;
      }
    if (Object.values(flags).some((s) => Object.values(s).some(Boolean)))
      p.trackStates = validateTrackStates(flags);
    const solids = new Map();
    async function solidAsset(color) {
      if (solids.has(color)) return solids.get(color);
      if (p.assets.length >= 128) unsupported('纯色转换会超过素材数量上限');
      const file = path.join(stage, 'media', randomUUID() + '.png');
      await exec(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          `color=c=0x${color.slice(1)}:s=${p.width}x${p.height}`,
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-pix_fmt',
          'rgb24',
          file,
        ],
        { timeout: 15000, maxBuffer: 65536 }
      );
      const id = path.basename(file, '.png'),
        item = {
          id,
          name: '原生纯色 ' + color + '.png',
          kind: 'image',
          width: p.width,
          height: p.height,
          url: '/api/projects/' + p.id + '/media/' + id + '.png',
        };
      p.assets.push(item);
      solids.set(color, item);
      return item;
    }
    const clips = [],
      groups = new Map();
    if (!bg && end > 0) {
      const a = await solidAsset('#000000');
      clips.push({
        id: randomUUID(),
        kind: 'video',
        assetId: a.id,
        track: 'V1',
        start: 0,
        duration: end,
        sourceStart: 0,
      });
    }
    for (const c of visible) {
      const old = meta?.clips[c.id],
        snap = snapClips.get(old);
      const titleProxy = titleProxies[c.assetID];
      if (titleProxy) {
        const originalTitle = snapClips.get(titleProxy.clipId);
        if (
          !originalTitle ||
          !['title', 'motion'].includes(originalTitle.kind) ||
          c.kind !== 'video' ||
          c.transform ||
          linked.has(c.id)
        )
          unsupported('标题代理附加了不能映射的原生变换或素材');
        const motionOffset = (originalTitle.motionOffset ?? 0) + frames(c.sourceStart ?? 0, room.fps);
        const restored = {
          ...originalTitle,
          id: old || c.id,
          start: frames(c.start, room.fps),
          duration: frames(c.duration, room.fps),
          track: tracks.get(c.trackID),
        };
        if (motionOffset || originalTitle.motionOffset !== undefined) restored.motionOffset = motionOffset;
        clips.push(restored);
        continue;
      }
      if (old && snap?.kind === 'motion') {
        const group = groups.get(old) || [];
        group.push(c);
        groups.set(old, group);
        continue;
      }
      const base = {
        id: old || c.id,
        track: tracks.get(c.trackID),
        start: frames(c.start, room.fps),
        duration: frames(c.duration, room.fps),
      };
      let dest;
      if (c.kind === 'text') {
        if (c.transform) unsupported('自定义标题关键帧');
        dest = { ...base, kind: 'title', effect: 'none', ...staticText(c, room.height) };
      } else {
        const proxy = proxies[c.assetID],
          originalNative = proxy ? primaryFor.get(proxy.assetId) : c.assetID;
        const proxyClip = proxy ? snapClips.get(proxy.clipId) : null;
        const media = c.kind === 'solid' ? await solidAsset(hex(c.color)) : imported.get(originalNative);
        if (!media || (proxy && (!proxyClip || proxyClip.assetId !== proxy.assetId)))
          unsupported('代理对应的原始素材缺失或映射损坏');
        if (c.kind === 'audio' && media.kind !== 'audio') unsupported('从视频解链的独立音频');
        if ((c.kind === 'video' && media.kind !== 'video') || (c.kind === 'image' && media.kind !== 'image'))
          invalid('媒体和片段类型不一致');
        dest = {
          ...base,
          kind: c.kind === 'audio' ? 'audio' : 'video',
          assetId: media.id,
          sourceStart: frames(c.sourceStart ?? 0, room.fps) + (proxy?.sourceStart ?? 0),
        };
        if (proxy) {
          dest.opacity = proxyClip.opacity ?? 1;
          if (proxy.geometryBaked) {
            if (c.transform) unsupported('原生代理上叠加了新的几何变换，请保留原生版本');
            for (const key of ['x', 'y', 'scale']) if (key in proxyClip) dest[key] = proxyClip[key];
          }
        }
        if (dest.kind === 'audio') Object.assign(dest, gain(c.gainDB));
        else Object.assign(dest, transform(c));
        if (c.kind === 'video') {
          if (linked.has(c.id)) Object.assign(dest, gain(linked.get(c.id).gainDB));
          else if (sourceAssets.get(originalNative)?.hasAudio) dest.muted = true;
        }
      }
      if (snap?.anchorId) dest.anchorId = snap.anchorId;
      if (snap?.assetId && dest.assetId && ['video', 'audio'].includes(c.kind)) {
        const oldGain = snap.muted ? 0 : snap.volume ?? 1,
          newGain = dest.muted ? 0 : dest.volume ?? 1;
        if (Math.abs(oldGain - newGain) < 1e-7) {
          for (const key of ['muted', 'volume']) {
            if (key in snap) dest[key] = snap[key];
            else delete dest[key];
          }
        }
      }
      if (external.has(c.id)) dest.linkGroup = external.get(c.id);
      else if (snap?.linkGroup && !Object.values(meta?.externalLinks || {}).includes(snap.linkGroup))
        dest.linkGroup = snap.linkGroup;
      clips.push(dest);
    }
    for (const [old, group] of groups)
      clips.push(recoveredMotion(group, snapClips.get(old), meta, room, tracks, old));
    // Editroom's blade assigns new IDs to right-hand pieces. Rebind a cue after such a cut
    // only when there is one same-source media piece containing its complete timeline interval.
    for (const cue of clips.filter((c) => c.anchorId)) {
      const covers = (c) => cue.start >= c.start && cue.start + cue.duration <= c.start + c.duration;
      const parent = clips.find((c) => c.id === cue.anchorId);
      if (parent && covers(parent)) continue;
      const source = snapClips.get(cue.anchorId),
        oldAsset = primaryFor.get(source?.assetId);
      const asset = imported.get(oldAsset);
      const candidates = clips.filter((c) => c.assetId === asset?.id && c.kind === source?.kind && covers(c));
      if (candidates.length !== 1) unsupported('原生剪辑后的字幕绑定位置不唯一');
      cue.anchorId = candidates[0].id;
    }
    p.clips = validateInterchangeTimeline(p, removeOrphanLinks(clips));
    if (room.markers != null) {
      const markers = list(room.markers, 1000, '标记数量');
      checkIds(markers, '标记');
      p.markers = markers
        .map((m) => {
          allowed(m, ['id', 'name', 'time', 'tint'], '标记');
          const id = meta?.markers?.[m.id] || m.id;
          if (!identity.test(id)) invalid('标记映射');
          const single = editMarkers(
            { ...p, markers: [] },
            { op: 'add', label: m.name, color: m.tint, frame: frames(m.time, room.fps) }
          );
          return { ...single.markers[0], id };
        })
        .sort((a, b) => a.frame - b.frame);
      checkIds(p.markers, '回流标记');
    }
    if (room.inPoint != null || room.outPoint != null) {
      if (room.inPoint == null || room.outPoint == null)
        unsupported('只设置了单独的入点或出点，请在原生工程中补全选区');
      p.inOut = changeRange(p, {
        start: frames(room.inPoint, room.fps),
        end: frames(room.outPoint, room.fps),
      }).inOut;
    }
    await store.save(stage, { project: p, undo: [], redo: [] });
    await rename(stage, store.dir(p.id));
    return p;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
export async function importRoom(options) {
  try {
    return await readRoom(options);
  } catch (error) {
    if (error.status) throw error;
    if (error.code === 'ENOENT') issue('缺少 .room 或工程内的素材/映射文件。', 'ROOM_MISSING', 422);
    throw Object.assign(new Error('无法读取本地 Editroom 工程。', { cause: error }), {
      status: 422,
      code: 'ROOM_INVALID',
    });
  }
}
