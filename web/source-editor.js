const $ = (id) => document.getElementById(id);

export class SourceEditor {
  constructor(api) {
    this.api = api;
    this.generation = 0;
    this.suggestion = null;
    this.target = null;
    this.loading = false;
    $('source-close').onclick = () => this.close();
    $('code-dialog').addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    $('code-dialog').addEventListener('close', () => this.clear());
    $('source-text').oninput = () => this.controls();
    $('source-text').onkeydown = (e) => {
      if (e.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        this.save();
      }
    };
    $('source-files').onchange = async () => {
      const name = $('source-files').value;
      if (this.dirty() && !confirm('放弃当前文件尚未保存的修改？')) {
        $('source-files').value = this.path;
        return;
      }
      await this.read(name);
    };
    $('source-reload').onclick = () => {
      if (!this.dirty() || confirm('重读会放弃输入框中的修改，继续？')) this.read(this.path);
    };
    $('source-suggest').onclick = () => this.suggest();
    $('source-assistant').onchange = $('source-request').oninput = () => this.controls();
    $('source-stop').onclick = () => this.suggestion?.abort();
    $('source-save').onclick = () => this.save();
    $('source-restore').onclick = () => this.restore();
  }
  dirty() {
    return this.path && $('source-text').value !== this.original;
  }
  active(token) {
    return (
      this.target &&
      this.target.project === this.api.getProject()?.id &&
      $('code-dialog').open &&
      token === this.generation
    );
  }
  controls() {
    $('source-files').disabled = this.loading;
    $('source-save').disabled = this.loading || !this.dirty();
    $('source-restore').disabled = this.loading || !this.path || !!this.dirty();
    $('source-reload').disabled = this.loading || !this.path;
    $('source-text').readOnly = this.loading || !this.path;
    $('source-suggest').disabled =
      this.loading ||
      !this.path ||
      !!this.dirty() ||
      !$('source-assistant').value ||
      !$('source-request').value.trim();
    $('source-stop').hidden = !this.suggestion;
    $('source-dirty').textContent = this.dirty() ? '有未保存修改' : this.path ? '已载入' : '';
  }
  clear() {
    this.suggestion?.abort();
    this.suggestion = null;
    $('source-request').value = '';
    $('source-ai').open = false;
    this.generation++;
    this.loading = false;
    this.target = null;
    this.path = null;
    this.hash = null;
    this.original = '';
    $('source-text').value = '';
    $('source-files').replaceChildren();
    $('source-status').textContent = '';
    this.controls();
  }
  reset() {
    this.clear();
    if ($('code-dialog').open) $('code-dialog').close();
  }
  close() {
    if (this.loading || (this.dirty() && !confirm('关闭前放弃尚未保存的源码修改？'))) return;
    $('code-dialog').close();
  }
  uri() {
    return (
      '/api/projects/' +
      encodeURIComponent(this.target.project) +
      '/workbenches/' +
      encodeURIComponent(this.target.wid)
    );
  }
  async open(w) {
    if (!this.api.getProject()) return;
    this.clear();
    this.target = { project: this.api.getProject().id, wid: w.id };
    const token = this.generation;
    $('source-heading').textContent = w.name + ' · 镜头源码';
    $('code-dialog').showModal();
    this.loading = true;
    this.controls();
    try {
      const [data, status] = await Promise.all([
        this.api.request(this.uri() + '/sources'),
        this.api.request('/api/status'),
      ]);
      if (!this.active(token)) return;
      const assistants = (status.assistants || []).filter((a) => a.id !== 'local' && a.available);
      $('source-assistant').replaceChildren(...assistants.map((a) => new Option(a.label || a.id, a.id)));
      if (!assistants.length) $('source-assistant').append(new Option('暂无已配置模型', ''));
      const files = data.files || [];
      $('source-files').replaceChildren(...files.map((f) => new Option(f.path, f.path)));
      const initial = files.find((f) => f.path === 'film.html' || f.path === 'index.html') || files[0];
      if (initial) {
        $('source-files').value = initial.path;
        await this.read(initial.path);
      } else $('source-status').textContent = '当前工作区没有可编辑的文本源文件。';
    } catch (e) {
      if (this.active(token)) $('source-status').textContent = e.message;
    } finally {
      if (this.active(token)) {
        this.loading = false;
        this.controls();
      }
    }
  }
  async read(file) {
    if (!this.target || !file) return;
    const token = ++this.generation;
    this.loading = true;
    this.controls();
    try {
      const result = await this.api.request(this.uri() + '/source?path=' + encodeURIComponent(file));
      if (!this.active(token)) return;
      this.path = result.path;
      this.hash = result.hash;
      this.original = result.text;
      $('source-text').value = result.text;
      $('source-files').value = file;
      $('source-status').textContent = '';
    } catch (e) {
      if (this.active(token)) {
        $('source-status').textContent = e.message;
        $('source-files').value = this.path || '';
      }
    } finally {
      if (this.active(token)) {
        this.loading = false;
        this.controls();
      }
    }
  }
  async suggest() {
    if (!this.target || !this.path || this.loading || this.dirty() || $('source-suggest').disabled) return;
    const token = this.generation,
      controller = new AbortController();
    this.suggestion = controller;
    this.loading = true;
    this.controls();
    $('source-status').textContent = '正在生成当前文件的修改建议…';
    try {
      const result = await this.api.request(this.uri() + '/source-suggest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          path: this.path,
          expectedHash: this.hash,
          message: $('source-request').value.trim(),
          assistant: $('source-assistant').value,
        }),
      });
      if (!this.active(token)) return;
      if (typeof result.text !== 'string' || result.hash !== this.hash)
        throw Error('源码版本已变化，请重新读取文件。');
      $('source-text').value = result.text;
      $('source-status').textContent = (result.reply || '建议已写入输入框') + ' · 尚未保存';
    } catch (e) {
      if (this.active(token))
        $('source-status').textContent = controller.signal.aborted ? '已停止，当前代码保留。' : e.message;
    } finally {
      if (this.active(token)) {
        this.suggestion = null;
        this.loading = false;
        this.controls();
      }
    }
  }
  async save() {
    if (!this.target || this.loading || !this.dirty()) return;
    const token = this.generation,
      text = $('source-text').value;
    this.loading = true;
    this.controls();
    try {
      const result = await this.api.post(this.uri() + '/source', {
        path: this.path,
        text,
        expectedHash: this.hash,
      });
      if (!this.active(token)) return;
      this.original = text;
      this.hash = result.hash;
      $('source-status').textContent = '已保存。可从原生工程卡片渲染回素材库。';
    } catch (e) {
      if (this.active(token))
        $('source-status').textContent =
          e.status === 409 ? '磁盘文件已被改动。输入内容仍在，请复制需要保留的部分，再重读文件。' : e.message;
    } finally {
      if (this.active(token)) {
        this.loading = false;
        this.controls();
      }
    }
  }
  async restore() {
    if (!this.target || this.loading || this.dirty() || !this.path) return;
    if (!confirm('将此文件恢复到上一个保存版本？')) return;
    const token = this.generation;
    this.loading = true;
    this.controls();
    try {
      await this.api.post(this.uri() + '/restore-source', { path: this.path, expectedHash: this.hash });
      if (!this.active(token)) return;
      await this.read(this.path);
      $('source-status').textContent = '已重读恢复后的源码。';
    } catch (e) {
      if (this.active(token)) $('source-status').textContent = e.message;
    } finally {
      if (this.active(token)) {
        this.loading = false;
        this.controls();
      }
    }
  }
}
