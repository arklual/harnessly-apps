// A pie menu in the manner of a life-sim game: the choices stand around the thing clicked as pills; a choice ending in
// «…» opens the next ring in its place, the button in the middle goes back a ring (or closes at the first one).
//
//   CoworkingPie.open({ x, y, title, items })   x, y: the centre in the window's pixels
//   an item: { label, hint?, kind?: 'free' | 'off', items?: () => [items] (a ring), act?: () => void }
(function () {
  'use strict';

  var root = null;   // the overlay while open
  var stack = [];    // the rings opened, for «back»
  var anchor = null;
  var onClose = null;

  function close() {
    if (!root) return;
    var r = root;
    root = null; stack = [];
    r.classList.add('out');
    setTimeout(function () { r.remove(); }, 160);
    if (onClose) { var f = onClose; onClose = null; f(); }
  }

  function ring(level) {
    var old = root.querySelector('.pie-ring');
    if (old) { old.classList.add('out'); setTimeout(function () { old.remove(); }, 140); }
    var box = document.createElement('div');
    box.className = 'pie-ring';
    box.style.left = anchor.x + 'px';
    box.style.top = anchor.y + 'px';

    var items = level.items;
    var n = items.length;
    var R = Math.max(74, Math.min(150, 40 + n * 14));
    items.forEach(function (it, k) {
      // evenly round the circle, the first a little right of the top
      var a = (-90 + 180 / Math.max(n, 2) + 360 * k / n) * Math.PI / 180;
      var x = Math.cos(a) * R, y = Math.sin(a) * R * 0.82;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'pill' + (it.kind ? ' ' + it.kind : '') + (it.items ? ' more' : '');
      b.disabled = it.kind === 'off';
      var side = Math.cos(a) > 0.28 ? 'r' : Math.cos(a) < -0.28 ? 'l' : 'c';
      b.classList.add('s-' + side);
      b.style.left = x + 'px';
      b.style.top = y + 'px';
      b.style.animationDelay = (k * 22) + 'ms';
      var l = document.createElement('span');
      l.className = 'pl';
      l.textContent = it.label;
      b.appendChild(l);
      if (it.hint) {
        var h = document.createElement('small');
        h.textContent = it.hint;
        b.appendChild(h);
      }
      b.title = it.label + (it.hint ? ' · ' + it.hint : '');
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (it.items) { stack.push(level); show({ title: it.label.replace(/…$/, ''), items: it.items() }); }
        else if (it.act) { close(); it.act(); }
      });
      box.appendChild(b);
    });

    var mid = document.createElement('button');
    mid.type = 'button';
    mid.className = 'pie-mid';
    mid.textContent = stack.length ? '‹' : '×';
    mid.title = stack.length ? 'Назад' : 'Закрыть';
    mid.setAttribute('aria-label', mid.title);
    mid.addEventListener('click', function (e) { e.stopPropagation(); back(); });
    box.appendChild(mid);
    if (level.title) {
      var cap = document.createElement('div');
      cap.className = 'pie-cap';
      cap.textContent = level.title;
      box.appendChild(cap);
    }
    root.appendChild(box);
    keepInside(box);
  }

  // the ring moves as a whole so that no pill leaves the window
  function keepInside(box) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    Array.prototype.forEach.call(box.children, function (c) {
      var r = c.getBoundingClientRect();
      minX = Math.min(minX, r.left); minY = Math.min(minY, r.top);
      maxX = Math.max(maxX, r.right); maxY = Math.max(maxY, r.bottom);
    });
    var pad = 8, dx = 0, dy = 0, vw = document.documentElement.clientWidth, vh = window.innerHeight;
    if (minX < pad) dx = pad - minX; else if (maxX > vw - pad) dx = vw - pad - maxX;
    if (minY < pad) dy = pad - minY; else if (maxY > vh - pad) dy = vh - pad - maxY;
    if (dx || dy) {
      box.style.left = (anchor.x + dx) + 'px';
      box.style.top = (anchor.y + dy) + 'px';
    }
  }

  function show(level) { ring(level); }

  function back() {
    if (!stack.length) { close(); return; }
    show(stack.pop());
  }

  function open(opts) {
    if (root) { root.remove(); root = null; }
    stack = [];
    anchor = { x: opts.x, y: opts.y };
    onClose = opts.onClose || null;
    root = document.createElement('div');
    root.className = 'pie';
    root.addEventListener('click', function () { close(); });
    root.addEventListener('contextmenu', function (e) { e.preventDefault(); back(); });
    // the room around dims, the desk itself stays lit
    root.style.background = 'radial-gradient(circle at ' + anchor.x + 'px ' + anchor.y + 'px, rgba(18, 9, 3, 0) 46px, rgba(18, 9, 3, .5) 240px)';
    document.body.appendChild(root);
    show({ title: opts.title, items: opts.items });
  }

  document.addEventListener('keydown', function (e) {
    if (!root) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'Backspace') { e.preventDefault(); back(); }
  });

  window.CoworkingPie = { open: open, close: close, isOpen: function () { return !!root; } };
})();
