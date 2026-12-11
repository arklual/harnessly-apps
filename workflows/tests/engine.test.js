// How a run moves on: made-up chats and files fed to the engine, as the view's driver feeds it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../ui/engine.js');
const S = require('../ui/seeds.js');

// The seeds with ids, as the view writes them for a new person.
function library() {
  const profiles = S.profiles.map((p) => ({ ...p, id: 'p-' + p.key }));
  const workflows = S.workflows.map((w, i) => ({
    ...w,
    id: 'w-' + i,
    nodes: w.nodes.map((n) => ({ ...n, profile: 'p-' + n.profile, final: !!n.final })),
  }));
  return { profiles, workflows };
}

function feature(task = 'Сделать экспорт в CSV') {
  const { profiles, workflows } = library();
  return E.newRun({ id: 'rtest1234', workflow: workflows[0], profiles, task, now: 0, notifyChat: false });
}

const T0 = 1_000_000;
const look = (run, { now, agents = new Map(), files = new Set(), timeoutMs = 0 }) =>
  E.advance(run, { now, agents, files, timeoutMs });

/** Starts every step the engine asked to start, as the driver would, with chat ids chat-<step>. */
function startAll(result, now) {
  let run = result.run;
  for (const a of result.actions.filter((x) => x.type === 'start')) {
    run = E.markStarted(run, a.node, 'chat-' + a.node, E.stepTitle(run, a.node), now);
  }
  return run;
}

test('a new run keeps the graph without prompts, and the prompts in its snapshot', () => {
  const { run, snapshot } = feature();
  assert.equal(run.status, 'running');
  assert.deepEqual(run.order.slice(0, 1), ['plan']);
  assert.equal(run.order[run.order.length - 1], 'review');
  assert.deepEqual(Object.keys(run.steps).sort(), ['build', 'plan', 'review', 'tests']);
  assert.equal(run.steps.plan.out, '.workflows/runs/rtest1234/plan.md');
  assert.equal(run.nodes.find((n) => n.id === 'review').profileName, 'Ревьюер');
  assert.equal(run.nodes[0].prompt, undefined);
  assert.match(snapshot.nodes.find((n) => n.id === 'build').prompt, /\{plan\}/);
  assert.match(snapshot.nodes[0].profile.instructions, /Аналитик/);
});

test('a run refuses an empty task, a missing profile and a cycle', () => {
  const { profiles, workflows } = library();
  assert.throws(() => E.newRun({ id: 'r1', workflow: workflows[0], profiles, task: '  ', now: 0 }), /задача/);
  assert.throws(() => E.newRun({ id: 'r1', workflow: workflows[0], profiles: profiles.slice(1), task: 'x', now: 0 }), /профиль/);
  const cyclic = { ...workflows[0], nodes: workflows[0].nodes.map((n) => (n.id === 'plan' ? { ...n, inputs: ['review'] } : n)) };
  assert.throws(() => E.newRun({ id: 'r1', workflow: cyclic, profiles, task: 'x', now: 0 }), /Цикл/);
});

