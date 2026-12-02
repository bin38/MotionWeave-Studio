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
  constructor({ viewer, stage, scene, onFrame, onPlaying, onError }) {
    this.viewer = viewer;
    this.stage = stage;
    this.scene = scene;
    this.onFrame = onFrame;
    this.onPlaying = onPlaying;
    this.onError = onError;
    this.entries = [];
    this.frame = 0;
    this.playing = false;
    this.muted = false;
    this.clock = 0;
    this.versions = new Map();
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(viewer);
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
  }

  setProject(project, frame = this.frame) {
    this.pause();
    for (const { element } of this.entries) {
      if (element instanceof HTMLMediaElement) {
        element.removeAttribute('src');
        element.load();
      }
    }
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
        Object.assign(element.style, {
          left: (clip.x ?? 0.5) * 100 + '%',
          top: (clip.y ?? 0.5) * 100 + '%',
          fontSize: (clip.fontSize ?? 64) + 'px',
          color: clip.color ?? '#ffffff',
        });
      } else {
        const asset = assets.get(clip.assetId);
        if (!asset?.url) continue;
        const tag = asset.kind === 'image' ? 'img' : asset.kind === 'audio' ? 'audio' : 'video';
        element = document.createElement(tag);
        element.className = 'stage-media';
        if (element instanceof HTMLMediaElement) {
          element.preload = 'metadata';
          element.muted = this.muted;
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
      }
      element.hidden = true;
      this.entries.push({ clip, element });
      this.scene.append(element);
    }
    this.fit();
    this.seek(frame);
  }

  paint(frame, force = false) {
    if (!this.project) return;
    for (const { clip, element } of this.entries) {
      const local = frame - clip.start;
      const active = local >= 0 && local < clip.duration;
      const entering = element.hidden && active;
      element.hidden = !active;
      if (element instanceof HTMLMediaElement) {
        if (!active) {
          if (!element.paused) element.pause();
          continue;
        }
        const desired = ((clip.sourceStart ?? 0) + local) / this.project.fps;
        if (element.readyState >= 1 && (force || entering || Math.abs(element.currentTime - desired) > 0.18)) {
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
      } else if (active && clip.kind === 'motion' && clip.effect !== 'none') {
        element.style.transform = 'translate(-50%,-50%) scale(' + popScale(local, clip.pop) + ')';
      }
    }
  }

  seek(value) {
    if (!this.project) return;
    this.frame = Math.max(0, Math.min(projectFrames(this.project) - 1, Math.round(value)));
    if (this.playing) this.clock = performance.now() - (this.frame * 1000) / this.project.fps;
    this.paint(this.frame, true);
    this.onFrame(this.frame);
  }

  toggle() {
    if (this.playing) return this.pause();
    if (!this.project || !this.project.clips.length) return;
    if (this.frame >= projectFrames(this.project) - 1) this.seek(0);
    this.playing = true;
    this.clock = performance.now() - (this.frame * 1000) / this.project.fps;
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
    this.playing = false;
    for (const { element } of this.entries) {
      if (element instanceof HTMLMediaElement && !element.paused) element.pause();
    }
    this.onPlaying(false);
  }

  invalidateAsset(projectId, assetId) {
    this.versions.set(projectId + '/' + assetId, String(Date.now()));
  }

  setMuted(muted) {
    this.muted = muted;
    for (const { element } of this.entries) {
      if (element instanceof HTMLMediaElement) element.muted = muted;
    }
  }
}
