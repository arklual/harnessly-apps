// The graph's rules, ported from shared.test.ts of Visual Workflows (MIT, Dmitrii Kapustin), plus the helpers of the port.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../ui/graph.js');

const node = (id, inputs = []) => ({ id, inputs, profile: 'p', label: id, prompt: '{task}', final: false });

test('branches merge only after every dependency, regardless of input order', () => {
  const nodes = [node('merge', ['left', 'right']), node('right', ['start']), node('start'), node('left', ['start'])];
  const ordered = G.validateGraph(nodes).map((n) => n.id);
  assert.ok(ordered.indexOf('merge') > ordered.indexOf('left'));
  assert.ok(ordered.indexOf('merge') > ordered.indexOf('right'));
  assert.equal(G.graphLayers(nodes).get('merge'), 2);
});

test('cycles, self references, duplicates and dangling links are rejected', () => {
  assert.throws(() => G.validateGraph([node('a', ['b']), node('b', ['a'])]), /Цикл/);
  assert.throws(() => G.validateGraph([node('a', ['a'])]), /от себя/);
  assert.throws(() => G.validateGraph([node('a', ['missing'])]), /неизвестный вход/);
  assert.throws(() => G.validateGraph([node('a'), node('a')]), /дважды/);
});

test('visual coordinates do not change scheduling or mutate nodes', () => {
  const nodes = [{ ...node('a'), position: { x: 900, y: 300 } }, { ...node('b', ['a']), position: { x: 0, y: 0 } }];
  const before = structuredClone(nodes);
  assert.deepEqual(G.validateGraph(nodes).map((n) => n.id), ['a', 'b']);
  assert.equal(G.graphLayers(nodes).get('b'), 1);
  assert.deepEqual(nodes, before);
});

test('reconnect either end without losing other inputs or changing original data', () => {
  const nodes = [node('a'), node('b'), node('c', ['a', 'b']), node('d')];
  const before = structuredClone(nodes);
  const movedTarget = G.connectGraph(nodes, { source: 'a', target: 'd' }, { source: 'a', target: 'c' });
  assert.deepEqual(movedTarget.find((n) => n.id === 'c').inputs, ['b']);
  assert.deepEqual(movedTarget.find((n) => n.id === 'd').inputs, ['a']);
  const movedSource = G.connectGraph(nodes, { source: 'd', target: 'c' }, { source: 'a', target: 'c' });
  assert.deepEqual(movedSource.find((n) => n.id === 'c').inputs, ['b', 'd']);
  assert.deepEqual(nodes, before);
});

test('invalid reconnect is atomic, existing destination connection is deduplicated', () => {
  const nodes = [node('a'), node('b', ['a']), node('c', ['b'])];
  const before = structuredClone(nodes);
  assert.throws(() => G.connectGraph(nodes, { source: 'c', target: 'b' }, { source: 'a', target: 'b' }), /Цикл/);
  assert.throws(() => G.connectGraph(nodes, { source: 'a', target: 'a' }, { source: 'a', target: 'b' }), /от себя/);
  assert.throws(() => G.connectGraph(nodes, { source: 'a', target: 'missing' }, { source: 'a', target: 'b' }), /конце связи/);
  assert.throws(() => G.connectGraph(nodes, { source: 'a', target: 'c' }, { source: 'b', target: 'a' }), /связи уже нет/);
  assert.deepEqual(nodes, before);
  const duplicate = G.connectGraph([node('a'), node('b', ['a']), node('c', ['a'])], { source: 'a', target: 'c' }, { source: 'a', target: 'b' });
  assert.deepEqual(duplicate[1].inputs, []);
  assert.deepEqual(duplicate[2].inputs, ['a']);
});

test('a step takes at most 16 inputs', () => {
  const sources = Array.from({ length: 16 }, (_, i) => node('s' + i));
  const target = node('t', sources.map((n) => n.id));
  assert.throws(() => G.connectGraph([...sources, node('x'), target], { source: 'x', target: 't' }), /16/);
});

test('output nodes are the final ones, else the sinks', () => {
  const nodes = [node('a'), node('b', ['a']), node('c', ['a'])];
  assert.deepEqual(G.outputNodes(nodes).map((n) => n.id), ['b', 'c']);
  nodes[0].final = true;
  assert.deepEqual(G.outputNodes(nodes).map((n) => n.id), ['a']);
});

test('slugs and ids are Latin, transliterated and unique', () => {
  assert.equal(G.slugify('Фича: план → код и тесты'), 'ficha-plan-kod-i-testy');
  assert.equal(G.slugify('Café Ревью'), 'cafe-revyu');
  assert.equal(G.slugify('!!!'), '');
  assert.ok(G.SLUG_RE.test(G.slugify('Очень длинное название воркфлоу, которое не влезает в сорок знаков')));
  const taken = new Set(['plan', 'plan_2']);
  assert.equal(G.uniqueId('План', new Set()), 'plan');
  assert.equal(G.uniqueId('plan', taken), 'plan_3');
  assert.equal(G.uniqueId('?', new Set()), 'step');
  assert.ok(G.NODE_ID_RE.test(G.uniqueId('Шаг номер один с очень длинным названием', new Set())));
});

test('auto positions keep a node\'s own place and lay the rest out by depth', () => {
  const nodes = [node('a'), node('b', ['a']), node('c', ['a']), { ...node('d', ['b']), position: { x: 5, y: 7 } }];
  const pos = G.autoPositions(nodes, { pad: 10, colStep: 100, rowStep: 50 });
  assert.deepEqual(pos.get('a'), { x: 10, y: 10 });
  assert.deepEqual(pos.get('b'), { x: 110, y: 10 });
  assert.deepEqual(pos.get('c'), { x: 110, y: 60 });
  assert.deepEqual(pos.get('d'), { x: 5, y: 7 });
  const cyclic = [node('a', ['b']), node('b', ['a'])];
  assert.equal(G.autoPositions(cyclic, { pad: 0, colStep: 100, rowStep: 50 }).get('b').y, 50);
});
