import { localURL } from './preview.js';
const $ = (id) => document.getElementById(id);
const el = (tag, text) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  return n;
};
const number = (id, label, min, max, step, value) => ({ id, label, min, max, step, value });
const percent = (id, label, min, max, value) => ({
  ...number(id, label, min, max, 0.1, value),
  percent: true,
});
const regionFields = [
  percent('x', '左边距（%）', 0, 99.9, 25),
  percent('y', '上边距（%）', 0, 99.9, 25),
  percent('w', '区域宽度（%）', 0.1, 100, 50),
  percent('h', '区域高度（%）', 0.1, 100, 50),
];
const shapeChoice = {
  id: 'shape',
  label: '形状',
  options: [
    ['rectangle', '矩形'],
    ['ellipse', '椭圆'],
  ],
};
const operations = {
  speed: {
    label: '变速',
    types: ['video', 'audio'],
    hint: '生成变速媒体，按处理后的时长更新片段。',
    fields: [number('rate', '播放倍率', 0.25, 4, 0.01, 1.5)],
  },
  speedRamp: {
    label: '曲线变速',
    types: ['video', 'audio'],
    hint: '按片段进度从起始倍率过渡到结束倍率；声音会随速度变化而移调。',
    fields: [
      number('from', '起始倍率', 0.25, 4, 0.01, 0.5),
      number('to', '结束倍率', 0.25, 4, 0.01, 2),
      {
        id: 'ease',
        label: '速度曲线',
        options: [
          ['smooth', '平滑'],
          ['linear', '线性'],
        ],
      },
    ],
  },
  blurRegion: {
    label: '局部模糊',
    types: ['video', 'image'],
    region: true,
    hint: '模糊只作用于选定矩形。',
    fields: [...regionFields, number('radius', '模糊半径（px）', 1, 64, 1, 12)],
  },
  shapeMask: {
    label: '形状遮罩',
    types: ['video', 'image'],
    region: true,
    hint: '保留所选形状内或形状外的画面，剩余部分填充指定底色。',
    fields: [
      shapeChoice,
      ...regionFields,
      { id: 'invert', label: '反转保留区域', type: 'checkbox' },
      { id: 'background', label: '底色', type: 'color', value: '#10131b' },
    ],
  },
  dropShadow: {
    label: '区域投影',
    types: ['video', 'image'],
    region: true,
    hint: '把选区作为前景，在指定底色上生成投影。',
    fields: [
      shapeChoice,
      ...regionFields,
      percent('dx', '水平阴影偏移（画幅 %）', -100, 100, 4),
      percent('dy', '垂直阴影偏移（画幅 %）', -100, 100, 5),
      number('blur', '阴影模糊（px）', 1, 64, 1, 8),
      percent('opacity', '阴影不透明度（%）', 0, 100, 70),
      { id: 'color', label: '阴影颜色', type: 'color', value: '#000000' },
      { id: 'background', label: '底色', type: 'color', value: '#f2f4f8' },
    ],
  },
  reverse: { label: '倒放', types: ['video', 'audio'], fields: [] },
  freeze: {
    label: '定格',
    types: ['video'],
    fields: [
      number('frame', '冻结位置（片段内帧）', 0, null, 1, 0),
      number('frames', '定格时长（帧）', 1, null, 1, 24),
    ],
  },
  detachAudio: {
    label: '分离音频',
    types: ['video'],
    hint: '需要源视频含有声音。',
    fields: [{ id: 'track', label: '音频轨', options: ['A1', 'A2', 'A3', 'A4'] }],
  },
  color: {
    label: '调色',
    types: ['video', 'image'],
    fields: [
      number('brightness', '亮度', -1, 1, 0.01, 0),
      number('contrast', '对比度', 0, 3, 0.01, 1),
      number('saturation', '饱和度', 0, 3, 0.01, 1),
      number('hue', '色相（°）', -180, 180, 1, 0),
    ],
  },
  normalize: {
    label: '响度标准化',
    types: ['video', 'audio'],
    hint: '需要素材含有声音。',
    fields: [number('targetLufs', '目标响度（LUFS）', -30, -9, 0.1, -16)],
  },
  audioFade: {
    label: '音频淡入淡出',
    types: ['audio', 'video'],
    hint: '时长以当前工程帧率计算。',
    fields: [number('inFrames', '淡入帧数', 0, null, 1, 6), number('outFrames', '淡出帧数', 0, null, 1, 6)],
  },
  chromaKey: {
    label: '色键换底',
    types: ['video'],
    hint: '选取被去除的颜色，输出为固定底色。',
    fields: [
      { id: 'color', label: '去除颜色', type: 'color', value: '#00ff00' },
      { id: 'background', label: '替换底色', type: 'color', value: '#10131b' },
      number('similarity', '相似度', 0.01, 1, 0.01, 0.12),
      number('blend', '边缘混合', 0, 1, 0.01, 0.06),
    ],
  },
  lut: {
    label: '应用 3D LUT',
    types: ['video', 'image'],
    fields: [{ id: 'cube', label: '本机 .cube 文件', type: 'file' }],
  },
  transition: {
    label: '与下一镜头转场',
    types: ['video', 'image'],
    hint: '将两个相邻片段合成为一份新素材，转场区间共享帧。',
    fields: [
      {
        id: 'kind',
        label: '转场',
        options: [
          ['dissolve', '叠化'],
          ['wipeleft', '向左擦除'],
          ['fadeblack', '淡黑'],
        ],
      },
      number('frames', '转场时长（帧）', 1, null, 1, 12),
    ],
  },
};
export class MediaProcessor {
  constructor(api) {
    this.api = api;
    this.target = null;
    this.submitting = false;
    this.bindRegion();
    for (const kind of ['scopes', 'scenes', 'silence'])
      $('analyze-' + kind).onclick = () => this.analyze(kind);
    $('analysis-mark').onclick = () => this.analysisMarkers();
    const paint = () => this.drawControls();
    $('process-fields').addEventListener('input', paint);
    $('process-fields').addEventListener('change', paint);
    $('process-open').onclick = () => this.open();
    $('process-operation').onchange = () => this.fields();
    $('process-form').onsubmit = (e) => {
      e.preventDefault();
      this.submit();
    };
    $('process-dialog').addEventListener('close', () => {
      this.clearAnalysis();
      this.clearMedia();
      this.target = null;
    });
  }
  reset() {
    if ($('process-dialog').open) $('process-dialog').close();
    this.target = null;
  }
  open() {
    const p = this.api.getProject(),
      clip = this.api.selectedClip(),
      asset = p?.assets.find((a) => a.id === clip?.assetId);
    if (!asset || this.api.isBusy()) return;
    this.api.pause();
    this.target = { id: p.id, revision: p.revision, clip, asset };
    $('process-source').textContent = asset.name + ' · ' + clip.track + ' · ' + clip.duration + ' 帧';
    const select = $('process-operation');
    select.replaceChildren();
    for (const [key, o] of Object.entries(operations))
      if (o.types.includes(asset.kind)) select.append(new Option(o.label, key));
    this.fields();
    this.clearAnalysis();
    $('analysis-tools').open = false;
    $('analyze-scopes').hidden = asset.kind === 'audio';
    $('analyze-scenes').hidden = asset.kind !== 'video';
    $('analyze-silence').hidden = asset.kind === 'image';
    $('process-dialog').showModal();
  }
  fields() {
    const t = this.target,
      kind = $('process-operation').value,
      op = operations[kind],
      p = this.api.getProject();
    if (!t || !op || !p) return;
    const list = $('process-fields');
    list.replaceChildren();
    $('process-status').textContent = '';
    $('process-detail').textContent = op.hint || '该操作使用本机媒体处理工具，完成后可撤销。';
    $('process-apply').disabled = false;
    for (const field of op.fields) {
      const label = el('label', field.label),
        input = el(field.options ? 'select' : 'input');
      input.dataset.field = field.id;
      if (field.percent) input.dataset.percent = 'true';
      if (field.options) {
        for (const opt of field.options)
          input.append(new Option(...(Array.isArray(opt) ? [opt[1], opt[0]] : [opt, opt])));
      } else if (field.type === 'checkbox') {
        input.type = 'checkbox';
        label.className = 'process-check';
      } else if (field.type === 'file') {
        input.type = 'file';
        input.accept = '.cube';
        input.required = true;
      } else if (field.type === 'color') {
        input.type = 'color';
        input.value = field.value;
      } else {
        input.type = 'number';
        input.min = field.min;
        if (field.max != null) input.max = field.max;
        input.step = field.step;
        input.value = field.value;
        input.required = true;
        if (field.id === 'frame') {
          input.max = t.clip.duration - 1;
          input.value = Math.max(0, Math.min(t.clip.duration - 1, this.api.getFrame() - t.clip.start));
        }
        if (['inFrames', 'outFrames'].includes(field.id)) {
          input.max = t.clip.duration;
          input.value = Math.min(field.value, Math.floor(t.clip.duration / 2));
        }
        if (kind === 'transition' && field.id === 'frames')
          input.value = Math.max(1, Math.min(field.value, Math.floor(t.clip.duration / 2)));
        if (kind === 'freeze' && field.id === 'frames') input.value = p.fps;
      }
      label.append(input);
      list.append(label);
    }
    list.classList.toggle('region-controls', !!op.region);
    $('ramp-plot').hidden = kind !== 'speedRamp';
    this.clearMedia();
    $('process-region').hidden = !op.region;
    if (op.region) this.showRegion(t, p);
    this.drawControls();
    if (kind === 'transition') {
      const next = p.clips.find(
        (c) => c.assetId && c.track === t.clip.track && c.start === t.clip.start + t.clip.duration
      );
      $('process-apply').disabled = !next;
      $('process-detail').textContent = next
        ? '下一镜头：' +
          (p.assets.find((a) => a.id === next.assetId)?.name || next.id) +
          '。合成后的时长缩短所选转场帧数。'
        : '所选片段后需要一个首尾相接的同轨媒体片段。';
      this.nextId = next?.id;
    }
  }
  clearAnalysis() {
    this.analysisController?.abort();
    this.analysisController = null;
    this.points = [];
    for (const kind of ['scopes', 'scenes', 'silence']) $('analyze-' + kind).disabled = false;
    $('analysis-images').replaceChildren();
    $('analysis-points').replaceChildren();
    $('analysis-summary').textContent = '';
    $('analysis-mark').hidden = true;
  }
  async analyze(kind) {
    const t = this.target,
      p = this.api.getProject();
    if (!p || p.id !== t?.id || this.api.isBusy() || this.analysisController) return;
    if (p.revision !== t.revision) {
      $('analysis-summary').textContent = '工程已更新，请重新选择素材。';
      return;
    }
    this.clearAnalysis();
    const controller = new AbortController();
    this.analysisController = controller;
    for (const k of ['scopes', 'scenes', 'silence']) $('analyze-' + k).disabled = true;
    $('analysis-summary').textContent = '正在分析源媒体…';
    try {
      const at = Math.max(t.clip.start, Math.min(t.clip.start + t.clip.duration - 1, this.api.getFrame()));
      const result = await this.api.request('/api/projects/' + encodeURIComponent(t.id) + '/analyze-media', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, clipId: t.clip.id, revision: p.revision, at }),
      });
      if (controller.signal.aborted || this.target !== t || this.api.getProject()?.revision !== p.revision)
        return;
      $('analysis-summary').textContent = result.summary || '分析完成';
      for (const image of result.images || []) {
        const fig = el('figure'),
          link = el('a'),
          img = el('img'),
          dest = localURL(image.url);
        link.href = dest;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        img.alt = image.label || '示波图';
        img.src = dest;
        link.append(img);
        fig.append(link, el('figcaption', img.alt));
        $('analysis-images').append(fig);
      }
      this.points = (result.points || []).filter((a) => Number.isSafeInteger(a.frame));
      for (const point of this.points) {
        const b = el('button', point.frame + ' 帧 · ' + point.label);
        b.type = 'button';
        b.onclick = () => {
          if (this.api.getProject()?.id !== t.id) return;
          this.api.seek(point.frame);
          $('process-dialog').close();
        };
        $('analysis-points').append(b);
      }
      $('analysis-mark').hidden = !this.points.length;
    } catch (e) {
      if (!controller.signal.aborted) $('analysis-summary').textContent = e.message;
    } finally {
      if (this.analysisController === controller) {
        this.analysisController = null;
        for (const k of ['scopes', 'scenes', 'silence']) $('analyze-' + k).disabled = false;
      }
    }
  }
  async analysisMarkers() {
    const t = this.target,
      p = this.api.getProject();
    if (!this.points?.length || !t || p?.id !== t.id || this.api.isBusy()) return;
    this.api.setBusy(true, '正在添加标记');
    try {
      const next = await this.api.post('/api/projects/' + encodeURIComponent(t.id) + '/analysis-markers', {
        revision: t.revision,
        points: this.points.map(({ frame, label }) => ({ frame, label })),
      });
      if (this.api.getProject()?.id !== t.id) return;
      this.api.showProject(next, { select: t.clip.id });
      t.revision = next.revision;
      $('analysis-mark').hidden = true;
      $('analysis-summary').textContent = '已将 ' + this.points.length + ' 处分析结果添加为标记。';
    } catch (e) {
      $('analysis-summary').textContent = e.message;
    } finally {
      this.api.setBusy(false);
    }
  }
  clearMedia() {
    const area = $('process-media-frame');
    for (const n of area.querySelectorAll('img,video')) {
      if (n.tagName === 'VIDEO') {
        n.pause();
        n.removeAttribute('src');
        n.load();
      }
      n.remove();
    }
  }
  showRegion(target, project) {
    const area = $('process-media-frame'),
      media = el(target.asset.kind === 'image' ? 'img' : 'video');
    media.draggable = false;
    const fit = (width, height) => {
      const aspect = width > 0 && height > 0 ? width / height : 16 / 9;
      area.style.aspectRatio = String(aspect);
      area.style.width = 'min(100%,' + Math.round(215 * aspect) + 'px)';
    };
    fit(target.asset.width, target.asset.height);
    if (media.tagName === 'VIDEO') {
      media.muted = true;
      media.playsInline = true;
      media.preload = 'auto';
      media.onloadedmetadata = () => {
        if (!media.isConnected) return;
        fit(media.videoWidth, media.videoHeight);
        const local = Math.max(
          0,
          Math.min(target.clip.duration - 1, this.api.getFrame() - target.clip.start)
        );
        media.currentTime = ((target.clip.sourceStart ?? 0) + local) / project.fps;
      };
    } else media.onload = () => fit(media.naturalWidth, media.naturalHeight);
    media.onerror = () => {
      if (media.isConnected && media.getAttribute('src'))
        $('process-status').textContent = '此素材无法在浏览器预览，仍可输入选区坐标。';
    };
    area.prepend(media);
    media.src = localURL(target.asset.url);
  }
  drawControls() {
    const field = (id) => $('process-fields').querySelector('[data-field="' + id + '"]');
    if (!$('process-region').hidden) {
      const box = $('process-box');
      for (const [k, css] of Object.entries({ x: 'left', y: 'top', w: 'width', h: 'height' }))
        box.style[css] = (field(k)?.valueAsNumber || 0) + '%';
      box.style.borderRadius = field('shape')?.value === 'ellipse' ? '50%' : '0';
      const invert = field('invert')?.checked;
      box.style.boxShadow = invert ? 'none' : '';
      box.style.background = invert ? '#13171b70' : 'transparent';
    }
    const canvas = $('ramp-plot');
    if (canvas.hidden) return;
    const a = field('from')?.valueAsNumber,
      b = field('to')?.valueAsNumber,
      smooth = field('ease')?.value === 'smooth';
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    const c = canvas.getContext('2d'),
      w = canvas.width,
      h = canvas.height,
      limit = Math.max(a, b, 1) * 1.2;
    const py = (v) => h - 10 - (v / limit) * (h - 16);
    c.clearRect(0, 0, w, h);
    c.beginPath();
    c.strokeStyle = '#48514e';
    c.moveTo(5, py(1));
    c.lineTo(w - 5, py(1));
    c.stroke();
    c.beginPath();
    c.strokeStyle = '#d8f29a';
    c.lineWidth = 2;
    for (let i = 0; i <= 80; i++) {
      const t = i / 80,
        p = smooth ? t * t * (3 - 2 * t) : t,
        x = 6 + t * (w - 12),
        y = py(a + (b - a) * p);
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  }
  bindRegion() {
    const area = $('process-media-frame');
    let start;
    const point = (e) => {
      const r = area.getBoundingClientRect(),
        cap = (v) => Math.min(100, Math.max(0, v));
      return [cap((100 * (e.clientX - r.left)) / r.width), cap((100 * (e.clientY - r.top)) / r.height)];
    };
    area.onpointerdown = (e) => {
      if (e.button !== 0 || !this.target) return;
      start = point(e);
      area.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    area.onpointermove = (e) => {
      if (!start || !area.hasPointerCapture(e.pointerId)) return;
      const end = point(e),
        v = (i) => Math.max(0, Math.min(99.9, Math.round(Math.min(start[i], end[i]) * 10) / 10));
      const len = (i) =>
        Math.max(0.1, Math.min(100 - v(i), Math.round(Math.abs(start[i] - end[i]) * 10) / 10));
      for (const [key, value] of Object.entries({ x: v(0), y: v(1), w: len(0), h: len(1) }))
        $('process-fields').querySelector('[data-field="' + key + '"]').value = value.toFixed(1);
      this.drawControls();
    };
    area.onpointercancel = area.onpointerup = (e) => {
      start = null;
      if (area.hasPointerCapture(e.pointerId)) area.releasePointerCapture(e.pointerId);
    };
  }
  async submit() {
    const t = this.target,
      p = this.api.getProject(),
      operation = $('process-operation').value;
    if (!t || !p || this.api.isBusy() || this.submitting || $('process-apply').disabled) return;
    if (p.id !== t.id || p.revision !== t.revision) {
      $('process-status').textContent = '工程已变更，请重新选择片段。';
      return;
    }
    const parameters = {};
    this.submitting = true;
    this.api.setBusy(true, '正在处理媒体');
    $('process-apply').disabled = true;
    $('process-status').textContent = '正在本机处理 ' + t.asset.name + '…';
    try {
      for (const input of $('process-fields').querySelectorAll('[data-field]')) {
        const key = input.dataset.field;
        if (input.type === 'file') {
          const f = input.files[0];
          if (!f || !f.name.toLowerCase().endsWith('.cube') || f.size > 256 * 1024)
            throw Error('请选择 256 KiB 以内的 .cube 文件。');
          parameters.name = f.name;
          parameters.cube = await f.text();
        } else if (input.type === 'checkbox') parameters[key] = input.checked;
        else
          parameters[key] =
            input.type === 'number' ? input.valueAsNumber / (input.dataset.percent ? 100 : 1) : input.value;
      }
      if (
        operations[operation].region &&
        (parameters.x + parameters.w > 1.0000001 || parameters.y + parameters.h > 1.0000001)
      )
        throw Error('选区超出了源画面，请调整边距或尺寸。');
      if (operation === 'transition' && this.nextId) parameters.nextClipId = this.nextId;
      const next = await this.api.post('/api/projects/' + encodeURIComponent(t.id) + '/process-media', {
        revision: t.revision,
        clipId: t.clip.id,
        operation,
        parameters,
      });
      if (this.api.getProject()?.id !== t.id) return;
      this.api.showProject(next, { select: t.clip.id });
      $('process-dialog').close();
      this.api.notify('媒体处理已完成。');
    } catch (e) {
      $('process-status').textContent = e.message;
    } finally {
      this.submitting = false;
      $('process-apply').disabled = false;
      this.api.setBusy(false);
    }
  }
}
