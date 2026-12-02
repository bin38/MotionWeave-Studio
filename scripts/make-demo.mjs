// Original, seamless torus-knot study. Regenerate the bundled demo with FFmpeg on PATH.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
const w = 800,
  h = 450,
  fps = 24,
  frames = 144,
  tau = Math.PI * 2;
const out = fileURLToPath(new URL('../assets/weave.mp4', import.meta.url));
const encoder = spawn(
  'ffmpeg',
  [
    '-v',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    w + 'x' + h,
    '-r',
    String(fps),
    '-i',
    'pipe:0',
    '-vf',
    'scale=1280:720:flags=lanczos',
    '-c:v',
    'libx264',
    '-threads',
    '3',
    '-preset',
    'fast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    out,
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] }
);
const completed = once(encoder, 'close');
const base = Buffer.alloc(w * h * 3);
for (let y = 0; y < h; y++)
  for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 3;
    const glow = Math.exp(-((x - 545) ** 2 / 85000 + (y - 230) ** 2 / 35000));
    base[k] = 11 + 11 * glow;
    base[k + 1] = 14 + 8 * glow;
    base[k + 2] = 25 + 28 * glow;
  }
function center(t, phase) {
  const r = 116 + 43 * Math.cos(3 * t);
  const x = r * Math.cos(2 * t),
    y = r * Math.sin(2 * t),
    z = 54 * Math.sin(3 * t);
  const c = Math.cos(phase),
    s = Math.sin(phase);
  return [x * c + z * s, y * 0.84 - (z * c - x * s) * 0.54, y * 0.54 + (z * c - x * s) * 0.84];
}
for (let f = 0; f < frames; f++) {
  const phase = (f / frames) * tau,
    buf = Buffer.from(base),
    depth = new Float32Array(w * h).fill(-Infinity);
  // Surface samples across a twisting ribbon; depth testing preserves the weave.
  for (let i = 0; i < 2500; i++) {
    const t = (i * tau) / 2500;
    const [x, y, z] = center(t, 0.36 + 0.35 * Math.sin(phase));
    const [xx, yy] = center(t + 0.001, 0.36 + 0.35 * Math.sin(phase));
    const theta = Math.atan2(yy - y, xx - x),
      nx = -Math.sin(theta),
      ny = Math.cos(theta);
    const twist = 1.8 * Math.sin(3 * t) + 0.6 * Math.cos(t + phase);
    for (let l = -100; l <= 100; l++) {
      const u = l / 100,
        d = u * 29,
        pz = z + d * Math.sin(twist) + 7 * (1 - u * u);
      const perspective = 570 / (570 - pz);
      const px = Math.round(526 + (x + nx * d * Math.cos(twist)) * perspective);
      const py = Math.round(223 + (y + ny * d * Math.cos(twist)) * perspective);
      if (px < 0 || py < 0 || px >= w - 1 || py >= h - 1) continue;
      const tint = (Math.sin(2 * t + Math.sin(phase) * 0.42) + 1) / 2;
      const stripe = 0.65 + 0.35 * Math.cos(l * 0.71);
      const shine = 0.2 + 0.8 * Math.pow(Math.abs(Math.cos(theta + 0.7 + u * 0.8)), 2);
      const light = (0.54 + 0.45 * shine) * (0.7 + 0.3 * stripe);
      const spec = 100 * Math.pow(Math.max(0, Math.cos(twist + u * 1.4 - 0.6)), 17);
      const rgb = [
        (66 + 143 * tint) * light + spec,
        (206 - 96 * tint) * light + spec,
        (210 + 39 * tint) * light + spec,
      ];
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const k = (py + dy) * w + px + dx;
          if (pz < depth[k]) continue;
          depth[k] = pz;
          for (let c = 0; c < 3; c++) buf[k * 3 + c] = Math.min(255, rgb[c]);
        }
    }
  }
  if (!encoder.stdin.write(buf)) await once(encoder.stdin, 'drain');
}
encoder.stdin.end();
if ((await completed)[0] !== 0) throw Error('FFmpeg did not produce the demo.');
