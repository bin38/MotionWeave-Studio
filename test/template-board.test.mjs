import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { newProject } from '../src/domain/index.mjs';
import { editBoard } from '../src/domain/board.mjs';
import { importTemplateBoard } from '../src/workspace/template-board.mjs';
import { listTemplates, readNarrativeStages } from '../src/workspace/templates.mjs';

const sourceReady = await access(
  new URL('../upstream/OpenMotion/library/templates/catalog/catalog.json', import.meta.url)
).then(
  () => true,
  () => false
);
const first = { label: '开场', start: 0, end: 1.125, status: 'inferred' };
test('阶段必须具备明确的上游来源、有限且连续的边界和可编辑标题', () => {
  const second = { label: '收束', start: 1.125, end: 2.5, status: 'inferred' };
  assert.deepEqual(
    readNarrativeStages({
      narrativeStages: [first, second],
      referenceImplementation: { durationSeconds: 2.5 },
    }),
    [
      { label: '开场', start: 0, end: 1.125 },
      { label: '收束', start: 1.125, end: 2.5 },
    ]
  );
  for (const bad of [
    null,
    { narrativeStages: [] },
    { narrativeStages: [{ ...first, status: 'unknown' }] },
    { narrativeStages: [{ ...first, label: ' ' }] },
    { narrativeStages: [first, { ...second, start: 1 }] },
    { narrativeStages: [first, { ...second, start: 1.25 }] },
    { narrativeStages: [{ ...first, end: Infinity }] },
    { narrativeStages: [first], referenceImplementation: { durationSeconds: 9 } },
  ])
    assert.equal(readNarrativeStages(bad), null);
});
test(
  '真实参考目录可按项目帧率追加阶段卡，保留推测时码及原文出处，不加载媒体',
  { skip: !sourceReady },
  async () => {
    const id = 'motion-0053d84c-c358-4a52-9baa-8d3381e2ca1e';
    const list = await listTemplates({ query: id });
    const item = list.items[0];
    assert.equal(list.storyboardTotal, 286);
    assert.equal(item.canStoryboard, true);
    assert.equal(item.stageCount, 8);
    assert.equal(item.canApply, false);
    let p = { ...newProject({ id: 'reference', name: '分镜验收' }), fps: 30 };
    p = editBoard(p, { type: 'add', title: '保留原卡' });
    const baseline = structuredClone(p);
    const result = await importTemplateBoard(p, id),
      cards = result.project.board.cards.slice(1);
    assert.deepEqual(p, baseline);
    assert.equal(result.added, 8);
    assert.equal(result.project.board.cards[0].id, baseline.board.cards[0].id);
    assert.deepEqual([cards[0].title, cards[1].title, cards.at(-1).title], ['暗场', '隧道展开', '淡出']);
    assert.deepEqual(
      cards.slice(0, 2).map((c) => c.frames),
      [30, 180]
    );
    assert.equal(
      cards.reduce((n, c) => n + c.frames, 0),
      Math.round(25.125 * 30)
    );
    assert.ok(cards.every((c) => !c.assetId));
    assert.ok(cards.at(-1).note.includes('25.125'));
    assert.ok(cards[0].note.includes(item.title));
    assert.match(cards[0].note, /推测时码/);
    assert.ok(cards[0].note.includes(id));
    assert.deepEqual(result.project.assets, []);
    assert.deepEqual(result.project.clips, []);
    assert.ok(!JSON.stringify(list).includes('narrativeStages'));
    await assert.rejects(importTemplateBoard(p, 'motion-orbit-launch'), /没有/);
    await assert.rejects(importTemplateBoard({ ...p, board: { cards: Array(298) } }, id), /上限/);
  }
);
