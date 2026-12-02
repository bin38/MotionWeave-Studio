const $ = (id) => document.getElementById(id);
const modes = {
  'text-to-image': 'image',
  'text-to-video': 'video',
  'text-to-audio': 'audio',
  'text-to-speech': 'audio',
};
const states = {
  queued: '排队中',
  pending: '等待中',
  running: '生成中',
  processing: '生成中',
  submitted: '已提交',
  completed: '已完成',
  succeeded: '已完成',
  done: '已完成',
  failed: '生成失败',
  cancelled: '已取消',
  canceled: '已取消',
};
function el(tag, text) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  return n;
}
function active(job) {
  return ['queued', 'pending', 'running', 'processing', 'submitted'].includes(job.state);
}
export class NativeMediaPanel {
  constructor(api) {
    this.api = api;
    this.token = 0;
    this.models = [];
    $('generation-dialog').addEventListener('close', () => this.clear());
    $('generation-mode').onchange = () => this.populate();
    $('generation-model').onchange = $('generation-prompt').oninput = () => this.enable();
    $('generation-refresh').onclick = () => this.refresh();
    $('generation-form').onsubmit = (e) => {
      e.preventDefault();
      this.generate();
    };
  }
  clear() {
    this.token++;
    clearTimeout(this.timer);
    this.target = null;
    this.pending = null;
    this.working = false;
    this.models = [];
    $('generation-jobs').replaceChildren();
    $('generation-model').replaceChildren();
    $('generation-prompt').value = '';
    $('generation-status').textContent = '';
    $('generation-source').textContent = '';
    this.enable();
  }
  reset() {
    this.clear();
    if ($('generation-dialog').open) $('generation-dialog').close();
  }
  uri() {
    return (
      '/api/projects/' +
      encodeURIComponent(this.target.pid) +
      '/workbenches/' +
      encodeURIComponent(this.target.wid)
    );
  }
  valid(token) {
    return (
      this.token === token && this.target?.pid === this.api.getProject()?.id && $('generation-dialog').open
    );
  }
  open(w) {
    if (!this.api.getProject()) return;
    this.clear();
    this.target = { pid: this.api.getProject().id, wid: w.id };
    $('generation-source').textContent = w.name;
    $('generation-dialog').showModal();
    this.refresh();
  }
  enable() {
    const model = this.models.find((m) => m.id === $('generation-model').value);
    $('generation-submit').disabled =
      this.working || !model?.available || !$('generation-prompt').value.trim();
  }
  populate() {
    const select = $('generation-model'),
      old = select.value,
      mode = $('generation-mode').value;
    const models = this.models.filter(
      (m) => m.modality === modes[mode] && (!Array.isArray(m.modes) || m.modes.includes(mode))
    );
    select.replaceChildren(
      ...models.map((m) => {
        const o = new Option(
          (m.provider ? m.provider + ' · ' : '') + (m.label || m.id) + (m.available ? '' : '（未配置）'),
          m.id
        );
        o.disabled = !m.available;
        return o;
      })
    );
    const available = models.filter((m) => m.available);
    select.value = available.some((m) => m.id === old) ? old : available[0]?.id ?? '';
    if (!available.length) {
      if (!models.length) select.append(new Option('暂无可用模型', ''));
      $('generation-status').textContent = '此类型暂无可用模型。请在这个原生 Studio 中配置账号或模型后刷新。';
    } else $('generation-status').textContent = '';
    this.enable();
  }
  async refresh() {
    if (!this.target || this.working) return;
    const token = this.token;
    $('generation-status').textContent = '正在读取此工作区的模型…';
    try {
      this.working = true;
      this.enable();
      const data = await this.api.post(this.uri() + '/models', {});
      if (!this.valid(token)) return;
      this.models = data.models || [];
      this.populate();
      await this.jobs();
    } catch (e) {
      if (this.valid(token)) $('generation-status').textContent = e.message;
    } finally {
      if (this.valid(token)) {
        this.working = false;
        this.enable();
      }
    }
  }
  async jobs() {
    if (!this.target) return;
    const token = this.token;
    clearTimeout(this.timer);
    try {
      const result = await this.api.request(this.uri() + '/jobs');
      if (!this.valid(token)) return;
      const jobs = result.jobs || [],
        list = $('generation-jobs');
      list.replaceChildren();
      if (jobs.length) list.append(el('h3', '生成任务'));
      for (const job of jobs) {
        const row = el('article');
        row.className = 'generation-job';
        row.append(
          el(
            'strong',
            (states[job.state] || job.state || '状态未知') + ' · ' + (job.model || job.modality || '')
          )
        );
        if (job.phase) row.append(el('small', job.phase));
        if (job.prompt) row.append(el('p', job.prompt));
        if (Array.isArray(job.outputs) && job.outputs.length) {
          const outputs = el('ul');
          for (const output of job.outputs) {
            if (output.name)
              outputs.append(
                el(
                  'li',
                  output.name +
                    (Number.isFinite(output.bytes)
                      ? ' · ' + (output.bytes / (1024 * 1024)).toFixed(1) + ' MB'
                      : '')
                )
              );
          }
          row.append(outputs);
        }
        if (job.error)
          row.append(el('p', typeof job.error === 'string' ? job.error : job.error.message || '生成失败。'));
        const customer = job.canCancel ?? active(job);
        if (customer) {
          const b = el('button', '取消任务');
          b.type = 'button';
          b.onclick = () => this.jobAction(job, 'cancel', b);
          row.append(b);
        }
        if (job.canImport) {
          const b = el('button', '加入素材库');
          b.type = 'button';
          b.onclick = () => this.jobAction(job, 'import', b);
          row.append(b);
        }
        list.append(row);
      }
      if (jobs.some(active)) this.timer = setTimeout(() => this.jobs(), 4000);
    } catch (e) {
      if (this.valid(token)) $('generation-status').textContent = e.message;
    }
  }
  async jobAction(job, kind, button) {
    if (!this.target || this.working) return;
    const token = this.token;
    button.disabled = true;
    try {
      const data = await this.api.post(
        this.uri() + '/jobs/' + encodeURIComponent(job.id) + '/' + kind,
        kind === 'import' ? { revision: this.api.getProject().revision } : {}
      );
      if (!this.valid(token)) return;
      if (kind === 'import') {
        const project = data.project || data;
        if (project.id !== this.target.pid) throw Error('素材回执与当前工程不一致。');
        this.api.setProject(project);
      }
      $('generation-status').textContent = kind === 'import' ? '素材已加入当前工程。' : '已提交取消请求。';
      await this.jobs();
    } catch (e) {
      if (this.valid(token)) $('generation-status').textContent = e.message;
    } finally {
      if (this.valid(token)) button.disabled = false;
    }
  }
  async generate() {
    if (!this.target || this.working || $('generation-submit').disabled) return;
    const token = this.token,
      mode = $('generation-mode').value,
      model = $('generation-model').value,
      prompt = $('generation-prompt').value.trim();
    if (!this.models.some((m) => m.id === model && m.available) || !prompt) return;
    const key = JSON.stringify([mode, model, prompt]);
    if (this.pending?.key !== key) this.pending = { key, id: crypto.randomUUID() };
    const requestId = this.pending.id;
    this.working = true;
    this.enable();
    $('generation-status').textContent = '正在提交至所选模型…';
    try {
      await this.api.post(this.uri() + '/generate', {
        mode,
        modality: modes[mode],
        model,
        prompt,
        requestId,
      });
      if (!this.valid(token)) return;
      this.pending = null;
      $('generation-prompt').value = '';
      $('generation-status').textContent = '已提交生成任务。';
      await this.jobs();
    } catch (e) {
      if (this.valid(token)) $('generation-status').textContent = e.message;
    } finally {
      if (this.valid(token)) {
        this.working = false;
        this.enable();
      }
    }
  }
}
