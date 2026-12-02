import { titlePaintCss } from '../../web/title-paint.js';
import { trackEffects } from '../domain/tracks.mjs';
import { sampleMotion } from '../../web/motion-curve.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  colorOf,
  durationFrames,
  escapeHtml,
  isTitle,
  lanes,
  position,
  popOf,
  popScale,
  stageColor,
  textSize,
} from './timeline.mjs';

export function titlePage(project, clip, nativeText = false) {
  const { x, y } = position(clip);
  const duration = clip.duration / project.fps;
  // The official Jianying/CapCut bridge samples DOM transforms and Web
  // Animations to write editable text and scale keyframes. A clock-driven
  // JS transform alone is only available as a pre-rendered video there.
  const keys = clip.keyframes?.length ? clip.keyframes : null;
  if (keys) {
    const frames = JSON.stringify(keys),
      phase = clip.motionOffset ?? 0;
    const animate = nativeText
      ? `
const fps=${project.fps},offset=${phase},end=keys.at(-1).frame||1;
const easing={linear:'linear',smooth:'cubic-bezier(.333333333,0,.666666667,1)',hold:'steps(1,end)'};
const pads=keys[0].frame ? [{...keys[0],frame:0},...keys]:keys;
const timing={duration:1000*end/fps,delay:-1000*offset/fps,fill:'both'};
const steps=rows=>pads.map(k=>({...rows(k),offset:k.frame/end,easing:easing[k.ease]}));
const outer=box.animate(steps(k=>({left:100*k.x+'%',top:100*k.y+'%',opacity:k.opacity})),timing);
const inner=words.animate(steps(k=>({transform:'rotate('+k.rotation+'deg) scale('+k.scale+')'})),timing);
outer.pause();inner.pause();
function frame(t){outer.currentTime=inner.currentTime=t*1000;}`
      : `
${sampleMotion.toString()}
function frame(t){
  const p=sampleMotion(keys,Math.round(t*${project.fps})+${phase});
  box.style.left=100*p.x+'%';box.style.top=100*p.y+'%';box.style.opacity=p.opacity;
  words.style.transform='rotate('+p.rotation+'deg) scale('+p.scale+')';
}`;
    return `<!doctype html><meta charset="utf-8"><style>
html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}
.box{position:absolute;transform:translate(-50%,-50%);text-align:center}
.t{white-space:pre;color:${colorOf(clip)};font-size:${textSize(clip)}px;line-height:1;${titlePaintCss(
      clip,
      nativeText
    )}}
</style><div class="box"><div class="t">${escapeHtml(clip.text ?? '')}</div></div><script>
const keys=${frames},box=document.querySelector('.box'),words=document.querySelector('.t');
${animate}
window.film={width:${project.width},height:${project.height},duration:${duration},frame};frame(0);
</script>\n`;
  }
  const animation =
    nativeText && clip.effect === 'pop'
      ? `
const curve=${JSON.stringify(popOf(clip))};
const scale=v=>'scale('+v+')';
const anim=element.animate([
  {transform:scale(curve.from),offset:0,easing:'cubic-bezier(.333333333,0,.666666667,1)'},
  {transform:scale(curve.peak),offset:curve.peakFrame/curve.settleFrame,easing:'cubic-bezier(.333333333,0,.666666667,1)'},
  {transform:scale(1),offset:1}
],{duration:curve.settleFrame*1000/${project.fps},delay:-${clip.motionOffset ?? 0}*1000/${
          project.fps
        },fill:'both'});
anim.pause();anim.currentTime=0;`
      : null;
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}
#anchor{position:absolute;left:${x * 100}%;top:${y * 100}%;transform:translate(-50%,-50%)}
#text{white-space:pre;text-align:center;font-size:${textSize(clip)}px;line-height:1;${titlePaintCss(
    clip,
    nativeText
  )};color:${colorOf(clip)}}
