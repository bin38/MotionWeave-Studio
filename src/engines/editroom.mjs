import { defaultType } from '../../web/title-paint.js';
import { titleProxy } from './title-proxy.mjs';
import { editroomProxy, fileSha256, transparentTrackGuard } from './editroom-proxy.mjs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import {
  colorOf,
  durationFrames,
  isTitle,
  lanes,
  position,
  popOf,
  stageColor,
  textSize,
} from './timeline.mjs';

const id = () => randomUUID().toUpperCase();
const makeTrack = (kind) => ({ id: id(), kind });
function rgba(hex) {
  const value = parseInt(hex.slice(1), 16);
  return { r: (value >> 16) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255, a: 1 };
}

export async function writeEditroom(project, folder, media, { nativeExtensions = false, signal } = {}) {
  const background = makeTrack('video');
  const videoTracks = [background],
    audioTracks = [],
    clips = [];
  const map = {
    version: 1,
    clips: {},
    tracks: {},
    assets: {},
    proxies: {},
    titleProxies: {},
    externalLinks: {},
    backgroundId: null,
  };
  const add = (part, original) => {
    clips.push(part);
    map.clips[part.id] = original.id;
  };
  const explicitLinks = new Map();
  const pairs = new Map();
  for (const clip of project.clips) {
    if (!clip.linkGroup) continue;
    if (!pairs.has(clip.linkGroup)) pairs.set(clip.linkGroup, []);
    pairs.get(clip.linkGroup).push(clip);
  }
  for (const [group, pair] of pairs) {
    const picture = pair.find((c) => c.kind === 'video'),
      sound = pair.find((c) => c.kind === 'audio');
    // Editroom links one picture to one sound. If the picture also has an
    // audible embedded stream, preserve both sounds and keep the user's link
    // group in the MotionWeave snapshot rather than inventing a three-way link.
    if (pair.length !== 2 || !picture || !sound) continue;
    if (media.get(picture.assetId)?.hasAudio && !picture.muted && picture.volume !== 0) continue;
    const nativeId = id();
    explicitLinks.set(picture.id, nativeId);
    explicitLinks.set(sound.id, nativeId);
    map.externalLinks[nativeId] = group;
  }
  const time = (frames) => frames / project.fps;
  function base(track, kind, start, duration) {
    return {
      id: id(),
      trackID: track.id,
      kind,
      start: time(start),
      duration: time(duration),
      speed: 1,
      sourceStart: 0,
      fadeIn: 0,
      fadeOut: 0,
      gainDB: 0,
      color: rgba(stageColor),
      text: {
        string: '',
        fontName: 'PingFang SC',
        size: 96,
        bold: true,
        x: 0.5,
        y: 0.5,
        color: rgba('#ffffff'),
      },
    };
  }
  clips.push(base(background, 'solid', 0, durationFrames(project)));
  map.backgroundId = clips[0].id;
  for (const [assetId, item] of media) map.assets[item.nativeId] = assetId;
  const sourceHashes = new Map();
  const assets = [...media.values()].map((item) => ({
    id: item.nativeId,
    name: item.name,
    kind: item.kind,
    path: item.file,
    relativePath: item.file,
    duration: item.seconds,
    width: item.width,
    height: item.height,
    fps: item.fps,
    hasAudio: item.hasAudio,
  }));
  for (const lane of lanes(project)) {
    const audio = lane.track.startsWith('A');
    const state = project.trackStates?.[lane.track] ?? {};
    const flags = Object.fromEntries(
      ['muted', 'solo', 'hidden', 'locked'].filter((k) => state[k] === true).map((k) => [k, true])
    );
    const track = makeTrack(audio ? 'audio' : 'video');
    Object.assign(track, flags);
    (audio ? audioTracks : videoTracks).push(track);
    map.tracks[track.id] = lane.track;
    let linkedAudio;
    const ensureAudioTrack = () => {
      if (!linkedAudio) {
        linkedAudio = makeTrack('audio');
        for (const k of ['muted', 'solo', 'locked']) if (state[k]) linkedAudio[k] = true;
        audioTracks.push(linkedAudio);
        map.tracks[linkedAudio.id] = lane.track;
      }
      return linkedAudio;
    };
    if (!audio && state.solo) ensureAudioTrack();
    for (const { clip, index } of lane.items) {
      if (!isTitle(clip)) {
        const item = media.get(clip.assetId);
        const part = base(track, item.kind, clip.start, clip.duration);
        part.assetID = item.nativeId;
        if (explicitLinks.has(clip.id)) part.linkID = explicitLinks.get(clip.id);
        part.sourceStart = time(clip.sourceStart ?? 0);
        const volume = clip.muted ? 0 : clip.volume ?? 1;
        const gainDB = volume <= 0 ? -60 : 20 * Math.log10(volume);
        const opacity = clip.opacity ?? 1;
        if (clip.kind === 'audio') part.gainDB = gainDB;
        else {
          const { x, y } = position(clip),
            scale = clip.scale ?? 1;
          const edge = scale > 1.001 && Math.max(Math.abs(x - 0.5), Math.abs(y - 0.5)) > (scale - 1) / 2;
          const proxyNeeded = !nativeExtensions && (opacity !== 1 || edge);
          if (proxyNeeded) {
            const { asset: proxy, sha256 } = await editroomProxy(
              project,
              folder,
              clip,
              item,
              index + 1,
              edge,
              signal
            );
            assets.push(proxy);
            part.assetID = proxy.id;
            part.sourceStart = 0;
            map.assets[proxy.id] = clip.assetId;
            if (!sourceHashes.has(item.nativeId))
              sourceHashes.set(item.nativeId, await fileSha256(join(folder, item.file)));
            map.proxies[proxy.id] = {
              assetId: clip.assetId,
              clipId: clip.id,
              sourceStart: clip.sourceStart ?? 0,
              geometryBaked: edge,
              sha256,
              sourceSha256: sourceHashes.get(item.nativeId),
            };
          } else if (opacity !== 1) part.motionweaveOpacity = opacity;
          if ((!proxyNeeded || !edge) && (scale !== 1 || x !== 0.5 || y !== 0.5)) {
            part.transform = { scale, x: x - 0.5, y: y - 0.5 };
            if (edge) part.transform.freePosition = true;
          }
          if (item.kind === 'video' && (proxyNeeded || item.hasAlpha))
            part.dropShadow = transparentTrackGuard;
        }
        add(part, clip);
        if (item.kind === 'video' && item.hasAudio && !explicitLinks.has(clip.id)) {
          ensureAudioTrack();
          const linked = {
            ...part,
            id: id(),
            kind: 'audio',
            gainDB,
            assetID: item.nativeId,
            sourceStart: time(clip.sourceStart ?? 0),
            trackID: linkedAudio.id,
          };
          delete linked.dropShadow;
          delete linked.transform;
          delete linked.motionweaveOpacity;
          part.linkID = linked.linkID = id();
          add(linked, clip);
        }
        continue;
      }
      const { x, y } = position(clip);
      const t = { ...defaultType, ...clip.typography },
        factor = 1080 / project.height;
      const text = {
        string: clip.text ?? '',
        fontName: t.fontFamily === 'system-ui' ? '' : t.fontFamily,
        bold: t.bold,
        ...(clip.typography
          ? {
              outline: {
                on: t.outlineWidth > 0,
                width: t.outlineWidth * factor,
                color: rgba(t.outlineColor),
              },
              shadow: {
                on: t.shadowOpacity > 0,
                opacity: t.shadowOpacity,
                distance: t.shadowOffsetY * factor,
                blur: t.shadowBlur * factor,
                color: rgba(t.shadowColor),
              },
            }
          : {}),
        size: (textSize(clip) * 1080) / project.height,
        x,
        y,
        color: rgba(colorOf(clip)),
      };
      if (clip.keyframes?.length) {
        if (nativeExtensions) {
          add(
            {
              ...base(track, 'text', clip.start, clip.duration),
              text: { ...text, x: 0.5, y: 0.5 },
              motionweaveKeys: clip.keyframes,
              motionweaveRate: project.fps,
              motionweaveOffset: clip.motionOffset ?? 0,
            },
            clip
          );
        } else {
          const proxy = await titleProxy(project, clip, folder, index + 1, signal);
          assets.push(proxy.asset);
          map.titleProxies[proxy.asset.id] = {
            clipId: clip.id,
            sha256: proxy.sha256,
            sourceStart: 0,
            source: proxy.source,
          };
          add(
            {
              ...base(track, 'video', clip.start, clip.duration),
              assetID: proxy.asset.id,
              dropShadow: transparentTrackGuard,
            },
            clip
          );
        }
        continue;
      }
      if (clip.effect !== 'pop' || (clip.motionOffset ?? 0) >= popOf(clip).settleFrame) {
        add({ ...base(track, 'text', clip.start, clip.duration), text }, clip);
        continue;
      }
      // Editroom stores one scale ramp per clip. Two adjoining editable titles
      // preserve the overshoot and settle. Offsets hold the centre of the word.
      const pop = popOf(clip);
      const segments = [
        [0, pop.peakFrame, pop.from, pop.peak, pop.peakFrame],
        [pop.peakFrame, Infinity, pop.peak, 1, pop.settleFrame - pop.peakFrame],
      ];
      for (const [offset, limit, from, to, ramp] of segments) {
        const phase = clip.motionOffset ?? 0;
        const localStart = Math.max(0, offset - phase);
        const length = Math.min(limit - phase, clip.duration) - localStart;
        if (length <= 0) continue;
        const begin = time(offset - phase - localStart),
          sec = begin + time(ramp);
        const curve = { mode: 'in', p1: begin, p2: sec, p3: sec, p4: sec, smooth: true };
        const dx = 0.5 - x,
          dy = 0.5 - y;
        const transform = {
          scale: to,
          x: dx * (to - 1),
          y: dy * (to - 1),
          zoom: { ...curve, from },
          xMove: { ...curve, from: dx * (from - 1) },
          yMove: { ...curve, from: dy * (from - 1) },
        };
        add({ ...base(track, 'text', clip.start + localStart, length), text, transform }, clip);
      }
    }
  }
  if (!audioTracks.length) audioTracks.push(makeTrack('audio'));
  const room = {
    version: 1,
    project: {
      width: project.width,
      height: project.height,
      fps: project.fps,
      settingsLocked: true,
      videoTracks,
      audioTracks,
      clips,
      assets,
    },
  };
  if (project.markers?.length) {
    map.markers = {};
    room.project.markers = project.markers.map((marker) => {
      const nativeId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(marker.id)
        ? marker.id.toUpperCase()
        : id();
      map.markers[nativeId] = marker.id;
      return { id: nativeId, time: time(marker.frame), name: marker.label, tint: marker.color };
    });
  }
  if (project.inOut) {
    room.project.inPoint = time(project.inOut.start);
    room.project.outPoint = time(project.inOut.end);
  }
  if (!nativeExtensions)
    await writeFile(
      join(folder, 'motionweave-room-map.json'),
      JSON.stringify({ ...map, original: room.project })
    );
  await writeFile(join(folder, 'Timeline.room'), JSON.stringify(room, null, 2) + '\n');
}
