import { SourceEditor } from './source-editor.js';
import { NativeMediaPanel } from './native-media.js';
import { localURL } from './preview.js';

const $ = (id) => document.getElementById(id);
function element(tag, text) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
}
function action(label, handler) {
  const control = element('button', label);
  control.type = 'button';
  control.onclick = handler;
  return control;
}
function loopbackURL(value) {
  const url = new URL(value);
  if (
    url.protocol !== 'http:' ||
    !url.port ||
    url.origin === location.origin ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw Error('编辑器返回的地址不在本机。');
  }
  return url.href;
}

export class NativePanel {
  constructor(api) {
    this.api = api;
    this.media = new NativeMediaPanel(api);
    this.sourceEditor = new SourceEditor(api);
    this.engines = [];
    this.entries = [];
    $('studio-dialog').addEventListener('close', () => this.clearEmbed());
    document.querySelector('[data-close="studio-dialog"]').addEventListener('click', () => this.clearEmbed());
    this.generation = 0;
    this.templateGeneration = 0;
    this.templateOffset = 0;
    this.nextOffset = null;
    $('wb-templates').onclick = () => {
      $('template-dialog').showModal();
      $('template-query').focus();
      this.searchTemplates(0);
    };
    $('template-category').onchange = () => this.searchTemplates(0);
    $('template-query').oninput = () => {
      clearTimeout(this.searchTimer);
      this.templateGeneration++;
      this.searchTimer = setTimeout(() => this.searchTemplates(0), 180);
    };
    $('template-prev').onclick = () => this.searchTemplates(Math.max(0, this.templateOffset - 12));
    $('template-next').onclick = () => {
      if (this.nextOffset != null) this.searchTemplates(this.nextOffset);
    };
    $('wb-refresh').onclick = () => this.refresh();
    $('wb-engine').onchange = () => this.renderAvailability();
    $('wb-create').onclick = () => this.create();
    $('wb-media').onchange = () => this.returnMedia();
  }
  root(id) {
    return '/api/projects/' + encodeURIComponent(id) + '/workbenches';
  }
  current(id) {
    return this.api.getProject()?.id === id;
  }
  clearEmbed() {
    $('studio-frame-host').replaceChildren();
    $('studio-window').removeAttribute('href');
    $('studio-frame-state').hidden = true;
  }
  reset() {
    this.sourceEditor.reset();
    this.media.reset();
    this.clearEmbed();
    if ($('studio-dialog').open) $('studio-dialog').close();
    this.generation++;
    this.templateGeneration++;
    clearTimeout(this.searchTimer);
    if ($('template-dialog').open) $('template-dialog').close();
    $('template-query').value = '';
    $('template-category').value = '';
    $('template-items').replaceChildren();
    this.engines = [];
    this.entries = [];
    this.target = null;
    $('wb-list').replaceChildren();
    $('wb-feedback').replaceChildren();
    $('wb-engine-state').textContent = '';
    $('wb-engine').replaceChildren();
    $('wb-media').value = '';
    $('wb-create').disabled = true;
  }
  renderAvailability() {
    const e = this.engines.find((x) => x.id === $('wb-engine').value);
    $('wb-create').disabled = !e;
    $('wb-engine-state').textContent =
      e && !e.available ? e.reason || '可保存源码，启动原生编辑器需要配置本机程序。' : '';
  }
  async refresh() {
    const p = this.api.getProject();
    if (!p) return;
    const gen = ++this.generation;
    try {
      const data = await this.api.request(this.root(p.id));
      if (!this.current(p.id) || gen !== this.generation) return;
      this.engines = data.engines || [];
      this.entries = data.workbenches || [];
      const chosen = $('wb-engine').value;
      $('wb-engine').replaceChildren(...this.engines.map((e) => new Option(e.name, e.id)));
      if (this.engines.some((e) => e.id === chosen)) $('wb-engine').value = chosen;
      this.renderAvailability();
      this.render();
    } catch (e) {
      if (this.current(p.id) && gen === this.generation) this.api.notify(e.message, true);
    }
  }
  render() {
    const list = $('wb-list');
    list.replaceChildren();
    if (!this.entries.length) {
      list.append(element('p', '当前工程尚无原生副本。'));
      return;
    }
    for (const w of this.entries) {
      const card = element('article');
      card.className = 'wb-card';
      card.dataset.workbench = w.id;
      const engine = this.engines.find((e) => e.id === w.engine);
      card.append(element('h3', w.name), element('small', (engine?.name || w.engine) + ' · r' + w.revision));
      const buttons = element('div');
      buttons.className = 'wb-controls';
      const web = w.engine !== 'editroom';
      const open = action(web ? '工作台内打开' : '打开 Editroom', () => this.open(w, web));
      open.disabled = w.openAvailable === false || w.trustRequired;
      open.title = w.reason || '打开本机原生编辑器';
      buttons.append(open);
      if (web) {
        const external = action('独立窗口 ↗', () => this.open(w, false));
        external.disabled = open.disabled;
        buttons.append(external);
      }
      buttons.append(
        action('下载源码', () => this.archive(w)),
        action('渲染回素材库', () => this.renderReturn(w)),
        action('上传成片', () => this.pick(w))
      );
      if (w.engine === 'openmotion') buttons.append(action('生成素材', () => this.media.open(w)));
      if (web) buttons.append(action('编辑镜头源码', () => this.sourceEditor.open(w)));
      if (w.engine === 'editroom') buttons.append(action('导入剪辑', () => this.importRoom(w)));
      if (w.trustRequired) {
        const note = element('p', '恢复的原生源码尚待复核。确认来源可信后可启动并渲染。');
        note.className = 'hint';
        card.append(note);
        for (const b of buttons.querySelectorAll('button'))
          if (['渲染回素材库', '生成素材'].includes(b.textContent)) b.disabled = true;
        buttons.prepend(action('信任并启用此副本', () => this.trust(w)));
      }
      card.append(buttons);
      list.append(card);
    }
  }
  async work(projectId, label, perform) {
    if (!this.current(projectId) || this.api.isBusy()) return;
    this.api.setBusy(true, label);
    $('wb-feedback').replaceChildren();
    try {
      await perform();
    } catch (e) {
      if (this.current(projectId)) {
        $('wb-feedback').textContent = e.message;
        this.api.notify(e.message, true);
      }
    } finally {
      this.api.setBusy(false);
    }
  }
  async searchTemplates(offset) {
    const p = this.api.getProject();
    if (!p || !$('template-dialog').open) return;
    const epoch = ++this.templateGeneration;
    $('template-status').textContent = '正在读取目录…';
    $('template-prev').disabled = $('template-next').disabled = true;
    const query = new URLSearchParams({
      q: $('template-query').value.trim(),
      category: $('template-category').value,
      offset: String(offset),
      limit: '12',
    });
    try {
      const data = await this.api.request('/api/template-catalog?' + query);
      if (epoch !== this.templateGeneration || !this.current(p.id) || !$('template-dialog').open) return;
      this.templateOffset = offset;
      this.nextOffset = data.nextOffset;
      const entries = data.items || [];
      $('template-status').textContent = entries.length
        ? '第 ' + (offset + 1) + '–' + (offset + entries.length) + ' 项，共 ' + data.total + ' 项'
        : '没有找到匹配的条目。';
      $('template-prev').disabled = offset === 0;
      $('template-next').disabled = this.nextOffset == null;
      const list = $('template-items');
      list.replaceChildren();
      list.scrollTop = 0;
      for (const item of entries) {
        const card = element('article');
        card.className = 'template-card';
        card.dataset.templateId = item.id;
        card.append(
          element(
            'small',
            { editable: '可编辑模板', reference: '作品参考', registry: '注册表组件' }[item.category] ||
              '目录条目'
          ),
          element('h3', item.title || item.id)
        );
        if (item.description) card.append(element('p', item.description));
        const controls = element('div');
        if (item.canApply)
          controls.append(
            action('用模板建工程', async () => {
              if (this.api.isBusy()) return;
              $('template-status').textContent = '正在建立独立的 OpenMotion 工程…';
              await this.work(p.id, '正在应用模板', async () => {
                const current = this.api.getProject();
                await this.api.post(this.root(p.id), {
                  engine: 'openmotion',
                  revision: current.revision,
                  templateId: item.id,
                });
                if (!this.current(p.id)) return;
                $('template-dialog').close();
                await this.refresh();
                this.api.notify('已建立模板副本。');
              });
              if ($('template-dialog').open)
                $('template-status').textContent = $('notice').textContent || '模板尚未创建。';
            })
          );
        if (item.canStoryboard) {
          const usePacing = action('取分镜节奏', async () => {
            if (this.api.isBusy() || !this.current(p.id)) return;
            const previous = this.api.getProject();
            const existing = new Set((previous.board?.cards || []).map((card) => card.id));
            $('template-status').textContent = '正在将阶段时长和说明导入分镜画布…';
            await this.work(p.id, '正在导入分镜节奏', async () => {
              const next = await this.api.post(
                '/api/projects/' + encodeURIComponent(p.id) + '/template-board',
                {
                  revision: previous.revision,
                  templateId: item.id,
                }
              );
              if (!this.current(p.id) || next.id !== p.id) return;
              $('template-dialog').close();
              this.api.setProject(next);
              $('board-open').click();
              const added = next.board?.cards?.find((card) => !existing.has(card.id));
              const tile =
                added && $('board-surface').querySelector('[data-card-id="' + CSS.escape(added.id) + '"]');
              if (tile) {
                tile.click();
                $('board-surface')
                  .querySelector('[aria-pressed="true"]')
                  ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }
              this.api.notify('阶段说明和推测时长已加入分镜画布。');
            });
            if ($('template-dialog').open)
              $('template-status').textContent = $('notice').textContent || '分镜导入未完成。';
          });
          usePacing.title =
            '将' + (item.stageCount ? item.stageCount + '个' : '') + '阶段的说明与推测时长加入分镜画布';
          controls.append(usePacing);
        }
        if (item.sourceUrl) {
          let url;
          try {
            url = new URL(item.sourceUrl);
          } catch {}
          if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
            const a = element('a', '查看来源 ↗');
            a.href = url.href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            controls.append(a);
          }
        }
        card.append(controls);
        list.append(card);
      }
    } catch (e) {
      if (epoch === this.templateGeneration) {
        $('template-items').replaceChildren();
        $('template-status').textContent = e.message;
      }
    }
  }
  async create() {
    const p = this.api.getProject(),
      engine = $('wb-engine').value;
    if (!p || !engine) return;
    await this.work(p.id, '正在建立源码', async () => {
      await this.api.post(this.root(p.id), { revision: p.revision, engine });
      await this.refresh();
      this.api.notify('已保存原生工程。');
    });
  }
  uri(id, w, op) {
    return this.root(id) + '/' + encodeURIComponent(w.id) + '/' + op;
  }
  async open(w, embed = false) {
    const p = this.api.getProject();
    if (!p || this.api.isBusy()) return;
    const tab = w.engine === 'editroom' || embed ? null : window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    await this.work(p.id, '正在启动编辑器', async () => {
      try {
        const result = await this.api.post(this.uri(p.id, w, 'open'), {});
        if (!this.current(p.id)) {
          tab?.close();
          return;
        }
        if (result.url) {
          const dest = loopbackURL(result.url);
          const a = element('a', '进入本机编辑器 ↗');
          a.href = dest;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          $('wb-feedback').replaceChildren(a);
          if (embed) {
            this.clearEmbed();
            $('studio-name').textContent = w.name;
            $('studio-generate').hidden = w.engine !== 'openmotion';
            $('studio-generate').onclick = () => this.media.open(w);
            $('studio-window').href = dest;
            if (result.embedAllowed === false) {
              $('studio-frame-state').hidden = false;
              $('studio-frame-state').textContent =
                result.embedReason || '该原生编辑器需要在独立窗口中打开。';
            } else {
              const frame = element('iframe');
              frame.title = w.name;
              frame.sandbox = 'allow-forms allow-scripts allow-same-origin allow-downloads';
              frame.referrerPolicy = 'no-referrer';
              frame.src = dest;
              $('studio-frame-host').append(frame);
            }
            $('studio-dialog').showModal();
          } else if (tab) tab.location.replace(dest);
        } else {
          tab?.close();
          $('wb-feedback').textContent = result.detail || '已交给本机编辑器。';
        }
      } catch (e) {
        tab?.close();
        throw e;
      }
    });
  }
  async trust(w) {
    const p = this.api.getProject();
    if (!p || !w.trustRequired) return;
    await this.work(p.id, '正在启用副本', async () => {
      await this.api.post(this.uri(p.id, w, 'trust'), {});
      if (this.current(p.id)) {
        await this.refresh();
        this.api.notify('已信任此副本。');
      }
    });
  }
  async archive(w) {
    const p = this.api.getProject();
    if (!p) return;
    await this.work(p.id, '正在打包源码', async () => {
      const data = await this.api.post(this.uri(p.id, w, 'archive'), {});
      if (!this.current(p.id)) return;
      const link = element('a', '下载 ' + data.filename);
      link.href = localURL(data.url);
      link.download = data.filename;
      $('wb-feedback').replaceChildren(link);
      link.click();
    });
  }
  async renderReturn(w) {
    const p = this.api.getProject();
    if (!p) return;
    await this.work(p.id, '正在渲染原生工程', async () => {
      $('wb-feedback').textContent = '正在渲染当前原生源码…';
      const next = await this.api.post(this.uri(p.id, w, 'render-return'), { revision: p.revision });
      if (this.current(p.id)) {
        this.api.setProject(next);
        $('wb-feedback').textContent = '已将原生渲染结果加入素材库。';
      }
    });
  }
  pick(w) {
    const p = this.api.getProject();
    if (!p || this.api.isBusy()) return;
    this.target = { id: p.id, revision: p.revision, w };
    $('wb-media').click();
  }
  async returnMedia() {
    const file = $('wb-media').files[0],
      t = this.target;
    this.target = null;
    $('wb-media').value = '';
    if (!file || !t || !this.current(t.id)) return;
    if (t.revision !== this.api.getProject().revision)
      return this.api.notify('工程已更新，请重新选择成片。', true);
    await this.work(t.id, '正在回传成片', async () => {
      const url =
        this.uri(t.id, t.w, 'return') + '?name=' + encodeURIComponent(file.name) + '&revision=' + t.revision;
      const next = await this.api.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: file,
      });
      if (this.current(t.id)) {
        this.api.setProject(next);
        this.api.notify('成片已加入工程素材库。');
      }
    });
  }
  async importRoom(w) {
    const p = this.api.getProject();
    if (!p) return;
    await this.work(p.id, '正在导入原生剪辑', async () => {
      const data = await this.api.post(this.uri(p.id, w, 'import'), {});
      if (this.current(p.id)) await this.api.openImported(data.project || data);
    });
  }
}
