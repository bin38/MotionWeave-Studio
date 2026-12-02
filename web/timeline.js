import { projectFrames, trackRank } from './preview.js';

const create = (tag, className) => Object.assign(document.createElement(tag), { className });

export function clipLabel(clip, project) {
  return clip.text ?? project.assets.find((x) => x.id === clip.assetId)?.name ?? clip.track;
}

export class Timeline {
  constructor({ grid, scroll, onSeek, onSelect, onMove }) {
    Object.assign(this, { grid, scroll, onSeek, onSelect, onMove });
    this.zoom = 1;
    this.callbacks = new ResizeObserver(() => {
      if (this.project) this.draw();
    });
    this.callbacks.observe(scroll);
  }

  setProject(project, selected, frame) {
    Object.assign(this, { project, selected, frame });
    this.draw();
  }

  setFrame(frame) {
    this.frame = frame;
    if (this.head) this.head.style.left = (100 * frame) / this.scaleFrames + '%';
  }

  setZoom(zoom) {
    this.zoom = Math.max(1, Math.min(8, zoom));
    if (this.project) this.draw();
  }

  draw() {
    const project = this.project;
    const total = projectFrames(project);
    const fps = project.fps;
    this.scaleFrames = Math.max(fps * 4, Math.ceil(total / fps) * fps);
    this.grid.replaceChildren();
    this.grid.style.width = this.zoom * 100 + '%';
    const width = Math.max(50, this.scroll.clientWidth * this.zoom - 66);
    const targetTicks = Math.max(2, width / 72);
    const rough = this.scaleFrames / fps / targetTicks;
    const step =
      [0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1800, 3600].find((x) => x >= rough) ?? Math.ceil(rough);
    const tickFrames = Math.max(1, Math.round(fps * step));
    const tickPercent = (tickFrames / this.scaleFrames) * 100;
    this.grid.style.setProperty('--tick', tickPercent + '%');
    const makeRow = (tag, rowClass, tagClass = '') => {
      const row = create('div', 'grid-row');
      const label = create('div', 'track-tag ' + tagClass);
      label.textContent = tag;
      const line = create('div', rowClass);
      row.append(label, line);
      this.grid.append(row);
      return line;
    };
    const ruler = makeRow('秒', 'ruler-line', 'ruler-tag');
    for (let f = 0; f < this.scaleFrames; f += tickFrames) {
      const tick = create('span', 'ruler-mark');
      tick.style.left = (100 * f) / this.scaleFrames + '%';
      tick.textContent = (f / fps).toLocaleString('zh-CN', { maximumFractionDigits: 2, useGrouping: false });
      ruler.append(tick);
    }
    const seek = (line, e) => {
      const rect = line.getBoundingClientRect();
      this.onSeek(Math.round(((e.clientX - rect.left) * this.scaleFrames) / rect.width));
    };
    ruler.onpointerdown = (e) => {
      if (e.button !== 0) return;
      ruler.setPointerCapture(e.pointerId);
      seek(ruler, e);
    };
    ruler.onpointermove = (e) => {
      if (ruler.hasPointerCapture(e.pointerId)) seek(ruler, e);
    };
    const tracks = new Set(['A1', 'V1', 'V2', ...project.clips.map((clip) => clip.track)]);
    for (const track of [...tracks].sort((a, b) => trackRank(b) - trackRank(a))) {
      const lane = makeRow(track, 'lane', track.startsWith('A') ? 'audio-tag' : track === 'V1' ? '' : 'title-tag');
      lane.onpointerdown = (e) => {
        if (e.button === 0 && e.target === lane) seek(lane, e);
      };
      for (const clip of project.clips.filter((c) => c.track === track)) {
        const item = create('button', 'clip kind-' + clip.kind);
        item.dataset.clipId = clip.id;
        item.type = 'button';
        item.style.left = (100 * clip.start) / this.scaleFrames + '%';
        item.style.width = (100 * clip.duration) / this.scaleFrames + '%';
        const name = clipLabel(clip, project);
        item.textContent = name;
        item.title = name + ' · ' + clip.start + '–' + (clip.start + clip.duration) + ' 帧';
        item.setAttribute('aria-pressed', String(this.selected === clip.id));
        item.onclick = (e) => {
          if (e.detail === 0) this.onSelect(clip.id);
        };
        let origin = null;
        let target = clip.start;
        item.onpointerdown = (e) => {
          if (e.button !== 0) return;
          origin = e.clientX;
          target = clip.start;
          item.setPointerCapture(e.pointerId);
        };
        item.onpointermove = (e) => {
          if (origin === null || !item.hasPointerCapture(e.pointerId)) return;
          const delta = e.clientX - origin;
          if (Math.abs(delta) < 4) return;
          target = Math.max(0, clip.start + Math.round((delta * this.scaleFrames) / lane.clientWidth));
          item.style.left = (100 * target) / this.scaleFrames + '%';
          item.title = name + ' · ' + target + ' 帧';
        };
        item.onpointerup = (e) => {
          if (origin === null) return;
          origin = null;
          if (item.hasPointerCapture(e.pointerId)) item.releasePointerCapture(e.pointerId);
          if (target !== clip.start) this.onMove(clip.id, target);
          else this.onSelect(clip.id);
        };
        item.onpointercancel = () => {
          origin = null;
          this.draw();
        };
        lane.append(item);
      }
    }
    const layer = create('div', 'head-layer');
    this.head = create('div', 'head-line');
    layer.append(this.head);
    this.grid.append(layer);
    this.setFrame(this.frame ?? 0);
  }
}
