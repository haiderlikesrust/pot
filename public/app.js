(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LAMPORTS = 1e9;
  const fmt = (lamports) => (lamports / LAMPORTS).toFixed(5);
  const fmtShort = (lamports) => {
    const v = lamports / LAMPORTS;
    return v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(4);
  };
  const short = (s, n) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

  // The app was called Potluck, then Banter. Reads fall back to their keys so nobody loses
  // the token that owns their pot.
  const store = {
    get: (k) => { try { return localStorage.getItem('loudr.' + k) ?? localStorage.getItem('banter.' + k) ?? localStorage.getItem('potluck.' + k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem('loudr.' + k, v); } catch {} },
  };

  const TOPIC_LABELS = {
    crypto: '🪙 crypto', music: '🎧 music', gaming: '🎮 gaming', movies: '🎬 movies', sports: '⚽ sports', tech: '💻 tech',
    art: '🎨 art', food: '🍜 food', travel: '✈️ travel', memes: '🐸 memes', books: '📚 books', fitness: '💪 fitness',
  };
  const DEFAULT_TOPICS = Object.keys(TOPIC_LABELS);

  const state = {
    ws: null, ready: false, replaced: false, retry: 0,
    token: store.get('token'),
    me: { pot: 0, earned: 0, withdrawn: 0, dayEarned: 0, streak: 0, chats: 0, msgs: 0, name: null },
    cfg: null,
    phase: 'home',            // home | searching | chatting | ended
    wantFind: false,
    seq: 0,
    typingSent: 0,
    topics: (() => { try { const t = JSON.parse(store.get('topics') || '[]'); return Array.isArray(t) ? t.filter((x) => x in TOPIC_LABELS).slice(0, 3) : []; } catch { return []; } })(),
    name: store.get('name') || '',
    sound: store.get('sound') !== '0',
    prompt: null,
    unread: 0,
  };

  const regionNames = (() => {
    try { return new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' }); } catch { return null; }
  })();
  const countryName = (cc) => { try { return (cc && regionNames && regionNames.of(cc)) || null; } catch { return null; } };
  const regionHint = (() => {
    try { return new Intl.Locale(navigator.language).maximize().region || null; } catch { return null; }
  })();
  const flagUrl = (cc) => `https://flagcdn.com/${cc.toLowerCase()}.svg`;

  // ───────────── connection ─────────────

  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    state.ws = ws;
    ws.onopen = () => { state.retry = 0; send({ type: 'hello', token: state.token, region: regionHint }); };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } handle(m); };
    ws.onclose = (e) => {
      state.ready = false;
      if (state.replaced) return;
      // 1012 = the server restarted for an update; the pot is saved and we reconnect right away.
      const updated = e.code === 1012;
      if (updated) state.retry = 0;
      if (state.phase === 'chatting') endRoom(updated ? 'loudr just updated, so this chat ended. Your pot is safe.' : 'You got disconnected.');
      else if (state.phase === 'searching') { state.wantFind = true; }
      setTimeout(connect, Math.min(8000, 600 * 2 ** state.retry++));
    };
  }
  function send(m) { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(m)); }

  const profile = () => ({ name: state.name, topics: state.topics });

  function handle(m) {
    switch (m.type) {
      case 'welcome':
        state.ready = true;
        state.token = m.token; store.set('token', m.token);
        state.me = { ...state.me, ...m.me };
        state.cfg = m.config;
        if (!state.name && m.me.name) { state.name = m.me.name; store.set('name', state.name); }
        renderPot(); renderConfig(); renderMe(); renderTopics();
        if (state.wantFind) { state.wantFind = false; send({ type: 'find', ...profile() }); }
        break;
      case 'stats': onStats(m); break;
      case 'searching': setPhase('searching'); break;
      case 'matched': startRoom(m); break;
      case 'msg':
        showTyping(false);
        addMsg('them', m.text, m.id);
        notify('New message');
        break;
      case 'typing': showTyping(m.on); break;
      case 'react': showReaction(m.id, m.emoji); break;
      case 'queued': setTag(m.id, 'earns when they reply', false); break;
      case 'earn':
        m.items.forEach((it) => setTag(it.id, `+${fmt(it.amount)} SOL`, true));
        state.me.pot = m.pot; state.me.earned += m.amount;
        if (m.dayEarned != null) state.me.dayEarned = m.dayEarned;
        if (m.streak != null) state.me.streak = m.streak;
        if (m.msgs != null) state.me.msgs = m.msgs;
        renderPot(m.amount); renderMe();
        chime('coin');
        break;
      case 'noearn': setHint(HINTS[m.reason] || ''); if (m.id) setTag(m.id, '', false); break;
      case 'dropped': setTag(m.id, 'not sent · slow down', false); setHint(HINTS.too_fast); break;
      case 'partner_pot': {
        const el = $('p-pot');
        el.textContent = fmt(m.pot);
        el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick');
        break;
      }
      case 'profile': onProfile(m); break;
      case 'ended': endRoom(m.reason === 'skipped' ? 'They moved on.' : 'They left the chat.'); break;
      case 'withdrawn': onWithdrawn(m); break;
      case 'pot': state.me.pot = m.pot; state.me.withdrawn = m.withdrawn; renderPot(); break;
      case 'withdraw_error': $('w-msg').textContent = m.message; $('w-submit').disabled = false; $('w-submit').textContent = 'Withdraw everything'; break;
      case 'replaced':
        state.replaced = true;
        if (state.phase !== 'home') goHome();
        toast('loudr is open in another tab. Refresh to use it here.', 0);
        break;
    }
  }

  const HINTS = {
    low_effort: 'Very short or mashed messages don’t add to your pot.',
    duplicate: 'Repeats don’t earn. Say something new.',
    too_fast: 'Slow down a little. Rapid-fire messages don’t earn.',
    waiting: 'You’ll earn once they reply. Conversations go both ways.',
    same_network: 'You two share a network, so this chat doesn’t earn.',
    cap: 'You’ve hit today’s earning cap. Come back tomorrow!',
    pool: 'The reward pool is empty right now. It refills as creator fees come in.',
  };

  // ───────────── rendering ─────────────

  function onStats(m) {
    const online = m.online.toLocaleString();
    $('stat-online').textContent = $('nav-online').textContent = online;
    $('stat-pool').textContent = fmtShort(m.pool);
    $('stat-paid').textContent = fmtShort(m.paidOut);
    $('flow-pool').textContent = fmtShort(m.pool);
    state.reward = m.reward;
    $('stat-reward').textContent = fmt(m.reward);
    const bb = m.buyback;
    $('stat-burn-wrap').hidden = !bb;
    if (bb) {
      $('stat-burn').textContent = fmtShort(bb.spent);
      $('burn-fund').textContent = fmtShort(bb.fund);
      $('burn-spent').textContent = fmtShort(bb.spent);
    } else {
      $('burn-fund').textContent = $('burn-spent').textContent = '–';
    }
    renderEconomics();
    $('search-sub').textContent = m.online > 1
      ? `${online} people online right now.`
      : 'You’re the first one here. Stay put, someone will show up.';
  }

  function renderPot(gain) {
    $('pot-amt').textContent = fmt(state.me.pot);
    $('w-amt').textContent = fmt(state.me.pot);
    if (gain) {
      const chip = $('pot-chip');
      chip.classList.remove('bump'); void chip.offsetWidth; chip.classList.add('bump');
      setTimeout(() => chip.classList.remove('bump'), 700);
      const f = document.createElement('span');
      f.className = 'float-earn';
      f.textContent = `+${fmt(gain)}`;
      chip.appendChild(f);
      setTimeout(() => f.remove(), 1200);
    }
  }

  // Streak, today's progress against the cap, and lifetime counts.
  function renderMe() {
    const me = state.me, c = state.cfg;
    const cap = c ? c.dailyCap : 0;
    const pct = cap ? Math.min(100, (me.dayEarned / cap) * 100) : 0;
    const txt = cap ? `${fmtShort(me.dayEarned)} / ${fmtShort(cap)} SOL today` : '';
    $('today-fill').style.width = $('me-today-fill').style.width = pct + '%';
    $('today-txt').textContent = txt;
    $('me-today-txt').textContent = cap ? `${fmtShort(me.dayEarned)} of ${fmtShort(cap)} SOL` : '';
    $('chat-streak').hidden = !me.streak;
    $('chat-streak').textContent = `🌱 ${me.streak}-day streak`;
    $('me-streak').textContent = me.streak || 0;
    $('me-chats').textContent = (me.chats || 0).toLocaleString();
    $('me-msgs').textContent = (me.msgs || 0).toLocaleString();
  }

  function renderConfig() {
    const c = state.cfg;
    $('demo-pill').hidden = !c.demo;
    if (c.pumpUrl) { $('pump-link').href = c.pumpUrl; $('pump-link').hidden = false; }
    if (c.treasury) { $('treasury-link').href = `https://solscan.io/account/${c.treasury}`; $('treasury-link').hidden = false; }
    const pct = c.buyback ? Math.round(c.buyback.share * 100) : 0;
    $('burn-note').textContent = c.buyback
      ? `${pct}% of every earning message goes to the buyback fund. It buys the token in batches and burns exactly what it bought.${c.demo ? ' Demo mode: buybacks are simulated.' : ''}`
      : 'The buyback switches on once the token is live. Until then, the full amount of every message goes to the person who earned it.';
    renderEconomics();
  }

  function renderEconomics() {
    const c = state.cfg;
    if (!c || state.reward == null) return;
    $('fine-economics').textContent = state.reward > 0
      ? `Right now each message that earns adds ${fmt(state.reward)} SOL to your pot. That figure tracks the pool, up to ${c.maxReward / LAMPORTS} SOL. You can earn up to ${c.dailyCap / LAMPORTS} SOL a day and withdraw from ${c.minWithdraw / LAMPORTS} SOL.`
      : `The reward pool is empty right now, so earning is paused until creator fees refill it. Anything already in your pot is still yours to withdraw from ${c.minWithdraw / LAMPORTS} SOL.`;
  }

  // ───────────── topics & name ─────────────

  function renderTopics() {
    const list = (state.cfg && state.cfg.topics) || DEFAULT_TOPICS;
    const max = (state.cfg && state.cfg.maxTopics) || 3;
    for (const box of [$('hero-topics'), $('lobby-topics')]) {
      box.textContent = '';
      for (const t of list) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'chip'; b.dataset.topic = t;
        b.textContent = TOPIC_LABELS[t] || t;
        const on = state.topics.includes(t);
        b.setAttribute('aria-pressed', String(on));
        b.disabled = !on && state.topics.length >= max;
        box.appendChild(b);
      }
    }
  }

  function toggleTopic(t) {
    const max = (state.cfg && state.cfg.maxTopics) || 3;
    if (state.topics.includes(t)) state.topics = state.topics.filter((x) => x !== t);
    else if (state.topics.length < max) state.topics = [...state.topics, t];
    store.set('topics', JSON.stringify(state.topics));
    renderTopics();
    if (state.phase === 'searching') { send({ type: 'profile', topics: state.topics }); searchStart = Date.now(); renderOrbit(); updateSearch(); }
  }
  for (const box of [$('hero-topics'), $('lobby-topics')]) {
    box.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) toggleTopic(b.dataset.topic); });
  }

  let nameMsgTarget = null;
  function saveName(value, msgEl) {
    const name = value.trim().slice(0, 18);
    if (name === (state.name || '')) return;
    state.name = name;
    store.set('name', name);
    nameMsgTarget = msgEl;
    $('lobby-name').value = $('me-name').value = name;
    send({ type: 'profile', name });
  }
  function onProfile(m) {
    // Only answer a name the person just typed, not the one sent along with every search.
    if (!nameMsgTarget && !m.rejected) return;
    const el = nameMsgTarget || $('name-msg');
    nameMsgTarget = null;
    if (m.rejected) {
      state.name = ''; store.set('name', '');
      $('lobby-name').value = $('me-name').value = '';
      el.textContent = 'That name isn’t allowed. Letters, numbers, spaces, - and _ only.';
      el.classList.add('bad');
    } else {
      if (m.name && m.name !== state.name) { state.name = m.name; store.set('name', m.name); $('lobby-name').value = $('me-name').value = m.name; }
      el.textContent = m.name ? `You’ll show up as ${m.name}.` : 'You’ll show up as Anonymous.';
      el.classList.remove('bad');
    }
    setTimeout(() => { el.textContent = ''; }, 4000);
  }
  $('lobby-name').addEventListener('change', () => saveName($('lobby-name').value, $('name-msg')));
  $('lobby-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('lobby-name').blur(); } });
  $('me-name-save').addEventListener('click', () => saveName($('me-name').value, $('me-name-msg')));
  $('me-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveName($('me-name').value, $('me-name-msg')); } });

  // ───────────── searching ─────────────

  const TIPS = [
    '<b>Tap</b> a message from them to react with an emoji.',
    'Stuck for words? <b>✦</b> suggests a question.',
    'A message earns once they <b>reply</b> to it.',
    'Earn something every day to grow your <b>🌱 streak</b>.',
    'Pick a <b>name</b> to show up on the leaderboard.',
    '20% of every earning message <b>buys back and burns</b> the token.',
  ];
  const ORBIT_FILL = ['🎧', '🪙', '🎮', '🍜', '✈️', '🐸'];
  let searchTick = null, searchStart = 0, tipIdx = Math.floor(Math.random() * TIPS.length);

  function renderOrbit() {
    const picked = state.topics.map((t) => (TOPIC_LABELS[t] || '').split(' ')[0]);
    const icons = [...picked, ...ORBIT_FILL.filter((e) => !picked.includes(e))].slice(0, 6);
    const track = $('orbit');
    track.textContent = '';
    icons.forEach((emoji, i) => {
      const a = (i / icons.length) * Math.PI * 2 - Math.PI / 2;
      const item = document.createElement('div');
      item.className = 'o-item';
      item.style.transform = `translate(${Math.cos(a) * 98}px, ${Math.sin(a) * 98}px)`;
      const s = document.createElement('span');
      s.textContent = emoji;
      if (i >= picked.length) s.style.opacity = picked.length ? '.45' : '1';
      item.appendChild(s);
      track.appendChild(item);
    });
  }

  function updateSearch() {
    const secs = Math.floor((Date.now() - searchStart) / 1000);
    $('search-timer').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    const names = state.topics.map((t) => (TOPIC_LABELS[t] || t).split(' ').slice(1).join(' '));
    $('search-mode').textContent = !names.length ? 'Matching you with anyone online'
      : secs < 6 ? `Looking for someone into ${names.join(' or ')}`
        : 'Widening the search to everyone';
    if (secs % 5 === 0) { $('search-tip').innerHTML = TIPS[tipIdx++ % TIPS.length]; }
  }

  function searchStarted(on) {
    if (on && !searchTick) {
      searchStart = Date.now();
      renderOrbit();
      updateSearch();
      searchTick = setInterval(updateSearch, 1000);
    } else if (!on && searchTick) {
      clearInterval(searchTick); searchTick = null;
    }
  }

  // ───────────── chat ─────────────

  function setPhase(phase) {
    state.phase = phase;
    const inChat = phase !== 'home';
    document.body.classList.toggle('in-chat', inChat);
    $('view-home').hidden = inChat;
    $('view-chat').hidden = !inChat;
    $('stage-search').hidden = phase !== 'searching';
    $('stage-room').hidden = !(phase === 'chatting' || phase === 'ended');
    $('composer').hidden = phase !== 'chatting';
    $('ended').hidden = phase !== 'ended';
    $('next-btn').disabled = $('stop-btn').disabled = $('report-btn').disabled = phase !== 'chatting';
    if (phase === 'searching' && !searchTick) { $('lobby-name').value = state.name || ''; renderTopics(); }
    searchStarted(phase === 'searching');
    if (inChat) window.scrollTo(0, 0);
  }

  function startRoom(m) {
    const partner = m.partner;
    const where = countryName(partner.cc);
    $('p-name').textContent = partner.name || (where ? `Stranger from ${where}` : 'Stranger');
    $('p-where').textContent = where || 'Somewhere';
    $('p-shared').textContent = m.shared && m.shared.length ? ` · into ${m.shared.map((t) => TOPIC_LABELS[t] || t).join(', ')}` : '';
    $('p-pot').textContent = fmt(partner.pot);
    const flag = $('p-flag');
    $('p-flag-fallback').textContent = partner.cc || '?';
    if (partner.cc) { flag.hidden = false; flag.src = flagUrl(partner.cc); }
    else { flag.hidden = true; flag.removeAttribute('src'); }

    const box = $('messages');
    box.textContent = '';
    if (m.shared && m.shared.length) {
      const s = document.createElement('div');
      s.className = 'shared-note';
      s.textContent = `You’re both into ${m.shared.map((t) => TOPIC_LABELS[t] || t).join(' and ')}`;
      box.appendChild(s);
    }
    state.prompt = m.prompt || null;
    if (state.prompt) box.appendChild(starterCard(state.prompt));
    addSys(partner.name ? `You’re talking to ${partner.name}${where ? ` from ${where}` : ''}. Say hi!` : 'Say hi! They’re a real person.');
    setHint('');
    showTyping(false);
    setPhase('chatting');
    $('msg-input').value = '';
    $('msg-input').focus();
    chime('match');
    notify('You’ve been matched');
  }

  function starterCard(text) {
    const card = document.createElement('div');
    card.className = 'starter';
    const p = document.createElement('p');
    const label = document.createElement('span');
    label.textContent = 'Starter for you both';
    p.append(label, text);
    const ask = document.createElement('button');
    ask.type = 'button'; ask.textContent = 'Ask it';
    ask.addEventListener('click', () => { $('msg-input').value = text; $('msg-input').focus(); });
    card.append(p, ask);
    return card;
  }

  function endRoom(text) {
    if (state.phase !== 'chatting') return;
    document.querySelectorAll('#messages .tag:not(.earned)').forEach((t) => { t.textContent = ''; });
    closeReactBar();
    $('ended-text').textContent = text;
    showTyping(false);
    setHint('');
    setPhase('ended');
    $('again-btn').focus();
  }

  function goHome() { setPhase('home'); loadLive(); }

  function addMsg(who, text, id) {
    const box = $('messages');
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const row = document.createElement('div');
    row.className = `msg ${who}`;
    if (id) row.dataset.id = id;
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = text;
    row.appendChild(bubble);
    if (who === 'me') {
      const tag = document.createElement('span');
      tag.className = 'tag';
      row.appendChild(tag);
    } else if (id) {
      bubble.title = 'Tap to react';
    }
    box.appendChild(row);
    if (stick || who === 'me') box.scrollTop = box.scrollHeight;
  }

  function addSys(text) {
    const el = document.createElement('div');
    el.className = 'sys';
    el.textContent = text;
    $('messages').appendChild(el);
  }

  function setTag(id, text, earned) {
    const row = document.querySelector(`#messages .msg.me[data-id="${CSS.escape(String(id))}"]`);
    if (!row) return;
    const tag = row.querySelector('.tag');
    tag.textContent = text;
    tag.classList.toggle('earned', !!earned);
  }

  // Shows a reaction on one of my messages (from them) or theirs (from me).
  function placeReaction(row, emoji) {
    if (!row) return;
    let r = row.querySelector('.react');
    if (!r) { r = document.createElement('span'); r.className = 'react'; row.appendChild(r); }
    r.textContent = emoji;
    r.style.animation = 'none'; void r.offsetWidth; r.style.animation = '';
  }
  function showReaction(id, emoji) {
    placeReaction(document.querySelector(`#messages .msg.me[data-id="${CSS.escape(String(id))}"]`), emoji);
    chime('react');
  }

  let reactBar = null;
  function closeReactBar() { if (reactBar) { reactBar.remove(); reactBar = null; } }
  $('messages').addEventListener('click', (e) => {
    const bubble = e.target.closest('.msg.them .bubble');
    if (!bubble || state.phase !== 'chatting') return;
    const row = bubble.parentElement;
    if (reactBar && reactBar.parentElement === row) return closeReactBar();
    closeReactBar();
    const emojis = (state.cfg && state.cfg.reactions) || ['❤️', '😂', '🔥', '👀', '🙏'];
    reactBar = document.createElement('div');
    reactBar.className = 'react-bar';
    for (const em of emojis) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = em; b.setAttribute('aria-label', `React ${em}`);
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        send({ type: 'react', id: row.dataset.id, emoji: em });
        placeReaction(row, em);
        closeReactBar();
      });
      reactBar.appendChild(b);
    }
    row.appendChild(reactBar);
  });
  document.addEventListener('click', (e) => { if (reactBar && !e.target.closest('.msg.them')) closeReactBar(); });

  let hintTimer = null;
  function setHint(text) {
    $('hint').textContent = text;
    clearTimeout(hintTimer);
    if (text) hintTimer = setTimeout(() => { $('hint').textContent = ''; }, 6000);
  }

  let typingTimer = null;
  function showTyping(on) {
    $('typing').hidden = !on;
    clearTimeout(typingTimer);
    if (on) {
      typingTimer = setTimeout(() => { $('typing').hidden = true; }, 5000);
      const box = $('messages');
      box.scrollTop = box.scrollHeight;
    }
  }

  let toastTimer = null;
  function toast(text, ms = 4000) {
    const t = $('toast');
    t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }

  // ───────────── sound & tab title ─────────────

  let audio = null;
  function chime(kind) {
    if (!state.sound) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const notes = { match: [523.25, 783.99], coin: [987.77, 1318.51], react: [659.25], msg: [587.33] }[kind] || [600];
      const t0 = audio.currentTime;
      notes.forEach((f, i) => {
        const o = audio.createOscillator(), g = audio.createGain();
        o.type = 'sine'; o.frequency.value = f;
        const t = t0 + i * 0.09;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(kind === 'coin' ? 0.05 : 0.07, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        o.connect(g).connect(audio.destination);
        o.start(t); o.stop(t + 0.4);
      });
    } catch { /* no audio */ }
  }

  const baseTitle = document.title;
  function notify(text) {
    if (!document.hidden) return;
    state.unread++;
    document.title = `(${state.unread}) ${text} · loudr`;
    chime('msg');
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { state.unread = 0; document.title = baseTitle; if (state.phase === 'home') loadLive(); }
  });

  function renderSound() {
    $('sound-btn').setAttribute('aria-pressed', String(state.sound));
    $('sound-btn').title = state.sound ? 'Sounds on' : 'Sounds off';
  }
  $('sound-btn').addEventListener('click', () => { state.sound = !state.sound; store.set('sound', state.sound ? '1' : '0'); renderSound(); if (state.sound) chime('react'); });
  renderSound();

  // ───────────── theme ─────────────

  $('theme-btn').addEventListener('click', () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    store.set('theme', root.dataset.theme);
  });

  // ───────────── actions ─────────────

  function find() {
    if (state.replaced) return toast('loudr is open in another tab. Refresh to use it here.');
    closeReactBar();
    setPhase('searching');
    if (state.ready) send({ type: 'find', ...profile() }); else state.wantFind = true;
  }

  function start() {
    if (store.get('adult') === '1') return find();
    $('age-dialog').showModal();
  }

  $('age-dialog').addEventListener('close', () => {
    if ($('age-dialog').returnValue === 'ok') { store.set('adult', '1'); find(); }
  });
  $('start-btn').addEventListener('click', start);
  $('start-btn-2').addEventListener('click', start);
  $('start-btn-nav').addEventListener('click', start);

  // Navbar: a hairline once you scroll, and highlight the section you're reading.
  const nav = document.querySelector('.nav');
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  const navLinks = [...document.querySelectorAll('.links a[href^="#"]')];
  const spy = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const link = navLinks.find((a) => a.getAttribute('href') === '#' + en.target.id);
      if (link) link.classList.toggle('active', en.isIntersecting);
    }
  }, { rootMargin: '-45% 0px -50% 0px' });
  navLinks.forEach((a) => { const sec = document.querySelector(a.getAttribute('href')); if (sec) spy.observe(sec); });

  // Small screens: the section links live in a menu.
  const menu = $('nav-links'), menuBtn = $('menu-btn');
  const setMenu = (open) => { menu.classList.toggle('open', open); menuBtn.setAttribute('aria-expanded', String(open)); };
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(!menu.classList.contains('open')); });
  menu.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('click', (e) => { if (!e.target.closest('#nav-links')) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

  // Sections ease in as they scroll into view.
  if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const seen = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) { en.target.classList.add('in'); seen.unobserve(en.target); }
    }, { rootMargin: '0px 0px -8% 0px' });
    document.querySelectorAll('.stat, .steps .card, .feat, .board-card, .split-card, .rule, .faq details, .closer')
      .forEach((el, i) => { el.classList.add('reveal'); el.style.transitionDelay = `${(i % 3) * 70}ms`; seen.observe(el); });
  }

  $('cancel-search').addEventListener('click', () => { state.wantFind = false; send({ type: 'stop' }); goHome(); });
  $('next-btn').addEventListener('click', find);
  $('again-btn').addEventListener('click', find);
  $('stop-btn').addEventListener('click', () => { send({ type: 'stop' }); endRoom('You left the chat.'); });
  $('home-btn').addEventListener('click', goHome);
  $('report-btn').addEventListener('click', () => {
    if (!confirm('Report this person and leave the chat?')) return;
    send({ type: 'report' });
    endRoom('Thanks. You’ve left the chat and the report was logged.');
  });
  $('brand').addEventListener('click', (e) => {
    if (state.phase === 'home') return;
    e.preventDefault();
    if (state.phase === 'chatting' && !confirm('Leave this chat?')) return;
    send({ type: 'stop' });
    goHome();
  });

  $('composer').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('msg-input');
    const text = input.value.trim();
    if (!text || state.phase !== 'chatting') return;
    const id = String(++state.seq);
    addMsg('me', text, id);
    send({ type: 'msg', id, text });
    input.value = '';
    state.typingSent = 0;
  });
  $('msg-input').addEventListener('input', () => {
    const now = Date.now();
    if (now - state.typingSent > 2500 && $('msg-input').value) { state.typingSent = now; send({ type: 'typing', on: true }); }
  });
  $('ice-btn').addEventListener('click', () => {
    const list = (state.cfg && state.cfg.icebreakers) || [];
    if (!list.length) return;
    let q;
    do { q = list[Math.floor(Math.random() * list.length)]; } while (list.length > 1 && q === $('msg-input').value);
    $('msg-input').value = q;
    $('msg-input').focus();
  });

  // ───────────── live: leaderboard & latest payouts ─────────────

  let board = null, period = 'today';
  function renderBoard() {
    const list = $('leaders');
    list.textContent = '';
    const rows = board ? board[period] : [];
    $('leaders-empty').hidden = rows.length > 0;
    $('leaders-empty').textContent = period === 'today' ? 'Nobody has earned yet today. That could be you.' : 'Nobody has earned yet. That could be you.';
    rows.forEach((r, i) => {
      const li = document.createElement('li');
      const rank = document.createElement('span'); rank.className = 'rank'; rank.textContent = String(i + 1);
      const flag = document.createElement('span'); flag.className = 'mini-flag';
      if (r.cc && /^[A-Z]{2}$/.test(r.cc)) {
        const img = document.createElement('img'); img.src = flagUrl(r.cc); img.alt = countryName(r.cc) || r.cc; img.loading = 'lazy';
        img.addEventListener('error', () => img.remove());
        flag.appendChild(img);
      }
      const name = document.createElement('span'); name.className = 'l-name';
      if (r.name) name.textContent = r.name;
      else { const a = document.createElement('span'); a.className = 'anon'; a.textContent = 'Anonymous'; name.appendChild(a); }
      li.append(rank, flag, name);
      if (r.streak > 1) { const s = document.createElement('span'); s.className = 'l-streak'; s.textContent = `🌱 ${r.streak}`; li.appendChild(s); }
      const amt = document.createElement('span'); amt.className = 'l-amt'; amt.textContent = `${fmtShort(r.amount)} SOL`;
      li.appendChild(amt);
      list.appendChild(li);
    });
  }
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    period = b.dataset.period;
    document.querySelectorAll('.seg button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)); });
    renderBoard();
  }));

  function ago(iso) {
    const secs = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (secs < 60) return 'just now';
    if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
    if (secs < 86400) return `${Math.floor(secs / 3600)} h ago`;
    return `${Math.floor(secs / 86400)} d ago`;
  }

  function renderFeed(d) {
    const list = $('feed');
    list.textContent = '';
    $('feed-empty').hidden = d.items.length > 0;
    for (const p of d.items) {
      const li = document.createElement('li');
      const coin = document.createElement('span'); coin.className = 'f-coin'; coin.textContent = '◎';
      const main = document.createElement('div'); main.className = 'f-main';
      const amt = document.createElement('b'); amt.className = 'f-amt'; amt.textContent = `${fmt(p.amount)} SOL`;
      const sub = document.createElement('span');
      const valid = typeof p.to === 'string' && BASE58.test(p.to) && p.to.length >= 32 && p.to.length <= 44;
      sub.textContent = `${ago(p.at)} · to ${valid ? short(p.to, 4) : '–'}`;
      main.append(amt, sub);
      li.append(coin, main);
      if (typeof p.signature === 'string' && BASE58.test(p.signature) && p.signature.length >= 64) {
        const a = document.createElement('a');
        a.className = 'f-proof'; a.href = `https://solscan.io/tx/${p.signature}`; a.target = '_blank'; a.rel = 'noopener';
        a.textContent = 'Proof ↗';
        li.appendChild(a);
      } else {
        const sim = document.createElement('span'); sim.className = 'tag-sim'; sim.textContent = 'Simulated';
        li.appendChild(sim);
      }
      list.appendChild(li);
    }
  }

  let liveLoading = false;
  async function loadLive() {
    if (liveLoading || state.phase !== 'home') return;
    liveLoading = true;
    try {
      const [b, p] = await Promise.all([
        fetch('/api/leaderboard', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
        fetch('/api/payouts?limit=6', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
      ]);
      if (b) { board = b; renderBoard(); }
      if (p) renderFeed(p);
    } catch { /* next round */ }
    finally { liveLoading = false; }
  }
  setInterval(() => { if (!document.hidden) loadLive(); }, 30_000);

  // ───────────── pot, stats & withdraw ─────────────

  function openWithdraw() {
    const c = state.cfg;
    $('w-entry').hidden = false; $('w-done').hidden = true;
    $('w-msg').textContent = '';
    $('me-name').value = state.name || '';
    $('me-name-msg').textContent = '';
    $('w-submit').disabled = false; $('w-submit').textContent = 'Withdraw everything';
    $('w-address').value = store.get('address') || '';
    $('w-totals').textContent = `Earned so far ${fmt(state.me.earned)} SOL · Withdrawn ${fmt(state.me.withdrawn)} SOL`;
    renderMe();
    if (c) {
      const low = state.me.pot < c.minWithdraw;
      $('w-submit').disabled = low;
      $('w-note').textContent = low
        ? `Withdrawals open at ${c.minWithdraw / LAMPORTS} SOL. You’re ${fmt(c.minWithdraw - state.me.pot)} SOL away, so keep chatting.`
        : c.demo ? 'Demo mode: this is a practice run and no real SOL moves.' : 'Sent straight from the reward pool to your wallet. No fee on your side.';
    }
    $('phantom-btn').hidden = !(window.solana && window.solana.isPhantom);
    $('withdraw-dialog').showModal();
  }

  $('pot-chip').addEventListener('click', openWithdraw);
  $('withdraw-close').addEventListener('click', () => $('withdraw-dialog').close());
  $('phantom-btn').addEventListener('click', async () => {
    try {
      const res = await window.solana.connect();
      $('w-address').value = res.publicKey.toString();
      $('w-msg').textContent = '';
    } catch { $('w-msg').textContent = 'Phantom didn’t connect. You can paste your address instead.'; }
  });
  $('withdraw-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const address = $('w-address').value.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) { $('w-msg').textContent = 'That doesn’t look like a Solana address.'; return; }
    if (!state.ready) { $('w-msg').textContent = 'Reconnecting… try again in a second.'; return; }
    store.set('address', address);
    $('w-msg').textContent = '';
    $('w-submit').disabled = true; $('w-submit').textContent = 'Sending…';
    send({ type: 'withdraw', address });
  });

  function onWithdrawn(m) {
    state.me.pot = m.pot;
    renderPot();
    $('w-entry').hidden = true; $('w-done').hidden = false;
    $('w-done-text').textContent = m.simulated
      ? `Demo withdrawal of ${fmt(m.amount)} SOL complete. No real SOL was sent because no treasury wallet is connected yet.`
      : m.pending
        ? `${fmt(m.amount)} SOL was sent, but Solana hasn’t confirmed it yet. If it doesn’t land within a couple of minutes, it goes back into your pot automatically.`
        : `${fmt(m.amount)} SOL is on its way to your wallet.`;
    const link = $('w-done-link');
    link.hidden = !m.signature;
    if (m.signature) link.href = `https://solscan.io/tx/${m.signature}`;
    if (!$('withdraw-dialog').open) toast(`Withdrew ${fmt(m.amount)} SOL`);
  }

  // Flags that fail to load fall back to the two-letter code underneath.
  $('p-flag').addEventListener('error', () => { $('p-flag').hidden = true; });

  window.addEventListener('beforeunload', (e) => { if (state.phase === 'chatting') { e.preventDefault(); e.returnValue = ''; } });

  renderTopics();
  loadLive();
  connect();
})();
