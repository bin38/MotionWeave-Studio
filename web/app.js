import { CommandPalette } from './commands.js';
import { defaultType as typeDefaults } from './title-paint.js';
import { sampleMotion } from './motion-curve.js';
import { Preview, projectFrames, timecode, localURL, popScale } from './preview.js';
import { Storyboard } from './storyboard.js';
import { MediaProcessor } from './processor.js';
import { NativePanel } from './workbenches.js';
import { AssistantPanel } from './assistant.js';
import { Timeline, clipLabel } from './timeline.js';

const $ = (id) => document.getElementById(id);
const make = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
};
let project = null;
let selected = null;
let catalog = [];
let directories = [];
let busy = false;
let sceneKey = '';
let noticeTimer;
let pendingReplacement = null;
const independentGroups = new Set();
function follows(clip) {
  return clip?.linkGroup && !independentGroups.has(project.id + '/' + clip.linkGroup);
}
function moveOps(clip, start, track) {
  if (!follows(clip)) return [{ type: 'move', clipId: clip.id, start, track }];
  const ops = [];
  if (start !== clip.start) ops.push({ type: 'moveLinked', clipId: clip.id, start });
  if (track !== clip.track) ops.push({ type: 'move', clipId: clip.id, track });
  return ops;
}
const selectedClip = () => project?.clips.find((c) => c.id === selected);
const endpoint = (path) => '/api/projects/' + encodeURIComponent(project.id) + path;

function notify(message, error = false) {
  const node = $('notice');
  node.textContent = message;
  node.hidden = false;
  node.classList.toggle('error', error);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(
    () => {
      node.hidden = true;
    },
    error ? 8000 : 3500
  );
}

async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: { 'X-MotionWeave': 'studio', ...options.headers },
      cache: 'no-store',
    });
  } catch {
    throw new Error('工作台服务未连接，请确认本地服务正在运行。');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const e = new Error(typeof data.error === 'string' ? data.error : '请求失败（' + response.status + '）');
    e.status = response.status;
    throw e;
  }
  return data;
}
const post = (url, body) =>
  request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const timeline = new Timeline({
  grid: $('lane-grid'),
  scroll: $('lanes-scroll'),
  onSeek: (frame) => {
    preview.pause();
    preview.seek(frame);
  },
  onSelect: (id) => selectClip(id),
  onMove: (id, start, track) => {
    if (busy) return refreshTimeline();
    const clip = project.clips.find((c) => c.id === id);
    if (clip) update('/edit', { ops: moveOps(clip, start, track) }, { select: id, inspect: true });
  },
  onTrackMenu: (track) => openTrack(track),
  onTrim: (id, start, duration) => {
    if (busy) return refreshTimeline();
    preview.pause();
    update('/edit', { op: { type: 'trim', clipId: id, start, duration } }, { select: id });
  },
});
const preview = new Preview({
  viewer: $('viewer'),
  scene: $('scene'),
  stage: $('stage'),
  onFrame: (frame) => {
    if (!project) return;
    $('current-time').textContent = timecode(frame, project.fps);
    timeline.setFrame(frame);
    if ($('marks-dialog').open) renderMarkTime();
    syncCutTools();
    syncKeyAdd();
  },
  onPlaying: (playing) => {
    $('play').classList.toggle('playing', playing);
    $('play').setAttribute('aria-label', playing ? '暂停' : '播放');
  },
  onError: (message) => notify(message, true),
  canEdit: () => Boolean(project) && !busy,
  onSelect: (id) => selectClip(id, false),
  onText: (clip, text) =>
    update('/edit', { op: { type: 'setText', clipId: clip.id, text } }, { select: clip.id }),
  onPosition: (clip, pos) => {
    if (clip.keyframes?.length) {
      const frame = preview.frame - clip.start + (clip.motionOffset ?? 0);
      return putKey(clip, { ...currentKey(clip, frame), ...pos, frame });
    }
    return update(
      '/edit',
      { op: { type: clip.assetId ? 'mediaStyle' : 'style', clipId: clip.id, ...pos } },
      { select: clip.id }
    );
  },
});

const assistant = new AssistantPanel({
  getProject: () => project,
  selectedClip,
  getFrame: () => preview.frame,
  isBusy: () => busy,
  setBusy,
  request,
  post,
  notify,
  showProject,
  switchTab: (view) => tab('assistant', view),
  selectClip,
  pause: () => preview.pause(),
});

const nativePanel = new NativePanel({
  getProject: () => project,
  isBusy: () => busy,
  request,
  post,
  setBusy,
  notify,
  setProject: (next) => showProject(next),
  openImported: async (next) => {
    directories = (await request('/api/projects')).projects;
    renderProjects();
    catalog = await readCatalog(next.id);
    showProject(next);
  },
});

const editorAPI = {
  getProject: () => project,
  isBusy: () => busy,
  selectedClip,
  getFrame: () => preview.frame,
  seek: (frame) => {
    preview.pause();
    preview.seek(frame);
  },
  post,
  request,
  notify,
  setBusy,
  showProject,
  pause: () => preview.pause(),
};
const storyboard = new Storyboard(editorAPI);
const processor = new MediaProcessor(editorAPI);
new CommandPalette({
  ...editorAPI,
  tab,
  selectClip,
  async showNative(engine) {
    tab('tools', 'native', false);
    await nativePanel.refresh();
    if (engine) {
      $('wb-engine').value = engine;
      $('wb-engine').dispatchEvent(new Event('change'));
      $('wb-create').focus();
    } else $('wb-templates').focus();
  },
});

