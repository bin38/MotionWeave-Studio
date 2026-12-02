import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { colorOf, durationFrames, isTitle, lanes, position, popOf, stageColor, textSize } from './timeline.mjs';

const id = () => randomUUID().toUpperCase();
const makeTrack = kind => ({ id: id(), kind });
function rgba(hex) {
  const value = parseInt(hex.slice(1), 16);
  return { r: (value >> 16) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255, a: 1 };
}

export async function writeEditroom(project, folder, media) {
  const background = makeTrack('video');
  const videoTracks = [background], audioTracks = [], clips = [];
  const time = frames => frames / project.fps;
  function base(track, kind, start, duration) {
    return {
      id: id(), trackID: track.id, kind, start: time(start), duration: time(duration),
      speed: 1, sourceStart: 0, fadeIn: 0, fadeOut: 0, gainDB: 0, color: rgba(stageColor),
      text: { string: '', fontName: 'PingFang SC', size: 96, bold: true, x: 0.5, y: 0.5, color: rgba('#ffffff') }
    };
  }
  clips.push(base(background, 'solid', 0, durationFrames(project)));
  const assets = [...media.values()].map(item => ({
    id: item.nativeId, name: item.name, kind: item.kind, path: item.file,
    relativePath: item.file, duration: item.seconds, width: item.width, height: item.height,
    fps: item.fps, hasAudio: item.hasAudio,
  }));
  for (const lane of lanes(project)) {
    const audio = lane.track.startsWith('A');
    const track = makeTrack(audio ? 'audio' : 'video');
    (audio ? audioTracks : videoTracks).push(track);
    let linkedAudio;
    for (const { clip } of lane.items) {
      if (!isTitle(clip)) {
        const item = media.get(clip.assetId);
        const part = base(track, item.kind, clip.start, clip.duration);
        part.assetID = item.nativeId;
        part.sourceStart = time(clip.sourceStart ?? 0);
        clips.push(part);
        if (item.kind === 'video' && item.hasAudio) {
          if (!linkedAudio) { linkedAudio = makeTrack('audio'); audioTracks.push(linkedAudio); }
          const linked = { ...part, id: id(), kind: 'audio', trackID: linkedAudio.id };
          part.linkID = linked.linkID = id();
          clips.push(linked);
        }
        continue;
      }
      const { x, y } = position(clip);
      const text = { string: clip.text ?? '', fontName: 'PingFang SC', bold: true,
        size: textSize(clip) * 1080 / project.height, x, y, color: rgba(colorOf(clip)) };
      if (clip.effect !== 'pop') {
        clips.push({ ...base(track, 'text', clip.start, clip.duration), text });
        continue;
      }
      // Editroom stores one scale ramp per clip. Two adjoining editable titles
      // preserve the overshoot and settle. Offsets hold the centre of the word.
      const pop = popOf(clip);
      const segments = [
        [0, pop.peakFrame, pop.from, pop.peak, pop.peakFrame],
        [pop.peakFrame, clip.duration, pop.peak, 1, pop.settleFrame - pop.peakFrame],
      ];
      for (const [offset, limit, from, to, ramp] of segments) {
        const length = Math.min(limit, clip.duration) - offset;
        if (length <= 0) continue;
        const sec = time(ramp);
        const curve = { mode: 'in', p1: 0, p2: sec, p3: sec, p4: sec, smooth: true };
        const dx = .5 - x, dy = .5 - y;
        const transform = {
          scale: to, x: dx * (to - 1), y: dy * (to - 1),
          zoom: { ...curve, from }, xMove: { ...curve, from: dx * (from - 1) },
          yMove: { ...curve, from: dy * (from - 1) },
        };
        clips.push({ ...base(track, 'text', clip.start + offset, length), text, transform });
      }
    }
  }
  if (!audioTracks.length) audioTracks.push(makeTrack('audio'));
  const room = { version: 1, project: { width: project.width, height: project.height, fps: project.fps, settingsLocked: true, videoTracks, audioTracks, clips, assets } };
  await writeFile(join(folder, 'Timeline.room'), JSON.stringify(room, null, 2) + '\n');
}
