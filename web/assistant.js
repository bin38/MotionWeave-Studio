import { localURL } from './preview.js';
import { clipLabel } from './timeline.js';

const byId = (id) => document.getElementById(id);
const refLimit = 8;
const kindLabels = { image: '图片', video: '视频', audio: '音频', document: '文档', text: '文本' };
const defaults = { id: 'local', label: '本地指令', available: true };
const actionLabels = {
  addTitle: '添加标题',
  addMotion: '添加弹字',
  addAsset: '素材上轨',
  move: '移动片段',
  trim: '修剪片段',
  style: '更新样式',
  setText: '修改文字',
  remove: '移除片段',
  runSkill: '应用技能',
};
const tools = [
  ['查看文件信息', '/探测', '格式、画幅与时长'],
  ['提取参考帧', '/取帧 1', '提取指定秒数的画面'],
  ['合成本机配音', '/配音 ', '输入需要朗读的文字'],
  ['转写口播', '/转写', '转写所引音视频'],
  ['导出时间轴', '/导出', '生成当前工程的 MP4'],
];

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, onClick, className, label) {
  const el = element('button', text, className);
  el.type = 'button';
  el.onclick = onClick;
  if (label) {
    el.title = label;
    el.setAttribute('aria-label', label);
  }
  return el;
}
function safeResource(url, projectId) {
  if (!url) return null;
  try {
    const checked = new URL(localURL(url));
    return checked.pathname.startsWith('/api/projects/' + encodeURIComponent(projectId) + '/')
      ? checked.href
      : null;
  } catch {
    return null;
  }
}
function kindIcon(ref, projectId) {
  const url = safeResource(ref.thumbnailUrl || (ref.kind === 'image' ? ref.url : null), projectId);
  if (url) {
    const img = element('img', null, 'reference-thumbnail');
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    return img;
  }
  return element(
    'span',
    { video: '▶', audio: '♫', image: '▧', document: '▤', text: '≡' }[ref.kind] || '▤',
    'reference-icon'
  );
}
function sizeLabel(n) {
  if (!Number.isFinite(n)) return '';
  return n < 1024 * 1024 ? Math.max(1, Math.ceil(n / 1024)) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB';
}
function storage(action, key, value, session = false) {
  try {
    const db = session ? sessionStorage : localStorage;
    if (action === 'get') return db.getItem(key);
    if (action === 'set') db.setItem(key, value);
    else db.removeItem(key);
  } catch {
    /* Browser privacy settings may disable storage. */
  }
}
function freshDraft() {
  return {
    text: '',
    attachmentIds: [],
    assetIds: [],
    clipId: null,
    assistant: 'local',
    sending: false,
    uploading: false,
    run: null,
  };
}
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

