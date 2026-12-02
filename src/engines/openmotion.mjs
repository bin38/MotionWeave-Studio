import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { colorOf, durationFrames, escapeHtml, isTitle, lanes, position, popOf, popScale, stageColor, textSize } from './timeline.mjs';

const require = createRequire(import.meta.url);

export async function writeOpenMotion(project, folder, media) {
  const elements = [], cues = [];
  const duration = durationFrames(project) / project.fps;
  const tracks = lanes(project);
  for (const [layer, lane] of tracks.entries()) {
    for (const { clip, index } of lane.items) {
      const id = `clip-${index + 1}`;
      const at = clip.start / project.fps;
      const length = clip.duration / project.fps;
      const attrs = `id="${id}" class="clip" data-start="${at}" data-duration="${length}" data-track-index="${layer}"`;
      if (isTitle(clip)) {
        const { x, y } = position(clip);
        const rules = `position:absolute;z-index:${layer + 1};left:${x * 100}%;top:${y * 100}%;transform:translate(-50%,-50%);color:${colorOf(clip)};font-size:${textSize(clip)}px;font-weight:700;text-align:center;white-space:pre;line-height:1`;
        elements.push(`<div ${attrs} style="${rules}"><span style="display:inline-block">${escapeHtml(clip.text ?? '')}</span></div>`);
        if (clip.effect === 'pop') {
          const curve = JSON.stringify(popOf(clip));
          cues.push(`animatePop('#${id}',${curve});`);
        }
      } else {
        const item = media.get(clip.assetId);
        const tag = item.kind === 'image' ? 'img' : clip.kind === 'audio' ? 'audio' : 'video';
        const offset = `data-media-start="${(clip.sourceStart ?? 0) / project.fps}"`;
        const style = `style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;z-index:${layer + 1}"`;
        const fields = `${attrs} ${style} ${offset} src="${item.file}"`;
        elements.push(tag === 'img' ? `<img ${fields}>` : `<${tag} ${fields} ${tag === 'video' ? (item.hasAudio ? 'playsinline data-has-audio="true"' : 'playsinline muted') : ''} data-volume="1"></${tag}>`);
      }
    }
  }
  // The source composition stays editable in the native Studio timeline.
  // HyperFrames controls clip visibility, seeking and media playback.
  const runtime = require.resolve('gsap/dist/gsap.min.js');
  await copyFile(runtime, join(folder, 'assets', 'gsap.min.js'));
  await writeFile(join(folder, 'index.html'), `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(project.name)}</title><script src="assets/gsap.min.js"></script>
<style>*{box-sizing:border-box}body{margin:0}#film{position:relative;overflow:hidden;width:${project.width}px;height:${project.height}px;background:${stageColor};font-family:system-ui,sans-serif}</style></head>
<body><main id="film" data-composition-id="main" data-start="0" data-duration="${duration}" data-width="${project.width}" data-height="${project.height}" data-fps="${project.fps}">
${elements.join('\n')}
</main><script>
${popScale.toString()}
const tl=gsap.timeline({paused:true});
function animatePop(selector,curve) {
  const clip=document.querySelector(selector);
  const start=Number(clip.dataset.start);
  const frames=Number(clip.dataset.duration)*${project.fps};
  const state={f:0};
  const target=clip.querySelector('span');
  const draw=()=>{target.style.transform='scale('+popScale(state.f,curve)+')';};
  draw();
  tl.fromTo(state,{f:0},{f:frames,duration:frames/${project.fps},ease:'none',onUpdate:draw,immediateRender:false},start);
}
tl.to({},{duration:${duration}},0);
${cues.join('\n')}
window.__timelines={main:tl};
</script></body></html>\n`);
  await writeFile(join(folder, 'GSAP-NOTICE.txt'), 'GSAP JavaScript runtime. Copyright GreenSock. Distributed under the GSAP Standard License. https://gsap.com/standard-license/\n');
}