function setBusy(on, message = '正在保存') {
  busy = on;
  document.body.setAttribute('aria-busy', String(on));
  $('save-status').textContent = on ? message : project ? '已保存' : '未打开';
  for (const id of [
    'projects',
    'format',
    'board-open',
    'commands-open',
    'marks-open',
    'new-project',
    'restore-project',
    'export-submit',
    'open-editroom',
    'upload',
    'add-title',
    'add-motion',
    'import-skill',
    'export-open',
  ]) {
    $(id).disabled = on || (!project && !['new-project', 'restore-project', 'projects'].includes(id));
  }
  $('clip-controls').disabled = on || Boolean(project?.trackStates?.[selectedClip()?.track]?.locked);
  $('undo').disabled = on || !project?.canUndo;
  $('redo').disabled = on || !project?.canRedo;
  for (const el of document.querySelectorAll('#skill-list input,#inspector button,#asset-list button'))
    el.disabled = on;
  syncCutTools();
  syncKeyAdd();
  if (selectedClip() && !selectedClip().assetId) keyFields(selectedClip());
  assistant.updateControls();
}

function tab(group, name, reloadNative = true) {
  if (group === 'tools' && name === 'native' && reloadNative) nativePanel.refresh();
  const members = group === 'tools' ? ['assets', 'inspector', 'native'] : ['chat', 'references', 'skills'];
  for (const member of members) {
    $('tab-' + member).setAttribute('aria-selected', String(member === name));
    $(member + '-panel').hidden = member !== name;
  }
}
for (const [group, names] of [
  ['tools', ['assets', 'inspector', 'native']],
  ['assistant', ['chat', 'references', 'skills']],
]) {
  for (const name of names) {
    $('tab-' + name).onclick = () => tab(group, name);
    $('tab-' + name).onkeydown = (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const other =
        names[(names.indexOf(name) + (e.key === 'ArrowRight' ? 1 : -1) + names.length) % names.length];
      tab(group, other);
      $('tab-' + other).focus();
    };
  }
}

function refreshTimeline() {
  if (!project) return;
  timeline.setProject(project, selected, preview.frame);
  preview.select(selected);
  syncCutTools();
  const count = project.clips.length;
  $('timeline-info').textContent = count + ' 个片段';
  const clip = selectedClip();
  $('selection-label').textContent = clip ? clip.track + ' · ' + clipLabel(clip, project) : '未选择片段';
  $('total-time').textContent = timecode(projectFrames(project), project.fps) + ' / ' + project.fps + ' fps';
}

const cutCommands = {
  split: 'cut-split',
  duplicate: 'cut-duplicate',
  rippleDelete: 'cut-ripple',
  closeGap: 'cut-gap',
};
function syncCutTools() {
  const clip = selectedClip();
  for (const [op, id] of Object.entries(cutCommands)) {
    let enabled = !!clip && !busy && !project.trackStates?.[clip.track]?.locked;
    if (enabled && op === 'split')
      enabled = preview.frame > clip.start && preview.frame < clip.start + clip.duration;
    if (enabled && op === 'closeGap') {
      const end = Math.max(
        0,
        ...project.clips
          .filter((c) => c.track === clip.track && c.start < clip.start)
          .map((c) => c.start + c.duration)
      );
      enabled = clip.start > end;
    }
    $(id).disabled = !enabled;
  }
}
function applyCut(op) {
  const clip = selectedClip();
  if (!clip || busy || $(cutCommands[op]).disabled) return;
  preview.pause();
  const edit = { type: op, clipId: clip.id };
  if (op === 'split') edit.at = preview.frame;
  update(
    '/edit',
    { op: edit },
    op === 'split' || op === 'duplicate' ? { selectNew: true, matchClip: clip } : {}
  );
}
for (const [op, id] of Object.entries(cutCommands)) $(id).onclick = () => applyCut(op);

function selectClip(id, seek = true) {
  const clip = project?.clips.find((c) => c.id === id);
  if (!clip) return;
  selected = id;
  if (seek) {
    preview.pause();
    if (preview.frame < clip.start || preview.frame >= clip.start + clip.duration) preview.seek(clip.start);
  }
  tab('tools', 'inspector');
  refreshTimeline();
  renderInspector();
  assistant.selectionChanged();
}

let keyChoice = null;
function currentKey(c, frame) {
  if (c.keyframes?.some((k) => k.frame === frame)) return { ...c.keyframes.find((k) => k.frame === frame) };
  if (c.keyframes?.length) return { ...sampleMotion(c.keyframes, frame), frame, ease: 'smooth' };
  return {
    frame,
    x: c.x ?? 0.5,
    y: c.y ?? 0.5,
    scale: c.effect === 'pop' ? popScale(frame, c.pop) : 1,
    opacity: 1,
    rotation: 0,
    ease: 'smooth',
  };
}
function syncKeyAdd() {
  const c = selectedClip(),
    active = c && !c.assetId && preview.frame >= c.start && preview.frame < c.start + c.duration;
  $('key-add').disabled = busy || !active;
}
function keyFields(c) {
  const k = c.keyframes?.find((k) => k.frame === Number($('key-select').value));
  const defaults = { x: 0.5, y: 0.5, scale: 1, opacity: 1, rotation: 0 };
  for (const [name, value] of Object.entries(defaults)) {
    const input = $('key-' + name);
    input.disabled = !k;
    input.value = +((k?.[name] ?? value) * (name === 'rotation' ? 1 : 100)).toFixed(3);
  }
  $('key-ease').disabled = $('key-remove').disabled = $('key-save').disabled = !k;
  $('key-ease').value = k?.ease || 'smooth';
}
function renderKeys(c) {
  $('keyframe-box').hidden = !!c.assetId;
  if (c.assetId) return;
  const keys = c.keyframes || [];
  const select = $('key-select');
  select.replaceChildren(...keys.map((k) => new Option('源第 ' + k.frame + ' 帧', k.frame)));
  $('key-count').textContent = String(keys.length);
  select.disabled = !keys.length;
  if (keyChoice?.id === c.id && keys.some((k) => k.frame === keyChoice.frame))
    select.value = String(keyChoice.frame);
  keyFields(c);
  syncKeyAdd();
}
async function putKey(c, k) {
  const keys = [...(c.keyframes || []).filter((f) => f.frame !== k.frame), k].sort(
    (a, b) => a.frame - b.frame
  );
  keyChoice = { id: c.id, frame: k.frame };
  return update('/edit', { op: { type: 'keyframes', clipId: c.id, keys } }, { select: c.id });
}
$('key-select').onchange = () => {
  const c = selectedClip();
  if (!c) return;
  const frame = Number($('key-select').value);
  keyChoice = { id: c.id, frame };
  const at = c.start + frame - (c.motionOffset ?? 0);
  if (at >= c.start && at < c.start + c.duration) {
    preview.pause();
    preview.seek(at);
  }
  keyFields(c);
};
$('key-add').onclick = () => {
  const c = selectedClip();
  if (!c || $('key-add').disabled) return;
  const frame = preview.frame - c.start + (c.motionOffset ?? 0);
  putKey(c, currentKey(c, frame));
};
$('key-remove').onclick = () => {
  const c = selectedClip();
  if (!c) return;
  const frame = Number($('key-select').value);
  update(
    '/edit',
    { op: { type: 'keyframes', clipId: c.id, keys: (c.keyframes || []).filter((k) => k.frame !== frame) } },
    { select: c.id }
  );
};
$('key-save').onclick = () => {
  const c = selectedClip();
  if (!c) return;
  const frame = Number($('key-select').value),
    k = { frame, ease: $('key-ease').value };
  for (const prop of ['x', 'y', 'scale', 'opacity', 'rotation']) {
    const el = $('key-' + prop);
    if (!el.value || !el.reportValidity()) return;
    k[prop] = el.valueAsNumber / (prop === 'rotation' ? 1 : 100);
  }
  putKey(c, k);
};

