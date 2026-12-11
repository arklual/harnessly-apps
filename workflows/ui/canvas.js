// The canvas of a workflow: steps as cards, links as curves from a step's right point to the next step's left point.
// Pan by dragging the empty field or with the wheel, zoom with Ctrl+wheel or the buttons; in the editor, drag a card to
// move it, drag from its right point onto another card to link them, «+» adds a step after it, Delete removes what is
// selected. Ported in spirit from graph-canvas.tsx of Visual Workflows (MIT, Dmitrii Kapustin), without React.
(function (root) {
  'use strict';

  var G = root.WFGraph;
  var W = 208;
  var H = 92;
  var MIN_ZOOM = 0.35;
  /** Below this the cards do not read: a fit made by itself stops here and shows the start of the graph. */
  var READABLE = 0.6;
  var MAX_ZOOM = 1.6;
  var GRID = 8;
  var SVGNS = 'http://www.w3.org/2000/svg';
  var uid = 0;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svg(tag, attrs) {
    var n = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) {
      n.setAttribute(k, attrs[k]);
    });
    return n;
  }
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }
  function curve(x1, y1, x2, y2) {
    var dx = Math.max(36, Math.abs(x2 - x1) / 2);
    return 'M' + x1 + ' ' + y1 + ' C' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2;
  }

  /**
   * opts: {
   *   editable,                       links, moves, deletes and «+» when true
   *   describe(node) → { profile, color, sub, status, final }
   *   edgeClass(source, target) → extra class of a link, or ''
   *   onSelect(id | null), onMove(id, {x, y}), onConnect(source, target), onAddAfter(id),
   *   onDeleteNode(id), onDeleteEdge(source, target), hint
   * }
   */
  function GraphCanvas(host, opts) {
    var self = this;
    this.opts = opts || {};
    this.host = host;
    this.nodes = [];
    this.pos = new Map();
    this.els = new Map();
    this.view = { x: 24, y: 24, k: 1 };
    this.selected = null;
    this.selectedEdge = null;
    this.fitted = false;
    this.drag = null;
    this.id = ++uid;

    var rootEl = el('div', 'wf-canvas' + (this.opts.editable ? ' wf-canvas--edit' : ''));
    rootEl.tabIndex = 0;
    rootEl.setAttribute('role', 'application');
    rootEl.setAttribute('aria-label', 'Схема воркфлоу');
    var world = el('div', 'wf-canvas__world');
    var edges = svg('svg', { class: 'wf-canvas__edges', width: '1', height: '1' });
    this.edgeSvg = edges;
    var defs = svg('defs');
    var marker = svg('marker', {
      id: 'wf-arrow-' + this.id,
      viewBox: '0 0 10 10',
      refX: '9',
      refY: '5',
      markerWidth: '7',
      markerHeight: '7',
      orient: 'auto-start-reverse',
    });
    marker.append(svg('path', { d: 'M0 1 L9 5 L0 9 z', class: 'wf-arrow' }));
    defs.append(marker);
    this.edgeLayer = svg('g');
    this.draft = svg('path', { class: 'wf-edge wf-edge--draft', d: '' });
    edges.append(defs, this.edgeLayer, this.draft);
    this.nodeLayer = el('div', 'wf-canvas__nodes');
    world.append(edges, this.nodeLayer);

    var zoom = el('div', 'wf-zoom');
    var out = el('button', 'hl-btn hl-btn--ghost hl-btn--sm', '−');
    out.title = 'Мельче';
    this.zoomLabel = el('span', 'wf-zoom__value', '100%');
    var inn = el('button', 'hl-btn hl-btn--ghost hl-btn--sm', '+');
    inn.title = 'Крупнее';
    var fit = el('button', 'hl-btn hl-btn--ghost hl-btn--sm', 'Вписать');
    out.type = inn.type = fit.type = 'button';
    out.addEventListener('click', function () {
      self.zoomBy(1 / 1.2);
    });
    inn.addEventListener('click', function () {
      self.zoomBy(1.2);
    });
    fit.addEventListener('click', function () {
      self.fit(false);
    });
    zoom.append(out, this.zoomLabel, inn, fit);
    rootEl.append(world);
    rootEl.append(zoom);
    if (this.opts.hint) rootEl.append(el('div', 'wf-canvas__hint', this.opts.hint));

    this.root = rootEl;
    this.world = world;
    host.append(rootEl);

    rootEl.addEventListener('pointerdown', function (e) {
      self.down(e);
    });
    rootEl.addEventListener('pointermove', function (e) {
      self.move(e);
    });
    rootEl.addEventListener('pointerup', function (e) {
      self.up(e);
    });
    rootEl.addEventListener('pointercancel', function () {
      self.cancelDrag();
    });
    rootEl.addEventListener(
      'wheel',
      function (e) {
        self.wheel(e);
      },
      { passive: false },
    );
    rootEl.addEventListener('keydown', function (e) {
      self.key(e);
    });
    if (typeof ResizeObserver !== 'undefined') {
      // A new size fits the graph again (the way it was fitted last), unless the person has moved the view since.
      this.ro = new ResizeObserver(function () {
        if (!self.nodes.length || rootEl.clientWidth <= 0) return;
        if (!self.fitted) self.fit(true);
        else if (!self.touched) self.fit(self.fitReadable);
      });
      this.ro.observe(rootEl);
    }
  }

  GraphCanvas.prototype.destroy = function () {
    if (this.ro) this.ro.disconnect();
    this.root.remove();
  };

  // ------------------------------------------------------------------------------------------------ drawing

  GraphCanvas.prototype.setNodes = function (nodes) {
    var self = this;
    this.nodes = nodes;
    this.pos = G.autoPositions(nodes, { pad: 24, colStep: W + 72, rowStep: H + 36 });
    var keep = new Map();
    nodes.forEach(function (n) {
      var card = self.els.get(n.id) || self.makeNode(n.id);
      self.fillNode(card, n);
      keep.set(n.id, card);
    });
    this.els.forEach(function (card, id) {
      if (!keep.has(id)) card.remove();
    });
    this.els = keep;
    if (this.selected && !keep.has(this.selected)) this.selected = null;
    if (this.selectedEdge && !this.hasEdge(this.selectedEdge.source, this.selectedEdge.target)) this.selectedEdge = null;
    this.placeNodes();
    this.drawEdges();
    if (!this.fitted && this.root.clientWidth > 0 && nodes.length) this.fit(true);
  };

  GraphCanvas.prototype.hasEdge = function (source, target) {
    return this.nodes.some(function (n) {
      return n.id === target && n.inputs.indexOf(source) >= 0;
    });
  };

  GraphCanvas.prototype.makeNode = function (id) {
    var self = this;
    var card = el('div', 'wf-node');
    card.dataset.id = id;
    var head = el('div', 'wf-node__head');
    head.append(el('span', 'wf-dot'), el('span', 'wf-node__profile'), el('span', 'wf-node__badge'));
    card.append(head, el('div', 'wf-node__label'), el('div', 'wf-node__sub'));
    if (this.opts.editable) {
      var pin = el('span', 'wf-port wf-port--in');
      pin.title = 'Вход шага';
      var pout = el('span', 'wf-port wf-port--out');
      pout.title = 'Тяните к другому шагу, чтобы передать ему результат';
      var add = el('button', 'wf-node__add', '+');
      add.type = 'button';
      add.title = 'Добавить шаг после этого';
      add.addEventListener('click', function (e) {
        e.stopPropagation();
        if (self.opts.onAddAfter) self.opts.onAddAfter(id);
      });
      card.append(pin, pout, add);
    }
    this.nodeLayer.append(card);
    return card;
  };

  GraphCanvas.prototype.fillNode = function (card, n) {
    var d = this.opts.describe ? this.opts.describe(n) : {};
    card.dataset.color = d.color || 'gray';
    card.className =
      'wf-node' +
      (d.status ? ' wf-node--' + d.status : '') +
      (this.selected === n.id ? ' wf-node--sel' : '') +
      (d.final ? ' wf-node--final' : '');
    var profile = card.querySelector('.wf-node__profile');
    profile.textContent = d.profile || '';
    profile.title = d.profile || ''; // the whole line when the card cuts it
    card.querySelector('.wf-node__badge').textContent = d.final ? 'итог' : '';
    card.querySelector('.wf-node__label').textContent = n.label || n.id;
    card.querySelector('.wf-node__sub').textContent = d.sub || '';
    card.setAttribute('aria-label', (n.label || n.id) + (d.profile ? ', ' + d.profile : '') + (d.sub ? ', ' + d.sub : ''));
  };

  GraphCanvas.prototype.placeNodes = function () {
    var self = this;
    this.els.forEach(function (card, id) {
      var p = self.pos.get(id);
      if (p) card.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
    });
    this.applyView();
  };

  GraphCanvas.prototype.drawEdges = function () {
    var self = this;
    var layer = this.edgeLayer;
    while (layer.firstChild) layer.firstChild.remove();
    // The layer covers the steps with a margin, so that a link is drawn and clicked wherever the steps stand.
    var b = this.bounds() || { x: 0, y: 0, w: 1, h: 1 };
    var pad = 240;
    var x0 = Math.floor(b.x - pad);
    var y0 = Math.floor(b.y - pad);
    var w = Math.ceil(b.w + pad * 2);
    var hh = Math.ceil(b.h + pad * 2);
    this.edgeSvg.setAttribute('width', String(w));
    this.edgeSvg.setAttribute('height', String(hh));
    this.edgeSvg.setAttribute('viewBox', x0 + ' ' + y0 + ' ' + w + ' ' + hh);
    this.edgeSvg.style.left = x0 + 'px';
    this.edgeSvg.style.top = y0 + 'px';
    this.nodes.forEach(function (n) {
      var b = self.pos.get(n.id);
      n.inputs.forEach(function (src) {
        var a = self.pos.get(src);
        if (!a || !b) return;
        var d = curve(a.x + W, a.y + H / 2, b.x, b.y + H / 2);
        var sel = self.selectedEdge && self.selectedEdge.source === src && self.selectedEdge.target === n.id;
        var extra = self.opts.edgeClass ? self.opts.edgeClass(src, n.id) : '';
        var path = svg('path', {
          d: d,
          class: 'wf-edge' + (sel ? ' wf-edge--sel' : '') + (extra ? ' ' + extra : ''),
          'marker-end': 'url(#wf-arrow-' + self.id + ')',
        });
        layer.append(path);
        if (self.opts.editable) {
          var hit = svg('path', { d: d, class: 'wf-edge-hit' });
          hit.dataset.source = src;
          hit.dataset.target = n.id;
          layer.append(hit);
        }
      });
    });
  };

  GraphCanvas.prototype.applyView = function () {
    var v = this.view;
    this.world.style.transform = 'translate(' + v.x + 'px,' + v.y + 'px) scale(' + v.k + ')';
    this.zoomLabel.textContent = Math.round(v.k * 100) + '%';
  };

  GraphCanvas.prototype.select = function (id, quiet) {
    this.selected = id;
    this.selectedEdge = null;
    var self = this;
    this.els.forEach(function (card, cid) {
      card.classList.toggle('wf-node--sel', cid === id);
    });
    this.drawEdges();
    if (!quiet && this.opts.onSelect) this.opts.onSelect(id);
  };

  GraphCanvas.prototype.selectEdge = function (source, target) {
    this.selected = null;
    this.selectedEdge = { source: source, target: target };
    this.els.forEach(function (card) {
      card.classList.remove('wf-node--sel');
    });
    this.drawEdges();
    if (this.opts.onSelect) this.opts.onSelect(null);
  };

  // ------------------------------------------------------------------------------------------------ view

  GraphCanvas.prototype.bounds = function () {
    var minX = Infinity;
    var minY = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    this.pos.forEach(function (p) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + W);
      maxY = Math.max(maxY, p.y + H);
    });
    return minX === Infinity ? null : { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  };

  /**
   * The view that shows every step, at most at 100%; null while the canvas has no size. With `readable` it does not go
   * below READABLE: then the graph starts at the left (and the top) and the rest is a pan away.
   */
  GraphCanvas.prototype.fitView = function (readable) {
    var b = this.bounds();
    var cw = this.root.clientWidth;
    var ch = this.root.clientHeight;
    if (!b || !cw || !ch) return null;
    var pad = 32;
    var room = ch - 28;
    var k = clamp(Math.min((cw - pad * 2) / b.w, (room - pad * 2) / b.h, 1), MIN_ZOOM, MAX_ZOOM);
    if (readable && k < READABLE) k = READABLE;
    var x = b.w * k <= cw - pad * 2 ? (cw - b.w * k) / 2 - b.x * k : pad - b.x * k;
    var y = b.h * k <= room - pad * 2 ? (room - b.h * k) / 2 - b.y * k : pad - b.y * k;
    return { k: k, x: Math.round(x), y: Math.round(y) };
  };

  /** Fits the graph in: all of it on «Вписать», no smaller than readable when the canvas does it by itself. */
  GraphCanvas.prototype.fit = function (readable) {
    var v = this.fitView(readable);
    if (!v) return;
    this.view = v;
    this.fitted = true;
    this.fitReadable = !!readable;
    this.touched = false;
    this.applyView();
  };

  GraphCanvas.prototype.inSight = function (id) {
    var p = this.pos.get(id);
    if (!p) return false;
    var v = this.view;
    var x = p.x * v.k + v.x;
    var y = p.y * v.k + v.y;
    return x >= 0 && y >= 0 && x + W * v.k <= this.root.clientWidth && y + H * v.k <= this.root.clientHeight;
  };

  /**
   * Shows a step that is out of sight: the whole graph when it still reads at that scale, else the step in the
   * middle at the scale there is.
   */
  GraphCanvas.prototype.reveal = function (id) {
    var p = this.pos.get(id);
    if (!p || this.inSight(id)) return;
    var whole = this.fitView(false);
    if (whole && whole.k >= READABLE) {
      this.view = whole;
      this.applyView();
      return;
    }
    var v = this.view;
    v.x = Math.round(this.root.clientWidth / 2 - (p.x + W / 2) * v.k);
    v.y = Math.round(this.root.clientHeight / 2 - (p.y + H / 2) * v.k);
    this.applyView();
  };

  GraphCanvas.prototype.zoomAt = function (k, cx, cy) {
    var v = this.view;
    var nk = clamp(k, MIN_ZOOM, MAX_ZOOM);
    this.touched = true;
    v.x = cx - ((cx - v.x) * nk) / v.k;
    v.y = cy - ((cy - v.y) * nk) / v.k;
    v.k = nk;
    this.applyView();
  };

  GraphCanvas.prototype.zoomBy = function (f) {
    this.zoomAt(this.view.k * f, this.root.clientWidth / 2, this.root.clientHeight / 2);
  };

  GraphCanvas.prototype.toWorld = function (e) {
    var r = this.root.getBoundingClientRect();
    return { x: (e.clientX - r.left - this.view.x) / this.view.k, y: (e.clientY - r.top - this.view.y) / this.view.k };
  };

  // ------------------------------------------------------------------------------------------------ the pointer

  GraphCanvas.prototype.down = function (e) {
    if (e.button !== 0) return;
    var t = e.target;
    if (t.closest('.wf-zoom') || t.closest('.wf-node__add')) return;
    var card = t.closest('.wf-node');
    var start = { x: e.clientX, y: e.clientY };
    if (this.opts.editable && t.closest('.wf-port--out') && card) {
      this.drag = { kind: 'link', source: card.dataset.id, start: start };
      this.root.classList.add('wf-canvas--linking');
    } else if (card) {
      var id = card.dataset.id;
      var p = this.pos.get(id);
      this.drag = { kind: 'node', id: id, start: start, from: { x: p.x, y: p.y }, moved: false };
      if (this.selected !== id) this.select(id);
    } else if (this.opts.editable && t.classList && t.classList.contains('wf-edge-hit')) {
      this.selectEdge(t.dataset.source, t.dataset.target);
      this.drag = null;
    } else {
      this.drag = { kind: 'pan', start: start, from: { x: this.view.x, y: this.view.y }, moved: false };
    }
    this.root.focus({ preventScroll: true });
    if (this.drag) {
      try {
        this.root.setPointerCapture(e.pointerId);
      } catch (err) {
        /* an old browser: the drag still works while the pointer stays over the canvas */
      }
    }
  };

  GraphCanvas.prototype.move = function (e) {
    var d = this.drag;
    if (!d) return;
    var dx = e.clientX - d.start.x;
    var dy = e.clientY - d.start.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    if (d.kind === 'pan') {
      if (d.moved) this.touched = true;
      this.view.x = d.from.x + dx;
      this.view.y = d.from.y + dy;
      this.applyView();
    } else if (d.kind === 'node' && this.opts.editable && d.moved) {
      var p = { x: d.from.x + dx / this.view.k, y: d.from.y + dy / this.view.k };
      this.pos.set(d.id, p);
      this.els.get(d.id).style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
      this.els.get(d.id).classList.add('wf-node--dragging');
      this.drawEdges();
    } else if (d.kind === 'link') {
      var a = this.pos.get(d.source);
      var w = this.toWorld(e);
      this.draft.setAttribute('d', curve(a.x + W, a.y + H / 2, w.x, w.y));
      var over = document.elementFromPoint(e.clientX, e.clientY);
      var card = over && over.closest ? over.closest('.wf-node') : null;
      this.els.forEach(function (c) {
        c.classList.toggle('wf-node--target', c === card && c.dataset.id !== d.source);
      });
    }
  };

  GraphCanvas.prototype.up = function (e) {
    var d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'pan' && !d.moved) {
      if (this.selected || this.selectedEdge) this.select(null);
    } else if (d.kind === 'node' && d.moved && this.opts.editable) {
      var p = this.pos.get(d.id);
      var snapped = { x: Math.round(p.x / GRID) * GRID, y: Math.round(p.y / GRID) * GRID };
      this.els.get(d.id).classList.remove('wf-node--dragging');
      if (this.opts.onMove) this.opts.onMove(d.id, snapped);
    } else if (d.kind === 'link') {
      this.draft.setAttribute('d', '');
      this.root.classList.remove('wf-canvas--linking');
      this.els.forEach(function (c) {
        c.classList.remove('wf-node--target');
      });
      var over = document.elementFromPoint(e.clientX, e.clientY);
      var card = over && over.closest ? over.closest('.wf-node') : null;
      if (card && card.dataset.id !== d.source && this.opts.onConnect) this.opts.onConnect(d.source, card.dataset.id);
    }
  };

  GraphCanvas.prototype.cancelDrag = function () {
    var d = this.drag;
    this.drag = null;
    this.draft.setAttribute('d', '');
    this.root.classList.remove('wf-canvas--linking');
    if (d && d.kind === 'node') {
      this.pos.set(d.id, d.from);
      this.placeNodes();
      this.drawEdges();
    }
  };

  GraphCanvas.prototype.wheel = function (e) {
    e.preventDefault();
    var r = this.root.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      this.zoomAt(this.view.k * Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
    } else {
      var unit = e.deltaMode === 1 ? 16 : 1;
      this.touched = true;
      this.view.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit;
      this.view.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit;
      this.applyView();
    }
  };

  GraphCanvas.prototype.key = function (e) {
    if (e.target.closest && e.target.closest('input, textarea, button')) return;
    if (e.key === 'Escape') {
      if (this.drag) this.cancelDrag();
      else if (this.selected || this.selectedEdge) this.select(null);
      e.preventDefault();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.opts.editable) {
      if (this.selectedEdge && this.opts.onDeleteEdge) {
        var edge = this.selectedEdge;
        this.selectedEdge = null;
        this.opts.onDeleteEdge(edge.source, edge.target);
      } else if (this.selected && this.opts.onDeleteNode) {
        this.opts.onDeleteNode(this.selected);
      }
      e.preventDefault();
    } else if (e.key === '+' || e.key === '=') {
      this.zoomBy(1.2);
    } else if (e.key === '-') {
      this.zoomBy(1 / 1.2);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // walk the steps in their order
      if (!this.nodes.length) return;
      var ids = this.nodes.map(function (n) {
        return n.id;
      });
      var at = ids.indexOf(this.selected);
      var step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      var next = ids[(at + step + ids.length) % ids.length] || ids[0];
      this.select(next);
      this.reveal(next);
      e.preventDefault();
    }
  };

  GraphCanvas.W = W;
  GraphCanvas.H = H;
  root.WFCanvas = GraphCanvas;
})(typeof self !== 'undefined' ? self : this);
