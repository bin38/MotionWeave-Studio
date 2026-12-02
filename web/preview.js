import { titlePaint } from './title-paint.js';
import { trackEffects } from './track-effects.js';
import { sampleMotion } from './motion-curve.js';
// The preview consumes the same integer frame positions as the project model.
export function trackRank(track) {
  const n = Number(track.slice(1));
  return track.startsWith('A') ? -n : n;
}
const smooth = (t) => t * t * (3 - 2 * t);

export function popScale(frame, curve = {}) {
  const { from = 0.75, peak = 1.18, peakFrame = 3, settleFrame = 7 } = curve;
  if (frame < peakFrame) return from + (peak - from) * smooth(frame / peakFrame);
  if (frame < settleFrame) return peak + (1 - peak) * smooth((frame - peakFrame) / (settleFrame - peakFrame));
  return 1;
}

export function projectFrames(project) {
  return Math.max(1, ...project.clips.map((c) => c.start + c.duration));
}

export function timecode(frame, fps) {
  const seconds = Math.floor(frame / fps);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frame % fps]
    .map((value) => String(value).padStart(2, '0'))
    .join(':');
}

export function localURL(path) {
  const url = new URL(path, location.href);
  if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('资源地址不属于本地工作台。');
  }
  return url.href;
}

export class Preview {
  constructor({ viewer, stage, scene, onFrame, onPlaying, onError, onSelect, onPosition, onText, canEdit }) {
    this.viewer = viewer;
    this.stage = stage;
    this.scene = scene;
    this.onFrame = onFrame;
    this.onPlaying = onPlaying;
    this.onError = onError;
    this.onSelect = onSelect;
    this.onPosition = onPosition;
    this.onText = onText;
    this.canEdit = canEdit;
    this.audioContext = null;
    this.audioNodes = new Map();
    this.entries = [];
    this.frame = 0;
    this.playing = false;
    this.muted = false;
    this.clock = 0;
    this.versions = new Map();
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(viewer);
    this.grip = document.createElement('button');
    this.grip.type = 'button';
    this.grip.className = 'scale-grip';
    this.grip.setAttribute('aria-label', '拖动缩放所选画面或文字');
    this.grip.title = '拖动缩放所选画面或文字';
    this.grip.hidden = true;
    this.stage.append(this.grip);
    this.bindScaleGrip();
  }

  fit() {
    if (!this.project) return;
    const { width, height } = this.project;
    const css = getComputedStyle(this.viewer);
    const availableW = this.viewer.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    const availableH = this.viewer.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
    const scale = Math.max(0, Math.min(availableW / width, availableH / height));
    this.stage.style.width = width * scale + 'px';
    this.stage.style.height = height * scale + 'px';
    Object.assign(this.scene.style, {
      width: width + 'px',
      height: height + 'px',
      transform: 'scale(' + scale + ')',
    });
    this.positionGrip();
  }

  setProject(project, frame = this.frame) {
    this.cancelInline?.();
    this.pause();
    for (const { element } of this.entries) {
      if (element instanceof HTMLMediaElement) {
        element.removeAttribute('src');
        element.load();
      }
    }
    for (const { source, gain } of this.audioNodes.values()) {
      source.disconnect();
      gain.disconnect();
    }
    this.audioNodes.clear();
    this.scene.replaceChildren();
    this.project = project;
    const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
    this.entries = [];
    const clips = [...project.clips].sort((a, b) => trackRank(a.track) - trackRank(b.track));
    for (const clip of clips) {
      let element;
      if (clip.kind === 'title' || clip.kind === 'motion') {
        element = document.createElement('div');
        element.className = 'stage-text';
        element.textContent = clip.text;
        element.title = '拖动定位，双击修改文字';
        element.ondblclick = () => this.editText(element, clip);
        Object.assign(element.style, {
          left: (clip.x ?? 0.5) * 100 + '%',
          top: (clip.y ?? 0.5) * 100 + '%',
          fontSize: (clip.fontSize ?? 64) + 'px',
          color: clip.color ?? '#ffffff',
          ...titlePaint(clip),
        });
      } else {
        const asset = assets.get(clip.assetId);
        if (!asset?.url) continue;
        const tag = asset.kind === 'image' ? 'img' : asset.kind === 'audio' ? 'audio' : 'video';
        element = document.createElement(tag);
        element.className = 'stage-media';
        if (element instanceof HTMLMediaElement) {
          element.preload = 'metadata';
          element.muted = this.muted || Boolean(clip.muted);
          element.volume = Math.min(1, clip.volume ?? 1);
          element.playsInline = true;
          element.addEventListener('loadedmetadata', () => {
            if (element.isConnected) this.paint(this.frame, true);
          });
        }
        element.addEventListener('error', () => {
          if (element.isConnected && element.getAttribute('src')) {
            this.onError('浏览器无法预览素材「' + asset.name + '」。');
          }
        });
        const src = new URL(localURL(asset.url));
        const version = this.versions.get(project.id + '/' + asset.id);
        if (version) src.searchParams.set('v', version);
        element.src = src.href;
        if (tag === 'img') element.alt = asset.name;
        if (tag !== 'audio') {
          element.style.inset = 'auto';
          element.style.left = 100 * (clip.x ?? 0.5) + '%';
          element.style.top = 100 * (clip.y ?? 0.5) + '%';
          element.style.transform = 'translate(-50%, -50%) scale(' + (clip.scale ?? 1) + ')';
          element.style.opacity = clip.opacity ?? 1;
        }
      }
      element.dataset.clipId = clip.id;
      if (!(element instanceof HTMLAudioElement)) this.bindStageObject(element, clip);
      element.hidden = true;
      this.entries.push({ clip, element });
      this.scene.append(element);
    }
    this.fit();
    this.seek(frame);
  }