test('roots start first; branches start together once their input has a result; the final step ends the run', () => {
  let r = look(feature().run, { now: T0 });
  assert.deepEqual(r.actions, [{ type: 'start', node: 'plan' }]);
  assert.equal(r.run.steps.plan.status, 'starting');
  let run = startAll(r, T0);
  assert.equal(run.steps.plan.status, 'running');
  assert.equal(run.steps.plan.chatId, 'chat-plan');

  r = look(run, { now: T0 + 5000, agents: new Map([['chat-plan', 'working']]) });
  assert.deepEqual(r.actions, []);
  assert.ok(r.run.steps.plan.seenWorking);

  // The file is written, but the agent still works: not done yet.
  r = look(r.run, { now: T0 + 9000, agents: new Map([['chat-plan', 'working']]), files: new Set(['plan.md']) });
  assert.equal(r.run.steps.plan.status, 'running');

  r = look(r.run, { now: T0 + 10000, agents: new Map([['chat-plan', 'free']]), files: new Set(['plan.md']) });
  assert.equal(r.run.steps.plan.status, 'succeeded');
  assert.deepEqual(r.actions.map((a) => a.node).sort(), ['build', 'tests']);
  run = startAll(r, T0 + 10000);

  const both = new Set(['plan.md', 'build.md', 'tests.md']);
  r = look(run, { now: T0 + 20000, agents: new Map([['chat-build', 'free'], ['chat-tests', 'working']]), files: both });
  assert.equal(r.run.steps.build.status, 'succeeded');
  assert.equal(r.run.steps.tests.status, 'running');
  assert.deepEqual(r.actions, [], 'review waits for both inputs');

  r = look(r.run, { now: T0 + 30000, agents: new Map([['chat-tests', 'free']]), files: both });
  assert.deepEqual(r.actions, [{ type: 'start', node: 'review' }]);
  run = startAll(r, T0 + 30000);

  r = look(run, { now: T0 + 40000, agents: new Map([['chat-review', 'free']]), files: new Set([...both, 'review.md']) });
  assert.equal(r.run.status, 'succeeded');
  assert.equal(r.finished, 'succeeded');
  assert.equal(look(r.run, { now: T0 + 50000 }).finished, null, 'a run ends once');
});

test('a chat that goes quiet without a result stalls after a grace, and a late file still finishes the step', () => {
  let run = startAll(look(feature().run, { now: T0 }), T0);
  // Not seen working yet and young: it is still coming up.
  let r = look(run, { now: T0 + 10000, agents: new Map([['chat-plan', 'free']]) });
  assert.equal(r.run.steps.plan.status, 'running');
  r = look(r.run, { now: T0 + 20000, agents: new Map([['chat-plan', 'working']]) });
  r = look(r.run, { now: T0 + 30000, agents: new Map([['chat-plan', 'free']]) });
  assert.equal(r.run.steps.plan.status, 'running', 'a moment to finish writing the file');
  r = look(r.run, { now: T0 + 30000 + E.FREE_GRACE_MS, agents: new Map([['chat-plan', 'free']]) });
  assert.equal(r.run.steps.plan.status, 'stalled');
  assert.equal(r.run.status, 'running', 'a stalled step does not fail the run');
  assert.equal(E.attention(r.run)[0].id, 'plan');
  // The person asks the agent in its chat; it writes the file.
  r = look(r.run, { now: T0 + 90000, agents: new Map([['chat-plan', 'working']]) });
  assert.equal(r.run.steps.plan.status, 'running');
  r = look(r.run, { now: T0 + 95000, agents: new Map([['chat-plan', 'free']]), files: new Set(['plan.md']) });
  assert.equal(r.run.steps.plan.status, 'succeeded');
});

test('a question in the step chat is a waiting step; a step that never shows up stalls', () => {
  let run = startAll(look(feature().run, { now: T0 }), T0);
  let r = look(run, { now: T0 + 1000, agents: new Map([['chat-plan', 'waiting']]) });
  assert.equal(r.run.steps.plan.status, 'waiting');
  r = look(r.run, { now: T0 + 2000, agents: new Map([['chat-plan', 'working']]) });
  assert.equal(r.run.steps.plan.status, 'running');

  run = startAll(look(feature().run, { now: T0 }), T0);
  r = look(run, { now: T0 + E.START_GRACE_MS - 1, agents: new Map() });
  assert.equal(r.run.steps.plan.status, 'running');
  r = look(r.run, { now: T0 + E.START_GRACE_MS, agents: new Map() });
  assert.equal(r.run.steps.plan.status, 'stalled');
});