function showTypography(clip) {
  const t = { ...typeDefaults, ...clip.typography };
  $('font-family').value = t.fontFamily;
  $('font-weight').value = t.bold ? '700' : '400';
  $('stroke-width').value = t.outlineWidth;
  $('stroke-color').value = t.outlineColor;
  $('shadow-opacity').value = Number((t.shadowOpacity * 100).toFixed(2));
  $('shadow-blur').value = t.shadowBlur;
  $('shadow-offset').value = t.shadowOffsetY;
  $('shadow-color').value = t.shadowColor;
}
function typeChanges(clip) {
  const previous = { ...typeDefaults, ...clip.typography };
  const next = {
    fontFamily: $('font-family').value.trim() || typeDefaults.fontFamily,
    bold: $('font-weight').value === '700',
    outlineWidth: $('stroke-width').valueAsNumber,
    outlineColor: $('stroke-color').value,
    shadowOpacity: $('shadow-opacity').valueAsNumber / 100,
    shadowBlur: $('shadow-blur').valueAsNumber,
    shadowOffsetY: $('shadow-offset').valueAsNumber,
    shadowColor: $('shadow-color').value,
  };
  return Object.fromEntries(
    Object.entries(next).filter(([k, v]) => {
      if (k === 'outlineColor' || k === 'shadowColor') return previous[k].toLowerCase() !== v;
      return typeof v === 'number' ? Math.abs(previous[k] - v) > 1e-7 : previous[k] !== v;
    })
  );
}
function renderInspector() {
  const clip = selectedClip();
  $('inspector-empty').hidden = !!clip;
  $('inspector').hidden = !clip;
  if (!clip) return;
  const hasText = ['motion', 'title'].includes(clip.kind);
  $('clip-controls').disabled = busy || Boolean(project.trackStates?.[clip.track]?.locked);
  $('clip-heading').textContent =
    { motion: '弹字动效', title: '标题', audio: '音频片段', video: '画面片段' }[clip.kind] || '片段属性';
  $('clip-track').textContent = clip.track + (project.trackStates?.[clip.track]?.locked ? ' · 已锁定' : '');
  $('process-open').hidden = !clip.assetId;
  renderKeys(clip);
  $('clip-start').value = clip.start;
  $('clip-duration').value = clip.duration;
  const layer = $('clip-layer');
  layer.replaceChildren();
  const audioTrack = clip.kind === 'audio';
  for (let i = 1; i <= (audioTrack ? 4 : 8); i++) {
    const name = (audioTrack ? 'A' : 'V') + i;
    layer.append(new Option(name, name));
  }
  layer.value = clip.track;
  const asset = project.assets.find((a) => a.id === clip.assetId);
  $('source-in-field').hidden = !asset || asset.kind === 'image';
  $('captions-tools').hidden = !asset || !['audio', 'video'].includes(asset.kind);
  const kinds = asset?.kind,
    peerType = kinds === 'video' ? 'audio' : 'video';
  $('link-fields').hidden = !['video', 'audio'].includes(kinds);
  if (!$('link-fields').hidden) {
    const choices = project.clips.filter(
      (c) =>
        c.id !== clip.id &&
        (!c.linkGroup || c.linkGroup === clip.linkGroup) &&
        project.assets.find((a) => a.id === c.assetId)?.kind === peerType
    );
    $('link-candidate').replaceChildren(
      ...choices.map(
        (c) => new Option(c.track + ' · ' + clipLabel(c, project) + ' · ' + c.start + ' 帧', c.id)
      )
    );
    if (clip.linkGroup) {
      const peer = choices.find((c) => c.linkGroup === clip.linkGroup);
      if (peer) $('link-candidate').value = peer.id;
    }
    $('link-candidate').disabled = !!clip.linkGroup || !choices.length;
    $('link-clips').hidden = !!clip.linkGroup;
    $('link-clips').disabled = !choices.length || busy;
    $('unlink-clips').hidden = $('linked-toggle-label').hidden = !clip.linkGroup;
    $('link-follow').checked = !!follows(clip);
  }
  const anchor = clip.anchorId && project.clips.find((c) => c.id === clip.anchorId);
  $('anchor-note').hidden = !anchor;
  $('anchor-note').textContent = anchor ? '跟随源片段 · ' + clipLabel(anchor, project) : '';
  $('source-in').value = clip.sourceStart ?? 0;
  $('text-field').hidden = $('style-fields').hidden = !hasText;
  $('media-visual').hidden = !asset || asset.kind === 'audio';
  $('media-sound').hidden = !asset || asset.kind === 'image';
  if (asset) {
    $('media-volume').value = Math.round((clip.volume ?? 1) * 100);
    $('media-muted').checked = Boolean(clip.muted);
    for (const [tag, value] of Object.entries({
      scale: clip.scale ?? 1,
      opacity: clip.opacity ?? 1,
      x: clip.x ?? 0.5,
      y: clip.y ?? 0.5,
    })) {
      $('media-' + tag).value = +(value * 100).toFixed(2);
    }
  }
  if (hasText) {
    $('clip-text').value = clip.text;
    showTypography(clip);
    $('clip-size').value = clip.fontSize ?? 64;
    $('clip-effect').value = clip.effect ?? (clip.kind === 'motion' ? 'pop' : 'none');
    $('pop-fields').hidden = $('clip-effect').value !== 'pop';
    $('pop-from').value = +((clip.pop?.from ?? 0.75) * 100).toFixed(2);
    $('pop-peak').value = +((clip.pop?.peak ?? 1.18) * 100).toFixed(2);
    $('pop-frame').value = clip.pop?.peakFrame ?? 3;
    $('pop-settle').value = clip.pop?.settleFrame ?? 7;
    $('clip-color').value = clip.color ?? '#ffffff';
    $('clip-x').value = +(100 * (clip.x ?? 0.5)).toFixed(2);
    $('clip-y').value = +(100 * (clip.y ?? 0.5)).toFixed(2);
  }
}

