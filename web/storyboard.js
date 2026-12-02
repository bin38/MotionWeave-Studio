import { localURL } from './preview.js';
const $ = (id) => document.getElementById(id);
const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
};
export class Storyboard {
  constructor(api) {
    this.api = api;
    this.id = null;
    $('board-open').onclick = () => {
      api.pause();
      this.id = api.getProject()?.board?.cards[0]?.id || null;
      this.status('');
      $('board-dialog').showModal();
      this.sync();
    };
    $('board-add').onclick = () => {
      this.id = null;
      this.status('');
      this.sync();
      $('card-title').focus();
    };
    $('card-asset').onchange = () => this.sourceFields();
    $('card-before').onclick = () => this.reorder(-1);
    $('card-after').onclick = () => this.reorder(1);
    $('card-delete').onclick = () => {
      if (this.id) this.commit({ type: 'remove', cardId: this.id });
    };
    $('board-assemble').onclick = () => this.commit({ type: 'assemble' });
    $('board-undo').onclick = () => this.history('undo');
    $('board-redo').onclick = () => this.history('redo');
    $('board-form').onsubmit = (e) => {
      e.preventDefault();
      this.save();
    };
  }
  reset() {
    this.id = null;
    if ($('board-dialog').open) $('board-dialog').close();
  }
  status(text) {
    $('board-status').textContent = text;
  }
  sourceFields() {
    const asset = this.api.getProject()?.assets.find((a) => a.id === $('card-asset').value);
    $('card-source-label').hidden = asset?.kind !== 'video';
    if ($('card-source-label').hidden) $('card-source').value = 0;
  }
  sync() {
    if (!$('board-dialog').open) return;
    const p = this.api.getProject(),
      cards = p?.board?.cards || [];
    const card = cards.find((c) => c.id === this.id),
      index = cards.indexOf(card);
    if (!card) this.id = null;
    $('card-heading').textContent = card ? '第 ' + (index + 1) + ' 镜' : '新的分镜卡';
    $('card-title').value = card?.title ?? '';
    $('card-note').value = card?.note ?? '';
    $('card-frames').value = card?.frames ?? p.fps * 2;
    const available = p.assets.filter((a) => a.kind === 'image' || a.kind === 'video');
    $('card-asset').replaceChildren(
      new Option('仅文字', ''),
      ...available.map((a) => new Option(a.name, a.id))
    );
    $('card-asset').value = card?.assetId ?? '';
    $('card-source').value = card?.sourceStart ?? 0;
    this.sourceFields();
    $('card-delete').disabled = !card;
    $('card-before').disabled = index <= 0;
    $('card-after').disabled = index < 0 || index >= cards.length - 1;
    $('board-assemble').disabled = !cards.length;
    $('board-undo').disabled = !p.canUndo;
    $('board-redo').disabled = !p.canRedo;
    const surface = $('board-surface');
    surface.replaceChildren();
    cards.forEach((item, i) => {
      const tile = node('button');
      tile.className = 'board-card';
      tile.type = 'button';
      tile.dataset.cardId = item.id;
      tile.setAttribute('aria-pressed', String(item.id === this.id));
      tile.title = '选择或拖动分镜卡';
      const position = (x, y) => {
        tile.style.left = 'calc(' + x * 100 + '% - var(--card-w) * ' + x + ')';
        tile.style.top = 'calc(' + y * 100 + '% - var(--card-h) * ' + y + ')';
      };
      position(item.x ?? 0, item.y ?? 0);
      const media = available.find((a) => a.id === item.assetId);
      if (media) {
        const thumb = node(media.kind === 'image' ? 'img' : 'video');
        thumb.src = localURL(media.url);
        if (media.kind === 'video') {
          thumb.muted = true;
          thumb.preload = 'metadata';
          thumb.playsInline = true;
        }
        thumb.draggable = false;
        tile.append(thumb);
      }
      const title = node('strong', i + 1 + ' · ' + item.title);
      tile.append(title, node('small', (item.frames / p.fps).toFixed(2) + ' 秒'));
      if (item.note) tile.append(node('p', item.note));
      tile.onclick = (e) => {
        if (e.detail === 0) {
          this.id = item.id;
          this.sync();
        }
      };
      let drag;
      tile.onpointerdown = (e) => {
        if (e.button !== 0 || this.api.isBusy()) return;
        e.preventDefault();
        const area = surface.getBoundingClientRect(),
          rect = tile.getBoundingClientRect();
        drag = {
          x: e.clientX,
          y: e.clientY,
          w: Math.max(1, area.width - rect.width),
          h: Math.max(1, area.height - rect.height),
        };
        tile.setPointerCapture(e.pointerId);
      };
      tile.onpointermove = (e) => {
        if (!drag || !tile.hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - drag.x,
          dy = e.clientY - drag.y;
        if (!drag.pos && Math.abs(dx) + Math.abs(dy) < 4) return;
        const clamp = (v) => Math.max(0, Math.min(1, Math.round(v * 10000) / 10000));
        drag.pos = { x: clamp((item.x || 0) + dx / drag.w), y: clamp((item.y || 0) + dy / drag.h) };
        position(drag.pos.x, drag.pos.y);
      };
      tile.onpointerup = (e) => {
        if (!drag) return;
        const pos = drag.pos;
        drag = null;
        if (tile.hasPointerCapture(e.pointerId)) tile.releasePointerCapture(e.pointerId);
        this.id = item.id;
        if (pos) this.commit({ type: 'move', cardId: item.id, ...pos });
        else this.sync();
      };
      tile.onpointercancel = () => {
        drag = null;
        position(item.x ?? 0, item.y ?? 0);
      };
      surface.append(tile);
    });
  }
  async history(which) {
    const p = this.api.getProject();
    if (!p || this.api.isBusy()) return;
    this.api.setBusy(true, '正在更新分镜');
    try {
      const next = await this.api.post('/api/projects/' + encodeURIComponent(p.id) + '/' + which, {
        revision: p.revision,
      });
      if (this.api.getProject()?.id === p.id) this.api.showProject(next);
    } catch (e) {
      this.status(e.message);
    } finally {
      this.api.setBusy(false);
    }
  }
  reorder(by) {
    const cards = this.api.getProject()?.board?.cards || [],
      i = cards.findIndex((c) => c.id === this.id);
    if (i >= 0 && i + by >= 0 && i + by < cards.length)
      this.commit({ type: 'move', cardId: this.id, index: i + by });
  }
  save() {
    const p = this.api.getProject();
    if (!p) return;
    const op = {
      type: this.id ? 'update' : 'add',
      title: $('card-title').value.trim(),
      note: $('card-note').value,
      frames: $('card-frames').valueAsNumber,
      assetId: $('card-asset').value || null,
      sourceStart: $('card-source').valueAsNumber || 0,
    };
    if (this.id) op.cardId = this.id;
    else {
      const idx = p.board?.cards?.length || 0;
      op.x = (idx % 3) * 0.46;
      op.y = (Math.floor(idx / 3) % 4) * 0.3;
    }
    this.commit(op);
  }
  async commit(op) {
    const p = this.api.getProject();
    if (!p || this.api.isBusy()) return;
    this.api.setBusy(true, '正在更新分镜');
    try {
      const next = await this.api.post('/api/projects/' + encodeURIComponent(p.id) + '/board', {
        revision: p.revision,
        op,
      });
      if (this.api.getProject()?.id !== p.id) return;
      if (op.type === 'add')
        this.id = next.board?.cards.find((c) => !p.board?.cards?.some((old) => old.id === c.id))?.id;
      this.api.showProject(next);
      this.status(op.type === 'assemble' ? '已按分镜顺序追加到时间轴。' : '已保存。');
    } catch (e) {
      this.status(e.message);
      if (op.type === 'move') this.sync();
    } finally {
      this.api.setBusy(false);
    }
  }
}