test('a chat that leaves the list fails the step after a grace, and the run calls off what had not started', () => {
  let run = startAll(look(feature().run, { now: T0 }), T0);
  let r = look(run, { now: T0 + 1000, agents: new Map([['chat-plan', 'working']]) });
  r = look(r.run, { now: T0 + 2000, agents: new Map() });
  assert.equal(r.run.steps.plan.status, 'running', 'it may come back');
  r = look(r.run, { now: T0 + 2000 + E.GONE_GRACE_MS, agents: new Map() });
  assert.equal(r.run.steps.plan.status, 'failed');
  assert.equal(r.run.status, 'failed');
  assert.equal(r.finished, 'failed');
  assert.match(r.run.error, /План/);
  assert.equal(r.run.steps.review.status, 'cancelled');

  // A closed chat that had written its file is simply done.
  run = startAll(look(feature().run, { now: T0 }), T0);
  r = look(run, { now: T0 + 1000, agents: new Map([['chat-plan', 'working']]) });
  r = look(r.run, { now: T0 + 2000, agents: new Map(), files: new Set(['plan.md']) });
  assert.equal(r.run.steps.plan.status, 'succeeded');
});

test('when the page does not know the chats, nothing is judged', () => {
  const run = startAll(look(feature().run, { now: T0 }), T0);
  const r = E.advance(run, { now: T0 + 10 * E.START_GRACE_MS, agents: null, files: new Set(['plan.md']), timeoutMs: 0 });
  assert.equal(r.run.steps.plan.status, 'running');
});

test('a step past its time stalls while its agent works, and finishes when it writes the result', () => {
  const run = startAll(look(feature().run, { now: T0 }), T0);
  const timeoutMs = 10 * 60 * 1000;
  let r = look(run, { now: T0 + timeoutMs, agents: new Map([['chat-plan', 'working']]), timeoutMs });
  assert.equal(r.run.steps.plan.status, 'stalled');
  assert.equal(r.run.steps.plan.reason, 'timeout');
  r = look(r.run, { now: T0 + timeoutMs + 1000, agents: new Map([['chat-plan', 'working']]), timeoutMs });
  assert.equal(r.run.steps.plan.status, 'stalled');
  r = look(r.run, { now: T0 + timeoutMs + 2000, agents: new Map([['chat-plan', 'free']]), files: new Set(['plan.md']), timeoutMs });
  assert.equal(r.run.steps.plan.status, 'succeeded');
});

test('a start whose chat was not recorded is looked for, and a start that keeps failing fails the step', () => {
  let r = look(feature().run, { now: T0 });
  assert.equal(r.run.steps.plan.startAttempts, 1);
  r = look(r.run, { now: T0 + E.RECOVER_AFTER_MS - 1 });
  assert.deepEqual(r.actions, []);
  r = look(r.run, { now: T0 + E.RECOVER_AFTER_MS });
  assert.deepEqual(r.actions, [{ type: 'recover', node: 'plan' }]);
  let run = E.markRestart(r.run, 'plan', T0 + E.RECOVER_AFTER_MS);
  assert.equal(run.steps.plan.startAttempts, 2);
  run = E.markStartFailed(run, 'plan', 'Лимит на сегодня исчерпан', T0 + E.RECOVER_AFTER_MS + 1);
  r = look(run, { now: T0 + E.RECOVER_AFTER_MS + 2 });
  assert.equal(r.run.status, 'failed');
  assert.match(r.run.error, /Лимит/);
});

test('a stalled step starts over in a new chat with its own result file', () => {
  let run = startAll(look(feature().run, { now: T0 }), T0);
  let r = look(run, { now: T0 + 1000, agents: new Map([['chat-plan', 'working']]) });
  r = look(r.run, { now: T0 + 2000, agents: new Map([['chat-plan', 'free']]) });
  r = look(r.run, { now: T0 + 2000 + E.FREE_GRACE_MS, agents: new Map([['chat-plan', 'free']]) });
  assert.equal(r.run.steps.plan.status, 'stalled');
  run = E.retryStep(r.run, 'plan');
  assert.equal(run.steps.plan.status, 'pending');
  assert.equal(run.steps.plan.attempt, 2);
  assert.equal(run.steps.plan.out, '.workflows/runs/rtest1234/plan.2.md');
  assert.equal(run.steps.plan.history[0].chatId, 'chat-plan');
  // The old attempt's file does not count for the new one.
  r = look(run, { now: T0 + 60000, files: new Set(['plan.md']) });
  assert.deepEqual(r.actions, [{ type: 'start', node: 'plan' }]);
  assert.throws(() => E.retryStep(r.run, 'review'), /застрял/);
});

