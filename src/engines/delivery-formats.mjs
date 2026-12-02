export const nleFormats = new Set(['jianying', 'capcut', 'fcpxml', 'premiere-xml']);
export const deliveryFormats = new Set([
  ...nleFormats,
  'wav',
  'mp3',
  'm4a',
  'gif',
  'poster',
  'stills',
  'slides-pdf',
  'slides-pptx',
  'prores4444',
  'hevc',
  'srt',
  'vtt',
]);
export function exportAsk(format, fps) {
  if (nleFormats.has(format))
    return {
      kind: 'nle',
      format: format === 'premiere-xml' ? 'xml' : format,
      fps,
      media: 'copy',
      audio: 'clips',
      workers: 1,
    };
  if (['wav', 'mp3', 'm4a'].includes(format)) return { kind: 'audio', format };
  if (format === 'srt' || format === 'vtt') return { kind: 'subtitles', format };
  if (format === 'gif') return { kind: 'gif', fps: Math.min(24, fps), width: 640 };
  if (format === 'poster') return { kind: 'poster', format: 'png' };
  if (format === 'stills') return { kind: 'stills', as: 'files', format: 'png' };
  if (format.startsWith('slides-')) return { kind: 'slides', format: format.slice(7) };
  if (format === 'prores4444' || format === 'hevc') return { kind: 'video', codec: format, fps, workers: 1 };
  throw new Error('未知的交付类型。');
}