function renderAssets() {
  $('asset-count').textContent = String(project.assets.length);
  $('asset-list').replaceChildren();
  for (const asset of project.assets) {
    const li = make('li');
    const btn = make('button', null, 'asset-row');
    btn.type = 'button';
    btn.title = '添加到时间轴：' + asset.name;
    btn.setAttribute('aria-label', btn.title);
    const icon = make('span', { video: '▶', audio: '♫', image: '▧' }[asset.kind] ?? '▧', 'asset-icon');
    icon.setAttribute('aria-hidden', 'true');
    btn.append(icon, make('span', asset.name, 'asset-name'), make('small', '＋'));
    btn.onclick = () =>
      update('/edit', { op: { type: 'addAsset', assetId: asset.id } }, { selectNew: true, inspect: true });
    const replace = make('button', '⇄', 'replace-asset');
    replace.type = 'button';
    replace.title = '替换素材：' + asset.name;
    replace.setAttribute('aria-label', replace.title);
    replace.onclick = () => {
      pendingReplacement = { projectId: project.id, revision: project.revision, assetId: asset.id };
      $('replace-input').accept = asset.kind + '/*';
      $('replace-input').click();
    };
    li.append(btn, replace);
    $('asset-list').append(li);
  }
}

function renderSkills() {
  const ids = project?.skillIds ?? [];
  $('skill-count').textContent = String(ids.length);
  $('skill-list').replaceChildren();
  for (const skill of catalog) {
    const label = make('label', null, 'skill-row');
    const input = make('input');
    input.type = 'checkbox';
    input.checked = ids.includes(skill.id);
    const words = make('span');
    words.append(make('strong', skill.name), make('small', skill.description ?? ''));
    label.append(input, words);
    input.onchange = async () => {
      const next = input.checked ? [...new Set([...ids, skill.id])] : ids.filter((id) => id !== skill.id);
      await update('/skills', { ids: next });
      renderSkills();
    };
    $('skill-list').append(label);
  }
}

function showProject(next, options = {}) {
  const previous = project;
  const changed = next.id !== previous?.id;
  const frame = changed ? next.playhead ?? 0 : Math.round((preview.frame * next.fps) / previous.fps);
  project = next;
  if (changed) {
    selected = null;
    nativePanel.reset();
    storyboard.reset();
    processor.reset();
    clearTimeout(noticeTimer);
    $('notice').hidden = true;
    $('notice').textContent = '';
    assistant.changeProject(previous?.id, next.id);
    tab('tools', 'assets');
    $('export-result').replaceChildren();
  }
  if (options.selectNew && previous) {
    const known = new Set(previous.clips.map((c) => c.id));
    const added = next.clips.filter((c) => !known.has(c.id));
    if (added.length) {
      const match = options.matchClip;
      selected = (
        (match && added.find((c) => c.kind === match.kind && c.track === match.track)) ||
        added.at(-1)
      ).id;
    }
  } else if (options.select) selected = options.select;
  if (!next.clips.some((c) => c.id === selected)) selected = null;
  $('projects').value = next.id;
  $('format').textContent = next.width + ' × ' + next.height + ' · ' + next.fps + ' fps';
  document.title = next.name + ' · MotionWeave Studio';
  const key = JSON.stringify([
    next.id,
    next.width,
    next.height,
    next.fps,
    next.assets,
    next.clips,
    next.trackStates,
  ]);
  if (key !== sceneKey) {
    preview.setProject(next, frame);
    sceneKey = key;
  }
  if (options.inspect && selectedClip()) {
    tab('tools', 'inspector');
    preview.seek(selectedClip().start);
  }
  renderAssets();
  renderInspector();
  storyboard.sync();
  refreshTimeline();
  if (options.select || options.selectNew) assistant.selectionChanged();
  assistant.render();
  renderSkills();
  if ($('marks-dialog').open) renderMarks();
  setBusy(false);
  const url = new URL(location.href);
  url.searchParams.set('project', next.id);
  history.replaceState(null, '', url);
}

async function update(path, payload, options = {}) {
  if (busy || !project) return false;
  setBusy(true, path === '/chat' ? '正在处理' : undefined);
  try {
    const next = await post(endpoint(path), { revision: project.revision, ...payload });
    showProject(next, options);
    return true;
  } catch (error) {
    if (error.status === 409) {
      const latest = await request(endpoint('')).catch(() => null);
      if (latest) showProject(latest);
    }
    notify(error.message, true);
    refreshTimeline();
    return false;
  } finally {
    setBusy(false);
  }
}

function renderProjects() {
  $('projects').replaceChildren();
  for (const item of directories) {
    const option = make('option', item.name);
    option.value = item.id;
    $('projects').append(option);
  }
}

