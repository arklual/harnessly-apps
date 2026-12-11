// The app's data and the loop that moves runs on.
//
// The person's library — step profiles and workflows — is in the storage `user`, the same in every chat. The runs of a
// chat are in its storage `chat`: an index `runs` and a record `run:<id>` each, shared with the agent's app.data_get.
// A run's snapshot (prompts and instructions as they were at its start) and the steps' results are files of the chat's
// folder, in .workflows/runs/<id>/.
//
// There is no server: a view of the chat drives the runs. Several views may be open (the pane, the app's page, the
// hidden view `background` keeps while the chat is open); the one holding the lease `driver` moves the runs, the others
// only show them. A view that goes away lets its lease run out, and the next one takes over where the records say.
(function (root) {
  'use strict';

  const G = root.WFGraph;
  const E = root.WFEngine;
  const S = root.WFSeeds;

  const MAX_RUNS = 15;
  const MAX_RUNS_CHARS = 160 * 1024;
  const LEASE_MS = 30 * 1000;
  const TICK_MS = 5 * 1000;
  const DAY_LIMIT = 20;
  const ME = 'v' + Math.random().toString(36).slice(2, 10);

  const M = {
    hl: null,
    chat: null,
    ready: false,
    profiles: [],
    workflows: [],
    runs: new Map(),
    runIds: [],
    agentList: null,
    /** What hl.agents.run can start a chat on here ({ chat, agents }), when the host says; null until then. */
    models: null,
    settings: { stepTimeoutMinutes: 60 },
    day: { day: '', runs: 0 },
    dayLimit: DAY_LIMIT,
    driving: false,
  };

  const listeners = new Set();
  function emit(what) {
    listeners.forEach(function (fn) {
      try {
        fn(what);
      } catch (e) {
        console.error(e);
      }
    });
  }
  M.on = function (fn) {
    listeners.add(fn);
    return function () {
      listeners.delete(fn);
    };
  };

  function newId(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function today() {
    return new Date().toISOString().slice(0, 10);
  }
  function code(e) {
    return (e && e.code) || '';
  }
  /** The runtime refuses a start in a chat the app is not on in; the page passes that on as host_unavailable. */
  function notOn(e) {
    return /\bnot-on\b/.test(String((e && e.message) || ''));
  }
  /** The host refused the agent or model a step asked for: no retry makes it start. */
  const MODEL_REFUSED = /is not ready on this machine|is not on this machine|has no model|takes no effort|takes the efforts|provider is one of|does not know the models|name a model to give an effort/;
  function modelRefused(e) {
    return MODEL_REFUSED.test(String((e && e.message) || ''));
  }
  function transient(e) {
    return !notOn(e) && !modelRefused(e) && ['host_unavailable', 'rate_limited', 'upstream_error', 'conflict'].indexOf(code(e)) >= 0;
  }
  /** A refusal of the step's agent or model, in words. */
  function modelWords(e) {
    const msg = String((e && e.message) || '');
    let m = /^(\S+) is not ready on this machine: (\S+)/.exec(msg);
    if (m) {
      return m[2] === 'login-required'
        ? 'Агент шага (' + M.providerLabel(m[1]) + ') не вошёл в аккаунт на этой машине'
        : 'Агента шага (' + M.providerLabel(m[1]) + ') нет на этой машине';
    }
    m = /^(\S+) is not on this machine/.exec(msg);
    if (m) return 'Агента шага (' + M.providerLabel(m[1]) + ') нет на этой машине';
    m = /^(\S+) has no model "([^"]*)"/.exec(msg);
    if (m) return 'Модели шага «' + m[2] + '» нет у ' + M.providerLabel(m[1]) + ' на этой машине';
    if (/takes no effort|takes the efforts/.test(msg)) return 'Модель шага не берёт выбранное усилие: ' + msg;
    return 'Модель шага не подходит: ' + msg;
  }
  /** What a refusal of the host means for the person, in words. */
  function words(e) {
    if (notOn(e)) return 'Приложение выключено в этом чате: откройте его окно в правой панели чата';
    if (modelRefused(e)) return modelWords(e);
    switch (code(e)) {
      case 'quota_exceeded':
        return 'Лимит приложения на сегодня исчерпан (до ' + DAY_LIMIT + ' чатов шагов в день, сбрасывается в 00:00 UTC)';
      case 'permission_denied':
        return 'Хост не разрешил это действие: приложению не дано право, или запуск отклонили';
      case 'not_in_target':
        return 'Это действие недоступно здесь: откройте приложение в чате';
      case 'policy_blocked':
        return 'Действие запрещено политикой этой машины';
      case 'host_unavailable':
        return 'Хост не ответил вовремя';
      default:
        return (e && e.message) || String(e);
    }
  }
  M.words = words;

  // ------------------------------------------------------------------------------------------------ agents and models

  const PROVIDERS = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
  const EFFORT_WORDS = { low: 'низкое', medium: 'среднее', high: 'высокое', xhigh: 'очень высокое', max: 'максимальное', ultra: 'ultra' };

  M.providerLabel = function (p) {
    return PROVIDERS[p] || p;
  };
  M.effortLabel = function (e) {
    return EFFORT_WORDS[e] || e;
  };
  /** Whether this host starts a step's chat on a model of the app's choice (hl.agents.models). */
  M.canChooseModels = function () {
    return !!M.hl && M.hl.has('agents.models') && !!M.hl.agents && typeof M.hl.agents.models === 'function';
  };
  /** The agent CLI of the chat: the one a step without a choice runs on. */
  M.chatProvider = function () {
    return M.models && M.models.chat ? M.models.chat.provider : null;
  };
  M.loadModels = async function () {
    if (!M.canChooseModels()) return null;
    try {
      const got = await M.hl.agents.models();
      if (got && Array.isArray(got.agents)) {
        const next = { chat: got.chat || null, agents: got.agents };
        if (JSON.stringify(next) === JSON.stringify(M.models)) return M.models;
        M.models = next;
        emit('models');
      }
    } catch (e) {
      console.error('workflows: agents.models', e);
    }
    return M.models;
  };
  function agentOf(provider) {
    return (M.models ? M.models.agents : []).find(function (a) {
      return a.provider === provider;
    }) || null;
  }
  M.agentOf = agentOf;
  function modelOf(a) {
    const ag = a ? agentOf(a.provider) : null;
    return ag && a.model ? ag.models.find(function (m) {
      return m.id === a.model;
    }) || null : null;
  }
  M.modelOf = modelOf;
  /**
   * A choice in words: «Opus», «Codex · GPT-5.5», «Opus · высокое»; null for none (the chat's agent). short leaves out
   * the effort.
   */
  M.agentLabel = function (a, short) {
    a = E.cleanAgent(a);
    if (!a) return null;
    const m = modelOf(a);
    const own = M.chatProvider() === a.provider;
    const parts = [];
    if (!own || !a.model) parts.push(M.providerLabel(a.provider));
    if (a.model) parts.push(m && m.label ? m.label : a.model);
    else parts.push('по умолчанию');
    if (!short && a.effort) parts.push(M.effortLabel(a.effort));
    return parts.join(' · ');
  };
  /** Why the step's choice will not start a chat on this machine now; null when it will, or when this is not known. */
  M.agentIssue = function (a) {
    a = E.cleanAgent(a);
    if (!a || !M.models) return null;
    const ag = agentOf(a.provider);
    if (!ag) return M.providerLabel(a.provider) + ' нет на этой машине';
    if (ag.status === 'login-required') return M.providerLabel(a.provider) + ' не вошёл в аккаунт на этой машине';
    if (ag.status !== 'ready') return M.providerLabel(a.provider) + ' не установлен на этой машине';
    if (!a.model) return null;
    const m = modelOf(a);
    if (!m) return 'модели «' + a.model + '» нет у ' + M.providerLabel(a.provider) + ' на этой машине';
    if (a.effort && m.efforts.indexOf(a.effort) < 0) return m.label + ' не берёт усилие «' + M.effortLabel(a.effort) + '»';
    return null;
  };

  // ------------------------------------------------------------------------------------------------ the library

  M.profileById = function (id) {
    return M.profiles.find(function (p) {
      return p.id === id;
    });
  };
  M.workflowById = function (id) {
    return M.workflows.find(function (w) {
      return w.id === id;
    });
  };
  /** A workflow by its id, short name or name (any case). */
  M.findWorkflow = function (q) {
    const s = String(q || '').trim().toLowerCase();
    return (
      M.workflows.find(function (w) {
        return w.id === q || w.slug === s;
      }) ||
      M.workflows.find(function (w) {
        return w.name.trim().toLowerCase() === s;
      }) ||
      null
    );
  };

  function samples() {
    const now = Date.now();
    const ids = {};
    const profiles = S.profiles.map(function (sp) {
      const id = newId('p');
      ids[sp.key] = id;
      return { id: id, name: sp.name, color: sp.color, description: sp.description, instructions: sp.instructions, agent: null, updatedAt: now };
    });
    const workflows = S.workflows.map(function (sw) {
      return {
        id: newId('w'),
        slug: sw.slug,
        name: sw.name,
        description: sw.description,
        nodes: sw.nodes.map(function (n) {
          return { id: n.id, label: n.label, profile: ids[n.profile], prompt: n.prompt, inputs: n.inputs.slice(), final: !!n.final, position: null };
        }),
        updatedAt: now,
      };
    });
    return { profiles: profiles, workflows: workflows };
  }

  async function loadLibrary() {
    const st = M.hl.storage.user;
    let p = await st.getVersioned('profiles');
    let w = await st.getVersioned('workflows');
    if (p.version === 0 && w.version === 0) {
      // A new person: the samples, written once whichever view comes first.
      const s = samples();
      try {
        await st.set('profiles', { v: 1, items: s.profiles }, { ifVersion: 0 });
        await st.set('workflows', { v: 1, items: s.workflows }, { ifVersion: 0 });
      } catch (e) {
        if (code(e) !== 'conflict') throw e;
      }
      p = await st.getVersioned('profiles');
      w = await st.getVersioned('workflows');
    }
    M.profiles = (p.value && p.value.items) || [];
    M.workflows = (w.value && w.value.items) || [];
  }

  async function reloadLibrary(key) {
    const got = await M.hl.storage.user.get(key);
    M[key] = (got && got.items) || [];
    emit(key);
  }

  /** Changes a list of the library over its current version; another view's write meanwhile is read and changed again. */
  async function mutate(key, fn) {
    for (let i = 0; i < 5; i++) {
      const got = await M.hl.storage.user.getVersioned(key);
      const next = fn(((got.value && got.value.items) || []).slice());
      try {
        await M.hl.storage.user.set(key, { v: 1, items: next }, { ifVersion: got.version });
        M[key] = next;
        emit(key);
        return next;
      } catch (e) {
        if (code(e) === 'quota_exceeded') throw new Error('Библиотека не помещается в хранилище приложения (1 МБ): удалите лишнее');
        if (code(e) !== 'conflict') throw e;
      }
    }
    throw new Error('Не получилось сохранить: данные меняются в другом окне. Попробуйте ещё раз.');
  }

  function upsert(items, item) {
    const at = items.findIndex(function (x) {
      return x.id === item.id;
    });
    if (at >= 0) items[at] = item;
    else items.push(item);
    return items;
  }

  M.newId = newId;

  M.saveProfile = function (p) {
    const problems = E.profileProblems(p);
    if (problems.length) return Promise.reject(new Error(problems[0]));
    const item = {
      id: p.id || newId('p'),
      name: p.name.trim(),
      color: p.color || 'gray',
      description: String(p.description || '').trim(),
      instructions: p.instructions.trim(),
      agent: E.cleanAgent(p.agent),
      updatedAt: Date.now(),
    };
    return mutate('profiles', function (items) {
      return upsert(items, item);
    }).then(function () {
      return item;
    });
  };

  M.workflowsUsing = function (profileId) {
    return M.workflows.filter(function (w) {
      return w.nodes.some(function (n) {
        return n.profile === profileId;
      });
    });
  };

  M.deleteProfile = function (id) {
    const users = M.workflowsUsing(id);
    if (users.length) {
      return Promise.reject(
        new Error(
          'Профиль нужен воркфлоу: ' +
            users
              .map(function (w) {
                return '«' + w.name + '»';
              })
              .join(', '),
        ),
      );
    }
    return mutate('profiles', function (items) {
      return items.filter(function (x) {
        return x.id !== id;
      });
    });
  };

  M.workflowProblems = function (wf) {
    const problems = E.workflowProblems(wf, M.profiles);
    const clash = M.workflows.find(function (w) {
      return w.id !== wf.id && w.slug === wf.slug;
    });
    if (clash) problems.push('Короткое имя «' + wf.slug + '» уже у воркфлоу «' + clash.name + '»');
    return problems;
  };

  M.saveWorkflow = function (wf) {
    const problems = M.workflowProblems(wf);
    if (problems.length) return Promise.reject(new Error(problems[0]));
    const item = {
      id: wf.id || newId('w'),
      slug: wf.slug,
      name: wf.name.trim(),
      description: String(wf.description || '').trim(),
      nodes: wf.nodes.map(function (n) {
        return {
          id: n.id,
          label: n.label.trim(),
          profile: n.profile,
          prompt: n.prompt,
          inputs: n.inputs.slice(),
          final: !!n.final,
          position: n.position ? { x: Math.round(n.position.x), y: Math.round(n.position.y) } : null,
          agent: E.cleanAgent(n.agent),
        };
      }),
      updatedAt: Date.now(),
    };
    return mutate('workflows', function (items) {
      return upsert(items, item);
    }).then(function () {
      return item;
    });
  };

  M.deleteWorkflow = function (id) {
    return mutate('workflows', function (items) {
      return items.filter(function (x) {
        return x.id !== id;
      });
    });
  };

  /** The samples again, beside what the person has (new ids, a free short name). */
  M.addSamples = async function () {
    const s = samples();
    await mutate('profiles', function (items) {
      return items.concat(s.profiles);
    });
    await mutate('workflows', function (items) {
      const taken = new Set(
        items.map(function (w) {
          return w.slug;
        }),
      );
      return items.concat(
        s.workflows.map(function (w) {
          let slug = w.slug;
          for (let i = 2; taken.has(slug); i++) slug = w.slug + '-' + i;
          taken.add(slug);
          return Object.assign({}, w, { slug: slug });
        }),
      );
    });
  };

  // ------------------------------------------------------------------------------------------------ the runs of the chat

  async function loadRuns() {
    if (!M.chat) {
      M.runs = new Map();
      M.runIds = [];
      return;
    }
    const got = await M.hl.storage.chat.get('runs');
    const ids = (got && got.ids) || [];
    const runs = new Map();
    await Promise.all(
      ids.map(async function (id) {
        const r = await M.hl.storage.chat.get('run:' + id);
        if (r) runs.set(id, r);
      }),
    );
    M.runs = runs;
    M.runIds = ids.filter(function (id) {
      return runs.has(id);
    });
  }

  async function reloadIndex() {
    const got = await M.hl.storage.chat.get('runs');
    const ids = (got && got.ids) || [];
    await Promise.all(
      ids
        .filter(function (id) {
          return !M.runs.has(id);
        })
        .map(async function (id) {
          const r = await M.hl.storage.chat.get('run:' + id);
          if (r) M.runs.set(id, r);
        }),
    );
    M.runs.forEach(function (r, id) {
      if (ids.indexOf(id) < 0) M.runs.delete(id);
    });
    M.runIds = ids.filter(function (id) {
      return M.runs.has(id);
    });
    emit('runs');
    kick();
  }

  async function reloadRun(id) {
    const r = await M.hl.storage.chat.get('run:' + id);
    if (r) M.runs.set(id, r);
    else M.runs.delete(id);
    emit('runs');
    kick();
  }

  M.runList = function () {
    return M.runIds
      .map(function (id) {
        return M.runs.get(id);
      })
      .filter(Boolean);
  };
  /** A run by its id or the four characters of its short id. */
  M.findRun = function (q) {
    const s = String(q || '').trim().replace(/^#/, '');
    if (M.runs.has(s)) return M.runs.get(s);
    return (
      M.runList().find(function (r) {
        return r.short === s;
      }) || null
    );
  };
  M.activeRuns = function () {
    return M.runList().filter(function (r) {
      return r.status === 'running';
    });
  };

  /** Changes a run over its current version. fn answers the new record, or null to leave it. */
  async function updateRun(id, fn) {
    for (let i = 0; i < 5; i++) {
      const got = await M.hl.storage.chat.getVersioned('run:' + id);
      if (!got.value) {
        M.runs.delete(id);
        return null;
      }
      const next = fn(got.value);
      if (!next || JSON.stringify(next) === JSON.stringify(got.value)) {
        M.runs.set(id, got.value);
        return got.value;
      }
      try {
        await M.hl.storage.chat.set('run:' + id, next, { ifVersion: got.version });
        M.runs.set(id, next);
        emit('runs');
        return next;
      } catch (e) {
        if (code(e) === 'quota_exceeded') throw new Error('Хранилище этого чата заполнено (256 КБ): удалите старые прогоны');
        if (code(e) !== 'conflict') throw e;
      }
    }
    throw new Error('Прогон меняется в другом окне; попробуйте ещё раз');
  }

  /** The oldest ended runs leave the index while there are too many or they take too much room. */
  function pruned(ids) {
    const dropped = [];
    let count = ids.length;
    let size = ids.reduce(function (sum, id) {
      return sum + (M.runs.has(id) ? JSON.stringify(M.runs.get(id)).length : 0);
    }, 0);
    const now = Date.now();
    for (let i = ids.length - 1; i > 0 && (count > MAX_RUNS || size > MAX_RUNS_CHARS); i--) {
      const r = M.runs.get(ids[i]);
      if (r && (r.status === 'running' || E.needsDriving(r, now))) continue;
      dropped.push(ids[i]);
      count--;
      size -= r ? JSON.stringify(r).length : 0;
    }
    return dropped;
  }

  async function changeIndex(fn) {
    for (let i = 0; i < 5; i++) {
      const got = await M.hl.storage.chat.getVersioned('runs');
      const ids = fn(((got.value && got.value.ids) || []).slice());
      try {
        await M.hl.storage.chat.set('runs', { v: 1, ids: ids }, { ifVersion: got.version });
        M.runIds = ids.filter(function (id) {
          return M.runs.has(id);
        });
        return ids;
      } catch (e) {
        if (code(e) !== 'conflict') throw e;
      }
    }
    throw new Error('Список прогонов меняется в другом окне; попробуйте ещё раз');
  }

  async function ensureIgnored() {
    try {
      await M.hl.files.read('.workflows/.gitignore');
      return;
    } catch (e) {
      if (code(e) !== 'invalid_params') throw e;
    }
    await M.hl.files.write('.workflows/.gitignore', '# Прогоны приложения «Воркфлоу»: снимки и результаты шагов, не для git\n*\n');
  }

  M.canRun = function () {
    return !!M.chat && M.hl.has('agents.run') && M.hl.has('files.write');
  };

  /**
   * Starts a workflow on a task in this chat. o = { workflow (an object, or its id, short name or name), task,
   * notifyChat, startedBy: 'person' | 'agent' }. Answers the run.
   */
  M.startRun = async function (o) {
    if (!M.chat) throw new Error('Прогоны идут в чате: откройте приложение в правой панели чата');
    if (!M.hl.has('agents.run')) throw new Error('Приложению не дан запуск агентов (право agents.run)');
    const wf = typeof o.workflow === 'string' ? M.findWorkflow(o.workflow) : o.workflow;
    if (!wf) {
      throw new Error(
        'Нет воркфлоу «' +
          o.workflow +
          '». Есть: ' +
          M.workflows
            .map(function (w) {
              return w.slug;
            })
            .join(', '),
      );
    }
    const id = newId('r');
    const made = E.newRun({
      id: id,
      workflow: wf,
      profiles: M.profiles,
      task: o.task,
      now: Date.now(),
      notifyChat: !!o.notifyChat,
      startedBy: o.startedBy,
      models: M.canChooseModels(),
    });
    await ensureIgnored();
    await M.hl.files.write(E.runDir(id) + '/snapshot.json', JSON.stringify(made.snapshot, null, 1));
    try {
      await M.hl.storage.chat.set('run:' + id, made.run, { ifVersion: 0 });
    } catch (e) {
      if (code(e) === 'quota_exceeded') throw new Error('Хранилище этого чата заполнено (256 КБ): удалите старые прогоны');
      throw e;
    }
    M.runs.set(id, made.run);
    let dropped = [];
    await changeIndex(function (ids) {
      ids = ids.filter(function (x) {
        return x !== id;
      });
      ids.unshift(id);
      dropped = pruned(ids);
      return ids.filter(function (x) {
        return dropped.indexOf(x) < 0;
      });
    });
    dropped.forEach(function (d) {
      M.runs.delete(d);
      M.hl.storage.chat.delete('run:' + d).catch(function () {});
    });
    emit('runs');
    kick(20);
    return made.run;
  };

  M.cancelRun = async function (id) {
    const r = await updateRun(id, function (cur) {
      return E.cancelRun(cur, Date.now());
    });
    kick();
    return r;
  };

  M.retryRun = async function (id) {
    const r = await updateRun(id, function (cur) {
      return E.retryRun(cur);
    });
    kick(20);
    return r;
  };

  M.retryStep = async function (id, nodeId) {
    const r = await updateRun(id, function (cur) {
      return E.retryStep(cur, nodeId);
    });
    kick(20);
    return r;
  };

  M.removeRun = async function (id) {
    const r = M.runs.get(id);
    if (r && r.status === 'running') throw new Error('Сначала остановите прогон');
    await changeIndex(function (ids) {
      return ids.filter(function (x) {
        return x !== id;
      });
    });
    await M.hl.storage.chat.delete('run:' + id);
    M.runs.delete(id);
    emit('runs');
  };

  /** A file of the chat's folder as text, or null when it is not there. */
  M.readText = async function (path) {
    try {
      return await M.hl.files.read(path);
    } catch (e) {
      if (code(e) === 'invalid_params') return null;
      throw e;
    }
  };

  // ------------------------------------------------------------------------------------------------ the day's starts

  async function reloadDay() {
    let d = null;
    try {
      d = await M.hl.storage.install.get('day');
    } catch (e) {
      return;
    }
    M.day = d && d.day === today() ? d : { day: today(), runs: 0 };
    emit('day');
  }

  async function countStart() {
    for (let i = 0; i < 3; i++) {
      const got = await M.hl.storage.install.getVersioned('day');
      const cur = got.value && got.value.day === today() ? got.value : { day: today(), runs: 0 };
      const next = { day: cur.day, runs: cur.runs + 1 };
      try {
        await M.hl.storage.install.set('day', next, { ifVersion: got.version });
        M.day = next;
        emit('day');
        return;
      } catch (e) {
        if (code(e) !== 'conflict') return;
      }
    }
  }

  M.startsLeft = function () {
    const used = M.day.day === today() ? M.day.runs : 0;
    return Math.max(0, DAY_LIMIT - used);
  };
  M.startsToday = function () {
    return M.day.day === today() ? M.day.runs : 0;
  };

  async function reloadSettings() {
    try {
      const s = await M.hl.settings.get();
      const t = Number(s && s.stepTimeoutMinutes);
      M.settings = { stepTimeoutMinutes: Number.isFinite(t) && t >= 0 ? t : 60 };
    } catch (e) {
      /* the defaults stay */
    }
  }

  // ------------------------------------------------------------------------------------------------ the driver

  let lease = { mine: false, until: 0 };
  let busy = false;
  let again = false;
  let timer = null;
  const inflight = new Set();

  async function holdLease() {
    const now = Date.now();
    if (lease.mine && lease.until - now > LEASE_MS / 2) return true;
    const got = await M.hl.storage.chat.getVersioned('driver');
    const v = got.value;
    if (v && v.holder && v.holder !== ME && v.until > now) {
      lease.mine = false;
      return false;
    }
    try {
      await M.hl.storage.chat.set('driver', { holder: ME, until: now + LEASE_MS }, { ifVersion: got.version });
      lease = { mine: true, until: now + LEASE_MS };
      return true;
    } catch (e) {
      if (code(e) === 'conflict') {
        lease.mine = false;
        return false;
      }
      throw e;
    }
  }

  async function releaseLease() {
    if (!lease.mine) return;
    lease.mine = false;
    try {
      const got = await M.hl.storage.chat.getVersioned('driver');
      if (got.value && got.value.holder === ME) {
        await M.hl.storage.chat.set('driver', { holder: null, until: 0 }, { ifVersion: got.version });
      }
    } catch (e) {
      /* it runs out by itself */
    }
  }

  function kick(ms) {
    if (!M.ready || !M.chat) return;
    clearTimeout(timer);
    timer = setTimeout(drive, ms == null ? 250 : ms);
  }
  M.kick = kick;

  function wantsDriving(r, now) {
    return E.needsDriving(r, now) || ((r.status === 'succeeded' || r.status === 'failed') && !r.notified);
  }

  async function drive() {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    let active = false;
    try {
      active = await driveOnce();
    } catch (e) {
      console.error('workflows: drive', e);
      active = true;
    } finally {
      busy = false;
      if (again) {
        again = false;
        kick(100);
      } else if (active) {
        clearTimeout(timer);
        timer = setTimeout(drive, TICK_MS);
      }
    }
  }

  async function readAgents() {
    if (!M.hl.has('agents.list')) return null;
    let list;
    try {
      list = await M.hl.agents.list();
    } catch (e) {
      return null;
    }
    // The page knows the chats only once its list holds this one.
    if (!Array.isArray(list) || !list.some(function (a) {
      return a.id === M.chat;
    })) {
      return null;
    }
    M.agentList = list;
    return new Map(
      list.map(function (a) {
        return [a.id, a.status];
      }),
    );
  }

  /** The names of the non-empty files in a run's folder; null when they cannot be read now. */
  async function runFiles(id) {
    try {
      const entries = await M.hl.files.list(E.runDir(id));
      return new Set(
        entries
          .filter(function (e) {
            return !e.dir && (e.size == null || e.size > 0);
          })
          .map(function (e) {
            return E.baseName(e.path);
          }),
      );
    } catch (e) {
      if (code(e) === 'invalid_params') return new Set(); // no folder yet
      return null;
    }
  }

  /** One pass over the runs of the chat; answers whether some still need driving. */
  async function driveOnce() {
    const now = Date.now();
    const runs = M.runList().filter(function (r) {
      return wantsDriving(r, now);
    });
    M.driving = false;
    if (!runs.length) {
      await releaseLease();
      emit('driver');
      return false;
    }
    if (!(await holdLease())) {
      emit('driver');
      return true; // another view drives; look again later in case it goes away
    }
    M.driving = true;
    emit('driver');
    await reloadSettings();
    const agents = await readAgents();
    const timeoutMs = M.settings.stepTimeoutMinutes * 60 * 1000;
    for (const r of runs) {
      await driveRun(r.id, agents, timeoutMs);
    }
    return M.runList().some(function (r) {
      return wantsDriving(r, Date.now());
    });
  }

  async function driveRun(id, agents, timeoutMs) {
    const files = await runFiles(id);
    if (!files) return;
    let result = null;
    const saved = await updateRun(id, function (cur) {
      result = E.advance(cur, { now: Date.now(), agents: agents, files: files, timeoutMs: timeoutMs });
      return result.run;
    });
    if (!saved || !result) return;
    for (const a of result.actions) {
      if (a.type === 'start') await startStep(id, a.node);
      else if (a.type === 'recover') await recoverStep(id, a.node);
    }
    const latest = M.runs.get(id);
    if (latest && (latest.status === 'succeeded' || latest.status === 'failed') && !latest.notified) await finishRun(id);
  }

  /** The texts a step's prompt may name: its inputs, every done step for {all}, and the steps it names as {id}. */
  async function outputsFor(run, node) {
    const want = new Set(node.inputs);
    const named = node.prompt.match(/\{([a-z0-9_-]+)\}/gi) || [];
    named.forEach(function (m) {
      want.add(m.slice(1, -1));
    });
    if (/\{all\}/i.test(node.prompt)) run.order.forEach(function (id) {
      want.add(id);
    });
    const out = new Map();
    for (const id of run.order) {
      if (id === node.id || !want.has(id) || run.steps[id].status !== 'succeeded') continue;
      const path = run.steps[id].out;
      const text = await M.readText(path);
      out.set(id, text == null ? '[Файла с результатом нет: `' + path + '`]' : text.trim());
    }
    return out;
  }

  async function startStep(runId, nodeId) {
    const key = runId + ':' + nodeId;
    if (inflight.has(key)) return;
    inflight.add(key);
    try {
      const run = M.runs.get(runId);
      if (!run || run.steps[nodeId].status !== 'starting' || run.steps[nodeId].chatId) return;
      let prompt;
      let opts;
      try {
        const text = await M.readText(E.runDir(runId) + '/snapshot.json');
        if (text == null) throw new Error('Пропал снимок прогона ' + E.runDir(runId) + '/snapshot.json');
        const snap = JSON.parse(text);
        const node = snap.nodes.find(function (n) {
          return n.id === nodeId;
        });
        if (!node) throw new Error('В снимке прогона нет шага «' + nodeId + '»');
        prompt = E.buildStepPrompt({ run: run, node: node, outputs: await outputsFor(run, node) });
        opts = E.runOptions(run, nodeId);
      } catch (e) {
        if (transient(e)) return; // the recovery tries again
        await updateRun(runId, function (cur) {
          return E.markStartFailed(cur, nodeId, words(e), Date.now());
        });
        return;
      }
      if (!(await holdLease())) return;
      let res;
      try {
        res = await M.hl.agents.run(prompt, opts);
      } catch (e) {
        // A call that timed out may still have made the chat: the recovery looks for it by its title.
        if (transient(e)) return;
        await updateRun(runId, function (cur) {
          return E.markStartFailed(cur, nodeId, words(e), Date.now());
        });
        return;
      }
      await countStart();
      await updateRun(runId, function (cur) {
        return E.markStarted(cur, nodeId, res.id, opts.title, Date.now());
      });
    } finally {
      inflight.delete(key);
    }
  }

  async function recoverStep(runId, nodeId) {
    const key = runId + ':' + nodeId;
    if (inflight.has(key)) return;
    const run = M.runs.get(runId);
    if (!run) return;
    const s = run.steps[nodeId];
    if (s.status !== 'starting' || s.chatId) return;
    const title = E.stepTitle(run, nodeId);
    const found = (M.agentList || []).find(function (a) {
      return a.title === title || a.title.slice(-title.length - 2) === ': ' + title;
    });
    if (found) {
      await updateRun(runId, function (cur) {
        return E.markStarted(cur, nodeId, found.id, title, Date.now());
      });
      return;
    }
    if (s.startAttempts >= E.MAX_START_ATTEMPTS) {
      await updateRun(runId, function (cur) {
        return E.markStartFailed(cur, nodeId, 'Чат шага не запустился', Date.now());
      });
      return;
    }
    await updateRun(runId, function (cur) {
      return E.markRestart(cur, nodeId, Date.now());
    });
    await startStep(runId, nodeId);
  }

  /** A run that has just ended: its result into final.md, and the person (and, if asked, the chat's agent) told once. */
  async function finishRun(id) {
    const key = 'finish:' + id;
    if (inflight.has(key)) return;
    inflight.add(key);
    try {
      const run = M.runs.get(id);
      if (!run || run.notified) return;
      if (run.status === 'succeeded') {
        const outputs = new Map();
        for (const n of G.outputNodes(run.nodes)) {
          const text = await M.readText(run.steps[n.id].out);
          outputs.set(n.id, (text || '').trim());
        }
        try {
          await M.hl.files.write(E.finalPath(id), E.composeFinal(run, outputs) + '\n');
        } catch (e) {
          console.error('workflows: final.md', e);
        }
      }
      // Only the view that marks the run told tells anyone.
      let mine = false;
      await updateRun(id, function (cur) {
        if (cur.notified) return null;
        mine = true;
        return Object.assign({}, cur, { notified: true });
      });
      if (!mine) return;
      const name = '«' + run.workflowName + '»';
      if (run.status === 'succeeded') {
        M.hl.ui.toast('Прогон ' + name + ' готов', { tone: 'success', description: run.task.slice(0, 200) });
      } else {
        M.hl.ui.toast('Прогон ' + name + ' остановился с ошибкой', { tone: 'error', description: String(run.error || '').slice(0, 300) });
      }
      if (run.notifyChat && M.hl.has('chat.send')) {
        const text =
          run.status === 'succeeded'
            ? 'Прогон воркфлоу ' + name + ' (' + id + ') закончился. Итог — в файле `' + E.finalPath(id) + '`, ' +
              'результаты шагов — рядом, в `' + E.runDir(id) + '/`.'
            : 'Прогон воркфлоу ' + name + ' (' + id + ') остановился: ' + run.error + '. Результаты готовых шагов — в `' +
              E.runDir(id) + '/`. Продолжить его можно в окне «Воркфлоу».';
        try {
          await M.hl.chat.send(text);
        } catch (e) {
          console.error('workflows: chat.send', e);
        }
      }
    } finally {
      inflight.delete(key);
    }
  }

  // ------------------------------------------------------------------------------------------------ tools for the agent

  function describeWorkflow(w) {
    return {
      workflow: w.slug,
      name: w.name,
      description: w.description,
      steps: w.nodes.map(function (n) {
        const p = M.profileById(n.profile);
        return {
          id: n.id,
          label: n.label,
          profile: p ? p.name : null,
          model: E.agentText(E.stepAgent(n, p)),
          inputs: n.inputs,
          final: !!n.final,
        };
      }),
    };
  }

  M.describeRun = function (r, full) {
    const steps = r.order.map(function (id) {
      const s = r.steps[id];
      const n = E.nodeOf(r, id);
      const out = { id: id, label: n.label, profile: n.profileName, model: E.agentText(n.agent), status: s.status };
      if (full) {
        out.inputs = n.inputs;
        out.result = s.status === 'succeeded' ? s.out : null;
        out.chat = s.chatId;
        if (s.error) out.problem = s.error;
        if (s.attempt > 1) out.attempt = s.attempt;
      }
      return out;
    });
    const o = {
      run: r.id,
      short: r.short,
      workflow: r.workflowSlug,
      name: r.workflowName,
      status: r.status,
      startedAt: new Date(r.startedAt).toISOString(),
      done: steps.filter(function (s) {
        return s.status === 'succeeded';
      }).length + '/' + steps.length,
    };
    if (r.finishedAt) o.finishedAt = new Date(r.finishedAt).toISOString();
    if (r.error) o.error = r.error;
    if (r.agentsIgnored) o.note = 'Этот harnessly не запускает шаги на выбранных моделях: они шли на агенте чата с моделью по умолчанию';
    if (full) {
      o.task = r.task;
      o.folder = E.runDir(r.id);
      if (r.status === 'succeeded') o.result = E.finalPath(r.id);
      o.steps = steps;
    } else {
      o.task = r.task.length > 160 ? r.task.slice(0, 159) + '…' : r.task;
      o.steps = steps;
    }
    return o;
  };

  function registerTools() {
    if (!M.hl.has('tools.register')) return;
    const hl = {
      tools: {
        register: function (tool, run) {
          const p = M.hl.tools.register(tool, run);
          if (p && typeof p.catch === 'function') {
            p.catch(function (e) {
              console.error('workflows: tool ' + tool.name, e);
            });
          }
          return p;
        },
      },
    };
    const runRef = { type: 'string', description: 'Id прогона (r…) или его короткий номер из 4 знаков' };
    hl.tools.register(
      {
        name: 'workflows_list',
        description:
          'Воркфлоу человека из приложения «Воркфлоу»: короткое имя (workflow), название, описание и шаги ' +
          '(id, название, профиль, модель — «агент модель усилие», null — как у этого чата, от каких шагов берёт вход, ' +
          'итоговый ли).',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
      function () {
        return { workflows: M.workflows.map(describeWorkflow), startsLeftToday: M.startsLeft() };
      },
    );
    hl.tools.register(
      {
        name: 'workflow_run',
        description:
          'Запускает воркфлоу на задаче в этом чате. Каждый шаг — отдельный чат-агент под этим чатом, в той же папке; ' +
          'шаги без общих входов идут параллельно, результат каждого передаётся следующим. Каждый шаг тратит один из ' +
          DAY_LIMIT + ' запусков чатов в день. Запускай только по просьбе человека и с его задачей. Отвечает id прогона ' +
          'сразу, не дожидаясь шагов; когда прогон закончится, приложение напишет в этот чат (notify: false — не писать). ' +
          'Не опрашивай статус в цикле.',
        inputSchema: {
          type: 'object',
          properties: {
            workflow: { type: 'string', description: 'Короткое имя воркфлоу из workflows_list (или его название)' },
            task: { type: 'string', description: 'Задача прогона: что сделать, с контекстом и ограничениями; до 8000 знаков' },
            notify: { type: 'boolean', description: 'Написать в этот чат, когда прогон закончится (по умолчанию да)' },
          },
          required: ['workflow', 'task'],
        },
      },
      async function (args) {
        const run = await M.startRun({
          workflow: String(args.workflow || ''),
          task: String(args.task || ''),
          notifyChat: args.notify !== false,
          startedBy: 'agent',
        });
        return {
          run: run.id,
          short: run.short,
          name: run.workflowName,
          steps: run.order.length,
          folder: E.runDir(run.id),
          note:
            'Прогон запущен. Шаги появятся чатами под этим чатом. ' +
            (run.notifyChat ? 'Когда он закончится, сюда придёт сообщение приложения; итог будет в ' + E.finalPath(run.id) + '.' : ''),
        };
      },
    );
    hl.tools.register(
      {
        name: 'workflow_runs',
        description: 'Прогоны воркфлоу в этом чате, новые сверху: статус, задача, сколько шагов готово.',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
      },
      function () {
        return {
          runs: M.runList().map(function (r) {
            return M.describeRun(r, false);
          }),
        };
      },
    );
    hl.tools.register(
      {
        name: 'workflow_run_status',
        description:
          'Подробно об одном прогоне: статус каждого шага, файл его результата, его чат, причина остановки; ' +
          'для готового прогона — файл итога.',
        inputSchema: { type: 'object', properties: { run: runRef }, required: ['run'] },
        annotations: { readOnlyHint: true },
      },
      function (args) {
        const r = M.findRun(args.run);
        if (!r) throw new Error('Нет прогона «' + args.run + '» в этом чате');
        return M.describeRun(r, true);
      },
    );
    hl.tools.register(
      {
        name: 'workflow_run_cancel',
        description:
          'Останавливает прогон: новые шаги не начнутся. Чаты шагов, которые уже работают, не останавливаются ' +
          '(их можно остановить в самих чатах).',
        inputSchema: { type: 'object', properties: { run: runRef }, required: ['run'] },
        confirm: true,
      },
      async function (args) {
        const r = M.findRun(args.run);
        if (!r) throw new Error('Нет прогона «' + args.run + '» в этом чате');
        if (r.status !== 'running') return { run: r.id, status: r.status, note: 'Прогон уже не идёт' };
        const done = await M.cancelRun(r.id);
        return { run: done.id, status: done.status };
      },
    );
  }

  // ------------------------------------------------------------------------------------------------ start

  M.init = async function (hl) {
    M.hl = hl;
    M.chat = hl.context && hl.context.chat ? hl.context.chat.id : null;
    await reloadSettings();
    await loadLibrary();
    await reloadDay();
    await loadRuns();
    await M.loadModels();
    M.ready = true;

    hl.on('storage', function (ev) {
      const k = ev && ev.key;
      if (!k) return;
      let p = null;
      if (ev.scope === 'user' && (k === 'profiles' || k === 'workflows')) p = reloadLibrary(k);
      else if (ev.scope === 'chat' && k === 'runs') p = reloadIndex();
      else if (ev.scope === 'chat' && k.indexOf('run:') === 0) p = reloadRun(k.slice(4));
      else if (ev.scope === 'chat' && k === 'driver') kick(1000);
      else if (ev.scope === 'install' && k === 'day') p = reloadDay();
      if (p) p.catch(function (e) {
        console.error('workflows: reload', e);
      });
    });
    hl.on('context', function () {
      const chat = hl.context && hl.context.chat ? hl.context.chat.id : null;
      if (chat === M.chat) return;
      M.chat = chat;
      loadRuns()
        .then(function () {
          emit('runs');
          emit('context');
          kick();
        })
        .catch(function () {});
    });
    hl.on('visibility', function (ev) {
      if (ev && ev.visible) {
        Promise.all([loadRuns(), reloadDay(), reloadSettings(), M.loadModels()])
          .then(function () {
            emit('runs');
            kick();
          })
          .catch(function () {});
      }
    });
    if (hl.has('agents.list')) {
      hl.on('agents', function (ev) {
        if (ev && Array.isArray(ev.agents)) M.agentList = ev.agents;
        emit('agents');
        kick(400);
      });
    }
    if (M.chat && hl.has('files.watch')) {
      hl.files
        .watch(function (paths) {
          if ((paths || []).some(function (p) {
            return String(p).indexOf(E.RUNS_DIR + '/') === 0;
          })) {
            emit('files');
            kick(300);
          }
        })
        .catch(function () {});
    }
    window.addEventListener('pagehide', function () {
      if (lease.mine) M.hl.storage.chat.set('driver', { holder: null, until: 0 }).catch(function () {});
    });
    try {
      registerTools();
    } catch (e) {
      console.error('workflows: tools', e);
    }
    kick(50);
  };

  root.WFModel = M;
})(typeof self !== 'undefined' ? self : this);
