import { projectFrames, trackRank } from './preview.js';

const create = (tag, className) => Object.assign(document.createElement(tag), { className });

export function clipLabel(clip, project) {
  return clip.text ?? project.assets.find((x) => x.id === clip.assetId)?.name ?? clip.track;
}

export class Timeline {
  constructor({ grid, scroll, onSeek, onSelect, onMove, onTrim, onTrackMenu }) {
    Object.assign(this, { grid, scroll, onSeek, onSelect, onMove, onTrim, onTrackMenu });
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
      [0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1800, 3600].find((x) => x >= rough) ??
      Math.ceil(rough);
    const tickFrames = Math.max(1, Math.round(fps * step));
    const tickPercent = (tickFrames / this.scaleFrames) * 100;
    this.grid.style.setProperty('--tick', tickPercent + '%');
    const makeRow = (tag, rowClass, tagClass = '') => {
      const row = create('div', 'grid-row');
      const label = create(rowClass === 'lane' ? 'button' : 'div', 'track-tag ' + tagClass);
      if (rowClass === 'lane') {
        label.type = 'button';
        label.title = tag + ' 轨道设置';
        label.setAttribute('aria-label', label.title);
        label.onclick = () => this.onTrackMenu(tag);
      }
      label.textContent = tag;
      if (rowClass === 'lane') {
        const state = project.trackStates?.[tag] || {};
        const flags = Object.entries({ locked: '锁', hidden: '隐', solo: '独', muted: '静' })
          .filter(([k]) => state[k])
          .map(([, n]) => n);
        const badge = create('small', 'track-state');
        badge.textContent = flags.length ? flags.join('') : '▾';
        label.append(badge);
        if (flags.length) label.title += '（' + flags.join('、') + '）';
      }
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
    if (project.inOut) {
      const { start, end } = project.inOut;
      const range = create('span', 'marked-range');
      range.style.left = (100 * start) / this.scaleFrames + '%';
      range.style.width = (100 * (end - start)) / this.scaleFrames + '%';
      range.title = '第 ' + start + '–' + end + ' 帧';
      ruler.append(range);
    }
    for (const marker of project.markers || []) {
      const m = create('button', 'timeline-marker');
      m.type = 'button';
      m.textContent = '◆';
      m.style.left = (100 * marker.frame) / this.scaleFrames + '%';
      m.style.color =
        {
          yellow: '#ffd277',
          red: '#ff9b91',
          green: '#a1d89f',
          blue: '#8abfe3',
          purple: '#cfadeb',
          white: '#f6f7f6',
        }[marker.color] || '#ffd277';
      m.title = '跳到「' + marker.label + '」 · ' + marker.frame + ' 帧';
      m.setAttribute('aria-label', m.title);
      m.onclick = () => this.onSeek(marker.frame);
      ruler.append(m);
    }
    const seek = (line, e) => {
      const rect = line.getBoundingClientRect();
      this.onSeek(Math.round(((e.clientX - rect.left) * this.scaleFrames) / rect.width));
    };
    ruler.onpointerdown = (e) => {
      if (e.button !== 0 || e.target.closest('.timeline-marker')) return;
      ruler.setPointerCapture(e.pointerId);
      seek(ruler, e);
    };
    ruler.onpointermove = (e) => {
      if (ruler.hasPointerCapture(e.pointerId)) seek(ruler, e);
    };
    const tracks = new Set(['A1', 'V1', 'V2', ...project.clips.map((clip) => clip.track)]);
    for (const track of [...tracks].sort((a, b) => trackRank(b) - trackRank(a))) {
      const lane = makeRow(
        track,
        'lane',
        track.startsWith('A') ? 'audio-tag' : track === 'V1' ? '' : 'title-tag'
      );
      lane.dataset.track = track;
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
        for (const edge of ['start', 'end']) {
          const handle = create('span', 'trim-handle ' + edge);
          handle.dataset.edge = edge;
          handle.title = edge === 'start' ? '拖动修剪入点' : '拖动修剪出点';
          item.append(handle);
        }
        if (this.selected === clip.id)
          for (const k of clip.keyframes || []) {
            const local = k.frame - (clip.motionOffset ?? 0);
            if (local < 0 || local >= clip.duration) continue;
            const tick = create('i', 'clip-key');
            tick.style.left = (local / clip.duration) * 100 + '%';
            item.append(tick);
          }
        let origin = null;
        const originalEnd = clip.start + clip.duration;
        const neighbors = project.clips.filter((c) => c.track === track && c.id !== clip.id);
        const previous = Math.max(
          0,
          ...neighbors.filter((c) => c.start < clip.start).map((c) => c.start + c.duration)
        );
        const following = Math.min(
          Infinity,
          ...neighbors.filter((c) => c.start >= originalEnd).map((c) => c.start)
        );
        const source = project.assets.find((a) => a.id === clip.assetId);
        const sourceIn = clip.sourceStart ?? 0;
        const timed = source && source.kind !== 'image';
        item.onpointerdown = (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          if (project.trackStates?.[track]?.locked) {
            this.onSelect(clip.id);
            return;
          }
          origin = {
            x: e.clientX,
            y: e.clientY,
            edge: e.target.dataset.edge,
            start: clip.start,
            end: originalEnd,
            track,
            moved: false,
          };
          item.setPointerCapture(e.pointerId);
        };
        item.onpointermove = (e) => {
          if (!origin || !item.hasPointerCapture(e.pointerId)) return;
          const offset = e.clientX - origin.x;
          if (!origin.moved && Math.abs(offset) < 3 && Math.abs(e.clientY - origin.y) < 6) return;
          origin.moved = true;
          const delta = Math.round((offset * this.scaleFrames) / lane.clientWidth);
          if (origin.edge === 'start') {
            const lower = Math.max(previous, timed ? clip.start - sourceIn : 0);
            origin.start = Math.max(lower, Math.min(originalEnd - 1, clip.start + delta));
          } else if (origin.edge === 'end') {
            const sourceEnd =
              timed && Number.isFinite(source.durationFrames)
                ? clip.start + source.durationFrames - sourceIn
                : Infinity;
            origin.end = Math.min(following, sourceEnd, Math.max(clip.start + 1, originalEnd + delta));
          } else {
            origin.start = Math.max(0, clip.start + delta);
            origin.end = origin.start + clip.duration;
            const candidate = document.elementFromPoint(e.clientX, e.clientY)?.closest('.lane')
              ?.dataset.track;
            if (candidate?.[0] === track[0]) origin.track = candidate;
          }
          item.classList.add('dragging');
          item.style.left = (100 * origin.start) / this.scaleFrames + '%';
          item.style.width = (100 * (origin.end - origin.start)) / this.scaleFrames + '%';
          item.firstChild.textContent = origin.track + ' · ' + origin.start + '–' + origin.end;
        };
        item.onpointerup = (e) => {
          if (!origin) return;
          const done = origin;
          origin = null;
          if (item.hasPointerCapture(e.pointerId)) item.releasePointerCapture(e.pointerId);
          if (done.edge && (done.start !== clip.start || done.end !== originalEnd)) {
            this.onTrim(clip.id, done.start, done.end - done.start);
          } else if (!done.edge && (done.start !== clip.start || done.track !== track)) {
            this.onMove(clip.id, done.start, done.track);
          } else this.onSelect(clip.id);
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