async function readCatalog(id) {
  const response = await request('/api/projects/' + encodeURIComponent(id) + '/skills');
  return response.skills ?? [];
}

async function openProject(id) {
  if (busy || !id) return;
  preview.pause();
  setBusy(true, '正在打开');
  try {
    const [next, skills] = await Promise.all([
      request('/api/projects/' + encodeURIComponent(id)),
      readCatalog(id),
    ]);
    catalog = skills;
    showProject(next);
  } catch (error) {
    $('projects').value = project?.id ?? '';
    notify(error.message, true);
  } finally {
    setBusy(false);
  }
}

$('projects').onchange = () => {
  if (busy) {
    $('projects').value = project?.id ?? '';
    return;
  }
  openProject($('projects').value);
};
$('new-project').onclick = () => {
  $('project-name').value = '';
  $('create-dialog').showModal();
  $('project-name').focus();
};
for (const btn of document.querySelectorAll('[data-close]')) btn.onclick = () => $(btn.dataset.close).close();
$('create-form').onsubmit = async (e) => {
  e.preventDefault();
  if (busy) return;
  const name = $('project-name').value.trim();
  if (!name) return;
  setBusy(true, '正在创建');
  try {
    const next = await post('/api/projects', { name });
    directories.push({ id: next.id, name: next.name });
    renderProjects();
    catalog = await readCatalog(next.id);
    showProject(next);
    $('create-dialog').close();
  } catch (error) {
    notify(error.message, true);
  } finally {
    setBusy(false);
  }
};

$('restore-project').onclick = () => $('restore-input').click();
$('restore-input').onchange = async () => {
  const file = $('restore-input').files[0];
  $('restore-input').value = '';
  if (!file || busy) return;
  setBusy(true, '正在恢复');
  try {
    const next = await request('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip' },
      body: file,
    });
    directories = (await request('/api/projects')).projects;
    renderProjects();
    catalog = await readCatalog(next.id);
    showProject(next);
    notify('已恢复为独立工程');
  } catch (error) {
    notify(error.message, true);
  } finally {
    setBusy(false);
  }
};
let editingTrack = null;
function openTrack(track) {
  if (!project || busy) return;
  editingTrack = track;
  const state = project.trackStates?.[track] || {};
  $('track-heading').textContent = track + ' 轨道设置';
  $('track-status').textContent = '';
  for (const flag of ['locked', 'hidden', 'muted', 'solo']) $('track-' + flag).checked = Boolean(state[flag]);
  $('track-hidden-label').hidden = !track.startsWith('V');
  $('track-dialog').showModal();
}
$('track-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!project || busy || !editingTrack) return;
  const track = editingTrack,
    op = { type: 'trackState', track };
  for (const flag of track.startsWith('V')
    ? ['locked', 'hidden', 'muted', 'solo']
    : ['locked', 'muted', 'solo'])
    op[flag] = $('track-' + flag).checked;
  if (await update('/edit', { op })) $('track-dialog').close();
  else $('track-status').textContent = $('notice').textContent;
};
$('link-follow').onchange = () => {
  const clip = selectedClip();
  if (!clip?.linkGroup) return;
  const key = project.id + '/' + clip.linkGroup;
  if ($('link-follow').checked) independentGroups.delete(key);
  else independentGroups.add(key);
};
$('link-clips').onclick = () => {
  const c = selectedClip(),
    other = $('link-candidate').value;
  if (c && other) update('/edit', { op: { type: 'linkClips', clipIds: [c.id, other] } }, { select: c.id });
};
$('unlink-clips').onclick = () => {
  const c = selectedClip();
  if (c?.linkGroup) update('/edit', { op: { type: 'unlinkClips', clipIds: [c.id] } }, { select: c.id });
};
$('clip-effect').onchange = () => {
  $('pop-fields').hidden = $('clip-effect').value !== 'pop';
};
$('inspector').onsubmit = async (e) => {
  e.preventDefault();
  const c = selectedClip();
  if (!c || busy) return;
  const ops = [];
  const clipId = c.id;
  const start = $('clip-start').valueAsNumber,
    duration = $('clip-duration').valueAsNumber;
  // Shrink before moving; grow after moving, so neighboring clips do not block a legal operation.
  const track = $('clip-layer').value;
  const changedSource = !$('source-in-field').hidden && $('source-in').valueAsNumber !== (c.sourceStart ?? 0);
  const trim = {
    type: 'trim',
    clipId,
    duration,
    ...(changedSource ? { sourceStart: $('source-in').valueAsNumber } : {}),
  };
  if (duration < c.duration) ops.push(trim);
  if (start !== c.start || track !== c.track) ops.push(...moveOps(c, start, track));
  if (duration > c.duration || (duration === c.duration && changedSource)) ops.push(trim);
  if (['motion', 'title'].includes(c.kind)) {
    if (c.text !== $('clip-text').value) ops.push({ type: 'setText', clipId, text: $('clip-text').value });
    const style = {
      fontSize: $('clip-size').valueAsNumber,
      color: $('clip-color').value,
      x: $('clip-x').valueAsNumber / 100,
      y: $('clip-y').valueAsNumber / 100,
    };
    const previous = {
      fontSize: c.fontSize ?? 64,
      color: (c.color ?? '#ffffff').toLowerCase(),
      x: c.x ?? 0.5,
      y: c.y ?? 0.5,
    };
    const changed = {};
    for (const [key, value] of Object.entries(style)) {
      if (typeof value === 'number' ? Math.abs(value - previous[key]) > 0.00001 : value !== previous[key])
        changed[key] = value;
    }
    const effect = $('clip-effect').value;
    if (effect !== (c.effect ?? (c.kind === 'motion' ? 'pop' : 'none'))) changed.effect = effect;
    if (effect === 'pop') {
      const pop = {
        from: $('pop-from').valueAsNumber / 100,
        peak: $('pop-peak').valueAsNumber / 100,
        peakFrame: $('pop-frame').valueAsNumber,
        settleFrame: $('pop-settle').valueAsNumber,
      };
      if (pop.settleFrame <= pop.peakFrame) return notify('回落帧需要晚于峰值帧。', true);
      const current = { from: 0.75, peak: 1.18, peakFrame: 3, settleFrame: 7, ...c.pop };
      if (Object.keys(pop).some((key) => Math.abs(pop[key] - current[key]) > 0.00001)) changed.pop = pop;
    }
    const typography = typeChanges(c);
    if (Object.keys(typography).length) changed.typography = typography;
    if (Object.keys(changed).length) ops.push({ type: 'style', clipId, ...changed });
  }
  if (c.assetId) {
    const changes = {};
    const setNumber = (key, fallback) => {
      const input = $('media-' + key);
      if (input.value === '') {
        input.setCustomValidity('请填写数值');
        input.reportValidity();
        input.setCustomValidity('');
        return false;
      }
      const value = input.valueAsNumber / 100;
      if (Math.abs(value - (c[key] ?? fallback)) > 1e-8) changes[key] = value;
      return true;
    };
    if (!$('media-visual').hidden) {
      for (const [key, fallback] of [
        ['opacity', 1],
        ['scale', 1],
        ['x', 0.5],
        ['y', 0.5],
      ])
        if (!setNumber(key, fallback)) return;
    }
    if (!$('media-sound').hidden) {
      if (!setNumber('volume', 1)) return;
      if ($('media-muted').checked !== Boolean(c.muted)) changes.muted = $('media-muted').checked;
    }
    if (Object.keys(changes).length) ops.push({ type: 'mediaStyle', clipId, ...changes });
  }
  if (ops.length && (await update('/edit', { ops }, { select: clipId }))) notify('已更新片段');
};
$('delete-clip').onclick = () => selected && update('/edit', { op: { type: 'remove', clipId: selected } });
$('undo').onclick = () => update('/undo', {});
$('redo').onclick = () => update('/redo', {});
$('add-title').onclick = () =>
  update('/edit', { op: { type: 'addTitle', text: '新标题' } }, { selectNew: true, inspect: true });