test('a failed run goes on: failed steps start over, called-off steps wait again, results are kept', () => {
  let run = startAll(look(feature().run, { now: T0 }), T0);
  let r = look(run, { now: T0 + 1000, agents: new Map([['chat-plan', 'free']]), files: new Set(['plan.md']) });
  run = startAll(r, T0 + 1000);
  run = E.markStartFailed({ ...run, steps: { ...run.steps, tests: { ...run.steps.tests, status: 'starting', chatId: null } } }, 'tests', 'отказ', T0 + 2000);
  r = look(run, { now: T0 + 3000, agents: new Map([['chat-build', 'working']]), files: new Set(['plan.md']) });
  assert.equal(r.run.status, 'failed');
  assert.equal(r.run.steps.review.status, 'cancelled');
  assert.equal(r.run.steps.build.status, 'running', 'a branch at work is still watched');
  assert.ok(E.needsDriving(r.run, T0 + 3000));

  run = E.retryRun(r.run);
  assert.equal(run.status, 'running');
  assert.equal(run.steps.plan.status, 'succeeded');
  assert.equal(run.steps.tests.status, 'pending');
  assert.equal(run.steps.tests.attempt, 2);
  assert.equal(run.steps.review.status, 'pending');
  r = look(run, { now: T0 + 4000, agents: new Map([['chat-build', 'working']]), files: new Set(['plan.md']) });
  assert.deepEqual(r.actions, [{ type: 'start', node: 'tests' }]);
});

test('a cancelled run starts nothing more and keeps the chats it had', () => {
  const run = startAll(look(feature().run, { now: T0 }), T0);
  const cancelled = E.cancelRun(run, T0 + 1000);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.steps.plan.status, 'cancelled');
  assert.equal(cancelled.steps.plan.chatId, 'chat-plan');
  const r = look(cancelled, { now: T0 + 2000, agents: new Map([['chat-plan', 'free']]), files: new Set(['plan.md']) });
  assert.deepEqual(r.actions, []);
  assert.equal(r.run.steps.plan.status, 'cancelled');
  assert.equal(E.needsDriving(r.run, T0 + 2000), false);
  // The chat of a start that was in flight when the run stopped is still recorded.
  const late = E.markStarted(E.cancelRun(look(feature().run, { now: T0 }).run, T0 + 1), 'plan', 'chat-x', 't', T0 + 2);
  assert.equal(late.steps.plan.status, 'cancelled');
  assert.equal(late.steps.plan.chatId, 'chat-x');
});

