import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { colorOf, durationFrames, escapeHtml, isTitle, lanes, position, popOf, popScale, stageColor, textSize } from './timeline.mjs';

function titlePage(project, clip) {
  const { x, y } = position(clip);
  const duration = clip.duration / project.fps;
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}
#anchor{position:absolute;left:${x * 100}%;top:${y * 100}%;transform:translate(-50%,-50%)}
#text{white-space:pre;text-align:center;font:700 ${textSize(clip)}px/1 "PingFang SC","Noto Sans CJK SC",sans-serif;color:${colorOf(clip)}}
</style></head><body><div id="anchor"><div id="text">${escapeHtml(clip.text ?? '')}</div></div>
<script>
const element=document.getElementById("text");
${popScale.toString()}
window.film={width:${project.width},height:${project.height},duration:${duration},frame(time){
  const f=time*${project.fps};
  const scale=${clip.effect === 'pop' ? `popScale(f,${JSON.stringify(popOf(clip))})` : '1'};
  element.style.transform='scale('+scale+')';
}};
</script></body></html>\n`;
}

export async function writeOpenFilm(project, folder, media) {
  // OpenFilm 0.5.2 persists milliseconds. Round timeline boundaries down
  // so exact frame n is already inside its clip; quantize shared edges once.
  const edgeMs = frame => Math.floor(frame * 1000 / project.fps);
  const time = frame => edgeMs(frame) / 1000;
  const sections = [];
  for (const lane of lanes(project).reverse()) {
    const clips = [];
    for (const { clip, index } of lane.items) {
      const item = media.get(clip.assetId);
      let src, tag;
      if (isTitle(clip)) {
        tag = 'iframe';
        src = `shot-${index + 1}.html`;
        await writeFile(join(folder, src), titlePage(project, clip));
      } else {
        tag = item.kind === 'image' ? 'img' : clip.kind === 'audio' ? 'audio' : 'video';
        src = item.file;
      }
      const sourceStart = !item || item.kind === 'image' ? 0 : clip.sourceStart ?? 0;
      const sourceMs = Math.ceil(sourceStart * 1000 / project.fps);
      const lengthMs = edgeMs(clip.start + clip.duration) - edgeMs(clip.start);
      const fragment = `#t=${sourceMs / 1000},${(sourceMs + lengthMs) / 1000}`;
      const attrs = `id="clip-${index + 1}" at="${time(clip.start)}" src="${src}${fragment}"`;
      const style = tag === 'video' || tag === 'img' ? ` style="left:0px;top:0px;width:${project.width}px;height:${project.height}px;object-fit:contain"` : '';
      clips.push(tag === 'img' ? `<img ${attrs}${style}>` : `<${tag} ${attrs}${style}></${tag}>`);
    }
    sections.push(`<section title="${lane.track}">${clips.join('\n')}</section>`);
  }
  const end = time(durationFrames(project));
  await writeFile(join(folder, 'stage.html'), `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:${stageColor}}</style><script>window.film={width:${project.width},height:${project.height},duration:${end},frame(){}}</script>\n`);
  sections.push(`<section title="Canvas"><iframe id="canvas" src="stage.html#t=0,${end}" at="0"></iframe></section>`);
  await writeFile(join(folder, 'film.html'), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${project.width}, height=${project.height}"><title>${escapeHtml(project.name)}</title></head><body>\n${sections.join('\n')}\n</body></html>\n`);
}
