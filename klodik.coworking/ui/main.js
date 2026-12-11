// Коворкинг: a pixel-art loft where every agent of the machine that is on sits at a desk. The snapshot comes from
// .coworking/agents.json in the chat's workspace, written by feeder.py (the view cannot reach the runtime's API).
(function () {
  'use strict';
  var FILE = '.coworking/agents.json';
  var POLL_MS = 2000;
  var STALE_MS = 15000;

  // The room in logical pixels; the canvas is scaled up with pixelated rendering.
  var W = 320, WALL = 92, COLS = 4, CELL_W = 75, CELL_H = 70, X0 = 10, Y0 = 98, S = 2, DOOR_X = 72;
  var EFF = 2;      // CSS pixels per logical pixel as shown (the room is wider than the window with a fixed row)
  var AUTO_S = 2;   // the scale the window alone would give

  // The viewer's room: the scale, how close the desks stand, how many in a row, the empty ones, the names. Kept in the
  // app's storage for this person (and in this browser while it loads).
  var CELLS = { tight: [68, 64], normal: [75, 70], roomy: [92, 82] };
  var ZOOMS = [1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8];
  var prefs = { zoom: 'auto', density: 'normal', cols: 'auto', spare: 'row', labels: 'all', view: 'room', group: 'state' };
  try { var keptPrefs = JSON.parse(localStorage.getItem('coworking-room') || 'null'); if (keptPrefs) Object.assign(prefs, keptPrefs); } catch (e) {}
  // the desks the person moved agents to: kept while free, unlike pins they do not hold a sleeping chat at the desk
  var places = {};

  var canvas = document.getElementById('room');
  var stage = document.getElementById('stage');
  var ctx = canvas.getContext('2d');
  var labels = document.getElementById('labels');
  var counts = document.getElementById('counts');
  var notice = document.getElementById('notice');
  var updated = document.getElementById('updated');

  var SKINS = ['#f6d3b3', '#eab68f', '#d39a6f', '#b07a52', '#8a5a3b', '#653f29'];
  var HAIRS = ['#2a1d15', '#4b2e1c', '#7a4a26', '#c78f4a', '#e8c06a', '#1d1d24', '#a83a2a', '#e86aa6', '#6a4fb0', '#d9d4cc'];
  var WARM = ['#e07a3f', '#d9534f', '#e86aa6', '#f0a43a', '#b8553a'];
  var COOL = ['#2f9e8f', '#3a7bd5', '#4caf6a', '#6a5acd', '#2d8fb3'];
  var HATS = ['#f2b233', '#d9534f', '#3a7bd5', '#2f9e8f'];
  var LABELS = { busy: 'работает', needs: 'ждёт тебя', review: 'готово, посмотри', idle: 'свободен', sleep: 'дремлет' };

  var agents = [];
  var H = 180;
  var bg = null;
  var t = 0;

  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rnd(seed) { // a small deterministic generator, so the room looks the same on every redraw
    var s = seed >>> 0;
    return function () { s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return s / 4294967296; };
  }
  function px(c, x, y, w, h, color) { c.fillStyle = color; c.fillRect(x, y, w, h); }

  // ---------- the room ----------

  function plant(c, x, y, big, r) {
    var leaves = ['#2f7a3a', '#3d9a48', '#256030', '#4fb35a'];
    var n = big ? 26 : 12, spread = big ? 9 : 5, height = big ? 20 : 10;
    if (big) px(c, x, y - height + 4, 1, height - 4, '#3a5a22');
    for (var i = 0; i < n; i++) {
      var a = r() * Math.PI - Math.PI, d = r() * spread;
      var lx = Math.round(x + Math.cos(a) * d * 1.2), ly = Math.round(y - 2 - r() * height + Math.sin(a) * 2);
      px(c, lx, ly, 2 + (r() * 2 | 0), 2, leaves[(r() * leaves.length) | 0]);
    }
    var pw = big ? 12 : 8, ph = big ? 9 : 6;
    px(c, x - pw / 2, y, pw, ph, '#b0573a');
    px(c, x - pw / 2 - 1, y, pw + 2, 2, '#c96a48');
    px(c, x - pw / 2, y + ph - 1, pw, 1, '#8a3f28');
  }

  function drawRoom(h) {
    var b = document.createElement('canvas');
    b.width = W; b.height = h;
    var c = b.getContext('2d');
    var r = rnd(7);

    // brick wall
    px(c, 0, 0, W, WALL, '#5b2d1b');
    var bricks = ['#8e4a2c', '#86442a', '#97512f', '#7f4128', '#9a5532'];
    for (var y = 6, row = 0; y < WALL; y += 5, row++) {
      for (var x = (row % 2) * -6; x < W; x += 12) px(c, x + 1, y + 1, 11, 4, bricks[(r() * bricks.length) | 0]);
    }
    // beams and posts
    px(c, 0, 0, W, 6, '#4a2c18'); px(c, 0, 6, W, 1, '#2f1b0f');
    var posts = [0];
    for (var p0 = 106; p0 < W - 50; p0 += 104) posts.push(p0);
    posts.push(W - 6);
    posts.forEach(function (x) {
      px(c, x, 6, 6, WALL - 6, '#5a3720'); px(c, x + 1, 6, 1, WALL - 6, '#73492b'); px(c, x + 5, 6, 1, WALL - 6, '#3e2614');
    });

    // window on the left
    px(c, 14, 22, 30, 56, '#4a2c18');
    px(c, 16, 24, 26, 52, '#ffe9b0');
    px(c, 16, 24, 26, 18, '#fff4d1');
    px(c, 28, 24, 2, 52, '#4a2c18'); px(c, 16, 40, 26, 2, '#4a2c18'); px(c, 16, 58, 26, 2, '#4a2c18');
    px(c, 13, 77, 32, 2, '#6e4529');

    // the door the agents come in by
    px(c, DOOR_X - 13, WALL - 41, 26, 38, '#3e2414');
    px(c, DOOR_X - 11, WALL - 39, 22, 36, '#7a4a2a');
    px(c, DOOR_X - 9, WALL - 37, 18, 14, '#6a3e22'); px(c, DOOR_X - 9, WALL - 20, 18, 15, '#6a3e22');
    px(c, DOOR_X - 9, WALL - 37, 18, 1, '#8a5a36'); px(c, DOOR_X - 9, WALL - 20, 18, 1, '#8a5a36');
    px(c, DOOR_X + 6, WALL - 22, 2, 2, '#e0b050');
    px(c, DOOR_X - 14, WALL - 3, 28, 3, '#2f1b0f');

    // shelf with a small plant and books on the right wall
    var shelf = W - 104;
    px(c, shelf, 52, 56, 2, '#6e4529'); px(c, shelf, 54, 56, 1, '#3e2614');
    plant(c, shelf + 8, 46, false, rnd(11));
    [['#3a7bd5', 4], ['#d9534f', 3], ['#f2b233', 4], ['#2f9e8f', 3]].forEach(function (bk, i) {
      px(c, shelf + 16 + i * 4, 52 - 8 - (i % 2), bk[1], 8 + (i % 2), bk[0]);
    });

    // baseboard
    px(c, 0, WALL - 3, W, 3, '#3e2414');

    // wooden floor
    px(c, 0, WALL, W, h - WALL, '#a35e2e');
    for (var fy = WALL, k = 0; fy < h; fy += 7, k++) {
      px(c, 0, fy, W, 1, '#8a4c24');
      px(c, 0, fy + 1, W, 1, '#b06a35');
      for (var sx = (k * 37) % 60; sx < W; sx += 48 + ((k * 13) % 30)) px(c, sx, fy + 1, 1, 6, '#8a4c24');
    }
    // sunlight from the window
    c.fillStyle = 'rgba(255, 226, 150, 0.13)';
    c.beginPath(); c.moveTo(16, WALL); c.lineTo(44, WALL); c.lineTo(110, h); c.lineTo(50, h); c.closePath(); c.fill();

    // server rack at the right, standing on the floor
    px(c, W - 30, 50, 22, 58, '#1d2126'); px(c, W - 29, 51, 20, 56, '#2a2f36');
    for (var sy = 54; sy < 104; sy += 6) { px(c, W - 27, sy, 16, 4, '#15181c'); }
    px(c, W - 30, 108, 22, 2, 'rgba(0,0,0,.25)');

    // big plants in the corners
    plant(c, 7, h - 11, true, rnd(3));
    plant(c, W - 8, h - 11, true, rnd(5));
    return b;
  }

  // ---------- people and desks ----------

  var OUT = '#24160e'; // the outline of every figure

  function shade(hex, k) { // k < 0 darkens, k > 0 lightens
    var n = parseInt(hex.slice(1), 16);
    function f(v) { v = k < 0 ? v * (1 + k) : v + (255 - v) * k; return Math.max(0, Math.min(255, Math.round(v))); }
    return 'rgb(' + f(n >> 16) + ',' + f((n >> 8) & 255) + ',' + f(n & 255) + ')';
  }

  function look(a) {
    var r = rnd(hash(a.id || a.name || ''));
    var warm = a.provider !== 'codex';
    var L = {
      skin: SKINS[(r() * SKINS.length) | 0],
      hair: HAIRS[(r() * HAIRS.length) | 0],
      style: (r() * 8) | 0,
      shirt: (warm ? WARM : COOL)[(r() * 5) | 0],
      hat: HATS[(r() * HATS.length) | 0],
      glasses: r() < 0.3,
      phones: r() < 0.25,
      provider: warm ? 'claude' : 'codex',
      phase: (r() * 40) | 0
    };
    if (L.style === 4 || L.style === 7) L.phones = false; // no headphones over a beanie or a cap
    L.skinDark = shade(L.skin, -0.18);
    L.hairLight = shade(L.hair, 0.25);
    L.hairDark = shade(L.hair, -0.3);
    L.shirtLight = shade(L.shirt, 0.22);
    L.shirtDark = shade(L.shirt, -0.28);
    return L;
  }

  function bubble(c, x, y, kind, color) {
    px(c, x, y, 11, 9, '#1b120c');
    px(c, x + 1, y + 1, 9, 7, '#fff8ec');
    px(c, x + 2, y + 9, 2, 2, '#1b120c'); px(c, x + 2, y + 8, 2, 1, '#fff8ec');
    if (kind === 'needs') { px(c, x + 4, y + 2, 2, 3, color); px(c, x + 4, y + 6, 2, 1, color); }
    if (kind === 'review') {
      px(c, x + 3, y + 4, 1, 1, color); px(c, x + 4, y + 5, 1, 1, color); px(c, x + 5, y + 4, 1, 1, color);
      px(c, x + 6, y + 3, 1, 1, color); px(c, x + 7, y + 2, 1, 1, color);
    }
    if (kind === 'idle') { px(c, x + 3, y + 4, 1, 1, color); px(c, x + 5, y + 4, 1, 1, color); px(c, x + 7, y + 4, 1, 1, color); }
  }

  // Hair and hats, drawn over the head at (hx, hy): 12 wide, 13 tall.
  function hair(c, L, hx, hy) {
    var h = L.hair, hl = L.hairLight, hd = L.hairDark;
    function cap(top) { // the common short top with an outline and a highlight
      px(c, hx, top - 1, 12, 1, OUT); px(c, hx - 1, top, 1, 4, OUT); px(c, hx + 12, top, 1, 4, OUT);
      px(c, hx, top, 12, hy + 3 - top, h);
      px(c, hx + 2, top, 5, 1, hl);
      px(c, hx + 9, top + 1, 2, hy + 2 - top, hd);
    }
    switch (L.style) {
      case 0: // short, with a fringe
        cap(hy - 2); px(c, hx, hy + 3, 2, 3, h); px(c, hx + 10, hy + 3, 2, 2, hd); px(c, hx + 3, hy + 3, 4, 1, h);
        break;
      case 1: // long
        px(c, hx - 2, hy - 2, 16, 1, OUT); px(c, hx - 3, hy - 1, 1, 15, OUT); px(c, hx + 14, hy - 1, 1, 15, OUT);
        px(c, hx - 2, hy - 1, 16, 4, h); px(c, hx - 2, hy + 3, 3, 11, h); px(c, hx + 11, hy + 3, 3, 11, hd);
        px(c, hx + 1, hy - 1, 6, 1, hl); px(c, hx - 2, hy + 4, 1, 8, hl); px(c, hx + 2, hy + 3, 3, 1, h);
        px(c, hx - 2, hy + 14, 3, 1, OUT); px(c, hx + 11, hy + 14, 3, 1, OUT);
        break;
      case 2: // spiky
        cap(hy - 2);
        for (var i = 0; i < 6; i++) {
          var sx = hx - 1 + i * 2 + (i > 2 ? 1 : 0), top = hy - 5 + (i % 2);
          px(c, sx, top - 1, 2, 1, OUT); px(c, sx, top, 2, 3, i % 2 ? h : hl);
        }
        px(c, hx + 1, hy + 3, 3, 1, h); px(c, hx + 7, hy + 3, 3, 1, h);
        break;
      case 3: // bun
        cap(hy - 2); px(c, hx + 3, hy - 7, 6, 1, OUT); px(c, hx + 2, hy - 6, 1, 4, OUT); px(c, hx + 9, hy - 6, 1, 4, OUT);
        px(c, hx + 3, hy - 6, 6, 4, h); px(c, hx + 4, hy - 6, 2, 1, hl); px(c, hx, hy + 3, 1, 4, h); px(c, hx + 11, hy + 3, 1, 4, hd);
        break;
      case 4: // beanie with a pompom
        px(c, hx - 1, hy - 4, 14, 1, OUT); px(c, hx - 2, hy - 3, 1, 7, OUT); px(c, hx + 13, hy - 3, 1, 7, OUT);
        px(c, hx - 1, hy - 3, 14, 5, L.hat); px(c, hx, hy - 3, 1, 5, shade(L.hat, 0.25));
        for (var k = 1; k < 13; k += 2) px(c, hx - 1 + k, hy - 2, 1, 3, shade(L.hat, -0.12));
        px(c, hx - 1, hy + 2, 14, 2, shade(L.hat, -0.3)); px(c, hx - 1, hy + 4, 14, 1, OUT);
        px(c, hx + 4, hy - 7, 4, 1, OUT); px(c, hx + 4, hy - 6, 4, 2, '#f4efe6');
        px(c, hx, hy + 5, 1, 2, h); px(c, hx + 11, hy + 5, 1, 2, hd);
        break;
      case 5: // short hair and a beard
        cap(hy - 2); px(c, hx, hy + 3, 1, 7, h); px(c, hx + 11, hy + 3, 1, 7, hd);
        px(c, hx, hy + 9, 12, 4, h); px(c, hx + 1, hy + 13, 10, 1, h); px(c, hx, hy + 13, 1, 1, OUT); px(c, hx + 11, hy + 13, 1, 1, OUT);
        px(c, hx + 2, hy + 14, 8, 1, OUT); px(c, hx + 3, hy + 9, 6, 1, hd);
        break;
      case 6: // curly, full
        px(c, hx - 3, hy - 5, 18, 1, OUT); px(c, hx - 4, hy - 4, 1, 13, OUT); px(c, hx + 15, hy - 4, 1, 13, OUT);
        px(c, hx - 3, hy - 4, 18, 8, h); px(c, hx - 3, hy + 4, 3, 5, h); px(c, hx + 12, hy + 4, 3, 5, hd);
        var rr = rnd(hash(L.hair) + 3);
        for (var j = 0; j < 14; j++) px(c, hx - 3 + ((rr() * 17) | 0), hy - 4 + ((rr() * 11) | 0), 1, 1, rr() < 0.5 ? hl : hd);
        px(c, hx - 3, hy + 9, 3, 1, OUT); px(c, hx + 12, hy + 9, 3, 1, OUT);
        break;
      default: // a cap worn with the brim to the side
        px(c, hx - 1, hy - 3, 14, 1, OUT); px(c, hx - 2, hy - 2, 1, 5, OUT);
        px(c, hx - 1, hy - 2, 14, 4, L.hat); px(c, hx, hy - 2, 4, 1, shade(L.hat, 0.3));
        px(c, hx + 9, hy + 1, 7, 2, shade(L.hat, -0.3)); px(c, hx + 9, hy + 3, 7, 1, OUT); px(c, hx + 16, hy + 1, 1, 2, OUT);
        px(c, hx + 4, hy - 1, 2, 2, '#f4efe6');
        px(c, hx, hy + 2, 2, 3, h); px(c, hx + 10, hy + 3, 2, 2, hd);
    }
  }

  // A head at (hx, hy), 12×13, with the face of a state, the hair and the headphones.
  function head(c, L, hx, hy, kind, tt) {
    // ears, head, shading
    px(c, hx - 2, hy + 5, 1, 4, OUT); px(c, hx - 1, hy + 6, 1, 2, L.skinDark);
    px(c, hx + 13, hy + 5, 1, 4, OUT); px(c, hx + 12, hy + 6, 1, 2, L.skinDark);
    px(c, hx, hy - 1, 12, 1, OUT); px(c, hx, hy + 13, 12, 1, OUT);
    px(c, hx - 1, hy, 1, 13, OUT); px(c, hx + 12, hy, 1, 13, OUT);
    px(c, hx, hy, 12, 13, L.skin);
    px(c, hx + 10, hy + 1, 2, 11, L.skinDark); px(c, hx + 1, hy + 12, 10, 1, L.skinDark);

    // face
    var blink = (tt % 37) === 0;
    var brow = L.style === 4 || L.style === 7 ? L.hairDark : L.hair;
    var by = kind === 'needs' ? hy + 3 : hy + 4;
    px(c, hx + 3, by, 2, 1, brow); px(c, hx + 7, by, 2, 1, brow);
    if (kind === 'idle' || kind === 'sleep' || blink) {
      px(c, hx + 3, hy + 7, 2, 1, OUT); px(c, hx + 7, hy + 7, 2, 1, OUT);
    } else {
      var d = kind === 'busy' ? 1 : 0; // the one at work looks at the monitor
      px(c, hx + 3 + d, hy + 6, 2, 2, OUT); px(c, hx + 7 + d, hy + 6, 2, 2, OUT);
      px(c, hx + 3 + d, hy + 6, 1, 1, '#ffffff'); px(c, hx + 7 + d, hy + 6, 1, 1, '#ffffff');
    }
    px(c, hx + 6, hy + 8, 1, 2, L.skinDark);
    px(c, hx + 1, hy + 9, 1, 1, 'rgba(230,100,100,.45)'); px(c, hx + 10, hy + 9, 1, 1, 'rgba(230,100,100,.45)');
    if (L.style !== 5) {
      if (kind === 'needs') { px(c, hx + 5, hy + 10, 2, 2, '#5a1f1a'); }
      else if (kind === 'review') { px(c, hx + 4, hy + 10, 1, 1, '#8a3a32'); px(c, hx + 5, hy + 11, 2, 1, '#8a3a32'); px(c, hx + 7, hy + 10, 1, 1, '#8a3a32'); }
      else if (kind === 'busy') { px(c, hx + 5, hy + 11, 3, 1, '#8a3a32'); }
      else { px(c, hx + 5, hy + 11, 2, 1, '#8a3a32'); }
    }
    if (L.glasses) { // thin rims around the eyes
      var rim = '#2d2830';
      [hx + 2, hx + 6].forEach(function (gx) {
        px(c, gx, hy + 5, 4, 1, rim); px(c, gx, hy + 8, 4, 1, rim); px(c, gx - 1, hy + 6, 1, 2, rim); px(c, gx + 4, hy + 6, 1, 2, rim);
      });
    }

    hair(c, L, hx, hy);

    if (L.phones) {
      px(c, hx - 1, hy - 3, 14, 1, OUT); px(c, hx - 2, hy - 2, 1, 7, OUT); px(c, hx + 13, hy - 2, 1, 7, OUT);
      px(c, hx - 4, hy + 4, 4, 6, OUT); px(c, hx - 3, hy + 5, 2, 4, '#e0524a');
      px(c, hx + 12, hy + 4, 4, 6, OUT); px(c, hx + 13, hy + 5, 2, 4, '#e0524a');
    }
  }

  // The person behind the desk: head 12×13, a hoodie, arms by state.
  function person(c, x, y, L, kind, tt) {
    var bob = kind === 'needs' && tt % 6 < 3 ? -1 : kind === 'sleep' ? (tt % 16 < 8 ? 2 : 3) : 0;
    var hx = x + 24, hy = y + 1 + bob;
    var sx = x + 20, sy = y + 15 + bob;

    // hoodie
    px(c, sx, sy - 1, 20, 1, OUT); px(c, sx - 1, sy, 1, 10, OUT); px(c, sx + 20, sy, 1, 10, OUT);
    px(c, sx, sy, 20, 10, L.shirt);
    px(c, sx, sy, 1, 1, OUT); px(c, sx + 19, sy, 1, 1, OUT);
    px(c, sx + 1, sy + 1, 2, 8, L.shirtLight); px(c, sx + 16, sy + 1, 3, 9, L.shirtDark);
    px(c, x + 25, sy - 1, 10, 2, L.shirtDark); // the hood behind the neck
    px(c, x + 27, sy + 1, 1, 4, '#f4efe6'); px(c, x + 32, sy + 1, 1, 4, '#f4efe6');
    px(c, x + 27, sy + 5, 1, 1, OUT); px(c, x + 32, sy + 5, 1, 1, OUT);
    if (L.provider === 'claude') { // a small spark on the chest
      px(c, x + 35, sy + 3, 1, 3, '#fff1e0'); px(c, x + 34, sy + 4, 3, 1, '#fff1e0');
    } else { // a small ring
      px(c, x + 34, sy + 3, 3, 3, '#e8fbff'); px(c, x + 35, sy + 4, 1, 1, L.shirt);
    }

    // neck
    px(c, x + 28, hy + 13, 4, 2, L.skinDark);

    head(c, L, hx, hy, kind, tt);

    // arms
    function sleeve(ax, ay, w, h) { px(c, ax - 1, ay - 1, w + 2, h + 2, OUT); px(c, ax, ay, w, h, L.shirt); px(c, ax, ay, 1, h, L.shirtLight); }
    function hand(hx2, hy2, w, h) { px(c, hx2 - 1, hy2 - 1, w + 2, h + 2, OUT); px(c, hx2, hy2, w, h, L.skin); px(c, hx2 + w - 1, hy2, 1, h, L.skinDark); }
    var left = function () { sleeve(sx - 2, sy + 1, 3, 7); sleeve(sx - 2, y + 21, 7, 2); };

    if (kind === 'needs') {
      left(); hand(x + 24, y + 21, 3, 2);
      sleeve(x + 40, y - 1 + bob, 3, 17);
      hand(x + 40, y - 5 + bob, 3, 3); px(c, x + 40, y - 6 + bob, 1, 1, L.skin); px(c, x + 42, y - 6 + bob, 1, 1, L.skin);
    } else if (kind === 'review') { // a thumb up
      left(); hand(x + 24, y + 21, 3, 2);
      sleeve(x + 40, y + 16, 3, 7); sleeve(x + 40, y + 10, 3, 6);
      hand(x + 39, y + 6, 4, 4); px(c, x + 40, y + 3, 2, 3, OUT); px(c, x + 40, y + 4, 1, 2, L.skin);
    } else if (kind === 'idle') { // a mug of coffee at the chest
      left(); hand(x + 24, y + 21, 3, 2);
      sleeve(x + 40, sy + 1, 3, 7); sleeve(x + 35, sy + 6, 6, 2);
      px(c, x + 31, sy + 1, 6, 7, OUT); px(c, x + 32, sy + 2, 4, 5, '#efe7da'); px(c, x + 32, sy + 2, 4, 1, '#6b3e1e');
      px(c, x + 30, sy + 3, 1, 3, OUT);
      hand(x + 35, sy + 4, 2, 3);
      var st = tt % 8;
      px(c, x + 33 + (st % 2), sy - 2 - (st >> 1), 1, 2, 'rgba(255,255,255,.6)');
      px(c, x + 35 - (st % 2), sy - 4 - (st >> 1), 1, 2, 'rgba(255,255,255,.35)');
    } else if (kind === 'sleep') { // arms folded on the desk
      left(); sleeve(x + 40, sy + 1, 3, 7); sleeve(x + 33, y + 21, 9, 2);
      hand(x + 25, y + 21, 3, 2); hand(x + 31, y + 21, 3, 2);
    } else { // typing
      var ty = tt % 2;
      left(); sleeve(x + 40, sy + 1, 3, 7); sleeve(x + 35, y + 21, 7, 2);
      hand(x + 24, y + 21 - ty, 3, 2); hand(x + 33, y + 20 + ty, 3, 2);
    }
  }

  function desk(c, x, y, a, frame) {
    var kind = a ? a.state : null;
    var L = a ? look(a) : null;
    var tt = frame + (L ? L.phase : 0);

    // chair back (pushed aside when the desk is free)
    var chx = a ? x + 19 : x + 30;
    px(c, chx, y + 1, 22, 23, OUT); px(c, chx + 1, y + 2, 20, 21, '#4d3d5a');
    px(c, chx + 2, y + 2, 18, 1, '#6a587a'); px(c, chx + 2, y + 3, 1, 19, '#5d4c6b'); px(c, chx + 18, y + 3, 2, 19, '#3b2f45');
    if (!a) { px(c, chx + 9, y + 24, 4, 4, OUT); px(c, chx + 3, y + 28, 16, 1, OUT); }

    if (a) person(c, x, y, L, kind, tt);

    // desk
    px(c, x + 6, y + 24, 56, 3, '#93603a'); px(c, x + 6, y + 24, 56, 1, '#a8744a');
    px(c, x + 6, y + 27, 56, 14, '#6a3e22'); px(c, x + 6, y + 27, 56, 1, '#4e2c17');
    px(c, x + 9, y + 30, 14, 9, '#5d3620'); px(c, x + 14, y + 33, 4, 1, '#c9a26a'); // drawers
    px(c, x + 45, y + 30, 14, 9, '#5d3620'); px(c, x + 50, y + 33, 4, 1, '#c9a26a');
    px(c, x + 6, y + 41, 56, 1, '#3e2414');
    px(c, x + 6, y + 42, 56, 2, 'rgba(0,0,0,.18)'); // shadow on the floor

    // keyboard
    px(c, x + 23, y + 22, 14, 2, '#2f3238'); px(c, x + 23, y + 22, 14, 1, '#4a4e57');

    // monitor
    var mx = x + 44, my = y + 8;
    px(c, mx, my, 18, 14, '#23262b');
    var screen = '#14171b';
    if (kind === 'busy') screen = '#16324a';
    else if (kind === 'needs') screen = '#4a3210';
    else if (kind === 'review') screen = '#17391f';
    else if (kind === 'idle') screen = '#1f2228';
    px(c, mx + 1, my + 1, 16, 12, screen);
    if (kind === 'busy') {
      var cols = ['#7cc4ff', '#9fe8a0', '#ffd27a', '#e6e6e6'];
      for (var i = 0; i < 5; i++) {
        var line = (i + tt) % 6;
        px(c, mx + 3 + (line % 3), my + 2 + i * 2, 3 + ((line * 5 + i) % 9), 1, cols[(i + line) % cols.length]);
      }
    } else if (kind === 'needs') {
      px(c, mx + 8, my + 3, 2, 5, '#ffb547'); px(c, mx + 8, my + 9, 2, 2, '#ffb547');
    } else if (kind === 'review') {
      px(c, mx + 4, my + 7, 2, 2, '#7fe08a'); px(c, mx + 6, my + 8, 2, 2, '#7fe08a');
      px(c, mx + 8, my + 6, 2, 2, '#7fe08a'); px(c, mx + 10, my + 4, 2, 2, '#7fe08a'); px(c, mx + 12, my + 2, 2, 2, '#7fe08a');
    } else if (kind === 'idle') {
      px(c, mx + 2 + ((tt >> 1) % 13), my + 2 + ((tt >> 2) % 9), 2, 2, '#5c6470');
    }
    px(c, mx + 8, my + 14, 2, 2, '#23262b'); px(c, mx + 5, my + 16, 8, 1, '#23262b');

    // papers on a desk at work
    if (a && kind !== 'idle') {
      px(c, x + 9, y + 21, 9, 3, '#f4efe6'); px(c, x + 9, y + 21, 9, 1, '#d8d0c2'); px(c, x + 10, y + 19, 7, 2, '#ffffff');
    }

    // speech bubble
    if (kind === 'needs') bubble(c, x + 45, y - 14 + (tt % 6 < 3 ? -1 : 0), 'needs', '#e08a00');
    else if (kind === 'review') bubble(c, x + 30, y - 12, 'review', '#2fa868');
    else if (kind === 'idle') bubble(c, x + 37, y - 11, 'idle', '#8a7a6a');
    else if (kind === 'sleep') {
      for (var zi = 0; zi < 3; zi++) {
        var zp = (tt + zi * 6) % 18, zx = x + 37 + zi * 4 + (zp >> 3), zy = y + 2 - zp;
        c.globalAlpha = Math.max(0, 1 - zp / 18);
        var zc = '#cfe3ff';
        px(c, zx, zy, 4, 1, zc); px(c, zx + 2, zy + 1, 1, 1, zc); px(c, zx + 1, zy + 2, 1, 1, zc); px(c, zx, zy + 3, 4, 1, zc);
        c.globalAlpha = 1;
      }
    }
  }

  // ---------- frame ----------

  function cellOf(i) { return { x: X0 + (i % COLS) * CELL_W, y: Y0 + Math.floor(i / COLS) * CELL_H }; }

  function bulbs(c, frame) {
    var lamps = [];
    for (var lx = 40; lx < W - 36; lx += 46) if (Math.abs(lx - W / 2) > 75) lamps.push(lx);
    lamps.forEach(function (x, i) {
      var len = 12 + (i % 2) * 8;
      px(c, x, 7, 1, len, '#1b120c');
      var g = c.createRadialGradient(x + 0.5, 9 + len, 0, x + 0.5, 9 + len, 16);
      var a = 0.30 + 0.03 * Math.sin((frame + i * 7) / 5);
      g.addColorStop(0, 'rgba(255, 210, 120,' + a + ')'); g.addColorStop(1, 'rgba(255, 180, 80, 0)');
      c.fillStyle = g; c.fillRect(x - 16, len - 8, 33, 34);
      px(c, x - 1, 7 + len, 3, 1, '#3a2a1a'); px(c, x - 1, 8 + len, 3, 4, '#ffd27a'); px(c, x, 9 + len, 1, 2, '#fff4d1');
    });
  }

  function rackLights(c, frame) {
    var r = rnd(Math.floor(frame / 3) + 1);
    for (var sy = 54; sy < 104; sy += 6) {
      for (var k = 0; k < 4; k++) px(c, W - 25 + k * 3, sy + 1, 1, 1, r() < 0.55 ? '#5dff7a' : '#1e5a2a');
      px(c, W - 13, sy + 1, 1, 1, r() < 0.1 ? '#ff5a4a' : '#5a1e1e');
    }
  }

  // Someone walking to a desk or out of the room: legs, a hoodie with swinging arms, the head.
  function walkerSprite(c, w) {
    var L = w.L, x = Math.round(w.x), y = Math.round(w.y), ph = Math.floor(w.dist / 5) % 2;
    c.fillStyle = 'rgba(0,0,0,.22)'; c.fillRect(x - 7, y - 1, 14, 2);
    var pants = '#3b3f58', shoe = '#1e1a1a', l1 = ph ? -1 : 0, l2 = ph ? 0 : -1;
    px(c, x - 5, y - 11 + l1, 4, 10, OUT); px(c, x - 4, y - 10 + l1, 2, 8, pants); px(c, x - 5, y - 2 + l1, 5, 2, shoe);
    px(c, x + 1, y - 11 + l2, 4, 10, OUT); px(c, x + 2, y - 10 + l2, 2, 8, pants); px(c, x + 1, y - 2 + l2, 5, 2, shoe);
    var by = y - 23, sw = ph ? 1 : -1;
    px(c, x - 12, by + 1 + sw, 4, 12, OUT); px(c, x - 11, by + 2 + sw, 2, 8, L.shirt); px(c, x - 11, by + 10 + sw, 2, 2, L.skin);
    px(c, x + 8, by + 1 - sw, 4, 12, OUT); px(c, x + 9, by + 2 - sw, 2, 8, L.shirt); px(c, x + 9, by + 10 - sw, 2, 2, L.skin);
    px(c, x - 8, by - 1, 16, 1, OUT); px(c, x - 9, by, 1, 13, OUT); px(c, x + 8, by, 1, 13, OUT); px(c, x - 8, by + 13, 16, 1, OUT);
    px(c, x - 8, by, 16, 13, L.shirt); px(c, x - 7, by + 1, 2, 11, L.shirtLight); px(c, x + 5, by + 1, 2, 12, L.shirtDark);
    px(c, x - 2, by + 1, 1, 4, '#f4efe6'); px(c, x + 1, by + 1, 1, 4, '#f4efe6'); px(c, x - 4, by + 9, 8, 1, L.shirtDark);
    px(c, x - 2, by - 2, 4, 2, L.skinDark);
    head(c, L, x - 6, by - 15, 'walk', Math.floor(w.dist));
  }

  function draw() {
    if (!bg) return;
    ctx.drawImage(bg, 0, 0);
    // the door stands open while someone is near it
    if (walkers.some(function (w) { return Math.abs(w.x - DOOR_X) < 14 && w.y < WALL + 20; })) {
      px(ctx, DOOR_X - 11, WALL - 39, 22, 36, '#140d09'); px(ctx, DOOR_X - 11, WALL - 39, 4, 36, '#8a5a36');
    }
    bulbs(ctx, t);
    rackLights(ctx, t);
    if (window.CoworkingRadio) window.CoworkingRadio.draw(ctx, t, W);
    var seated = [];
    var walking = {};
    walkers.forEach(function (w) { if (!w.leaving) walking[w.a.id] = true; });
    agents.forEach(function (a) { if (!walking[a.id] && seats[a.id] !== undefined) seated[seats[a.id]] = a; });
    if (spot) { // warm light on the floor of the chosen desk
      var glow = ctx.createRadialGradient(spot.x, spot.y + 24, 2, spot.x, spot.y + 24, 46);
      glow.addColorStop(0, 'rgba(255, 214, 140, ' + (0.34 * spotA) + ')'); glow.addColorStop(1, 'rgba(255, 190, 110, 0)');
      ctx.fillStyle = glow; ctx.fillRect(spot.x - 50, spot.y - 26, 100, 100);
    }
    // painter's order: what stands lower on the floor is drawn later
    var items = [];
    for (var i = 0; i < deskCount(); i++) items.push({ y: cellOf(i).y + 44, i: i });
    walkers.forEach(function (w) { items.push({ y: w.y, w: w }); });
    items.sort(function (a, b) { return a.y - b.y; });
    items.forEach(function (it) {
      if (it.w) walkerSprite(ctx, it.w);
      else {
        var p = cellOf(it.i);
        if (it.i === pieSeat) { // the desk the pie menu is about
          ctx.globalAlpha = 0.5 + 0.25 * Math.sin(t / 2);
          px(ctx, p.x + 4, p.y - 2, 60, 1, '#ffcf5a'); px(ctx, p.x + 4, p.y + 45, 60, 1, '#ffcf5a');
          px(ctx, p.x + 4, p.y - 2, 1, 48, '#ffcf5a'); px(ctx, p.x + 63, p.y - 2, 1, 48, '#ffcf5a');
          ctx.globalAlpha = 1;
        }
        desk(ctx, p.x, p.y, seated[it.i] || null, t);
        if (reserved[it.i] && !seated[it.i]) { // a sticky note: «занято», someone is on the way
          var bob = t % 10 < 5 ? 0 : 1;
          px(ctx, p.x + 27, p.y + 16 + bob, 11, 9, '#24160e'); px(ctx, p.x + 28, p.y + 17 + bob, 9, 7, '#ffe36e');
          px(ctx, p.x + 28, p.y + 17 + bob, 9, 1, '#f2c84a');
          px(ctx, p.x + 30, p.y + 20 + bob, 5, 1, '#8a6a2a'); px(ctx, p.x + 30, p.y + 22 + bob, 3, 1, '#8a6a2a');
        }
      }
    });
    if (spot) {
      var dim = ctx.createRadialGradient(spot.x, spot.y, 30, spot.x, spot.y, 110);
      dim.addColorStop(0, 'rgba(12, 6, 2, 0)'); dim.addColorStop(1, 'rgba(12, 6, 2, ' + (0.34 * spotA) + ')');
      ctx.fillStyle = dim; ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = spotA;
      // an arrow left of the head, pointing at it (the space over heads belongs to the names of the row above)
      var ax = Math.round(spot.x) - 30 + (t % 8 < 4 ? 0 : 1), ay = Math.round(spot.y) - 9;
      px(ctx, ax - 1, ay - 1, 7, 7, OUT); px(ctx, ax, ay, 5, 5, '#ffcf5a');
      px(ctx, ax + 5, ay, 2, 5, OUT); px(ctx, ax + 5, ay + 1, 1, 3, '#ffcf5a');
      px(ctx, ax + 7, ay + 1, 1, 3, OUT); px(ctx, ax + 6, ay + 2, 1, 1, '#ffcf5a');
      px(ctx, ax, ay, 3, 1, '#fff2c4');
      ctx.globalAlpha = 1;
    }
    drawMoves();
    if (boardHover && seats[boardHover] !== undefined && prefs.view === 'split') { // the card under the pointer: its desk
      var hp = cellOf(seats[boardHover]);
      ctx.globalAlpha = 0.6 + 0.3 * Math.sin(t / 2);
      px(ctx, hp.x + 3, hp.y - 15, 62, 1, '#ffcf5a'); px(ctx, hp.x + 3, hp.y + 46, 62, 1, '#ffcf5a');
      px(ctx, hp.x + 3, hp.y - 15, 1, 62, '#ffcf5a'); px(ctx, hp.x + 64, hp.y - 15, 1, 62, '#ffcf5a');
      ctx.globalAlpha = 1;
    }
  }

  // ---------- data ----------

  // Every agent keeps the desk it got while it is on, so nobody jumps from desk to desk when states change; a new one
  // walks in from the door to the first free desk, one that is gone walks out.
  var seats = {};
  var walkers = [];
  var known = null; // the agents of the last snapshot by id; null before the first, which seats everyone at once
  var SPEED = 46;   // logical pixels a second

  // The agent whose chat is open beside the coworking: a light on their desk that glides from desk to desk, the rest of
  // the room a little dimmer, an arrow over their head.
  var selected = null;
  var spot = null; // where the light is now, in logical pixels
  var spotA = 0;   // how bright it is: it fades in on a choice and out when the mark is taken off
  var dismissed = null; // the chat beside the view the person unmarked with a click on the floor; the chat stays open

  function spotTarget() {
    if (!selected || seats[selected] === undefined) return null;
    var p = cellOf(seats[selected]);
    return { x: p.x + 34, y: p.y + 16 };
  }

  function select(id) {
    if (id === selected) return;
    selected = id;
    renderLabels();
    markBoard();
    kick();
  }

  function spotMoving() {
    var tg = spotTarget();
    if (Math.abs(spotA - (tg ? 1 : 0)) > 0.01) return true;
    return !!(tg && (!spot || Math.abs(spot.x - tg.x) > 0.3 || Math.abs(spot.y - tg.y) > 0.3));
  }

  // A desk chosen from its pie menu waits for the one asked to it: { chat: id, or null for the next new agent, until }.
  var reserved = {};
  var RESERVE_MS = 3 * 60 * 1000;

  function dropStale() {
    var now = Date.now();
    for (var k in reserved) if (reserved[k].until < now) delete reserved[k];
  }

  function deskCount() {
    var top = -1;
    for (var id in seats) top = Math.max(top, seats[id]);
    walkers.forEach(function (w) { top = Math.max(top, w.seat); });
    for (var k in reserved) top = Math.max(top, +k);
    var n = Math.max(COLS, top + 2); // always one empty desk to ask someone to
    return prefs.spare === 'row' ? Math.ceil(n / COLS) * COLS : n;
  }

  function freeSeat(id) {
    dropStale();
    var k, used = {};
    for (var sid in seats) used[seats[sid]] = true;
    walkers.forEach(function (w) { if (w.leaving) used[w.seat] = true; });
    if (pins[id] !== undefined && !used[pins[id]]) return pins[id];
    if (places[id] !== undefined && !used[places[id]] && !reserved[places[id]]) return places[id];
    for (k in reserved) if (reserved[k].chat === id) { delete reserved[k]; return pin(id, +k); }
    for (k in reserved) if (reserved[k].chat === null && !used[k]) { delete reserved[k]; return pin(id, +k); }
    var taken = {};
    for (var pid in pins) taken[pins[pid]] = true;
    for (var i = 0; ; i++) if (!used[i] && !reserved[i] && !taken[i]) return i;
  }

  // ---------- desks kept for chats ----------
  // A chat seated through the pie menu keeps its desk: while its agent sleeps it dozes there, and it wakes at the same
  // desk. Kept in the app's storage, for every viewer and across reloads.
  var pins = {};
  var lastData = null;

  function pin(id, seat) { pins[id] = seat; savePins(); return seat; }
  function savePins() { if (host) host.storage.user.set('desks', pins).catch(function () {}); }

  // the live agents and, at their desks, the pinned chats whose agents sleep
  function build(data) {
    var live = normalize(data), on = {};
    live.forEach(function (a) { on[a.id] = true; });
    var sleepers = data.sleepers || [], known = {};
    sleepers.forEach(function (c) { known[c.id] = true; });
    var dirty = false;
    for (var id in pins) if (!on[id] && !known[id]) { delete pins[id]; dirty = true; } // the chat is gone
    if (dirty) savePins();
    return live.concat(sleepers.filter(function (c) { return pins[c.id] !== undefined && !on[c.id]; }).map(function (c) {
      return { id: c.id, name: c.title, workspace: c.workspace || '', provider: c.provider, state: 'sleep' };
    }));
  }

  function relayout() { if (lastData) layout(build(lastData)); }

  function deskTaken(i) {
    for (var id in seats) if (seats[id] === i) return true;
    return walkers.some(function (w) { return w.seat === i; });
  }

  // From the door along the wall, down the gap to the left of the desk's column, along the row behind the chairs, then in
  // behind the desk: nobody walks through a desk.
  function route(seat) {
    var p = cellOf(seat), top = Y0 - 4, aisle = p.y - 4, gap = p.x - 4;
    var path = [{ x: DOOR_X, y: WALL + 3 }, { x: DOOR_X, y: top }];
    if (aisle > top) path.push({ x: gap, y: top }, { x: gap, y: aisle });
    path.push({ x: p.x + 30, y: aisle }, { x: p.x + 30, y: p.y + 21 });
    return path;
  }

  function walk(a, seat, leaving) {
    var path = route(seat);
    if (leaving) path.reverse();
    walkers = walkers.filter(function (w) { return w.a.id !== a.id; });
    walkers.push({ a: a, L: look(a), seat: seat, leaving: leaving, path: path, i: 1, x: path[0].x, y: path[0].y, dist: 0 });
    kick();
  }

  function seatAgents(list) {
    var now = {};
    list.forEach(function (a) { now[a.id] = a; });
    Object.keys(seats).forEach(function (id) {
      if (now[id]) return;
      var seat = seats[id];
      delete seats[id];
      if (known && known[id]) walk(known[id], seat, true);
    });
    var own = function (a) { return pins[a.id] !== undefined || places[a.id] !== undefined ? 0 : 1; };
    list.slice().sort(function (a, b) { return own(a) - own(b); }).forEach(function (a) {
      if (seats[a.id] !== undefined) return;
      seats[a.id] = freeSeat(a.id);
      if (known) walk(a, seats[a.id], false);
    });
    known = now;
  }

  var raf = 0, lastFrame = 0;
  function step() {
    var ts = Date.now();
    var dt = lastFrame ? Math.min(0.05, (ts - lastFrame) / 1000) : 0;
    lastFrame = ts;
    var arrived = false;
    walkers = walkers.filter(function (w) {
      var left = (w.speed || SPEED) * dt;
      while (left > 0 && w.i < w.path.length) {
        var tg = w.path[w.i], dx = tg.x - w.x, dy = tg.y - w.y, d = Math.sqrt(dx * dx + dy * dy);
        if (d <= left) { w.x = tg.x; w.y = tg.y; w.i++; left -= d; w.dist += d; }
        else { w.x += dx / d * left; w.y += dy / d * left; w.dist += left; left = 0; }
      }
      if (w.i >= w.path.length) { arrived = true; return false; }
      return true;
    });
    if (arrived) renderLabels();
    var tg = spotTarget();
    if (tg) {
      if (!spot) spot = { x: tg.x, y: tg.y };
      var k = 1 - Math.pow(0.0006, dt); // eases in about half a second
      spot.x += (tg.x - spot.x) * k; spot.y += (tg.y - spot.y) * k;
      if (Math.abs(tg.x - spot.x) < 0.3 && Math.abs(tg.y - spot.y) < 0.3) { spot.x = tg.x; spot.y = tg.y; }
    }
    var want = tg ? 1 : 0;
    spotA += (want - spotA) * (1 - Math.pow(0.002, dt));
    if (Math.abs(want - spotA) < 0.01) spotA = want;
    if (!tg && spotA === 0) spot = null;
    draw();
    if (walkers.length || spotMoving()) raf = setTimeout(step, 33); // a timer, not animation frames: it runs in a hidden frame too
    else { raf = 0; lastFrame = 0; }
  }
  function kick() { if (!raf) { lastFrame = 0; raf = setTimeout(step, 33); } }

  // The room takes the whole window: its logical size follows the window's proportions, so a wide screen gets a longer
  // wall and more desks in a row, and the pixels stay whole from 3× up.
  function fit() {
    var vw = stage.clientWidth || document.documentElement.clientWidth || window.innerWidth, vh = window.innerHeight;
    var s = Math.min(vh / 200, vw / 330);
    if (s >= 3) s = Math.floor(s);
    AUTO_S = Math.max(1, s);
    S = prefs.zoom === 'auto' ? AUTO_S : +prefs.zoom;
    var cell = CELLS[prefs.density] || CELLS.normal;
    CELL_W = cell[0]; CELL_H = cell[1];
    W = Math.ceil(vw / S);
    var fits = Math.max(1, Math.floor((W - 60) / CELL_W));
    COLS = prefs.cols === 'auto' ? fits : Math.max(1, +prefs.cols);
    W = Math.max(W, COLS * CELL_W + 68); // a fixed row wider than the window: the whole room is shown smaller
    EFF = vw / W;
    var usable = W - 60;
    X0 = Math.round(14 + (usable - COLS * CELL_W) / 2);
    var n = deskCount();
    return Math.max(Math.ceil(vh / EFF), Y0 + Math.ceil(n / COLS) * CELL_H + 4);
  }

  function renderLabels() {
    var walking = {};
    walkers.forEach(function (w) { if (!w.leaving) walking[w.a.id] = true; });
    labels.innerHTML = '';
    agents.forEach(function (a) {
      if (walking[a.id] || seats[a.id] === undefined) return;
      var shown = prefs.labels === 'all' || a.id === selected || a.id === hovered ||
        (prefs.labels === 'smart' && (a.state === 'needs' || a.state === 'review'));
      if (!shown) return;
      var i = seats[a.id];
      var p = cellOf(i);
      var d = document.createElement('div');
      d.className = 'label ' + a.state + (a.id === selected ? ' sel' : '');
      d.style.left = ((p.x + 34) / W * 100) + '%';
      d.style.top = ((p.y + 45) / H * 100) + '%';
      d.title = a.name + '\n' + a.workspace + ' · ' + (a.provider || '') + ' · ' + LABELS[a.state] +
        (a.since ? ', с ' + new Date(a.since).toLocaleTimeString() : '') + '\nправый клик — действия';
      var n1 = document.createElement('span'); n1.className = 'n'; n1.textContent = a.name;
      var s = document.createElement('span'); s.className = 's'; s.textContent = LABELS[a.state];
      if (a.workspace) {
        var pr = document.createElement('span'); pr.className = 'p'; pr.textContent = ' · ' + a.workspace;
        s.appendChild(pr);
      }
      d.appendChild(n1); d.appendChild(s);
      d.addEventListener('click', function () { if (a.state === 'sleep') agentMenu(a); else openAgent(a); });
      d.addEventListener('contextmenu', function (e) { e.preventDefault(); agentMenu(a); });
      labels.appendChild(d);
    });
  }

  function layout(list, initial) {
    agents = list.slice();
    if (!initial) seatAgents(agents);
    var h = fit();
    if (h !== H || W !== canvas.width || !bg) {
      H = h; canvas.width = W; canvas.height = H; bg = drawRoom(H);
      stage.style.setProperty('--s', EFF + 'px');
      document.getElementById('neon').style.top = (22 / H * 100) + '%'; // pinned to the wall, not to the room's height
    }

    renderLabels();

    var tally = { busy: 0, needs: 0, review: 0, idle: 0, sleep: 0 };
    agents.forEach(function (a) { tally[a.state]++; });
    counts.innerHTML = '';
    [['busy', 'работают'], ['needs', 'ждут тебя'], ['review', 'готовы'], ['idle', 'свободны'], ['sleep', 'дремлют']].forEach(function (c) {
      if (c[0] === 'sleep' && !tally.sleep) return;
      var sp = document.createElement('span'); sp.className = c[0];
      var b = document.createElement('b'); b.textContent = tally[c[0]];
      sp.appendChild(b); sp.appendChild(document.createTextNode(' ' + c[1]));
      counts.appendChild(sp);
    });
    renderBoard();
    draw();
  }

  function normalize(data) {
    return (data.agents || []).map(function (a) {
      return {
        id: a.id, name: a.name || 'Без названия', workspace: a.workspace || '', provider: a.provider,
        since: a.since, state: LABELS[a.state] && a.state !== 'sleep' ? a.state : 'idle',
        snippet: a.snippet || '', turn: a.turn || null, model: a.model || null, ask: a.ask || null,
        summary: a.summary || null, summaryAt: a.summaryAt || null, summaries: 'summary' in a
      };
    });
  }

  function showNotice(html) {
    if (html) { notice.innerHTML = html; notice.hidden = false; } else { notice.hidden = true; }
  }

  var FEEDER = '<code>systemctl --user start klodik-coworking</code>';
  var lastAt = 0;

  function snapshot(hl) { // the app's storage first (it is there on the app's own page too), then the workspace file
    return hl.storage.install.get('snapshot').then(function (v) {
      if (v && v.agents) return v;
      throw new Error('empty');
    }).catch(function () {
      return hl.files.read(FILE).then(function (text) { return JSON.parse(text); });
    });
  }

  function tick(hl) {
    snapshot(hl).then(function (data) {
      if (data.updatedAt !== lastAt) {
        lastAt = data.updatedAt;
        world = { projects: data.projects || [], sleepers: data.sleepers || [] };
        lastData = data;
        layout(build(data));
      }
      var age = Date.now() - data.updatedAt;
      updated.textContent = (data.asleep ? data.asleep + ' выключено · ' : '') + new Date(data.updatedAt).toLocaleTimeString();
      showNotice(age > STALE_MS ? 'Снимок устарел на ' + Math.round(age / 1000) + ' с: похоже, фидер остановлен. ' + FEEDER : '');
    }).catch(function (err) {
      var code = err && (err.code || err.message) || String(err);
      showNotice('Нет снимка агентов (' + String(code).replace(/[<>&]/g, '') + '). Запусти фидер: ' + FEEDER);
    });
  }

  // animation: 8 frames a second is enough for pixel art and costs nothing
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  setInterval(function () { if (!document.hidden && !reduce) { t++; draw(); } }, 125);

  // A click on a person or their name opens their chat: in this window from the pane, in the window used last from
  // the app's own page (the fork's host takes pane.open "chat:<id>").
  var host = null;
  function agentAt(e) {
    var r = canvas.getBoundingClientRect();
    var lx = (e.clientX - r.left) / r.width * W, ly = (e.clientY - r.top) / r.height * H;
    for (var k = 0; k < agents.length; k++) {
      var seat = seats[agents[k].id];
      if (seat === undefined) continue;
      var p = cellOf(seat);
      if (lx >= p.x + 4 && lx <= p.x + 66 && ly >= p.y - 14 && ly <= p.y + 44) return agents[k];
    }
    return null;
  }
  function openAgent(a) {
    if (!a || !host) return;
    dismissed = null;
    select(a.id);
    host.pane.open('chat:' + a.id).catch(function () {
      showNotice('Этот harnessly ещё не умеет открывать чат из приложения.');
    });
  }
  // ---------- an empty desk: whom to ask to it ----------

  var pieSeat = -1;
  var world = { projects: [], sleepers: [] }; // from the feeder's snapshot

  function emptyDeskAt(e) {
    var r = canvas.getBoundingClientRect();
    var lx = (e.clientX - r.left) / r.width * W, ly = (e.clientY - r.top) / r.height * H;
    for (var i = 0; i < deskCount(); i++) {
      var p = cellOf(i);
      if (lx >= p.x + 4 && lx <= p.x + 66 && ly >= p.y - 2 && ly <= p.y + 44 && !deskTaken(i)) return i;
    }
    return null;
  }

  function ago(ms) {
    var m = Math.max(1, Math.round((Date.now() - ms) / 60000));
    return m < 60 ? m + ' мин' : m < 1440 ? Math.round(m / 60) + ' ч' : Math.round(m / 1440) + ' дн';
  }

  function plural(n, one, few, many) {
    var a = n % 10, b = n % 100;
    return n + ' ' + (a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many);
  }

  function ask(seat, chat, target) {
    reserved[seat] = { chat: chat, until: Date.now() + RESERVE_MS };
    kick();
    if (!host) return;
    host.pane.open(target).catch(function () {
      delete reserved[seat];
      showNotice('Этот harnessly пока не умеет звать агентов из коворкинга: нужна страница форка.');
    });
  }

  function seatChat(seat, c) {
    pin(c.id, seat);
    relayout(); // in it walks and dozes at the desk; the first message wakes the agent there
    dismissed = null;
    select(c.id);
    if (host) host.pane.open('chat:' + c.id).catch(function () {});
  }

  function providers(seat, pid) {
    return [
      { label: 'Claude', hint: 'Claude Code', act: function () { ask(seat, null, 'new:claude:' + pid); } },
      { label: 'Codex', hint: 'Codex CLI', act: function () { ask(seat, null, 'new:codex:' + pid); } }
    ];
  }

  function chatsRing(seat, list, from) {
    var page = list.slice(from, from + 7).map(function (c) {
      return { label: c.title, hint: ago(c.at) + ' · ' + (c.provider === 'codex' ? 'Codex' : 'Claude'),
        act: function () { seatChat(seat, c); } };
    });
    if (list.length > from + 7) page.push({ label: 'Ещё…', hint: plural(list.length - from - 7, 'чат', 'чата', 'чатов'),
      items: function () { return chatsRing(seat, list, from + 7); } });
    return page;
  }

  function deskMenu(seat) {
    var p = cellOf(seat), r = canvas.getBoundingClientRect();
    var projects = world.projects || [], sleepers = world.sleepers || [];
    var byProject = function (pid) { return sleepers.filter(function (c) { return (c.project || null) === pid; }); };

    var newRing = function () {
      return projects.map(function (q) {
        return { label: q.name + '…', items: function () { return providers(seat, q.id); } };
      }).concat([{ label: 'Без проекта…', kind: 'free', items: function () { return providers(seat, '-'); } }]);
    };
    var oldRing = function () {
      var ring = projects.filter(function (q) { return byProject(q.id).length; }).map(function (q) {
        var list = byProject(q.id);
        return { label: q.name + '…', hint: plural(list.length, 'чат', 'чата', 'чатов'), items: function () { return chatsRing(seat, list, 0); } };
      });
      var loose = byProject(null);
      if (loose.length) ring.push({ label: 'Без проекта…', kind: 'free', hint: plural(loose.length, 'чат', 'чата', 'чатов'),
        items: function () { return chatsRing(seat, loose, 0); } });
      return ring.length ? ring : [{ label: 'спящих чатов нет', kind: 'off' }];
    };

    pieSeat = seat;
    kick();
    window.CoworkingPie.open({
      x: r.left + (p.x + 34) / W * r.width,
      y: r.top + (p.y + 18) / H * r.height,
      title: 'Свободный стол',
      items: [
        { label: 'Позвать нового агента…', items: newRing },
        { label: 'Посадить сюда чат…', hint: sleepers.length ? plural(sleepers.length, 'спит', 'спят', 'спят') : '', items: oldRing }
      ],
      onClose: function () { pieSeat = -1; draw(); }
    });
  }

  function say(text) { // a short notice: the host's toast, else the bar's notice for a moment
    if (host && host.ui && host.ui.toast) { host.ui.toast(text).catch(function () { showNotice(text); }); return; }
    showNotice(text);
  }

  function stopAgent(a, force, release) {
    if (!host) return;
    host.pane.open((force ? 'stop!:' : 'stop:') + a.id).then(function () {
      if (release) { delete pins[a.id]; savePins(); }
    }, function (e) {
      say('Не остановился: ' + String(e && e.message || e).replace(/[<>&]/g, ''));
    });
  }

  // right click on an agent: what to do with them
  function anchorOf(a, pt) {
    if (pt) return pt;
    var p = cellOf(seats[a.id]), r = canvas.getBoundingClientRect();
    return { x: r.left + (p.x + 34) / W * r.width, y: r.top + (p.y + 18) / H * r.height };
  }

  function agentMenu(a, pt) {
    if (a.state === 'sleep') { sleeperMenu(a, pt); return; }
    var seat = seats[a.id], p = cellOf(seat), r = canvas.getBoundingClientRect();
    var working = a.state === 'busy' || a.state === 'needs';
    var items = [
      { label: 'Открыть чат', act: function () { openAgent(a); } },
      { label: working ? 'Остановить, хотя работает' : 'Остановить терминал',
        hint: working ? 'прервёт его работу' : 'история останется', act: function () { stopAgent(a, working, false); } }
    ];
    items.push({ label: 'Пересадить…', hint: 'выбрать стол', act: function () { startMove(a); } });
    if (pins[a.id] !== undefined) items.push({ label: 'Остановить и отпустить со стола', hint: 'уйдёт домой',
      act: function () { stopAgent(a, working, true); } });
    pieSeat = seat;
    window.CoworkingPie.open({
      x: anchorOf(a, pt).x,
      y: anchorOf(a, pt).y,
      title: a.name,
      items: items,
      onClose: function () { pieSeat = -1; draw(); }
    });
  }

  canvas.addEventListener('contextmenu', function (e) {
    var a = agentAt(e);
    if (!a) return;
    e.preventDefault();
    agentMenu(a);
  });

  function sleeperMenu(a, pt) {
    var seat = seats[a.id], p = cellOf(seat), r = canvas.getBoundingClientRect();
    pieSeat = seat;
    window.CoworkingPie.open({
      x: anchorOf(a, pt).x,
      y: anchorOf(a, pt).y,
      title: a.name,
      items: [
        { label: 'Открыть чат', hint: 'разбудит первое сообщение', act: function () { openAgent(a); } },
        { label: 'Пересадить…', hint: 'выбрать стол', act: function () { startMove(a); } },
        { label: 'Отпустить со стола', act: function () { delete pins[a.id]; savePins(); relayout(); } }
      ],
      onClose: function () { pieSeat = -1; draw(); }
    });
  }

  canvas.addEventListener('click', function (e) {
    if (justDragged) { justDragged = false; return; }
    if (moving) {
      var to = deskAt(e);
      if (to !== null) moveTo(moving, to);
      endMove();
      return;
    }
    var r = canvas.getBoundingClientRect();
    if (window.CoworkingRadio && window.CoworkingRadio.hit((e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * H)) return;
    var a = agentAt(e);
    if (a && a.state === 'sleep') { sleeperMenu(a); return; }
    if (a) { openAgent(a); return; }
    var free = emptyDeskAt(e);
    if (free !== null) { deskMenu(free); return; }
    if (selected) { dismissed = selected; select(null); } // only the mark goes: the chat beside stays as it is
  });
  canvas.addEventListener('mousemove', function (e) {
    var r = canvas.getBoundingClientRect();
    var onRadio = window.CoworkingRadio && window.CoworkingRadio.over((e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * H);
    var a = agentAt(e);
    canvas.style.cursor = drag && drag.on ? 'grabbing' : moving ? (deskAt(e) !== null ? 'copy' : 'not-allowed') :
      onRadio || a || emptyDeskAt(e) !== null ? 'pointer' : '';
    var h = a ? a.id : null;
    if (h !== hovered) { hovered = h; if (prefs.labels !== 'all') renderLabels(); }
    if (moving) { var o = deskAt(e); if (o !== overDesk) { overDesk = o; draw(); } }
  });
  canvas.addEventListener('mouseleave', function () {
    if (hovered) { hovered = null; if (prefs.labels !== 'all') renderLabels(); }
  });

  // ---------- moving agents between desks ----------
  // Drag an agent to another desk (or «Пересадить…» in their menu, then a click on the desk): a free desk is theirs, a
  // taken one is swapped. They walk there along the aisles; the desk is kept for them in this person's storage.

  var hovered = null;   // the agent under the pointer: their name shows when names are not all shown
  var moving = null;    // the agent a desk is being picked for
  var overDesk = null;  // the desk under the pointer while moving or dragging
  var drag = null;      // { a, x, y, on }
  var justDragged = false;

  function deskAt(e) {
    var r = canvas.getBoundingClientRect();
    var lx = (e.clientX - r.left) / r.width * W, ly = (e.clientY - r.top) / r.height * H;
    for (var i = 0; i < deskCount(); i++) {
      var p = cellOf(i);
      if (lx >= p.x + 2 && lx <= p.x + CELL_W - 4 && ly >= p.y - 14 && ly <= p.y + 46) return i;
    }
    return null;
  }

  function savePlaces() { if (host) host.storage.user.set('places', places).catch(function () {}); }

  function place(id, seat) {
    for (var k in places) if (places[k] === seat && k !== id) delete places[k];
    places[id] = seat;
    if (pins[id] !== undefined) pins[id] = seat; // a kept desk moves with its chat
  }

  // from one desk to another: out behind the chair, along the row, down the gap between columns, in behind the desk
  function stroll(a, from, to) {
    var pa = cellOf(from), pb = cellOf(to);
    var path = [{ x: pa.x + 30, y: pa.y + 21 }, { x: pa.x + 30, y: pa.y - 4 }];
    if (pa.y !== pb.y) path.push({ x: pa.x - 4, y: pa.y - 4 }, { x: pa.x - 4, y: pb.y - 4 });
    path.push({ x: pb.x + 30, y: pb.y - 4 }, { x: pb.x + 30, y: pb.y + 21 });
    walkers = walkers.filter(function (w) { return w.a.id !== a.id; });
    // across the room briskly: a move is the person's wish, not someone arriving
    walkers.push({ a: a, L: look(a), seat: to, leaving: false, path: path, i: 1, x: path[0].x, y: path[0].y, dist: 0, speed: 110 });
  }

  function byId(id) { for (var k = 0; k < agents.length; k++) if (agents[k].id === id) return agents[k]; return null; }

  // several agents to new desks at once ({id: seat}), each walking there
  function reseat(next) {
    var moved = false;
    Object.keys(next).forEach(function (id) {
      var a = byId(id), from = seats[id], to = next[id];
      if (!a || from === undefined || from === to) return;
      seats[id] = to;
      place(id, to);
      delete reserved[to];
      stroll(a, from, to);
      moved = true;
    });
    if (!moved) return false;
    savePlaces(); savePins();
    layout(agents, true); // the room may need more rows
    kick();
    return true;
  }

  function moveTo(a, to) {
    var from = seats[a.id];
    if (from === undefined || from === to) return;
    if (walkers.some(function (w) { return w.leaving && w.seat === to; })) { say('Этот стол ещё освобождается'); return; }
    var next = {};
    next[a.id] = to;
    for (var id in seats) if (seats[id] === to && id !== a.id) next[id] = from; // the one there takes the other desk
    reseat(next);
  }

  function startMove(a) {
    moving = a; overDesk = null;
    showNotice('Куда пересадить «' + a.name.replace(/[<>&]/g, '') + '»? Кликни по столу · Esc — отмена');
    draw();
  }
  function endMove() { moving = null; overDesk = null; showNotice(''); draw(); }

  canvas.addEventListener('mousedown', function (e) {
    if (e.button !== 0 || moving) return;
    var a = agentAt(e);
    if (a) drag = { a: a, x: e.clientX, y: e.clientY, on: false, lx: 0, ly: 0 };
  });
  window.addEventListener('mousemove', function (e) {
    if (!drag) return;
    if (!drag.on && Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) < 7) return;
    drag.on = true;
    var r = canvas.getBoundingClientRect();
    drag.lx = (e.clientX - r.left) / r.width * W; drag.ly = (e.clientY - r.top) / r.height * H;
    overDesk = deskAt(e);
    draw();
  });
  window.addEventListener('mouseup', function (e) {
    if (!drag) return;
    var d = drag; drag = null;
    if (!d.on) return;
    justDragged = true; setTimeout(function () { justDragged = false; }, 0);
    var to = deskAt(e);
    overDesk = null;
    if (to !== null) moveTo(d.a, to);
    draw();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && (moving || drag)) { drag = null; endMove(); }
  });

  // the desk it would go to, and the one carried under the pointer
  function drawMoves() {
    var who = drag && drag.on ? drag.a : moving;
    if (!who) return;
    if (overDesk !== null && overDesk !== seats[who.id]) {
      var p = cellOf(overDesk), swap = deskTaken(overDesk);
      var c = swap ? '#8fd0ff' : '#8fe89a';
      ctx.globalAlpha = 0.65 + 0.25 * Math.sin(t / 2);
      px(ctx, p.x + 3, p.y - 15, 62, 1, c); px(ctx, p.x + 3, p.y + 46, 62, 1, c);
      px(ctx, p.x + 3, p.y - 15, 1, 62, c); px(ctx, p.x + 64, p.y - 15, 1, 62, c);
      ctx.globalAlpha = 1;
    }
    var from = cellOf(seats[who.id]);
    ctx.globalAlpha = 0.4; // their own desk, being left
    px(ctx, from.x + 3, from.y - 15, 62, 1, '#ffcf5a'); px(ctx, from.x + 3, from.y + 46, 62, 1, '#ffcf5a');
    ctx.globalAlpha = 1;
    if (drag && drag.on) walkerSprite(ctx, { L: look(who), x: drag.lx, y: drag.ly + 22, dist: Math.floor(t * 2) });
  }

  // ---------- arranging the room ----------

  // each project together, a project that fits in a row starting a row of its own
  function arrangeByProject() {
    var list = agents.filter(function (a) { return seats[a.id] !== undefined; }).sort(function (a, b) {
      return (a.workspace || '~').localeCompare(b.workspace || '~') || a.name.localeCompare(b.name);
    });
    var next = {}, i = 0, k = 0;
    while (k < list.length) {
      var ws = list[k].workspace, n = 0;
      while (k + n < list.length && list[k + n].workspace === ws) n++;
      var left = COLS - (i % COLS);
      if (i % COLS && n <= COLS && n > left) i += left;
      for (var j = 0; j < n; j++) next[list[k + j].id] = i++;
      k += n;
    }
    places = {};
    if (!reseat(next)) say('Все уже сидят по проектам');
  }

  // nobody leaves gaps: the agents in their order move to the first desks
  function closeGaps() {
    var list = agents.filter(function (a) { return seats[a.id] !== undefined; })
      .sort(function (a, b) { return seats[a.id] - seats[b.id]; });
    var next = {};
    list.forEach(function (a, i) { next[a.id] = i; });
    places = {};
    if (!reseat(next)) say('Пробелов нет');
  }

  function forgetPlaces() {
    places = {}; savePlaces();
    say('Места забыты: новые агенты сядут по порядку');
  }

  // ---------- the board: every agent in words ----------
  // The room shows who is where; the board says what each one does: the whole title, the project, how long it has been
  // at it and what it said last. Beside the room (split) or instead of it (board), grouped by what they wait for or by
  // project. A card opens the chat like the person does, a right click gives the same menu.

  var board = document.getElementById('board');
  var boardHover = null;
  var STATE_ORDER = ['needs', 'review', 'busy', 'idle', 'sleep'];
  var GROUP_NAMES = { needs: 'Ждут тебя', review: 'Готово, посмотри', busy: 'Работают', idle: 'Свободны', sleep: 'Дремлют' };

  function dur(ms) {
    var sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 60) return sec + ' с';
    var m = Math.round(sec / 60);
    if (m < 60) return m + ' мин';
    var h = Math.floor(m / 60);
    return h < 24 ? h + ' ч' + (m % 60 ? ' ' + (m % 60) + ' мин' : '') : Math.floor(h / 24) + ' дн';
  }

  function plainText(md) {
    return String(md || '').replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s*[-•]\s*/gm, '').replace(/\s+/g, ' ').trim();
  }

  // what the agent is up to, in a line
  function doing(a) {
    var now = Date.now(), tr = a.turn || {}, tools = tr.tools ? ' · ' + plural(tr.tools, 'действие', 'действия', 'действий') : '';
    if (a.state === 'needs') {
      var ask = a.ask && a.ask[1] ? a.ask[0] + ': «' + a.ask[1] + '»' : 'ждёт твоего ответа';
      return ask + (a.since ? ' · ' + dur(now - a.since) : '');
    }
    if (a.state === 'busy') return 'работает ' + dur(now - (tr.startedAt || a.since || now)) + tools;
    if (a.state === 'review') return 'закончил ' + (tr.endedAt ? dur(now - tr.endedAt) + ' назад' : '') +
      (tr.startedAt && tr.endedAt ? ' · ход ' + dur(tr.endedAt - tr.startedAt) : '') + tools;
    if (a.state === 'sleep') return 'чат держит стол, агент выключен';
    return 'свободен' + (a.since ? ' ' + dur(now - a.since) : '');
  }

  var PROJECT_COLORS = ['#e07a3f', '#3a7bd5', '#4caf6a', '#e86aa6', '#f0a43a', '#6a5acd', '#2f9e8f', '#d9534f', '#2d8fb3', '#b8553a'];
  function projectColor(name) { return PROJECT_COLORS[Math.floor(rnd(hash(name || '-'))() * PROJECT_COLORS.length)]; }

  function avatar(a) {
    var c = document.createElement('canvas');
    c.width = 20; c.height = 22; c.className = 'av';
    try { head(c.getContext('2d'), look(a), 4, 7, 'walk', 0); } catch (e) {}
    return c;
  }

  function card(a) {
    var d = document.createElement('div');
    d.className = 'card ' + a.state + (a.id === selected ? ' sel' : '');
    d.dataset.id = a.id;
    var top = document.createElement('div'); top.className = 'ctop';
    top.appendChild(avatar(a));
    var t = document.createElement('div'); t.className = 'ctitle'; t.textContent = a.name;
    top.appendChild(t);
    d.appendChild(top);
    var meta = document.createElement('div'); meta.className = 'cmeta';
    var pr = document.createElement('span'); pr.className = 'proj'; pr.textContent = a.workspace || 'без проекта';
    pr.style.setProperty('--pc', projectColor(a.workspace));
    meta.appendChild(pr);
    var who = document.createElement('span'); who.className = 'who';
    who.textContent = (a.provider === 'codex' ? 'Codex' : 'Claude') + (a.model ? ' · ' + a.model : '');
    meta.appendChild(who);
    d.appendChild(meta);
    var st = document.createElement('div'); st.className = 'cstate'; st.textContent = doing(a);
    d.appendChild(st);
    // what the whole chat is about, in the cheapest model's words (feeder: summary.py)
    if (a.summary) {
      var sm = document.createElement('div'); sm.className = 'csum'; sm.textContent = a.summary;
      if (a.summaryAt) sm.title = 'Кратко по всему чату (Haiku), ' + dur(Date.now() - a.summaryAt) + ' назад';
      d.appendChild(sm);
    } else if (a.summaries) {
      var wait = document.createElement('div'); wait.className = 'csum wait'; wait.textContent = 'описание чата готовится…';
      d.appendChild(wait);
    }
    var snip = plainText(a.snippet);
    if (snip && a.state !== 'busy') {
      var sn = document.createElement('div'); sn.className = 'csnip'; sn.textContent = snip;
      sn.title = 'Начало последнего ответа';
      d.appendChild(sn);
    }
    d.title = a.name + '\nклик — открыть чат, правый клик — действия';
    d.addEventListener('click', function (e) { if (a.state === 'sleep') agentMenu(a, { x: e.clientX, y: e.clientY }); else openAgent(a); });
    d.addEventListener('contextmenu', function (e) { e.preventDefault(); agentMenu(a, { x: e.clientX, y: e.clientY }); });
    d.addEventListener('mouseenter', function () { boardHover = a.id; hovered = a.id; renderLabels(); draw(); });
    d.addEventListener('mouseleave', function () { if (boardHover === a.id) { boardHover = null; hovered = null; renderLabels(); draw(); } });
    return d;
  }

  function renderBoard() {
    if (!board || prefs.view === 'room') return;
    var keep = board.querySelector('.groups'), scroll = keep ? keep.scrollTop : 0;
    board.innerHTML = '';
    var head = document.createElement('div'); head.className = 'bhead';
    var h = document.createElement('b'); h.textContent = 'Табло';
    head.appendChild(h);
    var sw = document.createElement('div'); sw.className = 'cseg';
    [['state', 'по статусу'], ['project', 'по проектам']].forEach(function (o) {
      var b = btn(o[1], '', function () { prefs.group = o[0]; savePrefs(); renderBoard(); });
      if (prefs.group === o[0]) b.classList.add('cur');
      sw.appendChild(b);
    });
    head.appendChild(sw);
    board.appendChild(head);

    var groups = [], by = {};
    var rank = function (a) { return STATE_ORDER.indexOf(a.state); };
    agents.forEach(function (a) {
      var k = prefs.group === 'project' ? (a.workspace || 'без проекта') : a.state;
      if (!by[k]) { by[k] = []; groups.push(k); }
      by[k].push(a);
    });
    if (prefs.group === 'project') groups.sort(function (x, y) { return x.localeCompare(y); });
    else groups.sort(function (x, y) { return STATE_ORDER.indexOf(x) - STATE_ORDER.indexOf(y); });

    var box = document.createElement('div'); box.className = 'groups';
    groups.forEach(function (k) {
      var list = by[k].slice().sort(function (x, y) {
        return (prefs.group === 'project' ? rank(x) - rank(y) : 0) || (y.since || 0) - (x.since || 0);
      });
      var g = document.createElement('section'); g.className = 'group ' + (prefs.group === 'state' ? k : 'proj-group');
      var gh = document.createElement('h2');
      gh.textContent = prefs.group === 'state' ? GROUP_NAMES[k] : k;
      if (prefs.group === 'project') gh.style.setProperty('--pc', projectColor(k));
      var n = document.createElement('small'); n.textContent = list.length;
      gh.appendChild(n);
      g.appendChild(gh);
      list.forEach(function (a) { g.appendChild(card(a)); });
      box.appendChild(g);
    });
    if (!groups.length) {
      var e = document.createElement('p'); e.className = 'bempty'; e.textContent = 'Никто не работает. Позови агента: клик по свободному столу.';
      box.appendChild(e);
    }
    board.appendChild(box);
    box.scrollTop = scroll;
  }

  function markBoard() {
    if (!board) return;
    Array.prototype.forEach.call(board.querySelectorAll('.card'), function (c) {
      c.classList.toggle('sel', c.dataset.id === selected);
    });
    var cur = board.querySelector('.card.sel');
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  setInterval(function () { if (!document.hidden && prefs.view !== 'room') renderBoard(); }, 30000);

  // ---------- the room's settings: the gear in the bar ----------

  var cfgBtn = document.getElementById('cfgBtn');
  var cfgMenu = document.getElementById('cfgMenu');

  function savePrefs() {
    try { localStorage.setItem('coworking-room', JSON.stringify(prefs)); } catch (e) {}
    if (host) host.storage.user.set('room', prefs).catch(function () {});
  }

  function applyPrefs(save) {
    if (save !== false) savePrefs();
    document.body.classList.toggle('v-split', prefs.view === 'split');
    document.body.classList.toggle('v-board', prefs.view === 'board');
    board.hidden = prefs.view === 'room';
    Array.prototype.forEach.call(document.querySelectorAll('#views button'), function (b) {
      b.setAttribute('aria-checked', String(b.dataset.view === prefs.view));
    });
    H = -1; // the canvas is laid out again
    layout(agents, true);
    if (!cfgMenu.hidden) renderCfg();
  }

  function zoomBy(dir) {
    var now = S, next = null;
    ZOOMS.forEach(function (z) {
      if (dir > 0 && z > now + 0.01 && (next === null || z < next)) next = z;
      if (dir < 0 && z < now - 0.01 && (next === null || z > next)) next = z;
    });
    if (next === null) return;
    prefs.zoom = Math.abs(next - AUTO_S) < 0.01 ? 'auto' : next;
    applyPrefs();
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function btn(text, title, on, cls) {
    var b = el('button', cls || 'cbtn', text);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', function (e) { e.stopPropagation(); on(); });
    return b;
  }
  function row(name, control) {
    var r = el('div', 'crow');
    r.appendChild(el('span', 'cname', name));
    r.appendChild(control);
    return r;
  }
  function seg(key, options) {
    var box = el('div', 'cseg');
    options.forEach(function (o) {
      var b = btn(o[1], o[2], function () { prefs[key] = o[0]; applyPrefs(); });
      if (String(prefs[key]) === String(o[0])) b.classList.add('cur');
      box.appendChild(b);
    });
    return box;
  }
  function stepper(text, minus, plus, extra) {
    var box = el('div', 'cstep');
    box.appendChild(btn('−', 'Меньше', minus));
    box.appendChild(el('b', '', text));
    box.appendChild(btn('+', 'Больше', plus));
    if (extra) box.appendChild(extra);
    return box;
  }

  function renderCfg() {
    cfgMenu.innerHTML = '';
    cfgMenu.appendChild(el('div', 'rhead', 'Вид'));
    cfgMenu.appendChild(row('Показывать', seg('view', [['room', 'комната'], ['split', '+ табло', 'Комната и табло справа'],
      ['board', 'табло', 'Только табло: каждый агент словами']])));
    cfgMenu.appendChild(el('div', 'rhead', 'Комната'));
    var pct = Math.round(S / AUTO_S * 100) + '%';
    cfgMenu.appendChild(row('Масштаб', stepper(prefs.zoom === 'auto' ? 'авто · ' + pct : pct,
      function () { zoomBy(-1); }, function () { zoomBy(1); },
      prefs.zoom === 'auto' ? null : btn('авто', 'По размеру окна', function () { prefs.zoom = 'auto'; applyPrefs(); }, 'cbtn small'))));
    cfgMenu.appendChild(row('В ряд', stepper(prefs.cols === 'auto' ? 'авто · ' + COLS : String(COLS),
      function () { prefs.cols = Math.max(1, COLS - 1); applyPrefs(); },
      function () { prefs.cols = Math.min(40, COLS + 1); applyPrefs(); },
      prefs.cols === 'auto' ? null : btn('авто', 'Сколько влезает в окно', function () { prefs.cols = 'auto'; applyPrefs(); }, 'cbtn small'))));
    cfgMenu.appendChild(row('Столы', seg('density', [['tight', 'плотно'], ['normal', 'обычно'], ['roomy', 'просторно']])));
    cfgMenu.appendChild(row('Свободные', seg('spare', [['one', 'один', 'Один свободный стол после последнего'],
      ['row', 'весь ряд', 'Свободные столы до конца ряда']])));
    cfgMenu.appendChild(row('Имена', seg('labels', [['all', 'все'], ['smart', 'важные', 'Ждущие и готовые; остальные — при наведении'],
      ['none', 'нет', 'Только выбранный и под курсором']])));
    cfgMenu.appendChild(el('div', 'rhead', 'Рассадка'));
    var acts = el('div', 'cacts');
    acts.appendChild(btn('По проектам', 'Каждый проект вместе, по возможности со своего ряда', function () { arrangeByProject(); }));
    acts.appendChild(btn('Без пробелов', 'Все к первым столам, по порядку', function () { closeGaps(); }));
    acts.appendChild(btn('Забыть места', 'Новые агенты сядут по порядку', function () { forgetPlaces(); }));
    cfgMenu.appendChild(acts);
    cfgMenu.appendChild(el('p', 'chint', 'Перетащи агента на другой стол — пересядет, на занятый — поменяются местами. Ctrl + колёсико или +/− — масштаб.'));
  }

  function toggleCfg(open) {
    cfgMenu.hidden = open === undefined ? !cfgMenu.hidden : !open;
    cfgBtn.setAttribute('aria-expanded', String(!cfgMenu.hidden));
    if (!cfgMenu.hidden) renderCfg();
  }
  cfgBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleCfg(); });
  cfgMenu.addEventListener('click', function (e) { e.stopPropagation(); });
  document.addEventListener('click', function () { if (!cfgMenu.hidden) toggleCfg(false); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !cfgMenu.hidden) toggleCfg(false);
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') zoomBy(1);
    else if (e.key === '-') zoomBy(-1);
    else if (e.key === '0') { prefs.zoom = 'auto'; applyPrefs(); }
  });
  var lastWheel = 0;
  window.addEventListener('wheel', function (e) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    var now = Date.now();
    if (now - lastWheel < 180) return; // a touchpad sends a burst: one step for it
    lastWheel = now;
    zoomBy(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  Array.prototype.forEach.call(document.querySelectorAll('#views button'), function (b) {
    b.addEventListener('click', function (e) { e.stopPropagation(); prefs.view = b.dataset.view; applyPrefs(); });
  });

  layout([], true);
  applyPrefs(false);
  var resizing = 0;
  window.addEventListener('resize', function () {
    clearTimeout(resizing);
    resizing = setTimeout(function () { layout(agents, true); }, 120);
  });

  // A preview outside the app hands its data in by itself: window.__coworkingData.
  if (window.__coworkingData) {
    window.__coworkingSelect = select;
    var seen = null;
    var follow = function () {
      var d = window.__coworkingData;
      if (d !== seen) { seen = d; world = { projects: d.projects || [], sleepers: d.sleepers || [] }; lastData = d; layout(build(d)); }
    };
    follow();
    setInterval(follow, 200);
    return;
  }

  function fromContext(ctx) {
    var c = ctx && (ctx.shown && ctx.shown.chat || ctx.chat && ctx.chat.id) || null;
    if (c && c === dismissed) return; // still the chat the person unmarked
    dismissed = null;
    select(c);
  }

  window.harnessly.connect().then(function (hl) {
    host = hl;
    hl.storage.user.get('desks').then(function (v) {
      if (v && typeof v === 'object') { pins = v; relayout(); }
    }).catch(function () {});
    hl.storage.user.get('places').then(function (v) {
      if (v && typeof v === 'object') places = v;
    }).catch(function () {});
    hl.storage.user.get('room').then(function (v) {
      if (v && typeof v === 'object') { Object.assign(prefs, v); applyPrefs(false); }
    }).catch(function () {});
    if (window.CoworkingRadio) window.CoworkingRadio.attach(hl);
    fromContext(hl.context);
    hl.on('context', fromContext);
    tick(hl);
    setInterval(function () { if (!document.hidden) tick(hl); }, POLL_MS);
  }).catch(function () {
    showNotice('Этот view открывается внутри harnessly: <code>app:klodik.coworking</code>.');
  });
})();
