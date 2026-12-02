import { Preview, projectFrames, timecode, localURL } from './preview.js';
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
  onMove: (id, start) => {
    if (busy) return refreshTimeline();
    update('/edit', { op: { type: 'move', clipId: id, start } }, { select: id, inspect: true });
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
  },
  onPlaying: (playing) => {
    $('play').classList.toggle('playing', playing);
    $('play').setAttribute('aria-label', playing ? '暂停' : '播放');
  },
  onError: (message) => notify(message, true),
});

function setBusy(on, message = '正在保存') {
  busy = on;
  document.body.setAttribute('aria-busy', String(on));
  $('save-status').textContent = on ? message : project ? '已保存' : '未打开';
  for (const id of [
    'projects',
    'new-project',
    'restore-project',
    'send',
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
  $('undo').disabled = on || !project?.canUndo;
  $('redo').disabled = on || !project?.canRedo;
  for (const el of document.querySelectorAll('#skill-list input,#inspector button,#asset-list button'))
    el.disabled = on;
}

function tab(group, name) {
  const members = group === 'tools' ? ['assets', 'inspector'] : ['chat', 'skills'];
  for (const member of members) {
    $('tab-' + member).setAttribute('aria-selected', String(member === name));
    $(member + '-panel').hidden = member !== name;
  }
}
for (const [group, names] of [
  ['tools', ['assets', 'inspector']],
  ['assistant', ['chat', 'skills']],
]) {
  for (const name of names) {
    $('tab-' + name).onclick = () => tab(group, name);
    $('tab-' + name).onkeydown = (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const other = names.find((x) => x !== name);
      tab(group, other);
      $('tab-' + other).focus();
    };
  }
}

function refreshTimeline() {
  if (!project) return;
  timeline.setProject(project, selected, preview.frame);
  const count = project.clips.length;
  $('timeline-info').textContent = count + ' 个片段';
  const clip = selectedClip();
  $('selection-label').textContent = clip ? clip.track + ' · ' + clipLabel(clip, project) : '未选择片段';
  $('total-time').textContent = timecode(projectFrames(project), project.fps) + ' / ' + project.fps + ' fps';
}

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
  renderContext();
  if (!project.messages?.length) renderChat();
}

function renderInspector() {
  const clip = selectedClip();
  $('inspector-empty').hidden = !!clip;
  $('inspector').hidden = !clip;
  if (!clip) return;
  const hasText = ['motion', 'title'].includes(clip.kind);
  $('clip-heading').textContent =
    { motion: '弹字动效', title: '标题', audio: '音频片段', video: '画面片段' }[clip.kind] || '片段属性';
  $('clip-track').textContent = clip.track;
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
  const anchor = clip.anchorId && project.clips.find((c) => c.id === clip.anchorId);
  $('anchor-note').hidden = !anchor;
  $('anchor-note').textContent = anchor ? '跟随源片段 · ' + clipLabel(anchor, project) : '';
  $('source-in').value = clip.sourceStart ?? 0;
  $('text-field').hidden = $('style-fields').hidden = !hasText;
  if (hasText) {
    $('clip-text').value = clip.text;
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

function renderContext() {
  const clip = selectedClip();
  $('chat-context').textContent = clip ? '已选片段 · ' + clipLabel(clip, project) : '当前工程 · ' + project.name;
}

function renderChat() {
  const list = $('messages');
  list.replaceChildren();
  if (!project.messages?.length) {
    const empty = make('div', null, 'conversation-empty');
    empty.append(make('h3', '用对话剪辑'), make('p', '选择片段后，可直接调整文字、时长和位置。'));
    const suggestions = ['添加标题「新的开始」'];
    if (selectedClip()) suggestions.push('把选中片段提前 4 帧');
    for (const command of suggestions) {
      const button = make('button', command, 'suggestion');
      button.type = 'button';
      button.onclick = () => {
        $('chat-input').value = command;
        $('chat-input').focus();
      };
      empty.append(button);
    }
    list.append(empty);
  } else {
    for (const item of project.messages) {
      const user = item.role === 'user';
      const el = make('div', null, 'message ' + (user ? 'user' : 'assistant-message'));
      el.append(make('b', user ? '你' : 'MotionWeave'), make('span', String(item.content)));
      list.append(el);
    }
    list.scrollTop = list.scrollHeight;
  }
  renderContext();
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
  const frame = changed ? (next.playhead ?? 0) : preview.frame;
  project = next;
  if (changed) {
    selected = null;
    clearTimeout(noticeTimer);
    $('notice').hidden = true;
    $('notice').textContent = '';
    $('chat-input').value = '';
    tab('tools', 'assets');
    $('export-result').replaceChildren();
  }
  if (options.selectNew && previous) {
    const known = new Set(previous.clips.map((c) => c.id));
    const added = next.clips.filter((c) => !known.has(c.id));
    if (added.length) selected = added[added.length - 1].id;
  } else if (options.select) selected = options.select;
  if (!next.clips.some((c) => c.id === selected)) selected = null;
  $('projects').value = next.id;
  $('format').textContent = next.width + ' × ' + next.height + ' · ' + next.fps + ' fps';
  document.title = next.name + ' · MotionWeave Studio';
  const key = JSON.stringify([next.id, next.width, next.height, next.fps, next.assets, next.clips]);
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
  refreshTimeline();
  renderChat();
  renderSkills();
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
  if (start !== c.start || track !== c.track) ops.push({ type: 'move', clipId, start, track });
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
    if (Object.keys(changed).length) ops.push({ type: 'style', clipId, ...changed });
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
      const path = endpoint('/assets?name=' + encodeURIComponent(file.name) + '&revision=' + project.revision);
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

$('chat-form').onsubmit = async (e) => {
  e.preventDefault();
  const submitted = $('chat-input').value;
  const message = submitted.trim();
  if (!message || busy) return;
  preview.pause();
  if (await update('/chat', { message, ...(selected ? { clipId: selected } : {}) }, { selectNew: true })) {
    if ($('chat-input').value === submitted) $('chat-input').value = '';
    $('chat-input').focus();
  }
};
$('chat-input').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    $('chat-form').requestSubmit();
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
  if (!project) return;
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

$('export-open').onclick = () => {
  if (!project) return;
  $('export-result').replaceChildren();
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
    const data = await post(endpoint('/export'), { format, revision: project.revision });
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
    $('chat-mode').textContent = status.mode === 'model' ? '模型对话' : '本地指令';
    $('chat-mode').title = status.mode === 'model' ? (status.model ?? '模型对话') : '在本机解析支持的剪辑命令';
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
