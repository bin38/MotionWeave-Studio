import { randomUUID } from 'node:crypto';
import { editTimeline, fail, objectWithKeys, stringValue, MAX_FRAME } from './timeline.mjs';
const fields = ['title', 'note', 'assetId', 'frames', 'sourceStart', 'x', 'y'];
function validate(p, c) {
  if (typeof c.id !== 'string' || !/^[a-z\d][\w-]{0,127}$/i.test(c.id)) fail('分镜卡 ID 无效');
  c.title = stringValue(c.title, '分镜名称', 100);
  if (typeof c.note !== 'string' || c.note.length > 4000 || c.note.includes('\0'))
    fail('分镜说明最多 4000 字');
  if (![c.x, c.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) fail('分镜卡坐标无效');
  if (
    !Number.isSafeInteger(c.frames) ||
    c.frames < 1 ||
    c.frames > MAX_FRAME ||
    !Number.isSafeInteger(c.sourceStart) ||
    c.sourceStart < 0
  )
    fail('分镜时码无效');
  if (c.assetId) {
    const a = p.assets.find((a) => a.id === c.assetId);
    if (!a) fail('素材不属于当前工程');
    if (a.kind === 'image' && c.sourceStart) fail('图片没有源入点');
    if (
      a.kind !== 'image' &&
      Number.isFinite(a.durationFrames) &&
      c.sourceStart + c.frames > a.durationFrames
    )
      fail('分镜时长超过所选素材的可用区间');
  }
  return c;
}
export function restoreBoard(p, board, remap) {
  if (board == null) return { cards: [] };
  objectWithKeys(board, ['cards'], '分镜画布');
  if (!Array.isArray(board.cards) || board.cards.length > 300) fail('每个工程最多 300 张分镜卡');
  const ids = new Set();
  const cards = board.cards.map((c) => {
    objectWithKeys(c, ['id', ...fields], '分镜卡');
    if (ids.has(c.id)) fail('分镜卡 ID 重复');
    ids.add(c.id);
    if (remap && c.assetId && !remap.has(c.assetId)) fail('分镜素材缺失');
    return validate(p, {
      ...c,
      sourceStart: c.sourceStart ?? 0,
      ...(c.assetId && remap ? { assetId: remap.get(c.assetId) } : {}),
    });
  });
  return { cards };
}
export function editBoard(project, op) {
  objectWithKeys(op, ['type', 'cardId', 'index', ...fields], '分镜操作');
  const cards = [...(project.board?.cards || [])],
    i = cards.findIndex((c) => c.id === op.cardId);
  if (op.type === 'assemble') {
    if (!cards.length) fail('画布上还没有分镜');
    let p = project,
      start = p.clips.reduce((e, c) => Math.max(e, c.start + c.duration), 0);
    for (const card of cards) {
      validate(p, { ...card });
      if (card.assetId)
        p = editTimeline(p, {
          type: 'addAsset',
          assetId: card.assetId,
          sourceStart: card.sourceStart || 0,
          start,
          duration: card.frames,
        });
      p = editTimeline(p, { type: 'addTitle', text: card.title, track: 'V2', start, duration: card.frames });
      start += card.frames;
    }
    return p;
  }
  if (op.type === 'add') {
    if (cards.length >= 300) fail('分镜卡已达上限');
    const a = project.assets.find((a) => a.id === op.assetId);
    const data = Object.fromEntries(fields.filter((k) => Object.hasOwn(op, k)).map((k) => [k, op[k]]));
    cards.push(
      validate(project, {
        id: randomUUID(),
        title: '镜头 ' + (cards.length + 1),
        note: '',
        frames: Math.min(project.fps * 2, a?.durationFrames ?? Infinity),
        sourceStart: 0,
        x: 0.1 + (cards.length % 4) * 0.22,
        y: 0.12 + (Math.floor(cards.length / 4) % 4) * 0.21,
        ...data,
      })
    );
  } else {
    if (i < 0) fail('请选择本工程的分镜卡');
    if (op.type === 'remove') cards.splice(i, 1);
    else if (op.type === 'update' || op.type === 'move') {
      const data = Object.fromEntries(fields.filter((k) => Object.hasOwn(op, k)).map((k) => [k, op[k]]));
      cards[i] = validate(project, { ...cards[i], ...data });
      if (op.index !== undefined) {
        if (!Number.isSafeInteger(op.index) || op.index < 0 || op.index >= cards.length) fail('分镜顺序无效');
        const [card] = cards.splice(i, 1);
        cards.splice(op.index, 0, card);
      }
    } else fail('未知分镜操作');
  }
  return { ...project, board: { cards } };
}
