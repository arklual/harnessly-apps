// Музыка коворкинга: live internet radio streams, or the person's Яндекс Музыка (My Wave, liked tracks, playlists),
// played by one <audio> element; a pixel radio on the shelf of the room and a small player in the bar.
//
// Яндекс Музыка goes through feeder.py on the machine (ymusic.py): the view appends commands to its user storage
// ("ym-cmds") and reads the account, the playlists and a queue of tracks with direct links from the install storage
// ("ym"). main.js draws the radio with draw() and passes clicks on the canvas to hit().
(function () {
  'use strict';

  var STATIONS = [
    { name: 'Lofi', by: 'laut.fm', url: 'https://stream.laut.fm/lofi', laut: 'lofi' },
    { name: 'Lofi Radio', by: 'laut.fm', url: 'https://stream.laut.fm/lofi-radio', laut: 'lofi-radio' },
    { name: 'Box Lofi', by: 'streamafrica', url: 'https://play.streamafrica.net/lofiradio' },
    { name: 'I Love Chillhop', by: 'ilovemusic', url: 'https://streams.ilovemusic.de/iloveradio17.mp3' },
    { name: 'Chillsynth', by: 'Nightride FM', url: 'https://stream.nightride.fm/chillsynth.mp3' },
    { name: 'Plaza One', by: 'vaporwave', url: 'https://radio.plaza.one/mp3' }
  ];
  var OUT = '#24160e';

  // state.src: 'radio' (state.i a station) or a Яндекс source: 'wave', 'likes', 'playlist:<kind>'
  var state = { src: 'radio', i: 0, vol: 0.45, on: false, srcTitle: '' };
  var status = 'off'; // off | loading | playing | error
  var track = '';
  var audio = new Audio();
  audio.preload = 'none';
  var hl = null;
  var saveTimer = 0, songTimer = 0;

  var ym = null;          // what the feeder says: {ok, user, plus, playlists, source, seq, queue, error}
  var current = null;     // the Яндекс track playing: {id, title, artist, cover, url}
  var done = {};          // ids played or skipped, so a queue the feeder has not trimmed yet is not replayed
  var liked = {};
  var sending = Promise.resolve();
  // Яндекс Музыка is behind a PIN the feeder checks: a right one makes sessionKey (made here, kept only in memory)
  // the session's, and every command carries it
  var sessionKey = null;
  var pinEntry = '';
  var pinWait = null;   // the tries left when a PIN went out, to tell a wrong one when the answer comes
  var pinNote = '';

  var el = {
    root: document.getElementById('radio'),
    play: document.getElementById('rPlay'),
    prev: document.getElementById('rPrev'),
    next: document.getElementById('rNext'),
    like: document.getElementById('rLike'),
    st: document.getElementById('rStation'),
    tr: document.getElementById('rTrack'),
    cover: document.getElementById('rCover'),
    vol: document.getElementById('rVol'),
    menu: document.getElementById('rMenu'),
    pick: document.getElementById('rPick')
  };

  var isYm = function () { return state.src !== 'radio'; };

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      if (hl) hl.storage.user.set('radio', { src: state.src, srcTitle: state.srcTitle, i: state.i, vol: state.vol, on: state.on }).catch(function () {});
    }, 400);
  }

  // ---------- Яндекс: commands to the feeder ----------

  function mine() { return !!(ym && !ym.locked && sessionKey && ym.session === sessionKey.slice(0, 6)); }

  function randomKey() {
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }

  function send(cmd) {
    if (!hl) return;
    if (cmd.cmd !== 'unlock') cmd.key = sessionKey;
    sending = sending.then(function () {
      return hl.storage.user.get('ym-cmds').then(function (list) {
        list = Array.isArray(list) ? list : [];
        cmd.seq = Math.max(Date.now(), (list.length ? list[list.length - 1].seq : 0) + 1);
        list.push(cmd);
        return hl.storage.user.set('ym-cmds', list.slice(-20));
      });
    }).catch(function () {});
  }

  function nextFromQueue() {
    var q = mine() && ym.source === state.src ? ym.queue || [] : [];
    for (var k = 0; k < q.length; k++) if (!done[q[k].id] && (!current || q[k].id !== current.id)) return q[k];
    return null;
  }

  function playYm() {
    var item = nextFromQueue();
    if (!item) { current = null; status = 'loading'; render(); return; } // the feeder is fetching: poll() comes back
    current = item;
    status = 'loading';
    audio.src = item.url;
    audio.volume = state.vol * state.vol;
    var p = audio.play();
    if (p && p.catch) p.catch(function (e) { state.on = false; status = e && e.name === 'NotAllowedError' ? 'off' : 'error'; render(); });
    send({ cmd: 'started', track: item.id });
    render();
  }

  function finishYm(skipped) {
    if (!current) return;
    done[current.id] = true;
    send({ cmd: skipped ? 'skip' : 'played', track: current.id, seconds: Math.round(audio.currentTime || 0) });
  }

  function poll() {
    if (!hl) return;
    hl.storage.install.get('ym').then(function (v) {
      ym = v && typeof v === 'object' ? v : null;
      if (pinWait !== null && ym) {
        if (mine()) { pinWait = null; pinNote = ''; pinEntry = ''; }
        else if (ym.blockedUntil) { pinWait = null; pinEntry = ''; pinNote = 'заблокировано до ' + new Date(ym.blockedUntil).toLocaleTimeString().slice(0, 5); shake(); }
        else if (ym.triesLeft < pinWait) { pinWait = null; pinEntry = ''; pinNote = 'неверный пин, осталось попыток: ' + ym.triesLeft; shake(); }
      }
      // the session went (locked, someone else unlocked, the feeder restarted): Яндекс stops here
      if (isYm() && !mine() && pinWait === null && (current || state.on)) {
        audio.pause(); current = null; state.on = false; status = 'off';
      }
      // waiting for the feeder to bring the first tracks of a source
      if (isYm() && state.on && !current && nextFromQueue()) playYm();
      renderMenu(); render();
    }).catch(function () {});
  }

  // ---------- playing ----------

  function fetchSong() {
    clearTimeout(songTimer);
    var s = STATIONS[state.i];
    if (isYm() || !state.on || !s.laut) { if (!isYm()) track = ''; render(); return; }
    fetch('https://api.laut.fm/station/' + s.laut + '/current_song').then(function (r) { return r.json(); }).then(function (j) {
      if (isYm() || STATIONS[state.i] !== s) return;
      track = (j.artist && j.artist.name ? j.artist.name + ' — ' : '') + (j.title || '');
      render();
    }).catch(function () {});
    songTimer = setTimeout(fetchSong, 20000);
  }

  function play() {
    state.on = true;
    if (isYm()) { playYm(); save(); return; }
    var s = STATIONS[state.i];
    status = 'loading';
    track = '';
    // a live stream: a fresh connection every time, never an old buffer
    audio.src = s.url + (s.url.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now();
    audio.volume = state.vol * state.vol;
    var p = audio.play();
    if (p && p.catch) p.catch(function (e) {
      state.on = false;
      status = e && e.name === 'NotAllowedError' ? 'off' : 'error';
      render();
    });
    render(); save(); fetchSong();
  }

  function stop() {
    state.on = false;
    status = 'off';
    if (isYm()) { audio.pause(); render(); save(); return; } // a track can go on from where it stopped
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    clearTimeout(songTimer);
    render(); save();
  }

  function toggle() {
    if (state.on) { stop(); return; }
    if (isYm() && current && audio.src) { // resume the paused track
      state.on = true; status = 'loading';
      audio.play().catch(function () { state.on = false; status = 'off'; render(); });
      render(); save(); return;
    }
    play();
  }

  function step(d) {
    if (isYm()) {
      if (d < 0) { audio.currentTime = 0; return; } // a wave has no way back: ◀ starts the track again
      finishYm(true);
      current = null;
      state.on = true;
      playYm();
      return;
    }
    state.i = (state.i + d + STATIONS.length) % STATIONS.length;
    if (state.on) play(); else { render(); save(); }
  }

  function choose(src, title, station) {
    closeMenu();
    if (src === 'radio') {
      if (isYm()) { audio.pause(); current = null; send({ cmd: 'stop' }); }
      state.src = 'radio'; state.i = station; state.srcTitle = '';
      play();
      return;
    }
    if (!mine()) { openMenu(); return; }
    audio.pause();
    clearTimeout(songTimer);
    current = null; done = {};
    state.src = src; state.srcTitle = title;
    send({ cmd: 'source', source: src });
    state.on = true; status = 'loading';
    if (ym) { ym.queue = []; ym.source = null; } // the old queue is not this source's
    render(); save();
  }

  audio.addEventListener('playing', function () { status = 'playing'; render(); });
  audio.addEventListener('waiting', function () { if (state.on) { status = 'loading'; render(); } });
  audio.addEventListener('ended', function () {
    if (!isYm()) return;
    finishYm(false);
    current = null;
    playYm();
  });
  audio.addEventListener('error', function () {
    if (!state.on) return;
    if (isYm() && current) { finishYm(true); current = null; playYm(); return; } // a dead link: the next one
    status = 'error'; state.on = false; render();
  });

  // ---------- the player in the bar ----------

  function render() {
    var ymOn = isYm();
    el.root.className = 'radio ' + status + (state.on ? ' on' : '') + (ymOn ? ' ym' : '') +
      (ymOn && current && liked[current.id] ? ' liked' : '');
    if (ymOn) {
      el.st.textContent = 'Я.Музыка · ' + (state.srcTitle || 'Моя волна');
      var err = ym && ym.error;
      el.tr.textContent = !ym ? 'жду фидер…'
        : !ym.ok ? (err ? 'нет связи: ' + err : 'подключаюсь к аккаунту…')
        : !mine() ? 'закрыто пин-кодом'
        : status === 'loading' && !current ? 'подбираю треки…'
        : current ? (current.artist ? current.artist + ' — ' : '') + current.title
        : status === 'error' ? 'трек не играет' : 'пауза';
      el.cover.hidden = !(current && current.cover);
      if (current && current.cover && el.cover.getAttribute('src') !== current.cover) el.cover.src = current.cover;
    } else {
      var s = STATIONS[state.i];
      el.st.textContent = s.name;
      el.tr.textContent = status === 'loading' ? 'подключаюсь…'
        : status === 'error' ? 'станция молчит, попробуй другую'
        : status === 'playing' ? (track || s.by) : s.by;
      el.cover.hidden = true;
    }
    el.tr.title = el.tr.textContent;
    el.play.setAttribute('aria-label', state.on ? 'Пауза' : 'Играть');
    el.play.title = state.on ? 'Пауза' : 'Играть';
    el.prev.title = ymOn ? 'Сначала' : 'Предыдущая станция';
    el.next.title = ymOn ? 'Следующий трек' : 'Следующая станция';
    el.like.hidden = !ymOn;
    el.vol.value = Math.round(state.vol * 100);
    el.vol.style.setProperty('--v', Math.round(state.vol * 100) + '%');
  }

  function item(label, sub, on, act, disabled) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ritem' + (on ? ' cur' : '');
    b.disabled = !!disabled;
    var l = document.createElement('span'); l.textContent = label; b.appendChild(l);
    if (sub) { var s = document.createElement('small'); s.textContent = sub; b.appendChild(s); }
    if (act) b.addEventListener('click', act);
    return b;
  }

  function head(text) {
    var h = document.createElement('div'); h.className = 'rhead'; h.textContent = text; return h;
  }

  function renderMenu() {
    if (el.menu.hidden) return;
    el.menu.innerHTML = '';
    el.menu.appendChild(head('Радио'));
    STATIONS.forEach(function (s, k) {
      el.menu.appendChild(item(s.name, s.by, !isYm() && state.i === k, function () { choose('radio', '', k); }));
    });
    el.menu.appendChild(head('Яндекс Музыка' + (mine() && ym.user ? ' · ' + ym.user : '')));
    if (!ym || !ym.ok) {
      el.menu.appendChild(item(ym && ym.error ? 'нет связи с аккаунтом' : 'не подключена', ym && ym.error ? ym.error : 'фидер без токена из сейфа', false, null, true));
      return;
    }
    if (!ym.pin) {
      el.menu.appendChild(item('пин-код не задан', 'положи его в сейф: coworking-ym-pin', false, null, true));
      return;
    }
    if (!mine()) { el.menu.appendChild(pinPad()); return; }
    el.menu.appendChild(item('Моя волна', 'подбирается под тебя', state.src === 'wave', function () { choose('wave', 'Моя волна'); }));
    el.menu.appendChild(item('Мне нравится', 'твои лайки', state.src === 'likes', function () { choose('likes', 'Мне нравится'); }));
    (ym.playlists || []).forEach(function (p) {
      var src = 'playlist:' + p.kind;
      el.menu.appendChild(item(p.title || 'Плейлист', 'плейлист', state.src === src, function () { choose(src, p.title); }));
    });
    el.menu.appendChild(item('Заблокировать', 'снова спросит пин-код', false, function () {
      send({ cmd: 'lock' });
      sessionKey = null;
      if (isYm()) { audio.pause(); current = null; state.on = false; status = 'off'; }
      renderMenu(); render();
    }));
  }

  // ---------- the PIN pad ----------

  function shake() {
    var p = el.menu.querySelector('.pin');
    if (p) { p.classList.remove('shake'); void p.offsetWidth; p.classList.add('shake'); }
  }

  function pinKey(k) {
    if (pinWait !== null || (ym && ym.blockedUntil)) return;
    if (k === 'del') pinEntry = pinEntry.slice(0, -1);
    else if (k === 'ok') {
      if (pinEntry.length < 4) return;
      sessionKey = randomKey();
      pinWait = ym ? ym.triesLeft : 5;
      pinNote = 'проверяю…';
      send({ cmd: 'unlock', pin: pinEntry, key: sessionKey });
    } else if (pinEntry.length < 8) pinEntry += k;
    renderMenu();
  }

  function pinPad() {
    var box = document.createElement('div');
    box.className = 'pin';
    var dots = document.createElement('div');
    dots.className = 'dots';
    for (var k = 0; k < Math.max(4, pinEntry.length); k++) {
      var d = document.createElement('i');
      if (k < pinEntry.length) d.className = 'on';
      dots.appendChild(d);
    }
    box.appendChild(dots);
    var note = document.createElement('div');
    note.className = 'pnote';
    note.textContent = ym && ym.blockedUntil ? 'заблокировано до ' + new Date(ym.blockedUntil).toLocaleTimeString().slice(0, 5)
      : pinNote || 'пин-код от моей музыки';
    box.appendChild(note);
    var keys = document.createElement('div');
    keys.className = 'keys';
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'].forEach(function (k) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'key' + (k === 'ok' ? ' ok' : '');
      b.textContent = k === 'del' ? '⌫' : k === 'ok' ? '↵' : k;
      b.setAttribute('aria-label', k === 'del' ? 'Стереть' : k === 'ok' ? 'Войти' : k);
      b.addEventListener('click', function (e) { e.stopPropagation(); pinKey(k); });
      keys.appendChild(b);
    });
    box.appendChild(keys);
    return box;
  }

  function openMenu() { el.menu.hidden = false; el.pick.setAttribute('aria-expanded', 'true'); renderMenu(); }
  function closeMenu() { el.menu.hidden = true; el.pick.setAttribute('aria-expanded', 'false'); }

  el.pick.addEventListener('click', function (e) { e.stopPropagation(); if (el.menu.hidden) openMenu(); else closeMenu(); });
  document.addEventListener('click', function (e) { if (!el.menu.hidden && !el.menu.contains(e.target)) closeMenu(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeMenu(); return; }
    if (el.menu.hidden || !el.menu.querySelector('.pin')) return;
    if (/^[0-9]$/.test(e.key)) pinKey(e.key);
    else if (e.key === 'Backspace') pinKey('del');
    else if (e.key === 'Enter') pinKey('ok');
  });

  el.play.addEventListener('click', toggle);
  el.prev.addEventListener('click', function () { step(-1); });
  el.next.addEventListener('click', function () { step(1); });
  el.like.addEventListener('click', function () {
    if (!current || liked[current.id]) return;
    liked[current.id] = true;
    send({ cmd: 'like', track: current.id });
    render();
  });
  el.vol.addEventListener('input', function () {
    state.vol = el.vol.value / 100;
    audio.volume = state.vol * state.vol;
    el.vol.style.setProperty('--v', el.vol.value + '%');
    save();
  });
  el.root.addEventListener('wheel', function (e) {
    if (!el.menu.hidden) return;
    e.preventDefault();
    state.vol = Math.max(0, Math.min(1, state.vol - Math.sign(e.deltaY) * 0.05));
    audio.volume = state.vol * state.vol;
    render(); save();
  }, { passive: false });

  // ---------- the radio on the shelf ----------

  var box = null; // where it stands, for clicks

  function px(c, x, y, w, h, color) { c.fillStyle = color; c.fillRect(x, y, w, h); }

  function draw(c, t, W) {
    var x = W - 72, y = 38; // on the shelf, right of the plant
    box = { x: x - 2, y: y - 9, w: 26, h: 24 };
    var on = state.on, beat = on && status === 'playing' ? t % 4 < 2 : false;
    for (var k = 0; k < 7; k++) px(c, x + 18 - Math.floor(k * 0.6), y - 1 - k, 1, 1, '#2a2a2a');
    px(c, x + 13, y - 8, 2, 2, on ? (isYm() ? '#ff5a3c' : '#ffcf5a') : '#555');
    px(c, x - 1, y - 1, 24, 16, OUT);
    px(c, x, y, 22, 14, '#d9c6a0'); px(c, x, y, 22, 1, '#efe2c4'); px(c, x, y + 13, 22, 1, '#b39e76');
    px(c, x + 1, y + 2, 20, 1, '#8a5a36');
    px(c, x + 2, y + 4, 9, 8, '#3b2f28');
    var ring = beat ? '#6a5446' : '#54443a';
    px(c, x + 3, y + 5, 7, 6, ring); px(c, x + 5, y + 7, 3, 2, beat ? '#8a7060' : '#3b2f28');
    for (var g = 0; g < 3; g++) px(c, x + 3 + g * 3, y + 5, 1, 6, 'rgba(0,0,0,.18)');
    px(c, x + 13, y + 4, 7, 4, OUT);
    px(c, x + 14, y + 5, 5, 2, on ? '#ffcf5a' : '#6b5a3a');
    if (on) px(c, x + 14 + (isYm() ? 4 : state.i % 5), y + 5, 1, 2, '#b3401a');
    px(c, x + 13, y + 9, 3, 3, OUT); px(c, x + 14, y + 10, 1, 1, '#c9a26a');
    px(c, x + 17, y + 9, 3, 3, OUT); px(c, x + 18, y + 10, 1, 1, '#c9a26a');
    if (on && status === 'playing') {
      var cols = ['#ffcf5a', '#8fd0ff', '#ff9ad5'];
      for (var n = 0; n < 3; n++) {
        var ph = (t * 1.5 + n * 11) % 33;
        var nx = x + 4 + n * 6 + Math.round(Math.sin((t + n * 7) / 4) * 2), ny = y - 4 - ph;
        c.globalAlpha = Math.max(0, 1 - ph / 33);
        px(c, nx, ny, 2, 2, cols[n]); px(c, nx + 1, ny - 4, 1, 4, cols[n]); px(c, nx + 2, ny - 4, 2, 1, cols[n]);
        c.globalAlpha = 1;
      }
    }
  }

  function over(lx, ly) { return !!box && lx >= box.x && lx <= box.x + box.w && ly >= box.y && ly <= box.y + box.h; }

  function hit(lx, ly) {
    if (!over(lx, ly)) return false;
    toggle();
    return true;
  }

  function attach(host) {
    hl = host;
    poll();
    setInterval(function () { if (!document.hidden || state.on) poll(); }, 1500);
    hl.storage.user.get('radio').then(function (v) {
      if (!v || typeof v !== 'object') return;
      if (typeof v.i === 'number' && STATIONS[v.i]) state.i = v.i;
      if (typeof v.vol === 'number') state.vol = Math.max(0, Math.min(1, v.vol));
      if (typeof v.src === 'string') { state.src = v.src; state.srcTitle = v.srcTitle || ''; }
      render();
      if (v.on) { // a browser may want a click first: then it stays off, and one click on ▶ or the radio starts it
        if (!isYm()) play(); // Яндекс waits for the PIN: the key went with the old page
      }
    }).catch(function () {});
  }

  render();
  window.CoworkingRadio = { draw: draw, hit: hit, over: over, attach: attach, toggle: toggle };
})();