$('add-motion').onclick = () =>
  update('/edit', { op: { type: 'addMotion', text: '动效文字' } }, { selectNew: true, inspect: true });
// A native picker may return after the user has switched projects.
function chooseProjectFile(id) {
  if (busy || !project) return;
  const input = $(id);
  input.dataset.project = project.id;
  input.click();
}
function takeProjectFiles(id) {
  const input = $(id);
  const files = !input.dataset.project || input.dataset.project === project?.id ? [...input.files] : [];
  delete input.dataset.project;
  input.value = '';
  return files;
}
$('import-captions').onclick = () => {
  if (busy || !selectedClip()) return;
  const input = $('captions-input');
  input.dataset.source = selected;
  input.dataset.revision = String(project.revision);
  chooseProjectFile('captions-input');
};
$('captions-input').onchange = async () => {
  const input = $('captions-input');
  const clipId = input.dataset.source ?? selected;
  const revision = Number(input.dataset.revision ?? project?.revision);
  delete input.dataset.source;
  delete input.dataset.revision;
  const [file] = takeProjectFiles('captions-input');
  if (!file || !clipId || !project || busy) return;
  if (selected !== clipId || project.revision !== revision) {
    return notify('片段已变更，请重新选择源片段和时间表。', true);
  }
  setBusy(true, '正在导入字幕');
  try {
    const timeSheet = JSON.parse(await file.text());
    const next = await post(endpoint('/captions'), { revision, sourceClipId: clipId, timeSheet });
    showProject(next, { select: clipId });
    notify('逐字字幕已关联到源片段');
  } catch (error) {
    if (error.status === 409) showProject(await request(endpoint('')));
    notify(error instanceof SyntaxError ? '字幕时间表 JSON 无法解析。' : error.message, true);
  } finally {
    setBusy(false);
  }
};
$('upload').onclick = () => chooseProjectFile('file-input');
$('file-input').onchange = async () => {
  await importFiles(takeProjectFiles('file-input'));
};
for (const event of ['dragover', 'dragleave', 'drop'])
  $('upload').addEventListener(event, (e) => {
    e.preventDefault();
    $('upload').classList.toggle('drag', event === 'dragover');
    if (event === 'drop') importFiles([...e.dataTransfer.files]);
  });
async function importFiles(files) {
  if (busy || !project || !files.length) return;
  let count = 0;
  setBusy(true, '正在导入');
  try {
    for (const file of files) {
      const path = endpoint(
        '/assets?name=' + encodeURIComponent(file.name) + '&revision=' + project.revision
      );
      const next = await request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      });
      showProject(next);
      setBusy(true, '正在导入');
      count++;
    }
    notify('已导入 ' + count + ' 个素材');
  } catch (error) {
    if (error.status === 409) showProject(await request(endpoint('')));
    notify((count ? '已导入 ' + count + ' 个素材。' : '') + error.message, true);
  } finally {
    setBusy(false);
  }
}

