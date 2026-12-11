// What a run is and how it moves on, without the host. The view's driver looks at the world (the statuses of the step
// chats, the files in the run's folder, the time), hands it to advance(), saves what it answers and makes the starts it
// asks for. Everything here is pure, so the tests drive it with made-up worlds.
//
// The scheduling follows Visual Workflows (github.com/dmitriikapustin/bb-plugins-by-kapustin, MIT, Dmitrii Kapustin):
// a step starts when all of its inputs have succeeded, a failed step fails the run, the steps marked final (or else the
// steps nothing takes input from) make its result. What harnessly adds: a step is a chat under the run's chat, and the
// step hands its result over as a file, because a view cannot read another chat's answer.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./graph.js'));
  else root.WFEngine = factory(root.WFGraph);
})(typeof self !== 'undefined' ? self : this, function (G) {
  'use strict';

  /** hl.agents.run takes a prompt of at most this many characters. */
  var PROMPT_MAX = 20000;
  var MAX_TASK = 8000;
  var MAX_STEP_PROMPT = 6000;
  var MAX_INSTRUCTIONS = 8000;
  /** A new chat may take this long to show up and start working before its silence counts. */
  var START_GRACE_MS = 3 * 60 * 1000;
  /** A chat that went quiet gets this long to finish writing its file. */
  var FREE_GRACE_MS = 20 * 1000;
  /** A chat that left the list may come back (the page reconnects): this long before the step fails. */
  var GONE_GRACE_MS = 60 * 1000;
  /** A start whose chat was never recorded is looked for by its title after this long. */
  var RECOVER_AFTER_MS = 60 * 1000;
  var MAX_START_ATTEMPTS = 2;
  /** A failed run is still watched this long, so that a step chat that finishes late leaves its result. */
  var WATCH_FAILED_MS = 24 * 60 * 60 * 1000;

  var RUNS_DIR = '.workflows/runs';
  /** The agent CLIs and reasoning efforts hl.agents.run takes by name (the host checks the rest against the machine). */
  var PROVIDER_RE = /^[a-z][a-z0-9-]{0,39}$/;
  var EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  var WATCHED = ['running', 'waiting', 'stalled'];
  var ENDED = ['succeeded', 'failed', 'cancelled'];

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }
  function runDir(runId) {
    return RUNS_DIR + '/' + runId;
  }
  function outPath(runId, nodeId, attempt) {
    return runDir(runId) + '/' + nodeId + (attempt > 1 ? '.' + attempt : '') + '.md';
  }
  function finalPath(runId) {
    return runDir(runId) + '/final.md';
  }
  function baseName(path) {
    return path.slice(path.lastIndexOf('/') + 1);
  }
  function minutes(ms) {
    return Math.round(ms / 60000) + ' мин';
  }
  function nodeOf(run, id) {
    for (var i = 0; i < run.nodes.length; i++) if (run.nodes[i].id === id) return run.nodes[i];
    return null;
  }
  function labelOf(run, id) {
    var n = nodeOf(run, id);
    return n ? n.label : id;
  }
  function uniq(list) {
    return list.filter(function (x, i) {
      return list.indexOf(x) === i;
    });
  }

  // ---------------------------------------------------------------------------------------------- the agent of a step

  /**
   * An agent choice as it is kept: { provider, model?, effort? } — the agent CLI of the machine (claude, codex…), one of
   * its models (none: the CLI's default) and a reasoning effort (none: the model's default). null is no choice: the
   * chat's own agent with its default model.
   */
  function cleanAgent(a) {
    if (!a || typeof a !== 'object') return null;
    var provider = String(a.provider || '').trim();
    if (!provider) return null;
    var out = { provider: provider };
    var model = String(a.model || '').trim();
    if (model) out.model = model;
    var effort = String(a.effort || '').trim();
    if (effort) out.effort = effort;
    return out;
  }

  /** What is wrong with a kept choice, in words; null when it may be saved. */
  function agentProblem(a) {
    if (a == null) return null;
    if (typeof a !== 'object' || !PROVIDER_RE.test(String(a.provider || ''))) return 'неверно выбран агент';
    if (a.model != null && (typeof a.model !== 'string' || !a.model.trim() || a.model.length > 200)) return 'неверно выбрана модель';
    if (a.effort != null && EFFORTS.indexOf(a.effort) < 0) return 'неверно выбрано усилие';
    return null;
  }

  /** The agent a step runs on: its own choice, else its profile's, else null (the chat's agent, its default model). */
  function stepAgent(node, profile) {
    return cleanAgent(node && node.agent) || cleanAgent(profile && profile.agent) || null;
  }

  function sameAgent(a, b) {
    a = cleanAgent(a);
    b = cleanAgent(b);
    if (!a || !b) return a === b;
    return a.provider === b.provider && (a.model || '') === (b.model || '') && (a.effort || '') === (b.effort || '');
  }

  /** The choice as one line for the agent of the chat and the logs: «codex gpt-5.5 high»; null for none. */
  function agentText(a) {
    a = cleanAgent(a);
    if (!a) return null;
    return [a.provider, a.model || '(по умолчанию)', a.effort].filter(Boolean).join(' ');
  }

  // ---------------------------------------------------------------------------------------------- what may be saved

  /** Why a step profile cannot be saved; empty when it can. */
  function profileProblems(p) {
    var out = [];
    var name = String(p.name || '').trim();
    if (!name) out.push('Нужно название');
    else if (name.length > 80) out.push('Название длиннее 80 знаков');
    if (String(p.description || '').length > 300) out.push('Описание длиннее 300 знаков');
    var ins = String(p.instructions || '').trim();
    if (!ins) out.push('Нужны инструкции');
    else if (ins.length > MAX_INSTRUCTIONS) out.push('Инструкции длиннее ' + MAX_INSTRUCTIONS + ' знаков');
    var bad = agentProblem(p.agent);
    if (bad) out.push('Модель профиля: ' + bad);
    return out;
  }

  /** Why a workflow cannot be saved or run; empty when it can. `profiles` are the person's step profiles. */
  function workflowProblems(wf, profiles) {
    var out = [];
    var known = new Set(
      (profiles || []).map(function (p) {
        return p.id;
      }),
    );
    var name = String(wf.name || '').trim();
    if (!name) out.push('Нужно название');
    else if (name.length > 80) out.push('Название длиннее 80 знаков');
    if (!G.SLUG_RE.test(wf.slug || '')) out.push('Короткое имя: латиница, цифры и дефис, до 40 знаков');
    if (String(wf.description || '').length > 300) out.push('Описание длиннее 300 знаков');
    if (!wf.nodes.length) out.push('Нужен хотя бы один шаг');
    if (wf.nodes.length > G.MAX_NODES) out.push('Шагов больше ' + G.MAX_NODES);
    try {
      G.validateGraph(wf.nodes);
    } catch (e) {
      out.push(e.message);
    }
    wf.nodes.forEach(function (n) {
      var label = String(n.label || '').trim() || n.id;
      if (!G.NODE_ID_RE.test(n.id)) out.push('У шага «' + label + '» неверный id');
      if (!String(n.label || '').trim()) out.push('У шага «' + n.id + '» нет названия');
      else if (n.label.length > 80) out.push('Название шага «' + label + '» длиннее 80 знаков');
      if (!String(n.prompt || '').trim()) out.push('У шага «' + label + '» пустой промпт');
      else if (n.prompt.length > MAX_STEP_PROMPT) out.push('Промпт шага «' + label + '» длиннее ' + MAX_STEP_PROMPT + ' знаков');
      if (!known.has(n.profile)) out.push('У шага «' + label + '» не выбран профиль');
      var bad = agentProblem(n.agent);
      if (bad) out.push('У шага «' + label + '» ' + bad);
      if (n.inputs.length > G.MAX_INPUTS) out.push('У шага «' + label + '» больше ' + G.MAX_INPUTS + ' входов');
    });
    return uniq(out);
  }

  // ---------------------------------------------------------------------------------------------- a new run

  function newStep(runId, nodeId, attempt, history) {
    return {
      status: 'pending',
      attempt: attempt,
      out: outPath(runId, nodeId, attempt),
      chatId: null,
      title: null,
      startingAt: null,
      startAttempts: 0,
      startedAt: null,
      finishedAt: null,
      seenWorking: false,
      seenInList: false,
      freeSince: null,
      goneSince: null,
      reason: null,
      error: null,
      history: history || [],
    };
  }

  /**
   * A run of a workflow on a task: the record the chat keeps (the graph as it was, without prompts, and a step per
   * node) and the snapshot the starts read (prompts and the profiles' instructions as they were when it started).
   * Each step keeps the agent it runs on (its own, else its profile's), fixed for the run. opts = { id, workflow,
   * profiles, task, now, notifyChat, startedBy, models }; models: false is a host that cannot start a chat on another
   * model, where the steps run on the chat's agent and the run says it left their choice aside (agentsIgnored).
   */
  function newRun(opts) {
    var wf = opts.workflow;
    var problems = workflowProblems(wf, opts.profiles);
    if (problems.length) throw new Error(problems[0]);
    var task = String(opts.task || '').trim();
    if (!task) throw new Error('Нужна задача');
    if (task.length > MAX_TASK) throw new Error('Задача длиннее ' + MAX_TASK + ' знаков');
    var byId = new Map(
      opts.profiles.map(function (p) {
        return [p.id, p];
      }),
    );
    var order = G.validateGraph(wf.nodes).map(function (n) {
      return n.id;
    });
    var chosen = 0;
    var agentOf = function (n) {
      var a = stepAgent(n, byId.get(n.profile));
      if (a) chosen++;
      return opts.models === false ? null : a;
    };
    var run = {
      v: 1,
      id: opts.id,
      short: opts.id.slice(-4),
      workflowId: wf.id,
      workflowSlug: wf.slug,
      workflowName: wf.name,
      task: task,
      status: 'running',
      error: null,
      startedAt: opts.now,
      finishedAt: null,
      notifyChat: !!opts.notifyChat,
      notified: false,
      startedBy: opts.startedBy === 'agent' ? 'agent' : 'person',
      order: order,
      nodes: wf.nodes.map(function (n) {
        var p = byId.get(n.profile);
        return {
          id: n.id,
          label: n.label.trim(),
          inputs: n.inputs.slice(),
          final: !!n.final,
          position: n.position ? { x: n.position.x, y: n.position.y } : null,
          profileName: p.name,
          color: p.color || 'gray',
          agent: agentOf(n),
        };
      }),
      steps: {},
    };
    if (opts.models === false && chosen) run.agentsIgnored = true;
    wf.nodes.forEach(function (n) {
      run.steps[n.id] = newStep(run.id, n.id, 1);
    });
    var snapshot = {
      v: 1,
      nodes: wf.nodes.map(function (n) {
        var p = byId.get(n.profile);
        return {
          id: n.id,
          label: n.label.trim(),
          prompt: n.prompt,
          inputs: n.inputs.slice(),
          profile: { name: p.name, description: p.description || '', instructions: p.instructions },
          agent: nodeOf(run, n.id).agent,
        };
      }),
    };
    return { run: run, snapshot: snapshot };
  }

  /**
   * The title of a step's chat (the host puts the app's name before it): the step, its attempt after the first, the
   * workflow and the run's short id, unique enough to find the chat again by it.
   */
  function stepTitle(run, nodeId) {
    var wf = run.workflowName.length > 40 ? run.workflowName.slice(0, 39) + '…' : run.workflowName;
    var s = run.steps[nodeId];
    var attempt = s && s.attempt > 1 ? ' (' + s.attempt + ')' : '';
    return (labelOf(run, nodeId) + attempt + ' — ' + wf).slice(0, 110) + ' · ' + run.short;
  }

  /** What hl.agents.run gets for a step: the title of its chat and, when the step has one, its agent and model. */
  function runOptions(run, nodeId) {
    var o = { title: stepTitle(run, nodeId) };
    var n = nodeOf(run, nodeId);
    var a = cleanAgent(n && n.agent);
    if (a) {
      o.provider = a.provider;
      if (a.model) o.model = a.model;
      if (a.effort) o.effort = a.effort;
    }
    return o;
  }

  // ---------------------------------------------------------------------------------------------- moving on

  function finish(s, now) {
    s.status = 'succeeded';
    s.finishedAt = now;
    s.error = null;
    s.reason = null;
    s.freeSince = null;
  }
  function stall(s, reason, error) {
    s.status = 'stalled';
    s.reason = reason;
    s.error = error;
  }

  /** One step with a chat: what its chat and its file say now. */
  function watch(s, ctx, now) {
    var done = ctx.files.has(baseName(s.out));
    if (!ctx.agents) {
      // The page does not know the chats at the moment; only a finished file and a known chat end a step.
      return;
    }
    var status = ctx.agents.has(s.chatId) ? ctx.agents.get(s.chatId) : 'gone';
    if (status === 'gone') {
      if (s.goneSince == null) s.goneSince = now;
      if (done) return finish(s, now); // the chat was closed after it wrote its result
      if (s.seenInList) {
        if (now - s.goneSince >= GONE_GRACE_MS) {
          s.status = 'failed';
          s.finishedAt = now;
          s.reason = null;
          s.error = 'Чат шага закрыт, а файла с результатом нет';
        }
        return;
      }
      if (s.status !== 'stalled' && now - s.startedAt >= START_GRACE_MS) {
        stall(s, 'missing', 'Чат шага так и не появился в списке чатов');
      }
      return;
    }
    s.seenInList = true;
    s.goneSince = null;
    if (status === 'working') {
      s.seenWorking = true;
      s.freeSince = null;
      if (s.status === 'waiting' || (s.status === 'stalled' && s.reason !== 'timeout')) {
        s.status = 'running';
        s.reason = null;
        s.error = null;
      }
      if (s.status === 'running' && !done && ctx.timeoutMs > 0 && now - s.startedAt >= ctx.timeoutMs) {
        stall(s, 'timeout', 'Нет результата за ' + minutes(ctx.timeoutMs) + ', агент ещё работает');
      }
      return;
    }
    if (status === 'waiting') {
      s.seenWorking = true;
      s.freeSince = null;
      s.status = 'waiting';
      s.reason = null;
      s.error = null;
      return;
    }
    // free: the agent ended its turn
    if (done) return finish(s, now);
    if (!s.seenWorking && now - s.startedAt < START_GRACE_MS) return; // not started yet
    if (s.freeSince == null) s.freeSince = now;
    if (now - s.freeSince >= FREE_GRACE_MS && !(s.status === 'stalled' && s.reason === 'quiet')) {
      stall(s, 'quiet', 'Агент закончил ход, а файла с результатом нет');
    }
  }

  /**
   * One look at a run. ctx = { now, agents: Map chatId → 'working' | 'waiting' | 'free' (null when the page does not
   * know the chats), files: Set of the names in the run's folder, timeoutMs (0: none) }. Answers the run as it should
   * be now, the actions to take — { type: 'start', node } for a step to start, { type: 'recover', node } for a start
   * whose chat was never recorded — and finished: 'succeeded' | 'failed' when the run has just ended.
   */
  function advance(prev, ctx) {
    var run = clone(prev);
    var now = ctx.now;
    var actions = [];
    var finished = null;
    if (run.status === 'cancelled' || run.status === 'succeeded') return { run: run, actions: actions, finished: null };

    run.order.forEach(function (id) {
      var s = run.steps[id];
      if (s.status === 'starting') {
        if (!s.chatId && now - s.startingAt >= RECOVER_AFTER_MS) actions.push({ type: 'recover', node: id });
        return;
      }
      if (WATCHED.indexOf(s.status) >= 0) watch(s, ctx, now);
    });

    if (run.status === 'running') {
      var failed = run.order.filter(function (id) {
        return run.steps[id].status === 'failed';
      })[0];
      if (failed) {
        run.status = 'failed';
        run.error = 'Шаг «' + labelOf(run, failed) + '»: ' + (run.steps[failed].error || 'ошибка');
        run.finishedAt = now;
        run.order.forEach(function (id) {
          var s = run.steps[id];
          if (s.status === 'pending' || (s.status === 'starting' && !s.chatId)) {
            s.status = 'cancelled';
            s.finishedAt = now;
          }
        });
        finished = 'failed';
      }
    }

    if (run.status === 'running') {
      run.order.forEach(function (id) {
        var s = run.steps[id];
        if (s.status !== 'pending') return;
        var ready = nodeOf(run, id).inputs.every(function (i) {
          return run.steps[i].status === 'succeeded';
        });
        if (!ready) return;
        s.status = 'starting';
        s.startingAt = now;
        s.startAttempts = (s.startAttempts || 0) + 1;
        actions.push({ type: 'start', node: id });
      });
      var all = run.order.every(function (id) {
        return run.steps[id].status === 'succeeded';
      });
      if (all) {
        run.status = 'succeeded';
        run.finishedAt = now;
        run.error = null;
        finished = 'succeeded';
      }
    }

    actions = actions.filter(function (a) {
      return run.steps[a.node].status === 'starting';
    });
    return { run: run, actions: actions, finished: finished };
  }

  /** The chat of a start is known now. A step the run gave up on meanwhile keeps its chat, so the person can open it. */
  function markStarted(prev, nodeId, chatId, title, now) {
    var run = clone(prev);
    var s = run.steps[nodeId];
    s.chatId = chatId;
    s.title = title;
    if (s.status === 'starting') {
      s.status = 'running';
      s.startedAt = now;
      s.seenWorking = false;
      s.seenInList = false;
      s.freeSince = null;
      s.goneSince = null;
      s.error = null;
    } else if (!s.startedAt) {
      s.startedAt = now;
    }
    return run;
  }

  /** The start was refused or cannot be found: the step fails, and the next look fails the run. */
  function markStartFailed(prev, nodeId, message, now) {
    var run = clone(prev);
    var s = run.steps[nodeId];
    if (s.status !== 'starting') return run;
    s.status = 'failed';
    s.error = message;
    s.finishedAt = now;
    return run;
  }

  /** A lost start is made again (its chat was not found by the title). */
  function markRestart(prev, nodeId, now) {
    var run = clone(prev);
    var s = run.steps[nodeId];
    if (s.status !== 'starting') return run;
    s.startingAt = now;
    s.startAttempts = (s.startAttempts || 0) + 1;
    return run;
  }

  function again(run, id) {
    var s = run.steps[id];
    var history = s.history.concat({
      attempt: s.attempt,
      chatId: s.chatId,
      status: s.status,
      error: s.error,
      out: s.out,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
    });
    run.steps[id] = newStep(run.id, id, s.attempt + 1, history);
  }

  /** A stalled step of a running run starts over in a new chat; the old chat stays in its history. */
  function retryStep(prev, nodeId) {
    var run = clone(prev);
    var s = run.steps[nodeId];
    if (run.status !== 'running') throw new Error('Прогон уже закончился');
    if (s.status !== 'stalled') throw new Error('Начать заново можно шаг, который застрял');
    again(run, nodeId);
    return run;
  }

  /**
   * A failed run goes on: its failed and stalled steps start over in new chats, the steps it called off wait again,
   * the steps that succeeded keep their results.
   */
  function retryRun(prev) {
    var run = clone(prev);
    if (run.status !== 'failed') throw new Error('Продолжить можно только упавший прогон');
    run.order.forEach(function (id) {
      var s = run.steps[id];
      if (s.status === 'failed' || s.status === 'stalled') again(run, id);
      else if (s.status === 'cancelled') {
        if (s.chatId) {
          // its chat started as the run stopped: watch it again
          s.status = 'running';
          s.finishedAt = null;
          s.freeSince = null;
          s.goneSince = null;
        } else {
          run.steps[id] = newStep(run.id, id, s.attempt, s.history);
        }
      }
    });
    run.status = 'running';
    run.error = null;
    run.finishedAt = null;
    run.notified = false;
    return run;
  }

  /** The run stops: nothing more starts. Chats at work are not stopped (an app cannot), they keep their links. */
  function cancelRun(prev, now) {
    var run = clone(prev);
    if (run.status !== 'running') return run;
    run.status = 'cancelled';
    run.error = null;
    run.finishedAt = now;
    run.order.forEach(function (id) {
      var s = run.steps[id];
      if (ENDED.indexOf(s.status) < 0) {
        s.status = 'cancelled';
        s.finishedAt = now;
      }
    });
    return run;
  }

  /** Whether the driver should still look at a run. */
  function needsDriving(run, now) {
    if (run.status === 'running') return true;
    if (run.status !== 'failed') return false;
    if (now - (run.finishedAt || now) > WATCH_FAILED_MS) return false;
    return run.order.some(function (id) {
      var st = run.steps[id].status;
      return st === 'starting' || WATCHED.indexOf(st) >= 0;
    });
  }

  /** The steps that need the person: a question in their chat, or no result. */
  function attention(run) {
    return run.order
      .filter(function (id) {
        var st = run.steps[id].status;
        return st === 'waiting' || st === 'stalled';
      })
      .map(function (id) {
        return { id: id, label: labelOf(run, id), step: run.steps[id] };
      });
  }

  // ---------------------------------------------------------------------------------------------- prompts and results

  /** Fills a step's prompt: {task}, {inputs} (= {prev}), {all}, {<step id>}; anything else stays as written. */
  function fillTemplate(template, vars) {
    return template.replace(/\{([a-z0-9_-]+)\}/gi, function (whole, key) {
      if (key === 'task') return vars.task;
      if (key === 'inputs' || key === 'prev') return vars.inputs;
      if (key === 'all') return vars.all;
      return vars.byNode.has(key) ? vars.byNode.get(key) : whole;
    });
  }

  function clip(text, limit, path) {
    if (text.length <= limit) return text;
    if (limit <= 0) return '[Текст — в файле `' + path + '`, прочитай его.]';
    return text.slice(0, limit) + '\n…[обрезано; целиком — в файле `' + path + '`, прочитай его]';
  }

  function assemble(ctx, limit) {
    var run = ctx.run;
    var node = ctx.node;
    var outputs = new Map();
    ctx.outputs.forEach(function (text, id) {
      outputs.set(id, clip(text, limit, run.steps[id].out));
    });
    var labelled = function (id) {
      var n = nodeOf(run, id);
      return '### ' + n.label + ' (' + n.profileName + ')\n' + outputs.get(id);
    };
    var done = run.order.filter(function (id) {
      return id !== node.id && outputs.has(id);
    });
    var body = fillTemplate(node.prompt, {
      task: run.task,
      inputs: node.inputs
        .filter(function (i) {
          return outputs.has(i);
        })
        .map(labelled)
        .join('\n\n'),
      all: done.map(labelled).join('\n\n'),
      byNode: outputs,
    });
    var p = node.profile;
    var out = run.steps[node.id].out;
    return [
      'Ты выполняешь шаг «' + node.label + '» воркфлоу «' + run.workflowName + '». Остальные шаги делают другие агенты, ' +
        'а приложение «Воркфлоу» передаёт между вами результаты.',
      '',
      '# Твоя роль: ' + p.name,
      p.description ? p.description + '\n' : '',
      p.instructions,
      '',
      '# Задание шага',
      body,
      '',
      '# Как сдать результат',
      'Когда закончишь, запиши итог шага целиком, в Markdown, в файл `' + out + '` (путь от папки этого чата). ' +
        'Это последнее действие шага: приложение ждёт этот файл и передаёт его текст следующим шагам, поэтому пиши в него ' +
        'сам результат, а не рассказ о том, что ты его записал. Если без ответа человека не обойтись, спроси его здесь ' +
        'и запиши файл после ответа. Результаты готовых шагов этого прогона лежат рядом, в `' + runDir(run.id) + '/`. ' +
        'Папку `.workflows` в git не добавляй.',
    ].join('\n');
  }

  /**
   * The first message of a step's chat: the role, the step's prompt with its inputs filled in, and where the result
   * goes. ctx = { run, node (a snapshot node), outputs: Map step id → its result text }. Long results are cut down to
   * an excerpt and the path of their file until the message fits what hl.agents.run takes.
   */
  function buildStepPrompt(ctx) {
    var limits = [Infinity, 6000, 3000, 1500, 600, 0];
    for (var i = 0; i < limits.length; i++) {
      var text = assemble(ctx, limits[i]);
      if (text.length <= PROMPT_MAX) return text;
    }
    throw new Error(
      'Сообщение шага «' + ctx.node.label + '» длиннее ' + PROMPT_MAX + ' знаков даже без текстов входов: ' +
        'сократите задачу, промпт шага или инструкции профиля',
    );
  }

  /** The run's result: the text of its one output step, or each output step's text under its name. */
  function composeFinal(run, outputs) {
    var outs = G.outputNodes(run.nodes);
    if (outs.length === 1) return outputs.get(outs[0].id) || '';
    return outs
      .map(function (n) {
        return '### ' + n.label + ' (' + n.profileName + ')\n' + (outputs.get(n.id) || '');
      })
      .join('\n\n');
  }

  return {
    PROMPT_MAX: PROMPT_MAX,
    MAX_TASK: MAX_TASK,
    MAX_STEP_PROMPT: MAX_STEP_PROMPT,
    MAX_INSTRUCTIONS: MAX_INSTRUCTIONS,
    START_GRACE_MS: START_GRACE_MS,
    FREE_GRACE_MS: FREE_GRACE_MS,
    GONE_GRACE_MS: GONE_GRACE_MS,
    RECOVER_AFTER_MS: RECOVER_AFTER_MS,
    MAX_START_ATTEMPTS: MAX_START_ATTEMPTS,
    RUNS_DIR: RUNS_DIR,
    EFFORTS: EFFORTS,
    cleanAgent: cleanAgent,
    agentProblem: agentProblem,
    stepAgent: stepAgent,
    sameAgent: sameAgent,
    agentText: agentText,
    runOptions: runOptions,
    runDir: runDir,
    outPath: outPath,
    finalPath: finalPath,
    baseName: baseName,
    profileProblems: profileProblems,
    workflowProblems: workflowProblems,
    newRun: newRun,
    stepTitle: stepTitle,
    advance: advance,
    markStarted: markStarted,
    markStartFailed: markStartFailed,
    markRestart: markRestart,
    retryStep: retryStep,
    retryRun: retryRun,
    cancelRun: cancelRun,
    needsDriving: needsDriving,
    attention: attention,
    fillTemplate: fillTemplate,
    buildStepPrompt: buildStepPrompt,
    composeFinal: composeFinal,
    labelOf: labelOf,
    nodeOf: nodeOf,
  };
});