  bindStageObject(element, clip) {
    element.classList.add('stage-object');
    element.setAttribute('draggable', 'false');
    let gesture;
    element.onpointerdown = (e) => {
      if (e.button !== 0 || !this.canEdit()) return;
      if (trackEffects(this.project, clip.track).locked) {
        this.onSelect(clip.id);
        return;
      }
      const rect = this.stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      this.pause();
      const sampled = clip.keyframes?.length
        ? sampleMotion(clip.keyframes, this.frame - clip.start + (clip.motionOffset ?? 0))
        : clip;
      gesture = { x: e.clientX, y: e.clientY, rect, startX: sampled.x ?? 0.5, startY: sampled.y ?? 0.5 };
      element.setPointerCapture(e.pointerId);
      this.onSelect(clip.id);
      e.preventDefault();
    };
    element.onpointermove = (e) => {
      if (!gesture || !element.hasPointerCapture(e.pointerId)) return;
      if (!gesture.pos && Math.abs(e.clientX - gesture.x) + Math.abs(e.clientY - gesture.y) < 4) return;
      const limit = (n) => Math.round(10000 * Math.max(0, Math.min(1, n))) / 10000;
      gesture.pos = {
        x: limit(gesture.startX + (e.clientX - gesture.x) / gesture.rect.width),
        y: limit(gesture.startY + (e.clientY - gesture.y) / gesture.rect.height),
      };
      element.style.left = 100 * gesture.pos.x + '%';
      element.style.top = 100 * gesture.pos.y + '%';
      this.positionGrip();
    };
    const reset = () => {
      if (clip.keyframes?.length) {
        this.paint(this.frame, true);
        return;
      }
      element.style.left = 100 * (clip.x ?? 0.5) + '%';
      element.style.top = 100 * (clip.y ?? 0.5) + '%';
    };
    element.onpointerup = async (e) => {
      if (!gesture) return;
      const pos = gesture.pos;
      gesture = null;
      if (element.hasPointerCapture(e.pointerId)) element.releasePointerCapture(e.pointerId);
      if (pos && !(await this.onPosition(clip, pos))) reset();
    };
    element.onpointercancel = () => {
      gesture = null;
      reset();
    };
  }