$('replace-input').onchange = async () => {
  const file = $('replace-input').files[0],
    target = pendingReplacement;
  $('replace-input').value = '';
  pendingReplacement = null;
  if (!file || !target || busy || project?.id !== target.projectId) return;
  const route =
    '/media/' +
    encodeURIComponent(target.assetId) +
    '/replace?name=' +
    encodeURIComponent(file.name) +
    '&revision=' +
    target.revision;
  setBusy(true, '正在替换素材');
  try {
    const next = await request(endpoint(route), {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    preview.invalidateAsset(target.projectId, target.assetId);
    sceneKey = '';
    showProject(next);
    notify('已替换素材，引用该素材的片段已更新。');
  } catch (error) {
    if (error.status === 409) showProject(await request(endpoint('')));
    notify(error.message, true);
  } finally {
    setBusy(false);
  }
};

$('import-skill').onclick = () => chooseProjectFile('skill-input');
$('skill-input').onchange = async () => {
  const [file] = takeProjectFiles('skill-input');
  if (!file || busy || !project) return;
  const id = project.id;
  setBusy(true, '正在导入技能');
  try {
    const extension = file.name.split('.').pop().toLowerCase();
    if (!['md', 'json'].includes(extension)) throw new Error('请选择 .md 或 .json 技能文件。');
    const markdown = extension === 'md';
    const limitKiB = markdown ? 32 : 64;
    if (file.size > limitKiB * 1024) throw new Error('该格式的技能文件大小上限为 ' + limitKiB + ' KiB。');
    const content = await file.text();
    const route = markdown ? '/skills/import-markdown' : '/skills/import';
    const skill = markdown ? { markdown: content } : { definition: JSON.parse(content) };
    const next = await post(endpoint(route), { revision: project.revision, ...skill });
    catalog = await readCatalog(id);
    showProject(next);
    notify('技能已加入当前工程，可以在列表中启用。');
  } catch (error) {
    if (error.status === 409) showProject(await request(endpoint('')));
    notify(error instanceof SyntaxError ? '文件内容不是有效的 JSON。' : error.message, true);
  } finally {
    setBusy(false);
  }
};

$('zoom-in').onclick = () => changeZoom(timeline.zoom * 2);
$('zoom-out').onclick = () => changeZoom(timeline.zoom / 2);
function changeZoom(value) {
  timeline.setZoom(value);
  $('zoom-level').textContent = timeline.zoom + '×';
  $('zoom-out').disabled = timeline.zoom === 1;
  $('zoom-in').disabled = timeline.zoom === 8;
}
changeZoom(1);
$('play').onclick = () => preview.toggle();
function stepFrame(amount) {
  preview.pause();
  preview.seek(preview.frame + amount);
}
$('prev-frame').onclick = () => stepFrame(-1);
$('next-frame').onclick = () => stepFrame(1);
$('mute').onclick = () => {
  preview.setMuted(!preview.muted);
  $('mute').setAttribute('aria-pressed', String(preview.muted));
  $('mute').textContent = preview.muted ? '静音' : '有声';
};
$('fullscreen').onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else if ($('viewer').requestFullscreen)
    await $('viewer')
      .requestFullscreen()
      .catch(() => notify('浏览器未允许放大预览。', true));
  else $('viewer').classList.toggle('fullview');
};
document.addEventListener('keydown', (e) => {
  if (
    document.querySelector('dialog[open]') ||
    e.isComposing ||
    e.target.closest('input,textarea,select,[contenteditable]')
  )
    return;
  if (e.key === 'Escape') $('viewer').classList.remove('fullview');
  if (!project || busy) return;
  const mod = e.metaKey || e.ctrlKey;
  if (!mod && !e.altKey && !e.shiftKey && ['i', 'o', 'm'].includes(e.key.toLowerCase())) {
    e.preventDefault();
    if (e.repeat) return;
    if (e.key.toLowerCase() === 'm') {
      clearMarkerDraft();
      addMark();
    } else setBound(e.key.toLowerCase() === 'i' ? 'in' : 'out');
    return;
  }
  if (
    (!mod && !e.altKey && /^(s|g)$/i.test(e.key)) ||
    (mod && e.key.toLowerCase() === 'd') ||
    ((e.key === 'Delete' || e.key === 'Backspace') && selected)
  ) {
    e.preventDefault();
    if (e.repeat) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (e.shiftKey) applyCut('rippleDelete');
      else if (!project.trackStates?.[selectedClip()?.track]?.locked)
        update('/edit', { op: { type: 'remove', clipId: selected } });
    } else applyCut(mod ? 'duplicate' : e.key.toLowerCase() === 's' ? 'split' : 'closeGap');
    return;
  }
  if (e.code === 'Space' && !e.target.closest('button')) {
    e.preventDefault();
    preview.toggle();
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    stepFrame(e.key === 'ArrowLeft' ? -1 : 1);
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    update(e.shiftKey ? '/redo' : '/undo', {});
  }
});