</style></head><body><div class="box" id="anchor"><div class="t" id="text">${escapeHtml(
    clip.text ?? ''
  )}</div></div>
<script>
const element=document.getElementById("text");
${animation || popScale.toString()}
window.film={width:${project.width},height:${project.height},duration:${duration},frame(time){
  ${
    animation
      ? 'anim.currentTime=time*1000;'
      : `const f=time*${project.fps}+${clip.motionOffset ?? 0};
  const scale=${clip.effect === 'pop' ? `popScale(f,${JSON.stringify(popOf(clip))})` : '1'};
  element.style.transform='scale('+scale+')';`
  }
}};
</script></body></html>\n`;
}

export async function writeOpenFilm(project, folder, media, { nativeText = false } = {}) {
  // OpenFilm 0.5.2 persists milliseconds. Round timeline boundaries down
  // so exact frame n is already inside its clip; quantize shared edges once.
  const edgeMs = (frame) => Math.floor((frame * 1000) / project.fps);
  const time = (frame) => edgeMs(frame) / 1000;
  const sections = [];
  const textDir = 'saved/openfilm/text-text/';
  if (nativeText) await mkdir(join(folder, textDir), { recursive: true });
  for (const lane of lanes(project).reverse()) {
    const clips = [];
    for (const { clip, index } of lane.items) {
      const item = media.get(clip.assetId);
      const { visible, audible } = trackEffects(project, lane.track);
      let src, tag;
      if (isTitle(clip)) {
        tag = 'iframe';
        src = (nativeText ? textDir : '') + `shot-${index + 1}.html`;
        await writeFile(join(folder, src), titlePage(project, clip, nativeText));
      } else {
        tag = item.kind === 'image' ? 'img' : clip.kind === 'audio' ? 'audio' : 'video';
        src = item.file;
      }
      const sourceStart = !item || item.kind === 'image' ? 0 : clip.sourceStart ?? 0;
      const sourceMs = Math.ceil((sourceStart * 1000) / project.fps);
      const lengthMs = edgeMs(clip.start + clip.duration) - edgeMs(clip.start);
      const fragment = `#t=${sourceMs / 1000},${(sourceMs + lengthMs) / 1000}`;
      const attrs = `id="clip-${index + 1}" at="${time(clip.start)}" src="${src}${fragment}"`;
      const { x, y } = position(clip);
      const scale = clip.scale ?? 1,
        opacity = visible ? clip.opacity ?? 1 : 0;
      const w = project.width * scale,
        h = project.height * scale;
      const style =
        tag === 'video' || tag === 'img'
          ? ` style="left:${x * project.width - w / 2}px;top:${
              y * project.height - h / 2
            }px;width:${w}px;height:${h}px;object-fit:contain;opacity:${opacity}"`
          : !visible && tag === 'iframe'
          ? ' style="opacity:0"'
          : '';
      const sound =
        tag === 'audio' || tag === 'video'
          ? ` volume="${clip.muted || !audible ? 0 : clip.volume ?? 1}"`
          : '';
      clips.push(tag === 'img' ? `<img ${attrs}${style}>` : `<${tag} ${attrs}${style}${sound}></${tag}>`);
    }
    sections.push(`<section title="${lane.track}">${clips.join('\n')}</section>`);
  }
  const end = time(durationFrames(project));
  await writeFile(
    join(folder, 'stage.html'),
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:${stageColor}}</style><script>window.film={width:${project.width},height:${project.height},duration:${end},frame(){}}</script>\n`
  );
  sections.push(
    `<section title="Canvas"><iframe id="canvas" src="stage.html#t=0,${end}" at="0"></iframe></section>`
  );
  await writeFile(
    join(folder, 'film.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${
      project.width
    }, height=${project.height}"><title>${escapeHtml(project.name)}</title></head><body>\n${sections.join(
      '\n'
    )}\n</body></html>\n`
  );
}