  editText(element, clip) {
    if (!this.canEdit() || this.inline || trackEffects(this.project, clip.track).locked) return;
    this.pause();
    const input = document.createElement('textarea');
    input.className = 'stage-editor';
    input.setAttribute('aria-label', '在画布上修改文字');
    input.title = 'Enter 保存，Shift+Enter 换行，Esc 取消';
    input.maxLength = 2000;
    input.value = clip.text;
    Object.assign(input.style, {
      left: element.style.left,
      top: element.style.top,
      fontSize: element.style.fontSize,
      color: element.style.color,
      fontFamily: element.style.fontFamily,
      fontWeight: element.style.fontWeight,
      width:
        Math.min(this.project.width * 0.92, Math.max(260, element.offsetWidth + (clip.fontSize ?? 64) * 2)) +
        'px',
    });
    element.style.visibility = 'hidden';
    this.scene.append(input);
    this.inline = input;
    const fit = () => {
      input.style.height = '1em';
      input.style.height = input.scrollHeight + 6 + 'px';
    };
    fit();
    input.focus();
    input.select();
    input.oninput = fit;
    const finish = (save) => {
      if (this.inline !== input) return;
      this.inline = null;
      this.cancelInline = null;
      element.style.visibility = '';
      input.onblur = null;
      input.remove();
      this.positionGrip();
      if (save && input.value !== clip.text) this.onText(clip, input.value);
    };
    this.cancelInline = () => finish(false);
    input.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
        e.stopPropagation();
        e.preventDefault();
        finish(e.key === 'Enter');
      }
    };
    input.onblur = () => finish(true);
    this.positionGrip();
  }

  positionGrip() {
    const entry = this.entries.find(
      (e) => e.clip.id === this.selected && !e.element.hidden && e.clip.kind !== 'audio'
    );
    this.grip.hidden =
      !entry || this.playing || Boolean(this.inline) || trackEffects(this.project, entry.clip.track).locked;
    if (this.grip.hidden) return;
    const rect = entry.element.getBoundingClientRect(),
      stage = this.stage.getBoundingClientRect();
    this.grip.style.left = Math.max(8, Math.min(stage.width - 8, rect.right - stage.left)) + 'px';
    this.grip.style.top = Math.max(8, Math.min(stage.height - 8, rect.bottom - stage.top)) + 'px';
  }

  bindScaleGrip() {
    let drag;
    const g = this.grip;
    g.onpointerdown = (e) => {
      if (e.button !== 0 || !this.canEdit()) return;
      const entry = this.entries.find((a) => a.clip.id === this.selected && !a.element.hidden);
      if (!entry) return;
      const rect = entry.element.getBoundingClientRect(),
        cx = rect.left + rect.width / 2,
        cy = rect.top + rect.height / 2;
      drag = {
        ...entry,
        cx,
        cy,
        radius: Math.max(1, Math.hypot(e.clientX - cx, e.clientY - cy)),
        font: entry.element.style.fontSize,
        transform: entry.element.style.transform,
      };
      g.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    const setScale = (d, ratio) => {
      if (d.clip.keyframes?.length) {
        const f = this.frame - d.clip.start + (d.clip.motionOffset ?? 0),
          v = sampleMotion(d.clip.keyframes, f);
        const scale = Math.max(0.1, Math.min(4, Math.round(v.scale * ratio * 1000) / 1000));
        d.element.style.transform =
          'translate(-50%, -50%) rotate(' + v.rotation + 'deg) scale(' + scale + ')';
        return { scale };
      }
      if (d.clip.assetId) {
        const scale = Math.round(Math.min(4, Math.max(0.1, (d.clip.scale ?? 1) * ratio)) * 1000) / 1000;
        d.element.style.transform = 'translate(-50%,-50%) scale(' + scale + ')';
        return { scale };
      }
      const fontSize = Math.max(6, Math.min(512, Math.round((d.clip.fontSize ?? 64) * ratio)));
      d.element.style.fontSize = fontSize + 'px';
      return { fontSize };
    };
    g.onpointermove = (e) => {
      if (!drag || !g.hasPointerCapture(e.pointerId)) return;
      drag.update = setScale(drag, Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) / drag.radius);
      this.positionGrip();
    };
    const reset = (d) => {
      d.element.style.transform = d.transform;
      d.element.style.fontSize = d.font;
      this.positionGrip();
    };
    g.onpointercancel = () => {
      if (drag) reset(drag);
      drag = null;
    };
    g.onpointerup = async (e) => {
      if (!drag) return;
      const current = drag;
      drag = null;
      if (g.hasPointerCapture(e.pointerId)) g.releasePointerCapture(e.pointerId);
      if (current.update && !(await this.onPosition(current.clip, current.update))) reset(current);
    };
  }

  select(id) {
    this.selected = id;
    this.positionGrip();
    for (const { element, clip } of this.entries)
      element.classList.toggle('active-selection', clip.id === id);
  }

  prepareAudio() {
    const boosted = this.entries.filter(
      ({ clip, element }) => element instanceof HTMLMediaElement && (clip.volume ?? 1) > 1
    );
    if (!boosted.length) return;
    try {
      this.audioContext ??= new AudioContext();
      for (const { clip, element } of boosted) {
        if (this.audioNodes.has(element)) continue;
        const source = this.audioContext.createMediaElementSource(element),
          gain = this.audioContext.createGain();
        gain.gain.value = clip.volume;
        source.connect(gain);
        gain.connect(this.audioContext.destination);
        element.volume = 1;
        this.audioNodes.set(element, { source, gain });
      }
      this.audioContext.resume().catch(() => this.onError('请在预览区点击播放以启用增益。'));
    } catch {
      this.onError('当前浏览器的本地预览仅支持 100% 以内音量。');
    }
  }

  paint(frame, force = false) {
    if (!this.project) return;
    for (const { clip, element } of this.entries) {
      const local = frame - clip.start;
      const active = local >= 0 && local < clip.duration;
      const entering = !element.dataset.active && active;
      element.dataset.active = active ? '1' : '';
      const track = trackEffects(this.project, clip.track);
      element.hidden = !active || !track.visible;
      if (element instanceof HTMLMediaElement)
        element.muted = this.muted || Boolean(clip.muted) || !track.audible;
      if (element instanceof HTMLMediaElement) {
        if (!active) {
          if (!element.paused) element.pause();
          continue;
        }
        const desired = ((clip.sourceStart ?? 0) + local) / this.project.fps;
        if (
          element.readyState >= 1 &&
          (force || entering || Math.abs(element.currentTime - desired) > 0.18)
        ) {
          if (Math.abs(element.currentTime - desired) > 0.0001) element.currentTime = desired;
        }
        if (this.playing && element.paused && !element.ended) {
          element.play().catch((error) => {
            if (error.name === 'NotAllowedError' && this.playing) {
              this.pause();
              this.onError('浏览器暂停了媒体，请再次点击播放。');
            }
          });
        }
      } else if (active && clip.keyframes?.length) {
        const k = sampleMotion(clip.keyframes, local + (clip.motionOffset ?? 0));
        element.style.left = k.x * 100 + '%';
        element.style.top = k.y * 100 + '%';
        element.style.opacity = k.opacity;
        element.style.transform =
          'translate(-50%, -50%) rotate(' + k.rotation + 'deg) scale(' + k.scale + ')';
      } else if (active && clip.kind === 'motion' && clip.effect !== 'none') {
        element.style.transform =
          'translate(-50%,-50%) scale(' + popScale(local + (clip.motionOffset ?? 0), clip.pop) + ')';
      }
    }
  }

  seek(value) {
    if (!this.project) return;
    this.frame = Math.max(0, Math.min(projectFrames(this.project) - 1, Math.round(value)));
    if (this.playing) this.clock = performance.now() - (this.frame * 1000) / this.project.fps;
    this.paint(this.frame, true);
    this.positionGrip();
    this.onFrame(this.frame);
  }

  toggle() {
    if (this.playing) return this.pause();
    if (!this.project || !this.project.clips.length) return;
    if (this.frame >= projectFrames(this.project) - 1) this.seek(0);
    this.prepareAudio();
    this.scene.classList.add('playing');
    this.playing = true;
    this.clock = performance.now() - (this.frame * 1000) / this.project.fps;
    this.positionGrip();
    this.onPlaying(true);
    const tick = (now) => {
      if (!this.playing) return;
      const current = Math.max(0, Math.floor(((now - this.clock) * this.project.fps) / 1000));
      if (current >= projectFrames(this.project)) {
        this.pause();
        this.seek(projectFrames(this.project) - 1);
        return;
      }
      this.frame = current;
      this.paint(current);
      this.onFrame(current);
      this.raf = requestAnimationFrame(tick);
    };
    tick(performance.now());
  }

  pause() {
    cancelAnimationFrame(this.raf);
    this.scene.classList.remove('playing');
    this.playing = false;
    for (const { element } of this.entries) {
      if (element instanceof HTMLMediaElement && !element.paused) element.pause();
    }
    this.positionGrip();
    this.onPlaying(false);
  }

  invalidateAsset(projectId, assetId) {
    this.versions.set(projectId + '/' + assetId, String(Date.now()));
  }

  setMuted(muted) {
    this.muted = muted;
    for (const { element, clip } of this.entries) {
      if (element instanceof HTMLMediaElement)
        element.muted = muted || Boolean(clip.muted) || !trackEffects(this.project, clip.track).audible;
    }
  }
}