function updatePreset() {
  const key = $('canvas-width').value + 'x' + $('canvas-height').value;
  $('size-preset').value = Array.from($('size-preset').options).some((o) => o.value === key) ? key : '';
}
let editingMark = null;
function clearMarkerDraft() {
  editingMark = null;
  $('mark-label').value = '';
  $('mark-color').value = 'yellow';
  $('mark-submit').textContent = '添加标记';
}
function renderMarkTime() {
  $('marks-time').textContent =
    '播放头 ' + timecode(preview.frame, project.fps) + ' · 第 ' + preview.frame + ' 帧';
}
function renderMarks() {
  renderMarkTime();
  const box = $('marks-list');
  box.replaceChildren();
  for (const m of [...(project.markers || [])].sort((a, b) => a.frame - b.frame)) {
    const row = make('div', null, 'marker-row');
    const jump = make('button', timecode(m.frame, project.fps) + '  ' + m.label);
    jump.type = 'button';
    jump.title = '跳转到此标记';
    jump.onclick = () => {
      preview.pause();
      preview.seek(m.frame);
    };
    const del = make('button', '移除');
    del.type = 'button';
    del.setAttribute('aria-label', '移除标记 ' + m.label);
    del.onclick = () => markUpdate('/markers', { op: 'remove', id: m.id });
    const edit = make('button', '修改');
    edit.type = 'button';
    edit.setAttribute('aria-label', '修改标记 ' + m.label);
    edit.onclick = () => {
      editingMark = m.id;
      preview.pause();
      preview.seek(m.frame);
      $('mark-label').value = m.label;
      $('mark-color').value = m.color;
      $('mark-submit').textContent = '保存标记';
      $('mark-label').focus();
    };
    row.append(jump, edit, del);
    box.append(row);
  }
  const r = project.inOut;
  $('marks-range').textContent = r
    ? timecode(r.start, project.fps) +
      ' – ' +
      timecode(r.end, project.fps) +
      ' · ' +
      (r.end - r.start) +
      ' 帧'
    : '未设置入出点';
  $('range-clear').disabled = !r;
}
async function markUpdate(route, payload) {
  $('marks-error').hidden = true;
  const done = await update(route, payload);
  if (!done && $('marks-dialog').open) {
    $('marks-error').textContent = $('notice').textContent;
    $('marks-error').hidden = false;
  }
  return done;
}
function addMark() {
  const label = $('mark-label').value.trim() || '标记 ' + ((project.markers?.length ?? 0) + 1);
  return markUpdate('/markers', {
    op: editingMark ? 'update' : 'add',
    ...(editingMark ? { id: editingMark } : {}),
    frame: preview.frame,
    label,
    color: $('mark-color').value,
  });
}
function setBound(which) {
  const f = preview.frame,
    r = project.inOut;
  const start = which === 'in' ? f : Math.min(r?.start ?? 0, f);
  const end = which === 'out' ? f + 1 : r?.end > f ? r.end : projectFrames(project);
  return markUpdate('/range', { start, end });
}
$('marks-open').onclick = () => {
  preview.pause();
  clearMarkerDraft();
  $('marks-error').hidden = true;
  renderMarks();
  $('marks-dialog').showModal();
};
$('mark-add-form').onsubmit = async (e) => {
  e.preventDefault();
  if (await addMark()) clearMarkerDraft();
};
$('range-in').onclick = () => setBound('in');
$('range-out').onclick = () => setBound('out');
$('range-clear').onclick = () => markUpdate('/range', { clear: true });
$('format').onclick = () => {
  if (!project || busy) return;
  $('canvas-width').value = project.width;
  $('canvas-height').value = project.height;
  $('project-fps').value = project.fps;
  $('fps-note').hidden = true;
  $('settings-error').hidden = true;
  updatePreset();
  $('settings-dialog').showModal();
};
$('size-preset').onchange = () => {
  const size = $('size-preset').value;
  if (!size) return $('canvas-width').focus();
  const [w, h] = size.split('x');
  $('canvas-width').value = w;
  $('canvas-height').value = h;
};
$('canvas-width').oninput = $('canvas-height').oninput = updatePreset;
$('project-fps').onchange = () => {
  $('fps-note').hidden = !project.clips.length || Number($('project-fps').value) === project.fps;
};
$('settings-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!project || busy) return;
  const width = $('canvas-width').valueAsNumber,
    height = $('canvas-height').valueAsNumber,
    fps = Number($('project-fps').value);
  if (width * height > 4096 * 2160) {
    $('settings-error').textContent = '画布总像素超过上限。';
    $('settings-error').hidden = false;
    return;
  }
  if (width === project.width && height === project.height && fps === project.fps)
    return $('settings-dialog').close();
  if (await update('/settings', { width, height, fps })) $('settings-dialog').close();
  else {
    $('settings-error').textContent = $('notice').textContent;
    $('settings-error').hidden = false;
  }
};
function exportFormatAvailability() {
  const full = $('export-format').value === 'motionweave';
  $('export-range').disabled = !project.inOut || full;
  if (full) $('export-range').checked = false;
  const subtitle = ['srt', 'vtt'].includes($('export-format').value);
  const ready = project.clips.some((c) => c.anchorId && c.track === 'V2' && c.kind === 'title');
  $('export-caption-note').hidden = !subtitle;
  $('export-caption-note').textContent = ready
    ? '将导出绑定口播的 V2 整行字幕及其时码。'
    : '请先导入并绑定口播字幕，才可导出字幕包。';
  $('export-submit').disabled = busy || (subtitle && !ready);
}
$('export-format').onchange = exportFormatAvailability;
$('export-open').onclick = () => {
  if (!project) return;
  $('export-result').replaceChildren();
  $('export-range').disabled = !project.inOut;
  $('export-range').checked = false;
  exportFormatAvailability();
  $('export-summary').textContent =
    project.name +
    ' · ' +
    project.width +
    ' × ' +
    project.height +
    ' · ' +
    (projectFrames(project) / project.fps).toFixed(2) +
    ' 秒';
  $('export-dialog').showModal();
};
$('export-form').onsubmit = async (e) => {
  e.preventDefault();
  if (busy || !project) return;
  const format = $('export-format').value;
  setBusy(true, '正在导出');
  $('export-submit').textContent = '正在导出…';
  $('export-result').textContent = '正在生成文件…';
  try {
    const data = await post(endpoint('/export'), {
      format,
      revision: project.revision,
      ...($('export-range').checked ? { rangeOnly: true } : {}),
    });
    const link = make('a', '下载 ' + data.filename);
    link.href = localURL(data.url);
    link.download = data.filename;
    $('export-result').replaceChildren(link);
  } catch (error) {
    $('export-result').textContent = error.message;
    notify(error.message, true);
  } finally {
    setBusy(false);
    $('export-submit').textContent = '开始导出';
    exportFormatAvailability();
  }
};
$('open-editroom').onclick = async () => {
  if (busy || !project) return;
  setBusy(true, '正在打开 Editroom');
  try {
    await post(endpoint('/open-editroom'), { revision: project.revision });
    $('export-result').textContent = '工程已发送到本机 Editroom。';
  } catch (error) {
    $('export-result').textContent = error.message;
  } finally {
    setBusy(false);
  }
};

async function initialize() {
  try {
    const [list, status] = await Promise.all([request('/api/projects'), request('/api/status')]);
    directories = list.projects ?? [];
    renderProjects();
    assistant.configure(status);
    $('open-editroom').hidden = !status.editroomAvailable;
    if (status.nativeRenderAvailable) {
      $('native-render-option').disabled = false;
      $('native-render-option').textContent = 'MP4 视频 · Mac 原生';
    }
    if (status.hyperframesAvailable) {
      $('hyperframes-option').disabled = false;
      $('hyperframes-option').textContent = 'MP4 视频 · HyperFrames';
    }
    if (!directories.length) {
      setBusy(false);
      $('new-project').click();
      return;
    }
    const wanted = new URL(location.href).searchParams.get('project');
    await openProject(directories.some((p) => p.id === wanted) ? wanted : directories[0].id);
  } catch (error) {
    notify(error.message, true);
    setBusy(false);
  }
}
initialize();