test('the message of a step carries the role, the filled prompt and where the result goes', () => {
  const { run, snapshot } = feature('Экспорт в CSV');
  const node = snapshot.nodes.find((n) => n.id === 'review');
  const outputs = new Map([['plan', 'ПЛАН-ТЕКСТ'], ['build', 'КОД $& $1'], ['tests', 'ТЕСТЫ']]);
  const text = E.buildStepPrompt({ run, node, outputs });
  assert.match(text, /# Твоя роль: Ревьюер/);
  assert.match(text, /Задача: Экспорт в CSV/);
  assert.match(text, /### План \(Аналитик\)\nПЛАН-ТЕКСТ/);
  assert.match(text, /### Тесты \(Тестировщик\)\nТЕСТЫ/);
  assert.ok(text.includes('КОД $& $1'), 'replacement patterns in a result stay as written');
  assert.ok(text.includes('`.workflows/runs/rtest1234/review.md`'));

  const build = snapshot.nodes.find((n) => n.id === 'build');
  assert.match(E.buildStepPrompt({ run, node: build, outputs: new Map([['plan', 'P']]) }), /План:\nP/);
});

test('long results are cut to excerpts with their files, and a message that cannot fit is refused', () => {
  const { run, snapshot } = feature();
  const node = snapshot.nodes.find((n) => n.id === 'review');
  const big = 'x'.repeat(30000);
  const text = E.buildStepPrompt({ run, node, outputs: new Map([['plan', big], ['build', big], ['tests', big]]) });
  assert.ok(text.length <= E.PROMPT_MAX);
  assert.ok(text.includes('.workflows/runs/rtest1234/build.md'));
  assert.match(text, /обрезано|Текст — в файле/);

  const heavy = { ...node, profile: { ...node.profile, instructions: 'y'.repeat(E.PROMPT_MAX) } };
  assert.throws(() => E.buildStepPrompt({ run, node: heavy, outputs: new Map() }), /длиннее/);
});

test('placeholders: {prev} is {inputs}, unknown ones stay, a step id gives its result', () => {
  const vars = { task: 'T', inputs: 'I', all: 'A', byNode: new Map([['plan', 'P']]) };
  assert.equal(E.fillTemplate('{task}|{prev}|{inputs}|{all}|{plan}|{nope}|{Task}', vars), 'T|I|I|A|P|{nope}|{Task}');
});

test('the result of a run is its final step, or every output step under its name', () => {
  const { run } = feature();
  assert.equal(E.composeFinal(run, new Map([['review', 'OK']])), 'OK');
  const two = { ...run, nodes: run.nodes.map((n) => ({ ...n, final: n.id === 'build' || n.id === 'tests' })) };
  const text = E.composeFinal(two, new Map([['build', 'B'], ['tests', 'T']]));
  assert.equal(text, '### Код (Разработчик)\nB\n\n### Тесты (Тестировщик)\nT');
});

test('what keeps a workflow or a profile from being saved', () => {
  const { profiles, workflows } = library();
  assert.deepEqual(E.workflowProblems(workflows[0], profiles), []);
  assert.deepEqual(E.workflowProblems(workflows[1], profiles), []);
  const broken = { ...workflows[0], slug: 'Bad Slug', nodes: [{ ...workflows[0].nodes[0], prompt: ' ', profile: 'gone' }] };
  const problems = E.workflowProblems(broken, profiles);
  assert.ok(problems.some((p) => /Короткое имя/.test(p)));
  assert.ok(problems.some((p) => /пустой промпт/.test(p)));
  assert.ok(problems.some((p) => /профиль/.test(p)));
  assert.deepEqual(E.profileProblems(profiles[0]), []);
  assert.ok(E.profileProblems({ name: '', instructions: '' }).length === 2);
});

test('a step chat\'s title fits the host and names the run', () => {
  const { run } = feature();
  const long = { ...run, workflowName: 'Очень длинное название воркфлоу, '.repeat(5) };
  for (const r of [run, long]) {
    const title = E.stepTitle(r, 'plan');
    assert.ok(title.length <= 120, title);
    assert.ok(title.endsWith('· 1234'));
    assert.ok(title.startsWith('План — '));
  }
  const again = { ...run, steps: { ...run.steps, plan: { ...run.steps.plan, attempt: 2 } } };
  assert.ok(E.stepTitle(again, 'plan').startsWith('План (2) — '), 'a new attempt is not taken for the old chat');
});

test('a step runs on its own agent, else its profile\'s, else the chat\'s; the run keeps the choice', () => {
  const { profiles, workflows } = library();
  const dev = profiles.find((p) => p.key === 'developer');
  dev.agent = { provider: 'claude', model: 'opus', effort: 'high' };
  const wf = workflows[0];
  const review = wf.nodes.find((n) => n.id === 'review');
  review.agent = { provider: 'codex', model: 'gpt-6.1-sol' };
  assert.deepEqual(E.stepAgent(wf.nodes.find((n) => n.id === 'build'), dev), { provider: 'claude', model: 'opus', effort: 'high' });
  assert.equal(E.stepAgent(wf.nodes.find((n) => n.id === 'plan'), profiles[0]), null);
  assert.deepEqual(E.stepAgent({ agent: { provider: ' codex ', model: '', effort: '' } }, dev), { provider: 'codex' });

  const { run, snapshot } = E.newRun({ id: 'ragent123', workflow: wf, profiles, task: 'x', now: 0 });
  const agentOf = (id) => run.nodes.find((n) => n.id === id).agent;
  assert.deepEqual(agentOf('build'), { provider: 'claude', model: 'opus', effort: 'high' });
  assert.deepEqual(agentOf('review'), { provider: 'codex', model: 'gpt-6.1-sol' });
  assert.equal(agentOf('plan'), null);
  assert.equal(run.agentsIgnored, undefined);
  assert.deepEqual(snapshot.nodes.find((n) => n.id === 'review').agent, { provider: 'codex', model: 'gpt-6.1-sol' });

  // what hl.agents.run gets: the title always, the agent only for a step that has one
  assert.deepEqual(E.runOptions(run, 'review'), { title: E.stepTitle(run, 'review'), provider: 'codex', model: 'gpt-6.1-sol' });
  assert.deepEqual(E.runOptions(run, 'build'), { title: E.stepTitle(run, 'build'), provider: 'claude', model: 'opus', effort: 'high' });
  assert.deepEqual(E.runOptions(run, 'plan'), { title: E.stepTitle(run, 'plan') });

  // a later change of the profile does not reach a run that has started
  dev.agent = null;
  assert.deepEqual(E.runOptions(run, 'build').model, 'opus');

  // a step started over keeps its agent
  const again = E.retryStep(
    { ...run, steps: { ...run.steps, review: { ...run.steps.review, status: 'stalled' } } },
    'review',
  );
  assert.equal(E.runOptions(again, 'review').model, 'gpt-6.1-sol');
  assert.match(E.runOptions(again, 'review').title, /\(2\)/);
});

test('a host that cannot choose models runs every step on the chat\'s agent and the run says so', () => {
  const { profiles, workflows } = library();
  const wf = workflows[0];
  wf.nodes[0].agent = { provider: 'codex', model: 'gpt-6.1-sol' };
  const { run } = E.newRun({ id: 'rold12345', workflow: wf, profiles, task: 'x', now: 0, models: false });
  assert.equal(run.agentsIgnored, true);
  assert.ok(run.nodes.every((n) => n.agent === null));
  assert.deepEqual(Object.keys(E.runOptions(run, wf.nodes[0].id)), ['title']);
  // without any choice there is nothing to say
  const plain = E.newRun({ id: 'rold67890', workflow: library().workflows[0], profiles, task: 'x', now: 0, models: false });
  assert.equal(plain.run.agentsIgnored, undefined);
});

test('a choice that cannot be kept stops the save', () => {
  const { profiles, workflows } = library();
  const wf = workflows[0];
  wf.nodes[0].agent = { provider: 'Codex!', model: 'x' };
  assert.ok(E.workflowProblems(wf, profiles).some((p) => /неверно выбран агент/.test(p)));
  wf.nodes[0].agent = { provider: 'codex', effort: 'loud' };
  assert.ok(E.workflowProblems(wf, profiles).some((p) => /неверно выбрано усилие/.test(p)));
  wf.nodes[0].agent = { provider: 'codex', model: 'm'.repeat(201) };
  assert.ok(E.workflowProblems(wf, profiles).some((p) => /неверно выбрана модель/.test(p)));
  wf.nodes[0].agent = null;
  assert.deepEqual(E.workflowProblems(wf, profiles), []);
  const p = { ...profiles[0], agent: { provider: 'claude', model: 'opus', effort: 'max' } };
  assert.deepEqual(E.profileProblems(p), []);
  assert.deepEqual(E.profileProblems({ ...p, agent: { model: 'opus' } }), ['Модель профиля: неверно выбран агент']);
  assert.equal(E.agentText({ provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' }), 'codex gpt-6.1-sol high');
  assert.equal(E.agentText({ provider: 'codex' }), 'codex (по умолчанию)');
  assert.equal(E.agentText(null), null);
  assert.ok(E.sameAgent({ provider: 'codex', model: 'a' }, { provider: 'codex', model: 'a', effort: '' }));
  assert.ok(!E.sameAgent({ provider: 'codex', model: 'a' }, null));
});