export class AssistantPanel {
  constructor(app) {
    this.app = app;
    this.states = new Map();
    this.assistants = [defaults];
    this.byteLimits = {};
    this.dragDepth = 0;
    this.bind();
  }
  state(id = this.app.getProject()?.id) {
    if (!id) return null;
    if (!this.states.has(id)) {
      const draft = freshDraft();
      const pref = storage('get', 'motionweave.assistant.' + id);
      const preferred = [pref, 'codex', 'model', 'claude', 'local'].find((id) =>
        this.assistants.some((engine) => engine.id === id && engine.available)
      );
      draft.assistant = preferred || 'local';
      this.states.set(id, draft);
    }
    return this.states.get(id);
  }
  current(id) {
    return this.app.getProject()?.id === id;
  }
  route(id, tail) {
    return '/api/projects/' + encodeURIComponent(id) + tail;
  }
  configure(status) {
    this.assistants =
      Array.isArray(status.assistants) && status.assistants.length ? status.assistants : [defaults];
    const sel = byId('assistant-select');
    sel.replaceChildren();
    for (const item of this.assistants) {
      const option = new Option(item.label + (item.available ? '' : ' · 未就绪'), item.id);
      option.disabled = !item.available;
      option.title = item.detail || '';
      sel.append(option);
    }
    this.byteLimits = status.attachmentByteLimits || {};
    const limits = byId('format-limits');
    limits.replaceChildren();
    const rows = new Map();
    for (const [ext, bytes] of Object.entries(this.byteLimits)) {
      if (!rows.has(bytes)) rows.set(bytes, []);
      rows.get(bytes).push(ext.replace(/^\./, '').toUpperCase());
    }
    for (const [bytes, extensions] of rows) {
      limits.append(element('p', extensions.join('、') + ' · 单份 ' + sizeLabel(bytes)));
    }
    byId('supported-formats').hidden = !rows.size;
    if (Array.isArray(status.attachmentTypes)) {
      const accept = status.attachmentTypes
        .map((value) => String(value))
        .map((value) => (value.includes('/') || value.startsWith('.') ? value : '.' + value));
      byId('chat-files').accept = accept.join(',');
    }
  }
  changeProject(prev, id) {
    if (prev && this.states.has(prev)) this.states.get(prev).text = byId('chat-input').value;
    const s = this.state(id);
    byId('chat-input').value = s.text;
    byId('reference-search').value = '';
    byId('assistant-select').value = s.assistant;
    this.toggleTools(false);
    this.closeMentions();
    this.dragDepth = 0;
    byId('chat-panel').classList.remove('drag-files');
    if (!s.restored) {
      s.restored = true;
      const remembered = storage('get', 'motionweave.run.' + id, null, true);
      if (remembered) {
        s.run = { id: remembered, status: 'running', events: [] };
        try {
          const draft = JSON.parse(storage('get', 'motionweave.retry.' + id, null, true));
          if (
            draft?.runId === remembered &&
            typeof draft.original === 'string' &&
            Array.isArray(draft.assetIds) &&
            Array.isArray(draft.attachmentIds)
          ) {
            s.retryDraft = draft;
            s.run.submission = { ...draft, content: draft.message };
          }
        } catch {
          /* A previous tab might have saved an older draft. */
        }
        this.poll(id, remembered);
      } else void this.resumeActive(id);
    }
  }
  async resumeActive(id) {
    const s = this.state(id);
    try {
      const { runs } = await this.app.request(this.route(id, '/assistant/runs'));
      const active = runs?.find((r) => ['queued', 'running'].includes(r.status));
      if (!active?.id || s.run || s.sending) return;
      s.run = active;
      storage('set', 'motionweave.run.' + id, active.id, true);
      if (this.current(id)) this.render();
      void this.poll(id, active.id);
    } catch {
      /* A fresh project may not have a running job to restore. */
    }
  }
  bind() {
    byId('assistant-expand').onclick = () => {
      const full = document.querySelector('.workspace').classList.toggle('chat-focus');
      const toggle = byId('assistant-expand');
      toggle.setAttribute('aria-pressed', String(full));
      toggle.title = full ? '返回剪辑工作台' : '展开对话区';
      toggle.setAttribute('aria-label', toggle.title);
      byId('chat-panel').scrollIntoView({ block: 'nearest' });
    };
    const input = byId('chat-input');
    input.oninput = () => {
      if (this.state()) this.state().text = input.value;
      this.showMentions();
      this.updateControls();
    };
    input.onkeydown = (e) => {
      if (!e.isComposing && e.keyCode !== 229 && !byId('mention-menu').hidden) {
        const choices = [...byId('mention-menu').querySelectorAll('button')];
        if (e.key === 'Escape') {
          e.preventDefault();
          this.closeMentions();
          return;
        }
        if (choices.length && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
          e.preventDefault();
          if (e.key === 'Enter') choices[this.mentionIndex].click();
          else {
            this.mentionIndex =
              (this.mentionIndex + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
            choices.forEach((b, i) => b.classList.toggle('active', i === this.mentionIndex));
          }
          return;
        }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (!byId('send').disabled) byId('chat-form').requestSubmit();
      }
    };
    byId('chat-form').onsubmit = (e) => {
      e.preventDefault();
      void this.submit();
    };
    byId('assistant-select').onchange = (e) => {
      const p = this.app.getProject();
      if (!p) return;
      this.state().assistant = e.target.value;
      storage('set', 'motionweave.assistant.' + p.id, e.target.value);
      this.renderMode();
    };
    byId('chat-upload').onclick = () => this.openFiles();
    byId('reference-upload').onclick = () => this.openFiles();
    byId('chat-files').onchange = (e) => {
      const id = e.target.dataset.projectId,
        files = [...e.target.files];
      e.target.value = '';
      delete e.target.dataset.projectId;
      if (this.current(id)) void this.upload(files);
    };
    byId('chat-library').onclick = () => this.app.switchTab('references');
    byId('reference-search').oninput = () => this.renderLibrary();
    byId('use-references').onclick = () => this.focusChat();
    byId('reference-note').onclick = () => {
      const p = this.app.getProject();
      if (!p) return;
      byId('note-dialog').dataset.projectId = p.id;
      byId('note-name').value = '参考文稿';
      byId('note-content').value = '';
      byId('note-dialog').showModal();
      byId('note-content').focus();
    };
    byId('note-form').onsubmit = (e) => {
      e.preventDefault();
      if (!this.current(byId('note-dialog').dataset.projectId)) {
        byId('note-dialog').close();
        return;
      }
      const name = byId('note-name').value.trim().replace(/[\\/]/g, '-');
      const text = byId('note-content').value;
      if (!name || !text.trim()) return;
      byId('note-dialog').close();
      this.focusChat();
      void this.upload([new File([text], name.replace(/\.txt$/i, '') + '.txt', { type: 'text/plain' })]);
    };
    byId('chat-tools').onclick = () => this.toggleTools(byId('tool-menu').hidden);
    for (const [name, cmd, desc] of tools) {
      const item = button(
        null,
        () => {
          this.toggleTools(false);
          this.setDraftText(cmd);
        },
        'tool-choice'
      );
      item.append(element('strong', name), element('span', desc), element('code', cmd));
      byId('tool-menu').append(item);
    }
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#tool-menu,#chat-tools')) this.toggleTools(false);
      if (!e.target.closest('#mention-menu,#chat-input')) this.closeMentions();
    });
    byId('chat-panel').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.toggleTools(false);
    });
    const panels = [byId('chat-panel'), byId('references-panel')];
    for (const zone of panels) {
      zone.addEventListener('dragenter', (e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          this.dragDepth++;
          zone.classList.add('drag-files');
        }
      });
      zone.addEventListener('dragover', (e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      });
      zone.addEventListener('dragleave', () => {
        if (this.dragDepth > 0) this.dragDepth--;
        if (!this.dragDepth) zone.classList.remove('drag-files');
      });
      zone.addEventListener('drop', (e) => {
        this.dragDepth = 0;
        zone.classList.remove('drag-files');
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        this.focusChat();
        void this.upload([...e.dataTransfer.files]);
      });
    }
    byId('chat-panel').addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) {
        e.preventDefault();
        void this.upload(files);
      }
    });
  }
  closeMentions() {
    const menu = byId('mention-menu');
    menu.hidden = true;
    menu.replaceChildren();
    this.mentionIndex = 0;
  }
  showMentions() {
    this.closeMentions();
    const p = this.app.getProject(),
      input = byId('chat-input'),
      cursor = input.selectionStart;
    if (!p || cursor !== input.selectionEnd) return;
    const prefix = input.value.slice(0, cursor),
      at = prefix.lastIndexOf('@');
    if (at < 0 || (at > 0 && /[\w@]/.test(prefix[at - 1]))) return;
    const term = prefix.slice(at + 1);
    if (/[\s@]/.test(term) || term.length > 64) return;
    const menu = byId('mention-menu'),
      q = term.toLocaleLowerCase();
    const matches = [];
    for (const [group, items] of [
      ['attachmentIds', p.attachments || []],
      ['assetIds', p.assets],
      ['clip', p.clips],
    ]) {
      for (const item of items) {
        const name = group === 'clip' ? clipLabel(item, p) : item.name;
        if (!name.toLocaleLowerCase().includes(q)) continue;
        const choose = button(
          null,
          () => {
            if (!this.current(p.id)) return;
            if (group === 'clip') {
              this.state().clipId = item.id;
              this.renderContext();
            } else if (!this.addRef(group, item.id)) return;
            input.setRangeText('', at, cursor, 'end');
            this.state().text = input.value;
            this.closeMentions();
            input.focus();
            this.updateControls();
          },
          'mention-choice'
        );
        choose.append(
          element('span', name),
          element(
            'small',
            group === 'clip' ? item.track + ' · 片段' : group === 'assetIds' ? '素材库' : '附件'
          )
        );
        matches.push(choose);
        if (matches.length === 6) break;
      }
      if (matches.length === 6) break;
    }
    if (!matches.length) return;
    this.toggleTools(false);
    matches[0].classList.add('active');
    menu.replaceChildren(...matches);
    menu.hidden = false;
  }
  toggleTools(show) {
    if (show) this.closeMentions();
    byId('tool-menu').hidden = !show;
    byId('chat-tools').setAttribute('aria-expanded', String(show));
  }
  focusChat() {
    this.app.switchTab('chat');
    byId('chat-input').focus();
  }
  openFiles() {
    const p = this.app.getProject(),
      s = this.state();
    if (!p || this.app.isBusy() || s.uploading) return;
    byId('chat-files').dataset.projectId = p.id;
    byId('chat-files').click();
  }
  setDraftText(text) {
    const s = this.state();
    if (!s) return;
    s.text = text;
    byId('chat-input').value = text;
    this.focusChat();
    this.updateControls();
  }
  addRef(group, id, render = true) {
    const s = this.state();
    if (!s) return false;
    if (s[group].includes(id)) return true;
    if (s.attachmentIds.length + s.assetIds.length >= refLimit) {
      this.app.notify('一条消息最多引用 8 份资料。', true);
      return false;
    }
    s[group].push(id);
    if (render) {
      this.renderChips();
      this.renderLibrary();
      this.updateControls();
    }
    return true;
  }
  removeRef(group, id) {
    const s = this.state();
    s[group] = s[group].filter((x) => x !== id);
    this.renderChips();
    this.renderLibrary();
    this.updateControls();
  }
  async upload(files) {
    const p = this.app.getProject(),
      s = this.state();
    if (!files.length || !p || s.uploading || this.app.isBusy()) return;
    const id = p.id,
      errors = [];
    let count = 0;
    s.uploading = true;
    this.app.setBusy(true, '正在加入资料');
    this.updateControls();
    try {
      for (const [i, file] of files.entries()) {
        if (!this.current(id)) break;
        this.app.setBusy(true, '上传 ' + (i + 1) + '/' + files.length);
        const ext = '.' + (file.name.split('.').at(-1) || '').toLowerCase();
        const limit = this.byteLimits[ext];
        if (limit && file.size > limit) {
          errors.push(file.name + ' 超过 ' + sizeLabel(limit) + ' 的上限');
          continue;
        }
        const before = this.app.getProject(),
          known = new Set((before.attachments || []).map((a) => a.id));
        const route = this.route(
          id,
          '/attachments?revision=' +
            before.revision +
            '&name=' +
            encodeURIComponent(file.name || '粘贴图片.png')
        );
        try {
          const next = await this.app.request(route, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream' },
            body: file,
          });
          if (!this.current(id)) break;
          for (const a of next.attachments || [])
            if (!known.has(a.id) && s.attachmentIds.length + s.assetIds.length < refLimit)
              this.addRef('attachmentIds', a.id, false);
          count++;
          this.app.showProject(next);
        } catch (err) {
          errors.push((file.name || '附件') + '：' + err.message);
          if (err.status === 409 && this.current(id)) {
            const latest = await this.app.request(this.route(id, ''));
            if (this.current(id)) this.app.showProject(latest);
          }
        }
      }
    } finally {
      s.uploading = false;
      if (this.current(id)) {
        this.app.setBusy(false);
        this.render();
        if (errors.length) this.app.notify(errors.join('。'), true);
        else if (count) this.app.notify('已加入工程资料 · ' + count + ' 份');
      }
    }
  }
  selectionChanged() {
    const s = this.state();
    if (!s) return;
    s.clipId = this.app.selectedClip()?.id ?? null;
    this.renderContext();
  }
  renderContext() {
    const p = this.app.getProject(),
      s = this.state(),
      bar = byId('chat-context');
    bar.replaceChildren();
    if (!p) return;
    const clip = p.clips.find((c) => c.id === s.clipId);
    if (clip) {
      const chip = element('div', null, 'clip-context');
      const see = button(
        '⌖ ' + clipLabel(clip, p),
        () => this.app.selectClip(clip.id),
        'clip-target',
        '定位到引用片段'
      );
      const remove = button(
        '×',
        () => {
          s.clipId = null;
          this.renderContext();
        },
        'remove-ref',
        '移除片段引用'
      );
      chip.append(see, remove);
      bar.append(chip);
    } else if (this.app.selectedClip()) {
      const selected = this.app.selectedClip();
      bar.append(
        button(
          '＋ 引用选中片段 · ' + clipLabel(selected, p),
          () => {
            s.clipId = selected.id;
            this.renderContext();
          },
          'context-add'
        )
      );
    }
  }
  renderMode() {
    const s = this.state();
    if (!s) return;
    byId('assistant-select').value = s.assistant;
    const remote = s.assistant !== 'local';
    byId('assistant-detail').textContent = remote
      ? '发送时，本工程相关对话和引用资料会交给所选助手推理。'
      : '附件保存在当前工程 · Enter 发送';
    const engine = this.assistants.find((x) => x.id === s.assistant);
    byId('assistant-select').title = engine?.detail || engine?.label || '';
  }
  renderChips() {
    const p = this.app.getProject(),
      s = this.state(),
      row = byId('chat-chips');
    row.replaceChildren();
    if (!p) return;
    for (const [group, list] of [
      ['attachmentIds', p.attachments || []],
      ['assetIds', p.assets],
    ]) {
      for (const id of s[group]) {
        const ref = list.find((a) => a.id === id);
        if (!ref) continue;
        const chip = element('div', null, 'reference-chip');
        chip.title = ref.summary || ref.name;
        chip.append(
          kindIcon(ref, p.id),
          element('span', ref.name),
          button('×', () => this.removeRef(group, id), 'remove-ref', '移除引用 ' + ref.name)
        );
        row.append(chip);
      }
    }
  }
  async forgetReference(ref) {
    const p = this.app.getProject();
    if (!p || this.app.isBusy() || !window.confirm('从当前工程资料中移除「' + ref.name + '」？')) return;
    this.app.setBusy(true, '正在移除资料');
    try {
      const next = await this.app.post(
        this.route(p.id, '/attachments/' + encodeURIComponent(ref.id) + '/remove'),
        { revision: p.revision }
      );
      this.state(p.id).attachmentIds = this.state(p.id).attachmentIds.filter((id) => id !== ref.id);
      if (this.current(p.id)) {
        this.app.showProject(next);
        this.app.notify('已移除参考资料');
      }
    } catch (e) {
      if (this.current(p.id) && e.status === 409) await this.reload(p.id);
      if (this.current(p.id)) this.app.notify(e.message, true);
    } finally {
      if (this.current(p.id)) this.app.setBusy(false);
    }
  }
  async materialize(ref) {
    const p = this.app.getProject();
    if (!p || this.app.isBusy()) return;
    this.app.setBusy(true, '正在加入素材库');
    try {
      const next = await this.app.post(
        this.route(p.id, '/attachments/' + encodeURIComponent(ref.id) + '/materialize'),
        { revision: p.revision }
      );
      if (this.current(p.id)) {
        this.app.showProject(next);
        this.app.notify('已加入素材库');
      }
    } catch (e) {
      if (this.current(p.id)) this.app.notify(e.message, true);
    } finally {
      if (this.current(p.id)) this.app.setBusy(false);
    }
  }
  renderLibrary() {
    const p = this.app.getProject(),
      s = this.state(),
      box = byId('reference-list');
    box.replaceChildren();
    if (!p) return;
    const q = byId('reference-search').value.trim().toLocaleLowerCase();
    const groups = [
      ['对话资料', p.attachments || [], 'attachmentIds'],
      ['素材库', p.assets || [], 'assetIds'],
    ];
    let any = false;
    for (const [title, items, group] of groups) {
      const filtered = items.filter((a) => a.name.toLocaleLowerCase().includes(q));
      if (!filtered.length) continue;
      any = true;
      box.append(element('h3', title + ' · ' + filtered.length, 'shelf-heading'));
      for (const ref of filtered) {
        const row = element('article', null, 'shelf-row');
        const toggle = button(
          null,
          () => (s[group].includes(ref.id) ? this.removeRef(group, ref.id) : this.addRef(group, ref.id)),
          'shelf-toggle',
          '引用 ' + ref.name
        );
        const used = s[group].includes(ref.id);
        toggle.setAttribute('aria-pressed', String(used));
        const info = element('span', null, 'shelf-info');
        info.append(
          element('strong', ref.name),
          element(
            'small',
            ref.summary || [kindLabels[ref.kind] || '文件', sizeLabel(ref.size)].filter(Boolean).join(' · ')
          )
        );
        toggle.append(kindIcon(ref, p.id), info, element('span', used ? '✓' : '＋', 'shelf-state'));
        row.append(toggle);
        if (group === 'attachmentIds') {
          const footer = element('div', null, 'ref-actions');
          const url = safeResource(ref.url, p.id);
          if (url) {
            const link = element('a', '打开原件');
            link.href = url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            footer.append(link);
          }
          if (['video', 'audio', 'image'].includes(ref.kind) && !ref.assetId)
            footer.append(button('加入素材库', () => this.materialize(ref), 'ref-materialize'));
          footer.append(
            button(
              '移除参考',
              () => this.forgetReference(ref),
              'ref-materialize forget-ref',
              '移除参考 ' + ref.name
            )
          );
          row.append(footer);
        }
        box.append(row);
      }
    }
    if (!any)
      box.append(
        element('p', q ? '没有匹配的资料。' : '上传文件或新建文稿后，可随时带回对话。', 'empty-note')
      );
    byId('reference-count').textContent = String((p.attachments || []).length);
    const count = s.attachmentIds.length + s.assetIds.length;
    byId('use-references').textContent = count ? '带 ' + count + ' 份引用回到对话' : '返回对话';
  }
  messageNode(item, p) {
    const user = item.role === 'user',
      node = element('article', null, 'message ' + (user ? 'user' : 'assistant-message'));
    const label =
      this.assistants.find((a) => a.id === (item.executedBy || item.assistant))?.label || 'MotionWeave';
    node.append(
      element('b', user ? '你' : label),
      element('span', String(item.content ?? ''), 'message-text')
    );
    const refs = element('div', null, 'message-refs');
    for (const [ids, items] of [
      [item.attachmentIds, p.attachments || []],
      [item.assetIds, p.assets],
    ]) {
      for (const id of ids || []) {
        const ref = items.find((a) => a.id === id);
        if (!ref) {
          refs.append(element('span', '已移除的引用', 'history-ref removed-ref'));
          continue;
        }
        const chip = element('span', null, 'history-ref');
        chip.title = ref.summary || ref.name;
        chip.append(kindIcon(ref, p.id), element('span', ref.name));
        refs.append(chip);
      }
    }
    if (refs.childNodes.length) node.append(refs);
    if (Array.isArray(item.actions) && item.actions.length) {
      const log = element('details', null, 'action-log');
      log.append(element('summary', '已执行 ' + item.actions.length + ' 个操作'));
      for (const op of item.actions) {
        const clip = p.clips.find((c) => c.id === op.clipId);
        const name = op.label || actionLabels[op.type] || '工程操作';
        log.append(
          clip ? button(name + ' ↗', () => this.app.selectClip(clip.id), 'action-link') : element('div', name)
        );
      }
      node.append(log);
    }
    if (!user && item.runId) {
      const log = element('details', null, 'action-log');
      log.append(element('summary', '查看执行过程'));
      let loaded = false;
      log.ontoggle = async () => {
        if (!log.open || loaded) return;
        loaded = true;
        try {
          const r = await this.app.request(
            this.route(p.id, '/assistant/runs/' + encodeURIComponent(item.runId))
          );
          for (const event of r.events || []) log.append(element('div', String(event.text)));
          if (!r.events?.length) log.append(element('div', '没有更多运行记录。'));
        } catch {
          log.append(element('div', '本次服务已没有这条运行记录。'));
        }
      };
      node.append(log);
    }
    for (const out of item.outputs || []) {
      const url = safeResource(out.url, p.id);
      if (!url) continue;
      const link = element('a', out.label || '打开输出文件', 'output-link');
      link.href = url;
      link.download = '';
      node.append(link);
      if (out.kind === 'video' || out.mime?.startsWith('video/') || /\.mp4(?:$|\?)/i.test(url)) {
        const video = element('video', null, 'output-video');
        video.src = url;
        video.controls = true;
        video.preload = 'metadata';
        video.playsInline = true;
        node.append(video);
      } else if (
        out.kind === 'audio' ||
        out.mime?.startsWith('audio/') ||
        /\.(wav|mp3|m4a)(?:$|\?)/i.test(url)
      ) {
        const audio = element('audio', null, 'output-audio');
        audio.controls = true;
        audio.preload = 'metadata';
        audio.src = url;
        node.append(audio);
      } else if (
        out.kind === 'image' ||
        out.mime?.startsWith('image/') ||
        /\.(?:jpe?g|png|webp)(?:$|\?)/i.test(url)
      ) {
        const img = element('img', null, 'output-image');
        img.src = url;
        img.alt = out.label || '提取的画面';
        img.loading = 'lazy';
        node.append(img);
      }
    }
    return node;
  }
  renderMessages() {
    const p = this.app.getProject(),
      s = this.state(),
      list = byId('messages');
    if (!p) return;
    const nearEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    list.replaceChildren();
    const pending = s.run?.submission;
    if (!(p.messages || []).length && !pending) {
      const empty = element('div', null, 'conversation-empty');
      const mark = element('span', null, 'assistant-mark');
      mark.setAttribute('aria-hidden', 'true');
      mark.append(element('i'), element('i'), element('i'));
      empty.append(
        mark,
        element('h3', '一起做这条片子'),
        element('p', '拖入画面、字幕或文稿，告诉助手要怎样使用。')
      );
      const examples = element('div', null, 'example-actions');
      examples.append(
        button('上传参考资料', () => this.openFiles(), 'suggestion'),
        button('添加标题', () => this.setDraftText('添加标题「新的开始」'), 'suggestion')
      );
      empty.append(examples);
      list.append(empty);
    } else {
      for (const item of p.messages || []) list.append(this.messageNode(item, p));
      if (pending) list.append(this.messageNode({ role: 'user', ...pending }, p));
      if (nearEnd || pending) list.scrollTop = list.scrollHeight;
    }
  }
  renderRun() {
    const s = this.state(),
      box = byId('chat-run');
    box.replaceChildren();
    box.hidden = !s?.run && !s?.lastError;
    if (!s?.run) {
      if (s?.lastError)
        box.append(
          element('span', s.lastError, 'run-error'),
          button(
            '×',
            () => {
              s.lastError = '';
              this.renderRun();
            },
            'remove-ref',
            '关闭提示'
          )
        );
      return;
    }
    const r = s.run;
    const latest = r.events?.at(-1)?.text || (r.status === 'queued' ? '已进入队列' : '正在处理消息');
    const head = element('div', null, 'run-head');
    head.append(
      element('i', null, 'run-pulse'),
      element('strong', latest),
      button(r.cancelling ? '正在停止…' : '停止', () => this.cancel(), 'stop-run')
    );
    head.lastChild.disabled = !!r.cancelling || !r.id;
    box.append(head);
    if (r.events?.length > 1) {
      const log = element('details', null, 'run-events');
      log.open = !!s.eventsOpen;
      log.ontoggle = () => {
        s.eventsOpen = log.open;
      };
      log.append(element('summary', '过程记录 · ' + r.events.length));
      for (const event of r.events.slice(-12)) log.append(element('div', String(event.text)));
      box.append(log);
    }
  }
  render() {
    this.renderMode();
    this.renderContext();
    this.renderChips();
    this.renderMessages();
    this.renderRun();
    this.renderLibrary();
    this.updateControls();
  }
  updateControls() {
    const p = this.app.getProject(),
      s = this.state(),
      locked = !p || this.app.isBusy() || s?.uploading;
    const hasRefs = !!(s?.attachmentIds.length || s?.assetIds.length);
    byId('send').disabled =
      locked || !!s?.run || !!s?.sending || (!byId('chat-input').value.trim() && !hasRefs);
    for (const id of ['chat-upload', 'reference-upload', 'reference-note']) byId(id).disabled = !!locked;
    byId('assistant-select').disabled = !p || !!s?.sending || !!s?.run;
  }
  async submit() {
    const p = this.app.getProject(),
      s = this.state();
    if (!p || this.app.isBusy() || s.sending || s.run || s.uploading) return;
    const written = byId('chat-input').value.trim();
    if (!written && !s.attachmentIds.length && !s.assetIds.length) return;
    const submitted = {
      message: written || '查看附件信息',
      playheadFrame: Math.max(0, Math.floor(this.app.getFrame() || 0)),
      attachmentIds: [...s.attachmentIds],
      assetIds: [...s.assetIds],
      assistant: s.assistant,
    };
    if (s.clipId && p.clips.some((c) => c.id === s.clipId)) submitted.clipId = s.clipId;
    const original = byId('chat-input').value;
    s.sending = true;
    s.lastError = '';
    this.app.pause();
    this.updateControls();
    try {
      const run = await this.app.post(this.route(p.id, '/assistant/runs'), {
        revision: p.revision,
        ...submitted,
      });
      if (!run.id) throw new Error('任务未获得运行编号。');
      s.run = { ...run, submission: { ...submitted, content: submitted.message } };
      s.text = this.current(p.id) ? byId('chat-input').value : s.text;
      if (s.text === original) {
        s.text = '';
        if (this.current(p.id)) byId('chat-input').value = '';
      }
      s.attachmentIds = s.attachmentIds.filter((id) => !submitted.attachmentIds.includes(id));
      s.assetIds = s.assetIds.filter((id) => !submitted.assetIds.includes(id));
      storage('set', 'motionweave.run.' + p.id, run.id, true);
      s.retryDraft = { original, ...submitted };
      storage('set', 'motionweave.retry.' + p.id, JSON.stringify({ ...s.retryDraft, runId: run.id }), true);
      if (this.current(p.id)) this.render();
      void this.poll(p.id, run.id);
    } catch (e) {
      if (this.current(p.id)) {
        if (e.status === 409) await this.reload(p.id);
        if (this.current(p.id)) this.app.notify(e.message, true);
      }
    } finally {
      s.sending = false;
      if (this.current(p.id)) this.updateControls();
    }
  }
  async reload(id) {
    const latest = await this.app.request(this.route(id, '')).catch(() => null);
    if (latest && this.current(id)) this.app.showProject(latest);
  }
  async poll(id, runId) {
    const s = this.state(id);
    if (s.polling === runId) return;
    s.polling = runId;
    let retries = 0;
    try {
      while (s.run?.id === runId) {
        let r;
        try {
          r = await this.app.request(this.route(id, '/assistant/runs/' + encodeURIComponent(runId)));
          retries = 0;
        } catch (e) {
          if (e.status === 404 || e.status === 410) {
            s.run = null;
            s.lastError = '任务记录已过期，请检查工程历史后重试。';
            break;
          }
          retries++;
          if (this.current(id)) {
            byId('chat-run').hidden = false;
            byId('chat-run').textContent = '正在重新连接任务…';
          }
          await delay(Math.min(8000, 1000 * retries));
          continue;
        }
        if (['done', 'failed', 'cancelled'].includes(r.status)) {
          s.run = null;
          if (r.status === 'done') {
            s.lastError = '';
            s.retryDraft = null;
            if (this.current(id)) {
              const next = r.project || (await this.app.request(this.route(id, '')));
              if (this.current(id) && next.id === id && next.revision >= this.app.getProject().revision)
                this.app.showProject(next, { selectNew: true });
              if (this.current(id)) byId('messages').scrollTop = byId('messages').scrollHeight;
            }
          } else {
            s.lastError =
              r.error ||
              (r.status === 'cancelled' ? '运行已停止，可调整后重新发送。' : '运行失败，请重新发送。');
            const restore = s.retryDraft;
            if (restore && !s.text && !s.attachmentIds.length && !s.assetIds.length) {
              s.text = restore.original;
              s.attachmentIds = restore.attachmentIds;
              s.assetIds = restore.assetIds;
              if (this.current(id)) byId('chat-input').value = s.text;
            }
            s.retryDraft = null;
            if (this.current(id)) await this.reload(id);
          }
          break;
        }
        const changed =
          s.run.status !== r.status || JSON.stringify(s.run.events) !== JSON.stringify(r.events);
        s.run = { ...s.run, ...r };
        if (changed && this.current(id)) this.renderRun();
        await delay(650);
      }
    } catch (e) {
      s.lastError = e.message;
      s.run = null;
    } finally {
      s.polling = null;
      if (!s.run) {
        storage('remove', 'motionweave.run.' + id, null, true);
        storage('remove', 'motionweave.retry.' + id, null, true);
      }
      if (this.current(id)) this.render();
    }
  }
  async cancel() {
    const p = this.app.getProject(),
      s = this.state(),
      r = s?.run;
    if (!p || !r?.id || r.cancelling) return;
    r.cancelling = true;
    this.renderRun();
    try {
      await this.app.post(this.route(p.id, '/assistant/runs/' + encodeURIComponent(r.id) + '/cancel'), {});
    } catch (e) {
      r.cancelling = false;
      if (this.current(p.id)) {
        this.app.notify(e.message, true);
        this.renderRun();
      }
    }
  }
}
