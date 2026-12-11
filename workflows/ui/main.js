// The screens of «Воркфлоу»: the workflows (and the form that starts one), the editor of a workflow on its canvas, the
// step profiles, the runs of this chat and one run with its steps and results. The data and the driver are in model.js.
(function () {
  'use strict';

  const G = window.WFGraph;
  const E = window.WFEngine;
  const M = window.WFModel;
  const MD = window.WFMarkdown;
  const Canvas = window.WFCanvas;

  const COLORS = [
    ['gray', 'серый'],
    ['blue', 'синий'],
    ['teal', 'бирюзовый'],
    ['green', 'зелёный'],
    ['amber', 'янтарный'],
    ['orange', 'оранжевый'],
    ['red', 'красный'],
    ['pink', 'розовый'],
    ['violet', 'фиолетовый'],
  ];
  const STEP_WORDS = {
    pending: 'ждёт входов',
    starting: 'запускается',
    running: 'работает',
    waiting: 'ждёт вас',
    stalled: 'нет результата',
    succeeded: 'готово',
    failed: 'ошибка',
    cancelled: 'отменён',
  };
  const RUN_WORDS = { running: 'идёт', succeeded: 'готово', failed: 'ошибка', cancelled: 'остановлен' };
  const TOKENS_HELP = [
    ['{task}', 'задача прогона'],
    ['{inputs}', 'результаты входов этого шага, каждый под своим заголовком'],
    ['{all}', 'результаты всех готовых шагов'],
    ['{id шага}', 'результат одного шага, например {plan}'],
  ];

  let hl = null;
  const ui = { tab: 'workflows', screen: null, start: null, pendingRender: false };
  const rootEl = document.getElementById('root');
  const top = document.createElement('header');
  top.className = 'wf-top';
  const main = document.createElement('main');
  main.className = 'wf-main';

  // ------------------------------------------------------------------------------------------------ small things

  function h(tag, props) {
    const el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        const v = props[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'value') el.value = v;
        else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'open') el[k] = !!v;
        else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2).toLowerCase(), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (let i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(function (k) {
      append(el, k);
    });
    else el.append(kid instanceof Node ? kid : String(kid));
  }
  function btn(text, onClick, cls) {
    return h('button', { type: 'button', class: 'hl-btn hl-btn--sm' + (cls ? ' ' + cls : ''), onClick: onClick }, text);
  }
  function toast(text, tone) {
    if (hl) hl.ui.toast(String(text).slice(0, 500), tone ? { tone: tone } : undefined);
  }
  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }
  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }
  function firstLine(text, n) {
    const line = String(text || '').split('\n').find(function (l) {
      return l.trim();
    }) || '';
    return line.length > (n || 60) ? line.slice(0, (n || 60) - 1) + '…' : line;
  }
  function ago(ts) {
    const s = (Date.now() - ts) / 1000;
    if (s < 60) return 'только что';
    if (s < 3600) return Math.floor(s / 60) + ' мин назад';
    if (s < 86400) return Math.floor(s / 3600) + ' ч назад';
    return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  }
  function span(ms) {
    if (!(ms > 0)) return '';
    const m = Math.floor(ms / 60000);
    const s = Math.floor(ms / 1000) % 60;
    if (m >= 60) return Math.floor(m / 60) + ' ч ' + (m % 60) + ' мин';
    if (m) return m + ' мин' + (s && m < 10 ? ' ' + s + ' с' : '');
    return s + ' с';
  }
  function clock(ts) {
    return new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function colorOf(profileId) {
    const p = M.profileById(profileId);
    return p ? p.color || 'gray' : 'gray';
  }
  function chip(text, color, final) {
    return h('span', { class: 'wf-chip' + (final ? ' wf-chip--final' : ''), 'data-color': color || 'gray' }, h('span', { class: 'wf-dot' }), text);
  }
  function pill(status, words) {
    return h('span', { class: 'wf-pill wf-pill--' + status }, (words || STEP_WORDS)[status] || status);
  }
  function field(label, control, hint) {
    return h('label', { class: 'hl-field' }, h('span', { class: 'hl-label' }, label), control, hint ? h('span', { class: 'hl-hint' }, hint) : null);
  }
  function textInput(value, placeholder, onInput, max) {
    return h('input', {
      class: 'hl-input',
      type: 'text',
      value: value || '',
      placeholder: placeholder,
      maxlength: max || 80,
      onInput: function (e) {
        onInput(e.target.value);
      },
    });
  }
  function back(label, onClick) {
    return h('button', { type: 'button', class: 'hl-btn hl-btn--ghost hl-btn--sm wf-back', onClick: onClick }, '← ' + label);
  }
  function insertAt(area, text) {
    const a = area.selectionStart == null ? area.value.length : area.selectionStart;
    const b = area.selectionEnd == null ? a : area.selectionEnd;
    area.setRangeText(text, a, b, 'end');
    area.dispatchEvent(new Event('input'));
    area.focus();
  }
  function typingInMain() {
    const a = document.activeElement;
    return !!a && main.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type === 'text'));
  }

  // ------------------------------------------------------------------------------------------------ the frame

  function go(tab, screen) {
    ui.tab = tab;
    ui.screen = screen || null;
    renderTop();
    renderMain();
    window.scrollTo(0, 0);
  }

  async function leaveTo(tab, screen) {
    if (ui.screen && ui.screen.dirty && ui.screen.dirty()) {
      const ok = await hl.ui.confirm('Выйти без сохранения? Изменения пропадут.');
      if (!ok) return;
    }
    go(tab, screen);
  }

  function renderTop() {
    const active = M.activeRuns();
    const waiting = active.filter(function (r) {
      return E.attention(r).length;
    }).length;
    const tabs = h('div', { class: 'hl-seg', role: 'tablist', 'aria-label': 'Разделы' });
    [
      ['workflows', 'Воркфлоу'],
      ['profiles', 'Профили'],
      ['runs', 'Прогоны'],
    ].forEach(function (t) {
      const b = h(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-pressed': ui.tab === t[0] ? 'true' : 'false',
          onClick: function () {
            leaveTo(t[0], null);
          },
        },
        t[1],
      );
      if (t[0] === 'runs' && active.length) {
        b.append(
          h('span', { class: 'wf-count' + (waiting ? ' wf-count--warn' : ''), title: waiting ? 'Есть шаги, которые ждут вас' : 'Идут прогоны' }, String(active.length)),
        );
      }
      tabs.append(b);
    });
    const used = M.startsToday();
    top.replaceChildren(tabs, h('span', { class: 'hl-spacer' }));
    if (M.chat) {
      top.append(h('span', { class: 'hl-hint wf-day', title: 'Чаты шагов, запущенные приложением сегодня (лимит обновляется в 00:00 UTC)' }, 'сегодня ' + used + ' из ' + M.dayLimit));
    }
  }

  function renderMain() {
    ui.pendingRender = false;
    let screen;
    const sc = ui.screen;
    if (sc && sc.kind === 'wf') screen = workflowEditor(sc);
    else if (sc && sc.kind === 'profile') screen = profileEditor(sc);
    else if (sc && sc.kind === 'run') screen = runScreen(sc);
    else if (ui.tab === 'profiles') screen = profilesScreen();
    else if (ui.tab === 'runs') screen = runsScreen();
    else screen = workflowsScreen();
    if (screen) main.replaceChildren(screen);
  }

  /** The model changed: lists and the run follow it; an editor keeps what the person types. */
  function refresh(what) {
    if (what === 'agents' || what === 'driver') return;
    const sc = ui.screen;
    if (what === 'models' && sc && sc.onModels) {
      if (!typingInMain()) sc.onModels();
      return;
    }
    renderTop();
    if (!sc) {
      if (what === 'files') return;
      if (typingInMain()) {
        ui.pendingRender = true;
        return;
      }
      renderMain();
    } else if (sc.kind === 'run') {
      if (what === 'files') sc.texts.clear();
      renderMain();
    }
  }

  function chatNote() {
    if (!M.chat) {
      // In a chat's pane the chat is unknown only while the app is off there; a page of its own has no chat at all.
      const inPane = hl.context && hl.context.target === 'pane';
      return h(
        'div',
        { class: 'wf-note' },
        inPane
          ? 'Приложение выключено в этом чате. Включите его («+» в поле чата → «Приложение» → «Воркфлоу»), и прогоны можно будет запускать отсюда: шаги станут чатами под этим чатом, в его папке.'
          : 'Прогоны идут в чате: шаги становятся чатами под ним, в его папке. Включите «Воркфлоу» в чате нужной папки и откройте его в правой панели — там прогоны можно запускать и смотреть.',
      );
    }
    if (!hl.has('agents.run')) {
      return h('div', { class: 'wf-note wf-note--warn' }, 'Приложению не дан запуск агентов (agents.run): прогоны не начнутся. Проверьте его права в «О приложении».');
    }
    return null;
  }

  // ------------------------------------------------------------------------------------------------ the model of a step

  /**
   * The choice of the agent and model: the machine's agent CLIs with their models, and the effort when the model takes
   * one. value is the kept choice (null: the first option, inherit); onChange gets the new choice, null for inherit.
   */
  function agentPicker(value, inherit, onChange) {
    const cur = E.cleanAgent(value);
    const can = M.canChooseModels() && !!M.models;
    const key = function (a) {
      return a.provider + '|' + (a.model || '');
    };
    const sel = h('select', { class: 'hl-input wf-agent__model', 'aria-label': 'Модель', disabled: !can });
    sel.append(h('option', { value: '' }, inherit));
    const known = new Set(['']);
    if (can) {
      M.models.agents.forEach(function (ag) {
        const ready = ag.status === 'ready';
        const note = ready ? '' : ag.status === 'login-required' ? ' — не вошёл в аккаунт' : ' — не установлен';
        const group = h('optgroup', { label: M.providerLabel(ag.provider) + note, disabled: !ready });
        group.append(h('option', { value: ag.provider + '|' }, M.providerLabel(ag.provider) + ': модель по умолчанию'));
        known.add(ag.provider + '|');
        ag.models.forEach(function (m) {
          group.append(h('option', { value: ag.provider + '|' + m.id, title: m.hint || null }, m.label || m.id));
          known.add(ag.provider + '|' + m.id);
        });
        sel.append(group);
      });
    }
    if (cur && !known.has(key(cur))) {
      sel.append(h('option', { value: key(cur) }, M.agentLabel(cur, true) + (can ? ' — нет на этой машине' : '')));
    }
    sel.value = cur ? key(cur) : '';
    sel.addEventListener('change', function () {
      if (!sel.value) return onChange(null);
      const at = sel.value.indexOf('|');
      const model = sel.value.slice(at + 1);
      onChange(model ? { provider: sel.value.slice(0, at), model: model } : { provider: sel.value.slice(0, at) });
    });
    const box = h('div', { class: 'wf-agent' }, sel);
    const m = cur && cur.model ? M.modelOf(cur) : null;
    if (can && m && m.efforts.length) {
      const eff = h('select', { class: 'hl-input wf-agent__effort', 'aria-label': 'Усилие' });
      eff.append(h('option', { value: '' }, 'Усилие по умолчанию' + (m.defaultEffort ? ' (' + M.effortLabel(m.defaultEffort) + ')' : '')));
      m.efforts.forEach(function (e) {
        eff.append(h('option', { value: e }, 'Усилие: ' + M.effortLabel(e)));
      });
      if (cur.effort && m.efforts.indexOf(cur.effort) < 0) eff.append(h('option', { value: cur.effort }, 'Усилие: ' + M.effortLabel(cur.effort)));
      eff.value = cur.effort || '';
      eff.addEventListener('change', function () {
        const next = { provider: cur.provider, model: cur.model };
        if (eff.value) next.effort = eff.value;
        onChange(next);
      });
      box.append(eff);
    }
    if (!M.canChooseModels()) {
      box.append(h('span', { class: 'hl-hint' }, 'Этот harnessly не запускает шаги на других моделях (нужен хост с agents.models): все шаги идут на агенте чата с моделью по умолчанию.'));
    } else {
      const issue = M.agentIssue(cur);
      if (issue) box.append(h('span', { class: 'hl-danger wf-small' }, issue + ': шаг не запустится.'));
    }
    return box;
  }

  /** What the person should know before a start about the models of its steps. */
  function agentNotes(wf) {
    const chosen = wf.nodes.filter(function (n) {
      return E.stepAgent(n, M.profileById(n.profile));
    });
    if (!chosen.length) return [];
    if (!M.canChooseModels()) {
      return ['У шагов выбраны модели, но этот harnessly не запускает шаги на них: все шаги пойдут на агенте чата с моделью по умолчанию.'];
    }
    return chosen
      .map(function (n) {
        const issue = M.agentIssue(E.stepAgent(n, M.profileById(n.profile)));
        return issue ? 'Шаг «' + n.label + '»: ' + issue + '. Он не запустится.' : null;
      })
      .filter(Boolean);
  }

  /** The profile of a step with the model it runs on, for the canvas and the lists. */
  function profileLine(name, agent) {
    const model = M.agentLabel(agent, true);
    return model ? name + ' · ' + model : name;
  }

  // ------------------------------------------------------------------------------------------------ workflows

  function flowLine(nodes) {
    const line = h('div', { class: 'wf-flow' });
    G.columns(nodes).forEach(function (col, i) {
      if (i) line.append(h('span', { class: 'wf-flow__arrow', 'aria-hidden': 'true' }, '→'));
      const group = h('span', { class: 'wf-flow__col' });
      col.forEach(function (n) {
        group.append(chip(n.label, colorOf(n.profile), n.final));
      });
      line.append(group);
    });
    return line;
  }

  function workflowsScreen() {
    const box = h(
      'section',
      { class: 'wf-screen' },
      h('div', { class: 'wf-head' }, h('h1', { class: 'hl-title' }, 'Воркфлоу'), h('span', { class: 'hl-spacer' }), btn('Новый', function () {
        openWorkflow(null);
      }, 'hl-btn--primary')),
      h('p', { class: 'hl-hint wf-lead' }, 'Схема из шагов: каждый шаг делает отдельный агент со своей ролью, шаги без общих входов идут параллельно, результат каждого передаётся дальше.'),
      chatNote(),
    );
    if (!M.workflows.length) {
      box.append(
        h(
          'div',
          { class: 'hl-empty' },
          h('p', { class: 'hl-text' }, 'Воркфлоу пока нет.'),
          h('div', { class: 'wf-center' }, btn('Создать', function () {
            openWorkflow(null);
          }), btn('Добавить примеры', addSamples, 'hl-btn--ghost')),
        ),
      );
      return box;
    }
    const list = h('div', { class: 'hl-stack' });
    M.workflows.forEach(function (wf) {
      list.append(workflowCard(wf));
    });
    box.append(list);
    return box;
  }

  function workflowCard(wf) {
    const problems = M.workflowProblems(wf);
    const can = !problems.length && M.canRun();
    return h(
      'article',
      { class: 'hl-card wf-card' },
      h('div', { class: 'wf-card__head' }, h('h2', { class: 'hl-h wf-card__name' }, wf.name), h('code', { class: 'wf-slug', title: 'Короткое имя: по нему воркфлоу запускает агент' }, wf.slug)),
      wf.description ? h('p', { class: 'hl-muted wf-card__desc' }, wf.description) : null,
      flowLine(wf.nodes),
      problems.length ? h('p', { class: 'hl-danger wf-small' }, problems[0]) : null,
      h(
        'div',
        { class: 'hl-row wf-card__actions' },
        h('button', { type: 'button', class: 'hl-btn hl-btn--primary hl-btn--sm', disabled: !can, onClick: function () {
          openStart(wf.id);
        } }, 'Запустить'),
        btn('Изменить', function () {
          openWorkflow(wf.id);
        }),
        btn('Копия', function () {
          copyWorkflow(wf);
        }, 'hl-btn--ghost'),
        btn('Удалить', function () {
          removeWorkflow(wf);
        }, 'hl-btn--ghost wf-danger'),
      ),
      ui.start && ui.start.wfId === wf.id ? startForm(wf) : null,
    );
  }

  function openStart(wfId) {
    ui.start = { wfId: wfId, task: '', notify: false, busy: false, error: null, focus: true };
    renderMain();
  }

  function startForm(wf) {
    const st = ui.start;
    const n = wf.nodes.length;
    const left = M.startsLeft();
    const area = h('textarea', {
      class: 'hl-input wf-task',
      rows: 4,
      maxlength: E.MAX_TASK,
      placeholder: 'Что сделать: цель, где, какие ограничения. Шаги получат этот текст как {task}.',
      value: st.task,
      onInput: function (e) {
        st.task = e.target.value;
        if (st.error && errorLine.parentNode) {
          st.error = null;
          errorLine.remove();
        }
      },
      onKeydown: function (e) {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          submitStart(wf);
        }
      },
    });
    const errorLine = h('p', { class: 'hl-danger wf-small', role: 'alert' }, st.error || '');
    if (st.focus) {
      st.focus = false;
      setTimeout(function () {
        area.focus();
      }, 0);
    }
    return h(
      'form',
      {
        class: 'wf-start',
        onSubmit: function (e) {
          e.preventDefault();
          submitStart(wf);
        },
      },
      field('Задача прогона', area),
      h(
        'label',
        { class: 'wf-check' },
        h('input', {
          type: 'checkbox',
          checked: st.notify,
          onChange: function (e) {
            st.notify = e.target.checked;
          },
        }),
        h('span', null, 'Сообщить агенту этого чата, когда прогон закончится'),
      ),
      h(
        'p',
        { class: 'hl-hint' },
        n + ' ' + plural(n, 'шаг', 'шага', 'шагов') + ' — столько же чатов. Сегодня запущено ' + M.startsToday() + ' из ' + M.dayLimit + '.' +
          (n > left ? ' На все шаги лимита сегодня не хватит.' : ''),
      ),
      agentNotes(wf).map(function (note) {
        return h('p', { class: 'wf-attn wf-small' }, note);
      }),
      st.error ? errorLine : null,
      h(
        'div',
        { class: 'hl-row' },
        h('button', { type: 'submit', class: 'hl-btn hl-btn--primary', disabled: st.busy }, st.busy ? 'Запускаю…' : 'Запустить'),
        h('button', { type: 'button', class: 'hl-btn hl-btn--ghost', onClick: function () {
          ui.start = null;
          renderMain();
        } }, 'Отмена'),
        h('span', { class: 'hl-hint wf-keys' }, 'Ctrl+Enter'),
      ),
    );
  }

  async function submitStart(wf) {
    const st = ui.start;
    if (!st || st.busy) return;
    if (!st.task.trim()) {
      st.error = 'Опишите задачу';
      st.focus = true;
      renderMain();
      return;
    }
    st.busy = true;
    st.error = null;
    renderMain();
    try {
      const run = await M.startRun({ workflow: wf, task: st.task, notifyChat: st.notify, startedBy: 'person' });
      ui.start = null;
      openRun(run.id);
    } catch (e) {
      st.busy = false;
      st.error = M.words(e);
      renderMain();
    }
  }

  async function addSamples() {
    try {
      await M.addSamples();
      toast('Примеры добавлены', 'success');
    } catch (e) {
      toast(M.words(e), 'error');
    }
  }

  async function copyWorkflow(wf) {
    const taken = new Set(
      M.workflows.map(function (w) {
        return w.slug;
      }),
    );
    let slug = (wf.slug + '-copy').slice(0, 40);
    for (let i = 2; taken.has(slug); i++) slug = (wf.slug.slice(0, 34) + '-copy-' + i).slice(0, 40);
    const copy = Object.assign(clone(wf), { id: null, slug: slug, name: (wf.name + ' (копия)').slice(0, 80) });
    try {
      await M.saveWorkflow(copy);
      toast('Копия сохранена', 'success');
    } catch (e) {
      toast(M.words(e), 'error');
    }
  }

  async function removeWorkflow(wf) {
    if (!(await hl.ui.confirm('Удалить воркфлоу «' + wf.name + '»? Прогоны, которые уже идут, продолжатся.'))) return;
    try {
      await M.deleteWorkflow(wf.id);
      if (ui.start && ui.start.wfId === wf.id) ui.start = null;
    } catch (e) {
      toast(M.words(e), 'error');
    }
  }

  // ------------------------------------------------------------------------------------------------ the editor of a workflow

  function openWorkflow(id) {
    M.loadModels();
    const wf = id ? M.workflowById(id) : null;
    const draft = wf ? clone(wf) : { id: null, slug: '', name: '', description: '', nodes: [] };
    if (!wf && M.profiles.length) {
      const p = M.profiles[0];
      draft.nodes.push({ id: G.uniqueId(p.name, new Set()), label: p.name, profile: p.id, prompt: '{task}', inputs: [], final: false, position: null });
    }
    go('workflows', {
      kind: 'wf',
      draft: draft,
      base: null,
      selected: draft.nodes.length === 1 ? draft.nodes[0].id : null,
      slugTouched: !!wf,
      isNew: !wf,
      autoIds: new Set(wf ? [] : draft.nodes.map(function (n) {
        return n.id;
      })),
    });
  }

  function workflowEditor(sc) {
    const d = sc.draft;
    const node = function (id) {
      return d.nodes.find(function (n) {
        return n.id === id;
      });
    };

    const title = h('h1', { class: 'hl-title wf-bar__title' }, d.name || 'Новый воркфлоу');
    const save = h('button', { type: 'button', class: 'hl-btn hl-btn--primary hl-btn--sm', onClick: saveIt }, 'Сохранить');
    const bar = h('div', { class: 'wf-bar' }, back('Воркфлоу', function () {
      leaveTo('workflows', null);
    }), title, h('span', { class: 'hl-spacer' }), save);

    const slug = textInput(d.slug, 'feature', function (v) {
      d.slug = v.trim();
      sc.slugTouched = true;
      changed();
    }, 40);
    slug.spellcheck = false;
    slug.classList.add('wf-mono');
    const name = textInput(d.name, 'Например: фича от плана до ревью', function (v) {
      d.name = v;
      if (!sc.slugTouched) {
        d.slug = G.slugify(v);
        slug.value = d.slug;
      }
      title.textContent = v.trim() || 'Новый воркфлоу';
      changed();
    });
    const desc = textInput(d.description, 'Что он делает, одной строкой', function (v) {
      d.description = v;
      changed();
    }, 300);
    const form = h(
      'div',
      { class: 'wf-form' },
      field('Название', name),
      field('Короткое имя', slug, 'Латиница, цифры и дефис: по нему воркфлоу запускает агент'),
      field('Описание', desc),
    );

    // the toolbar: a step of a profile, the layout
    const picker = h('div', { class: 'wf-picker hl-pop', role: 'menu', hidden: true });
    const addBtn = h('button', { type: 'button', class: 'hl-btn hl-btn--sm', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onClick: function () {
      togglePicker(picker.hidden);
    } }, '+ Шаг');
    const count = h('span', { class: 'hl-hint' });
    const toolbar = h(
      'div',
      { class: 'wf-toolbar' },
      h('div', { class: 'wf-picker-wrap' }, addBtn, picker),
      btn('Разложить', relayout, 'hl-btn--ghost'),
      h('span', { class: 'hl-spacer' }),
      count,
    );
    function togglePicker(open) {
      picker.hidden = !open;
      addBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (!open) return;
      picker.replaceChildren();
      if (!M.profiles.length) picker.append(h('p', { class: 'hl-hint wf-picker__empty' }, 'Сначала создайте профиль на вкладке «Профили».'));
      M.profiles.forEach(function (p) {
        picker.append(
          h(
            'button',
            { type: 'button', role: 'menuitem', class: 'wf-picker__item', 'data-color': p.color || 'gray', onClick: function () {
              togglePicker(false);
              addStep(p.id, sc.selected);
            } },
            h('span', { class: 'wf-dot' }),
            h('span', { class: 'wf-picker__name' }, p.name),
            p.description ? h('span', { class: 'hl-hint wf-picker__desc' }, p.description) : null,
          ),
        );
      });
      const first = picker.querySelector('button');
      if (first) first.focus();
    }
    picker.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        togglePicker(false);
        addBtn.focus();
      }
    });
    document.addEventListener(
      'pointerdown',
      function close(e) {
        if (!document.body.contains(picker)) return document.removeEventListener('pointerdown', close, true);
        if (!picker.hidden && !picker.contains(e.target) && e.target !== addBtn) togglePicker(false);
      },
      true,
    );

    const canvasHost = h('div', { class: 'wf-canvas-host' });
    const insp = h('aside', { class: 'wf-inspector', 'aria-label': 'Выбранный шаг' });
    const problemsBox = h('div', { class: 'wf-problems', role: 'status' });
    const box = h('section', { class: 'wf-screen wf-editor' }, bar, form, toolbar, h('div', { class: 'wf-split' }, canvasHost, insp), problemsBox);

    const canvas = new Canvas(canvasHost, {
      editable: true,
      hint: 'Тяните от правой точки шага на другой шаг, чтобы передать ему результат. Ctrl + колесо — масштаб, Delete — удалить выбранное.',
      describe: function (n) {
        const p = M.profileById(n.profile);
        return {
          profile: p ? profileLine(p.name, E.stepAgent(n, p)) : 'нет профиля',
          color: p ? p.color : 'gray',
          sub: firstLine(n.prompt, 40),
          final: n.final,
        };
      },
      onSelect: function (id) {
        sc.selected = id;
        drawInspector();
      },
      onMove: function (id, pos) {
        node(id).position = pos;
        changed();
      },
      onConnect: function (source, target) {
        connect(source, target);
      },
      onAddAfter: function (id) {
        addStep(node(id).profile, id);
      },
      onDeleteNode: function (id) {
        deleteStep(id);
      },
      onDeleteEdge: function (source, target) {
        node(target).inputs = node(target).inputs.filter(function (i) {
          return i !== source;
        });
        changed();
        drawInspector();
      },
    });

    /** Gives every step the place it stands in now, so that a change of the graph does not move the others. */
    function freeze() {
      d.nodes.forEach(function (n) {
        const p = canvas.pos.get(n.id);
        if (!n.position && p) n.position = { x: Math.round(p.x), y: Math.round(p.y) };
      });
    }
    function connect(source, target) {
      freeze();
      try {
        const next = G.connectGraph(d.nodes, { source: source, target: target });
        next.forEach(function (m) {
          node(m.id).inputs = m.inputs;
        });
        changed();
        drawInspector();
        return true;
      } catch (e) {
        toast(e.message, 'warning');
        return false;
      }
    }
    function addStep(profileId, after) {
      if (d.nodes.length >= G.MAX_NODES) return toast('Шагов может быть не больше ' + G.MAX_NODES, 'warning');
      freeze();
      const p = M.profileById(profileId) || M.profiles[0];
      const id = G.uniqueId(p ? p.name : 'step', new Set(d.nodes.map(function (n) {
        return n.id;
      })));
      const W = Canvas.W;
      const H = Canvas.H;
      let position;
      if (after && canvas.pos.get(after)) {
        const a = canvas.pos.get(after);
        const x = a.x + W + 72;
        let y = a.y;
        while (d.nodes.some(function (m) {
          return m.position && Math.abs(m.position.x - x) < W && Math.abs(m.position.y - y) < H + 8;
        })) y += H + 36;
        position = { x: x, y: y };
      } else {
        const ys = d.nodes.map(function (m) {
          return m.position ? m.position.y : 0;
        });
        position = { x: 24, y: ys.length ? Math.max.apply(null, ys) + H + 36 : 24 };
      }
      sc.autoIds.add(id);
      d.nodes.push({
        id: id,
        label: p ? p.name : 'Шаг',
        profile: p ? p.id : '',
        prompt: after ? '{task}\n\nНа входе:\n{inputs}' : '{task}',
        inputs: after ? [after] : [],
        final: false,
        position: position,
      });
      sc.selected = id;
      changed();
      canvas.select(id, true);
      canvas.reveal(id);
      drawInspector();
    }
    function deleteStep(id) {
      freeze();
      d.nodes = d.nodes.filter(function (n) {
        return n.id !== id;
      });
      d.nodes.forEach(function (n) {
        n.inputs = n.inputs.filter(function (i) {
          return i !== id;
        });
      });
      if (sc.selected === id) sc.selected = null;
      changed();
      drawInspector();
      canvas.root.focus({ preventScroll: true });
    }
    function duplicate(id) {
      if (d.nodes.length >= G.MAX_NODES) return toast('Шагов может быть не больше ' + G.MAX_NODES, 'warning');
      freeze();
      const n = node(id);
      const copy = clone(n);
      copy.id = G.uniqueId(n.id, new Set(d.nodes.map(function (m) {
        return m.id;
      })));
      copy.label = (n.label + ' (копия)').slice(0, 80);
      sc.autoIds.add(copy.id);
      copy.final = false;
      copy.position = { x: n.position.x + 24, y: n.position.y + Canvas.H + 36 };
      d.nodes.push(copy);
      sc.selected = copy.id;
      changed();
      canvas.select(copy.id, true);
      canvas.reveal(copy.id);
      drawInspector();
    }
    /** Gives a step another id: the inputs and the {id} placeholders of the other steps follow it. */
    function reid(n, next) {
      const old = n.id;
      const pattern = new RegExp('\\{' + old + '\\}', 'g');
      d.nodes.forEach(function (m) {
        m.inputs = m.inputs.map(function (i) {
          return i === old ? next : i;
        });
        m.prompt = m.prompt.replace(pattern, '{' + next + '}');
      });
      n.id = next;
      if (sc.autoIds.delete(old)) sc.autoIds.add(next);
      if (sc.selected === old) sc.selected = next;
    }
    function rename(n, next) {
      next = next.trim();
      if (next === n.id) return true;
      if (!G.NODE_ID_RE.test(next)) {
        toast('id шага: латиница в нижнем регистре, цифры, «_» и «-», до 32 знаков', 'warning');
        return false;
      }
      if (node(next)) {
        toast('Шаг с id «' + next + '» уже есть', 'warning');
        return false;
      }
      reid(n, next);
      sc.autoIds.delete(next);
      changed();
      canvas.select(next, true);
      drawInspector();
      return true;
    }
    function relayout() {
      d.nodes.forEach(function (n) {
        n.position = null;
      });
      canvas.setNodes(d.nodes);
      freeze();
      canvas.fit(true);
      changed();
    }

    function dirty() {
      return JSON.stringify(d) !== sc.base;
    }
    sc.dirty = dirty;
    function changed() {
      canvas.setNodes(d.nodes);
      count.textContent = d.nodes.length + ' ' + plural(d.nodes.length, 'шаг', 'шага', 'шагов');
      drawProblems();
      save.disabled = !dirty();
    }
    function drawProblems() {
      const problems = M.workflowProblems(d);
      problemsBox.replaceChildren();
      if (!problems.length) return;
      problemsBox.append(
        h('p', { class: 'hl-label' }, 'Чтобы сохранить, поправьте:'),
        h(
          'ul',
          { class: 'wf-problems__list' },
          problems.slice(0, 6).map(function (p) {
            return h('li', null, p);
          }),
        ),
      );
    }

    function drawInspector() {
      insp.replaceChildren();
      const n = sc.selected ? node(sc.selected) : null;
      if (!n) {
        insp.append(
          h('p', { class: 'hl-hint' }, d.nodes.length ? 'Выберите шаг на схеме, чтобы изменить его.' : 'Добавьте первый шаг кнопкой «+ Шаг».'),
          h('h2', { class: 'hl-h wf-insp__h' }, 'Подстановки в промпте'),
          h(
            'dl',
            { class: 'wf-help' },
            TOKENS_HELP.map(function (t) {
              return [h('dt', null, h('code', null, t[0])), h('dd', null, t[1])];
            }),
          ),
          h('p', { class: 'hl-hint' }, 'Итог прогона — результат шагов, отмеченных «итоговый», а если таких нет — шагов, от которых никто не берёт вход.'),
        );
        return;
      }
      const label = textInput(n.label, 'Название шага', function (v) {
        n.label = v;
        if (sc.autoIds.has(n.id) && v.trim()) {
          // A step made here takes its id from its name until the person sets the id.
          const taken = new Set(
            d.nodes
              .filter(function (m) {
                return m !== n;
              })
              .map(function (m) {
                return m.id;
              }),
          );
          const next = G.uniqueId(v, taken);
          if (next !== n.id) {
            reid(n, next);
            idInput.value = next;
            idHint.textContent = 'По нему шаг подставляется как {' + next + '}';
          }
        }
        changed();
      });
      const profiles = h('div', { class: 'wf-choices', role: 'radiogroup', 'aria-label': 'Профиль шага' });
      M.profiles.forEach(function (p) {
        profiles.append(
          h(
            'button',
            { type: 'button', role: 'radio', 'aria-checked': n.profile === p.id ? 'true' : 'false', class: 'wf-choice', 'data-color': p.color || 'gray', title: p.description || p.name, onClick: function () {
              n.profile = p.id;
              changed();
              drawInspector();
            } },
            h('span', { class: 'wf-dot' }),
            p.name,
          ),
        );
      });
      const prof = M.profileById(n.profile);
      const model = agentPicker(
        n.agent,
        'Как в профиле: ' + (M.agentLabel(prof && prof.agent) || 'агент чата, модель по умолчанию'),
        function (a) {
          if (a) n.agent = a;
          else delete n.agent;
          changed();
          drawInspector();
        },
      );
      const prompt = h('textarea', {
        class: 'hl-input wf-prompt',
        rows: 7,
        maxlength: E.MAX_STEP_PROMPT,
        value: n.prompt,
        spellcheck: 'true',
        onInput: function (e) {
          n.prompt = e.target.value;
          changed();
        },
      });
      const tokens = ['{task}', '{inputs}', '{all}'].concat(
        d.nodes
          .filter(function (m) {
            return m.id !== n.id;
          })
          .map(function (m) {
            return '{' + m.id + '}';
          }),
      );
      const others = d.nodes.filter(function (m) {
        return m.id !== n.id;
      });
      const inputs = h('fieldset', { class: 'wf-inputs' }, h('legend', { class: 'hl-label' }, 'Берёт результат у'));
      if (!others.length) inputs.append(h('p', { class: 'hl-hint' }, 'Других шагов нет.'));
      others.forEach(function (m) {
        const cb = h('input', {
          type: 'checkbox',
          checked: n.inputs.indexOf(m.id) >= 0,
          onChange: function (e) {
            if (e.target.checked) {
              if (!connect(m.id, n.id)) e.target.checked = false;
            } else {
              n.inputs = n.inputs.filter(function (i) {
                return i !== m.id;
              });
              changed();
            }
          },
        });
        inputs.append(h('label', { class: 'wf-check' }, cb, chip(m.label || m.id, colorOf(m.profile))));
      });
      const final = h('input', {
        type: 'checkbox',
        checked: n.final,
        onChange: function (e) {
          n.final = e.target.checked;
          changed();
        },
      });
      const idHint = h('span', { class: 'hl-hint' }, 'По нему шаг подставляется как {' + n.id + '}');
      const idInput = h('input', {
        class: 'hl-input wf-mono',
        type: 'text',
        value: n.id,
        maxlength: 32,
        spellcheck: 'false',
        onChange: function (e) {
          if (!rename(n, e.target.value)) e.target.value = n.id;
        },
      });
      insp.append(
        h('h2', { class: 'hl-h wf-insp__h' }, 'Шаг'),
        field('Название', label),
        h('div', { class: 'hl-field' }, h('span', { class: 'hl-label' }, 'Профиль'), profiles),
        h('div', { class: 'hl-field' }, h('span', { class: 'hl-label' }, 'Модель'), model),
        field('Промпт шага', prompt),
        h(
          'div',
          { class: 'wf-tokens', 'aria-label': 'Вставить подстановку' },
          tokens.map(function (t) {
            return h('button', { type: 'button', class: 'wf-token', onClick: function () {
              insertAt(prompt, t);
            } }, t);
          }),
        ),
        inputs,
        h('label', { class: 'wf-check' }, final, h('span', null, 'Итоговый: его результат — итог прогона')),
        h('label', { class: 'hl-field' }, h('span', { class: 'hl-label' }, 'id'), idInput, idHint),
        h('div', { class: 'hl-row wf-insp__actions' }, btn('Дублировать', function () {
          duplicate(n.id);
        }, 'hl-btn--ghost'), btn('Удалить шаг', function () {
          deleteStep(n.id);
        }, 'hl-btn--ghost wf-danger')),
      );
    }

    async function saveIt() {
      freeze();
      const problems = M.workflowProblems(d);
      if (problems.length) {
        drawProblems();
        toast(problems[0], 'warning');
        return;
      }
      save.disabled = true;
      try {
        const saved = await M.saveWorkflow(d);
        d.id = saved.id;
        sc.isNew = false;
        sc.base = JSON.stringify(d);
        toast('Воркфлоу сохранён', 'success');
      } catch (e) {
        toast(M.words(e), 'error');
      }
      save.disabled = !dirty();
    }

    sc.onModels = function () {
      canvas.setNodes(d.nodes);
      drawInspector();
    };
    canvas.setNodes(d.nodes);
    if (sc.selected) canvas.select(sc.selected, true);
    setTimeout(function () {
      // the canvas has its size once it is in the page
      canvas.setNodes(d.nodes);
      if (sc.base == null) {
        freeze();
        sc.base = JSON.stringify(d);
      }
      changed();
    }, 0);
    count.textContent = d.nodes.length + ' ' + plural(d.nodes.length, 'шаг', 'шага', 'шагов');
    drawInspector();
    drawProblems();
    save.disabled = true;
    return box;
  }

  // ------------------------------------------------------------------------------------------------ profiles

  function profilesScreen() {
    const box = h(
      'section',
      { class: 'wf-screen' },
      h('div', { class: 'wf-head' }, h('h1', { class: 'hl-title' }, 'Профили шагов'), h('span', { class: 'hl-spacer' }), btn('Новый', function () {
        openProfile(null);
      }, 'hl-btn--primary')),
      h('p', { class: 'hl-hint wf-lead' }, 'Роль агента шага. Инструкции профиля идут в начале сообщения шага, перед его промптом.'),
    );
    if (!M.profiles.length) {
      box.append(h('div', { class: 'hl-empty' }, h('p', { class: 'hl-text' }, 'Профилей пока нет.'), h('div', { class: 'wf-center' }, btn('Создать', function () {
        openProfile(null);
      }), btn('Добавить примеры', addSamples, 'hl-btn--ghost'))));
      return box;
    }
    const list = h('div', { class: 'hl-stack' });
    M.profiles.forEach(function (p) {
      const users = M.workflowsUsing(p.id);
      list.append(
        h(
          'article',
          { class: 'hl-card wf-card' },
          h(
            'div',
            { class: 'wf-card__head' },
            chip(p.name, p.color),
            p.agent ? h('span', { class: 'hl-hint', title: 'Модель шагов с этим профилем' }, M.agentLabel(p.agent)) : null,
            h('span', { class: 'hl-spacer' }),
            h('span', { class: 'hl-hint' }, users.length ? 'в ' + users.length + ' ' + plural(users.length, 'воркфлоу', 'воркфлоу', 'воркфлоу') : 'не используется'),
          ),
          p.description ? h('p', { class: 'hl-muted wf-card__desc' }, p.description) : null,
          h('p', { class: 'wf-card__excerpt' }, firstLine(p.instructions, 140)),
          h('div', { class: 'hl-row wf-card__actions' }, btn('Изменить', function () {
            openProfile(p.id);
          }), btn('Копия', function () {
            copyProfile(p);
          }, 'hl-btn--ghost'), btn('Удалить', function () {
            removeProfile(p);
          }, 'hl-btn--ghost wf-danger')),
        ),
      );
    });
    box.append(list);
    return box;
  }

  async function copyProfile(p) {
    try {
      await M.saveProfile(Object.assign(clone(p), { id: null, name: (p.name + ' (копия)').slice(0, 80) }));
      toast('Копия сохранена', 'success');
    } catch (e) {
      toast(M.words(e), 'error');
    }
  }

  async function removeProfile(p) {
    if (M.workflowsUsing(p.id).length) {
      toast('Профиль «' + p.name + '» нужен воркфлоу: сначала замените его в их шагах', 'warning');
      return;
    }
    if (!(await hl.ui.confirm('Удалить профиль «' + p.name + '»?'))) return;
    try {
      await M.deleteProfile(p.id);
    } catch (e) {
      toast(M.words(e), 'error');
    }
  }

  function openProfile(id) {
    M.loadModels();
    const p = id ? M.profileById(id) : null;
    const draft = p ? clone(p) : { id: null, name: '', color: 'blue', description: '', instructions: '', agent: null };
    go('profiles', { kind: 'profile', draft: draft, base: JSON.stringify(draft) });
  }

  function profileEditor(sc) {
    const d = sc.draft;
    sc.dirty = function () {
      return JSON.stringify(d) !== sc.base;
    };
    const title = h('h1', { class: 'hl-title wf-bar__title' }, d.name || 'Новый профиль');
    const save = h('button', { type: 'button', class: 'hl-btn hl-btn--primary hl-btn--sm', disabled: true, onClick: saveIt }, 'Сохранить');
    const problemsBox = h('p', { class: 'hl-danger wf-small', role: 'status' });
    function changed() {
      save.disabled = !sc.dirty();
      const problems = E.profileProblems(d);
      problemsBox.textContent = sc.dirty() && problems.length ? problems.join(' · ') : '';
    }
    const colors = h('div', { class: 'wf-choices', role: 'radiogroup', 'aria-label': 'Цвет' });
    function drawColors() {
      colors.replaceChildren();
      COLORS.forEach(function (c) {
        colors.append(
          h(
            'button',
            { type: 'button', role: 'radio', class: 'wf-swatch', 'data-color': c[0], 'aria-checked': d.color === c[0] ? 'true' : 'false', 'aria-label': c[1], title: c[1], onClick: function () {
              d.color = c[0];
              drawColors();
              changed();
            } },
            h('span', { class: 'wf-dot' }),
          ),
        );
      });
    }
    drawColors();
    const agentBox = h('div', { class: 'hl-field' });
    function drawAgent() {
      agentBox.replaceChildren(
        h('span', { class: 'hl-label' }, 'Модель'),
        agentPicker(d.agent, 'Как у чата: его агент, модель по умолчанию', function (a) {
          d.agent = a;
          drawAgent();
          changed();
        }),
        h('span', { class: 'hl-hint' }, 'Для всех шагов с этим профилем; шаг может выбрать свою в редакторе воркфлоу.'),
      );
    }
    drawAgent();
    sc.onModels = drawAgent;
    const instructions = h('textarea', {
      class: 'hl-input wf-instructions',
      rows: 14,
      maxlength: E.MAX_INSTRUCTIONS,
      value: d.instructions,
      placeholder: 'Ты — … Что делаешь, как проверяешь, каким должен быть ответ.',
      onInput: function (e) {
        d.instructions = e.target.value;
        changed();
      },
    });
    async function saveIt() {
      const problems = E.profileProblems(d);
      if (problems.length) {
        problemsBox.textContent = problems.join(' · ');
        return;
      }
      save.disabled = true;
      try {
        const saved = await M.saveProfile(d);
        d.id = saved.id;
        sc.base = JSON.stringify(d);
        toast('Профиль сохранён', 'success');
      } catch (e) {
        toast(M.words(e), 'error');
      }
      changed();
    }
    return h(
      'section',
      { class: 'wf-screen wf-editor' },
      h('div', { class: 'wf-bar' }, back('Профили', function () {
        leaveTo('profiles', null);
      }), title, h('span', { class: 'hl-spacer' }), save),
      h(
        'div',
        { class: 'wf-form wf-form--profile' },
        field('Название', textInput(d.name, 'Например: Ревьюер', function (v) {
          d.name = v;
          title.textContent = v.trim() || 'Новый профиль';
          changed();
        })),
        h('div', { class: 'hl-field' }, h('span', { class: 'hl-label' }, 'Цвет на схеме'), colors),
        field('Описание', textInput(d.description, 'Чем занят, одной строкой', function (v) {
          d.description = v;
          changed();
        }, 300)),
        agentBox,
        field('Инструкции', instructions, 'Идут первыми в сообщении каждого шага с этим профилем.'),
        problemsBox,
      ),
    );
  }

  // ------------------------------------------------------------------------------------------------ runs

  function runsScreen() {
    const box = h('section', { class: 'wf-screen' }, h('div', { class: 'wf-head' }, h('h1', { class: 'hl-title' }, 'Прогоны')), chatNote());
    if (!M.chat) return box;
    const runs = M.runList();
    if (!runs.length) {
      box.append(h('div', { class: 'hl-empty' }, 'Прогонов в этом чате ещё не было. Запустите воркфлоу на вкладке «Воркфлоу».'));
      return box;
    }
    const list = h('div', { class: 'hl-stack' });
    runs.forEach(function (r) {
      list.append(runCard(r));
    });
    box.append(list, h('p', { class: 'hl-hint' }, 'Хранятся последние ' + 15 + ' прогонов этого чата; файлы — в .workflows/runs/.'));
    return box;
  }

  function attentionText(a) {
    if (a.step.status === 'waiting') return '«' + a.label + '» ждёт вас в своём чате';
    if (a.step.reason === 'timeout') return '«' + a.label + '» идёт дольше тайм-аута';
    if (a.step.reason === 'missing') return 'Чат шага «' + a.label + '» не появился';
    return '«' + a.label + '» закончил без файла с результатом';
  }

  function runCard(r) {
    const done = r.order.filter(function (id) {
      return r.steps[id].status === 'succeeded';
    }).length;
    const att = r.status === 'running' ? E.attention(r) : [];
    const open = function () {
      openRun(r.id);
    };
    return h(
      'article',
      {
        class: 'hl-card wf-run',
        tabindex: '0',
        role: 'button',
        'aria-label': r.workflowName + ', ' + RUN_WORDS[r.status],
        onClick: open,
        onKeydown: function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            open();
          }
        },
      },
      h('div', { class: 'wf-run__head' }, pill(r.status, RUN_WORDS), h('span', { class: 'wf-run__name' }, r.workflowName), h('span', { class: 'hl-spacer' }), h('span', { class: 'hl-hint' }, ago(r.startedAt))),
      h('p', { class: 'wf-run__task' }, r.task),
      h(
        'div',
        { class: 'wf-run__steps' },
        r.order.map(function (id) {
          return h('span', { class: 'wf-pip wf-pip--' + r.steps[id].status, title: E.labelOf(r, id) + ': ' + STEP_WORDS[r.steps[id].status] });
        }),
        h('span', { class: 'hl-hint' }, done + '/' + r.order.length),
        r.startedBy === 'agent' ? h('span', { class: 'hl-hint' }, '· запустил агент') : null,
      ),
      att.length ? h('p', { class: 'wf-attn wf-small' }, attentionText(att[0])) : null,
      r.status === 'failed' && r.error ? h('p', { class: 'hl-danger wf-small' }, r.error) : null,
    );
  }

  function openRun(id) {
    go('runs', { kind: 'run', id: id, step: null, canvas: null, canvasHost: null, texts: new Map() });
  }

  function openChat(chatId) {
    hl.pane.open('chat:' + chatId).catch(function (e) {
      toast('Не открыть чат шага: ' + M.words(e), 'error');
    });
  }

  /** A file's text for the run screen: read once, kept until the run's files change. */
  function textOf(sc, path) {
    if (sc.texts.has(path)) return sc.texts.get(path);
    sc.texts.set(path, undefined);
    M.readText(path)
      .then(function (text) {
        sc.texts.set(path, text);
      })
      .catch(function () {
        sc.texts.set(path, null);
      })
      .then(function () {
        if (ui.screen === sc) renderMain();
      });
    return undefined;
  }

  function stepNote(r, id) {
    const s = r.steps[id];
    const n = E.nodeOf(r, id);
    switch (s.status) {
      case 'pending': {
        const wait = n.inputs.filter(function (i) {
          return r.steps[i].status !== 'succeeded';
        });
        return wait.length
          ? 'Ждёт результатов: ' + wait.map(function (i) {
            return '«' + E.labelOf(r, i) + '»';
          }).join(', ')
          : 'Вот-вот начнётся';
      }
      case 'starting':
        return 'Запускается чат шага…';
      case 'running':
        return 'Агент работает' + (s.startedAt ? ' ' + span(Date.now() - s.startedAt) : '');
      case 'waiting':
        return 'Агент ждёт вас в чате шага: вопрос, разрешение или план.';
      case 'stalled':
        if (s.reason === 'timeout') return 'Шаг идёт дольше тайм-аута. Можно подождать, заглянуть в его чат или начать шаг заново.';
        if (s.reason === 'missing') return 'Чат шага так и не появился. Начните шаг заново.';
        return 'Агент закончил ход, а файла с результатом нет. Попросите его в чате шага записать итог в файл — или начните шаг заново.';
      case 'succeeded':
        return 'Готово' + (s.startedAt && s.finishedAt ? ' за ' + span(s.finishedAt - s.startedAt) : '');
      case 'failed':
        return s.error || 'Ошибка';
      default:
        return 'Отменён';
    }
  }

  function runScreen(sc) {
    const r = M.runs.get(sc.id);
    if (!r) {
      setTimeout(function () {
        if (ui.screen === sc) go('runs', null);
      }, 0);
      return null;
    }
    const actions = [];
    if (r.status === 'running') {
      actions.push(btn('Остановить', async function () {
        if (!(await hl.ui.confirm('Остановить прогон? Новые шаги не начнутся. Чаты, которые уже работают, продолжат — их можно остановить в самих чатах.'))) return;
        M.cancelRun(r.id).catch(function (e) {
          toast(M.words(e), 'error');
        });
      }));
    }
    if (r.status === 'failed') {
      actions.push(btn('Продолжить', function () {
        M.retryRun(r.id).catch(function (e) {
          toast(M.words(e), 'error');
        });
      }, 'hl-btn--primary'));
    }
    if (r.status !== 'running') {
      actions.push(btn('Удалить', async function () {
        if (!(await hl.ui.confirm('Убрать прогон из списка? Файлы останутся в ' + E.runDir(r.id) + '.'))) return;
        M.removeRun(r.id)
          .then(function () {
            go('runs', null);
          })
          .catch(function (e) {
            toast(M.words(e), 'error');
          });
      }, 'hl-btn--ghost wf-danger'));
    }

    const meta = [
      '#' + r.short,
      r.startedBy === 'agent' ? 'запустил агент' : 'запустили вы',
      clock(r.startedAt),
      r.finishedAt ? 'шёл ' + span(r.finishedAt - r.startedAt) : 'идёт ' + span(Date.now() - r.startedAt),
    ].join(' · ');

    const banners = [];
    if (r.status === 'running') {
      E.attention(r).forEach(function (a) {
        banners.push(
          h(
            'div',
            { class: 'wf-note wf-note--warn' },
            h('span', null, attentionText(a)),
            h('span', { class: 'hl-spacer' }),
            a.step.chatId ? btn('Открыть чат', function () {
              openChat(a.step.chatId);
            }) : null,
            btn('Подробнее', function () {
              sc.step = a.id;
              renderMain();
            }, 'hl-btn--ghost'),
          ),
        );
      });
    }
    if (r.status === 'failed' && r.error) banners.push(h('div', { class: 'wf-note wf-note--bad', role: 'alert' }, r.error));
    if (r.agentsIgnored) {
      banners.push(h('div', { class: 'wf-note' }, 'Этот harnessly не запускает шаги на выбранных моделях: шаги шли на агенте чата с моделью по умолчанию.'));
    }

    if (!sc.canvasHost) {
      sc.canvasHost = h('div', { class: 'wf-canvas-host wf-canvas-host--run' });
      sc.canvas = new Canvas(sc.canvasHost, {
        editable: false,
        describe: function (n) {
          const cur = M.runs.get(sc.id);
          const s = cur ? cur.steps[n.id] : null;
          return { profile: profileLine(n.profileName, n.agent), color: n.color, sub: s ? STEP_WORDS[s.status] : '', status: s ? s.status : null, final: n.final };
        },
        edgeClass: function (source, target) {
          const cur = M.runs.get(sc.id);
          if (!cur) return '';
          const a = cur.steps[source].status;
          const b = cur.steps[target].status;
          if (a !== 'succeeded') return '';
          return ['starting', 'running', 'waiting'].indexOf(b) >= 0 ? 'wf-edge--live' : 'wf-edge--done';
        },
        onSelect: function (id) {
          sc.step = id;
          renderMain();
        },
      });
    }
    sc.canvas.setNodes(r.nodes);
    sc.canvas.select(sc.step, true);

    const steps = h(
      'ol',
      { class: 'wf-steplist' },
      r.order.map(function (id) {
        const s = r.steps[id];
        const n = E.nodeOf(r, id);
        return h(
          'li',
          null,
          h(
            'button',
            { type: 'button', class: 'wf-steprow', 'aria-pressed': sc.step === id ? 'true' : 'false', onClick: function () {
              sc.step = sc.step === id ? null : id;
              renderMain();
            } },
            h('span', { class: 'wf-pip wf-pip--' + s.status }),
            h('span', { class: 'wf-steprow__label' }, n.label),
            h('span', { class: 'hl-hint wf-steprow__profile' }, profileLine(n.profileName, n.agent)),
            h('span', { class: 'hl-spacer' }),
            h('span', { class: 'wf-steprow__status' }, STEP_WORDS[s.status]),
          ),
        );
      }),
    );

    const box = h(
      'section',
      { class: 'wf-screen wf-runview' },
      h('div', { class: 'wf-bar' }, back('Прогоны', function () {
        go('runs', null);
      }), h('h1', { class: 'hl-title wf-bar__title' }, r.workflowName), pill(r.status, RUN_WORDS), h('span', { class: 'hl-spacer' }), actions),
      h('p', { class: 'hl-hint wf-meta' }, meta),
      h('details', { class: 'wf-taskbox', open: r.task.length < 400 }, h('summary', { class: 'hl-label' }, 'Задача'), h('div', { class: 'wf-pre' }, r.task)),
      banners,
      sc.canvasHost,
      h('h2', { class: 'hl-h' }, 'Шаги'),
      steps,
      sc.step && r.steps[sc.step] ? stepPanel(sc, r, sc.step) : null,
      r.status === 'succeeded' ? finalPanel(sc, r) : null,
    );
    return box;
  }

  function stepPanel(sc, r, id) {
    const s = r.steps[id];
    const n = E.nodeOf(r, id);
    const ended = r.status !== 'running';
    let output = null;
    if (s.status === 'succeeded' || s.status === 'stalled' || s.status === 'running' || s.status === 'waiting') {
      const text = textOf(sc, s.out);
      if (text === undefined) output = h('span', { class: 'hl-skeleton wf-skel' });
      else if (text === null) output = s.status === 'succeeded' ? h('p', { class: 'hl-hint' }, 'Файла с результатом больше нет.') : null;
      else output = MD.render(text);
    }
    return h(
      'section',
      { class: 'hl-card wf-step', 'aria-label': 'Шаг ' + n.label },
      h(
        'div',
        { class: 'wf-step__head' },
        chip(n.label, n.color, n.final),
        h('span', { class: 'hl-muted' }, n.profileName + (n.agent ? ' · ' + M.agentLabel(n.agent) : '')),
        h('span', { class: 'hl-spacer' }),
        pill(s.status),
      ),
      h('p', { class: s.status === 'failed' ? 'hl-danger' : 'hl-text' }, stepNote(r, id)),
      h(
        'div',
        { class: 'hl-row' },
        s.chatId ? btn('Открыть чат шага', function () {
          openChat(s.chatId);
        }) : null,
        s.status === 'stalled' && !ended ? btn('Начать заново', async function () {
          if (!(await hl.ui.confirm('Начать шаг «' + n.label + '» заново в новом чате? Это ещё один чат из дневного лимита.'))) return;
          M.retryStep(r.id, id).catch(function (e) {
            toast(M.words(e), 'error');
          });
        }) : null,
      ),
      h('p', { class: 'hl-hint' }, 'Файл результата: ', h('code', null, s.out)),
      output ? h('div', { class: 'wf-output' }, output) : null,
      s.history.length
        ? h(
            'details',
            { class: 'wf-history' },
            h('summary', { class: 'hl-label' }, 'Прошлые попытки: ' + s.history.length),
            h(
              'ul',
              { class: 'hl-list' },
              s.history.map(function (old) {
                return h(
                  'li',
                  { class: 'hl-row' },
                  h('span', null, 'Попытка ' + old.attempt + ': ' + (STEP_WORDS[old.status] || old.status)),
                  old.error ? h('span', { class: 'hl-hint' }, old.error) : null,
                  h('span', { class: 'hl-spacer' }),
                  old.chatId ? btn('Чат', function () {
                    openChat(old.chatId);
                  }, 'hl-btn--ghost') : null,
                );
              }),
            ),
          )
        : null,
    );
  }

  function finalPanel(sc, r) {
    const text = textOf(sc, E.finalPath(r.id));
    return h(
      'section',
      { class: 'hl-card wf-final' },
      h('div', { class: 'wf-step__head' }, h('h2', { class: 'hl-h' }, 'Итог прогона'), h('span', { class: 'hl-spacer' }), h('code', { class: 'hl-hint' }, E.finalPath(r.id))),
      text === undefined ? h('span', { class: 'hl-skeleton wf-skel' }) : text === null ? h('p', { class: 'hl-hint' }, 'Файла итога нет.') : h('div', { class: 'wf-output' }, MD.render(text)),
    );
  }

  // ------------------------------------------------------------------------------------------------ start

  rootEl.replaceChildren(top, main);
  main.append(h('div', { class: 'wf-screen' }, h('span', { class: 'hl-skeleton wf-skel' }), h('span', { class: 'hl-skeleton wf-skel' })));
  main.addEventListener('focusout', function () {
    if (!ui.pendingRender) return;
    setTimeout(function () {
      if (ui.pendingRender && !typingInMain() && !ui.screen) renderMain();
    }, 400);
  });

  harnessly
    .connect()
    .then(async function (got) {
      hl = got;
      await M.init(hl);
      M.on(refresh);
      if (M.activeRuns().length) ui.tab = 'runs';
      renderTop();
      renderMain();
      setInterval(function () {
        if (M.activeRuns().length) refresh('tick');
      }, 30000);
    })
    .catch(function (e) {
      console.error(e);
      main.replaceChildren(
        h(
          'div',
          { class: 'wf-screen' },
          h('p', { class: 'hl-text' }, e && e.code === 'host_unavailable' ? 'Откройте «Воркфлоу» внутри harnessly.' : 'Не получилось загрузиться: ' + ((e && e.message) || e)),
        ),
      );
    });
})();
