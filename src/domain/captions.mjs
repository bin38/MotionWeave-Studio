import { editTimeline, fail, MAX_FRAME, objectWithKeys, stringValue } from './timeline.mjs';

function frame(value, max, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) fail(`${label}超出时间表范围`);
  return value;
}

function interval(value, max, label) {
  frame(value.start, max - 1, label);
  frame(value.end, max, label);
  if (value.end <= value.start) fail(`${label}的结束帧必须晚于起始帧`);
}

// PingFang SC's full-width CJK characters occupy one em. Use the corresponding
// positions even when punctuation does not have its own spoken timestamp.
function glyphAdvance(ch) {
  if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]$/u.test(ch)) return 1;
  if (/^[ilI.,!':;|\s]$/.test(ch)) return 0.28;
  if (/^[WwMm@]$/.test(ch)) return 0.84;
  return 0.58;
}

export function authorCues(project, sourceClipId, sheet) {
  objectWithKeys(sheet, ['fps','frames','lines','keywords','revision'], '逐字时间表');
  const source = project.clips.find(c => c.id === sourceClipId);
  const asset = source && project.assets.find(a => a.id === source.assetId);
  if (!source || !asset || !['video','audio'].includes(asset.kind)) fail('请选择时间轴上对应的口播视频或音频');
  if (sheet.fps !== project.fps || !Number.isSafeInteger(sheet.frames) || sheet.frames < 1 || sheet.frames > MAX_FRAME) {
    fail('时间表必须使用工程帧率和有效的整数总帧数');
  }
  if (Number.isFinite(asset.durationFrames) && sheet.frames > asset.durationFrames) fail('时间表长于口播源素材');
  if (!Array.isArray(sheet.lines) || !sheet.lines.length || sheet.lines.length > 600 ||
      !Array.isArray(sheet.keywords ?? []) || (sheet.keywords?.length ?? 0) > 300) fail('时间表的字幕行或关键词数量无效');
  if (project.clips.some(c => c.anchorId === sourceClipId)) fail('这段素材已有绑定字幕，请先撤销上次导入或移除已有字幕');
  if ('revision' in sheet) {
    objectWithKeys(sheet.revision, ['text','offset'], '返修备注');
    stringValue(sheet.revision.text, '返修关键词', 64);
    if (!Number.isSafeInteger(sheet.revision.offset) || Math.abs(sheet.revision.offset) > MAX_FRAME) fail('返修备注帧偏移无效');
  }
  let next = project;
  const sourceIn = source.sourceStart ?? 0;
  const sourceEnd = sourceIn + source.duration;
  // All positions in the file refer to original media. A partial source clip
  // projects just its visible region into the main timeline.
  function add(op, begin, end) {
    const first = Math.max(begin, sourceIn), last = Math.min(end, sourceEnd);
    if (first >= last) return;
    if (op.type === 'addMotion' && first > begin) fail('口播的源入点位于关键词动画内，请先调整入点或时间表');
    next = editTimeline(next, { ...op, start:source.start + first - sourceIn, duration:last - first });
    const inserted = next.clips[next.clips.length - 1];
    // editTimeline allocated a new clip and a new list. Existing objects remain shared and unmodified.
    inserted.anchorId = sourceClipId;
  }
  let previousEnd = 0;
  for (const line of sheet.lines) {
    objectWithKeys(line, ['text','start','end','chars'], '字幕行');
    const words = stringValue(line.text, '字幕文字', 150);
    if (words !== line.text) fail('字幕行的首尾不能有空白字符');
    const chars = [...words];
    interval(line, sheet.frames, '字幕行');
    if (line.start < previousEnd) fail('字幕行必须按顺序排列，且不能重叠');
    previousEnd = line.end;
    if (!Array.isArray(line.chars) || !line.chars.length || line.chars.length > chars.length) fail('字幕行缺少有效的逐字时码');
    const advances = chars.map(glyphAdvance);
    const total = advances.reduce((a,b)=>a+b,0);
    const fontSize = Math.min(48 * project.height/720, Math.floor(project.width * .9 / total));
    if (fontSize < 6) fail('字幕行过长，请拆成短句');
    add({type:'addTitle', track:'V2', text:words, color:'#FFFFFF', fontSize, x:.5, y:.82}, line.start, line.end);
    let prevIndex = -1, end = line.start;
    for (const char of line.chars) {
      objectWithKeys(char, ['text','index','start','end'], '单字');
      if (!Number.isSafeInteger(char.index) || char.index <= prevIndex || char.index >= chars.length ||
          chars[char.index] !== char.text || !char.text.trim()) fail('逐字索引或文字与整行内容不一致');
      interval(char, sheet.frames, '单字');
      if (char.start < end || char.end > line.end) fail('逐字时码不在对应字幕行内，或字之间发生重叠');
      prevIndex = char.index; end = char.end;
      const preceding = advances.slice(0, char.index).reduce((a,b)=>a+b,0);
      const center = preceding + advances[char.index]/2 - total/2;
      add({type:'addTitle', track:'V3', text:char.text, color:'#FFD35A', fontSize,
        x:.5 + center * fontSize / project.width, y:.82}, char.start, char.end);
    }
  }
  const popLength = Math.max(1, Math.round(project.fps * 0.625));
  let lastKeywordEnd = 0;
  for (const cue of sheet.keywords ?? []) {
    objectWithKeys(cue, ['text','start'], '关键词');
    const words = stringValue(cue.text,'关键词',64);
    frame(cue.start, sheet.frames - 1, '关键词');
    if (cue.start < lastKeywordEnd) fail('同轨关键词动画的时段不能重叠');
    lastKeywordEnd = Math.min(cue.start + popLength, sheet.frames);
    add({type:'addMotion', track:'V4', text:words, color:'#7CE6FA', fontSize:84 * project.height/720,
      x:.5,y:.30, effect:'pop'}, cue.start, lastKeywordEnd);
  }
  if (next === project) fail('这段素材的可见范围内没有字幕或关键词');
  return next;
}
