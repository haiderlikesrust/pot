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

  // The app was called Potluck, then Banter, then loudr. Reads fall back to their keys so nobody
  // loses the token that owns their pot.
  const store = {
    get: (k) => { try { return localStorage.getItem('yoink.' + k) ?? localStorage.getItem('loudr.' + k) ?? localStorage.getItem('banter.' + k) ?? localStorage.getItem('potluck.' + k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem('yoink.' + k, v); } catch {} },
  };

  const TOPIC_LABELS = {
    crypto: '🪙 crypto', music: '🎧 music', gaming: '🎮 gaming', movies: '🎬 movies', sports: '⚽ sports', tech: '💻 tech',
    art: '🎨 art', food: '🍜 food', travel: '✈️ travel', memes: '🐸 memes', books: '📚 books', fitness: '💪 fitness',
  };
  const DEFAULT_TOPICS = Object.keys(TOPIC_LABELS);

  const state = {
    ws: null, ready: false, replaced: false, retry: 0,
    token: store.get('token'),
    me: { pot: 0, earned: 0, withdrawn: 0, dayEarned: 0, streak: 0, chats: 0, msgs: 0, name: null, record: { games: 0, yoinks: 0 } },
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
    table: null,              // { pot, at, minMs } for the chat in progress
    alert: null,              // snake alert about the current stranger, if the server sent one
    partnerName: 'the stranger',
    queued: false,            // asked for the next stranger while the pick or reveal was on screen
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
      if (state.phase === 'chatting') endRoom(updated ? 'Yoink just updated, so this chat ended and the pot was split evenly.' : 'You got disconnected.');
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
      case 'searching':
        // Asked for the next stranger mid-showdown: keep the pick and reveal on screen, search after.
        if (state.phase === 'deciding' || state.phase === 'reveal') state.queued = true;
        else setPhase('searching');
        break;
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
        m.items.forEach((it) => setTag(it.id, `+${fmt(it.amount)} to the pot`, true));
        if (m.dayEarned != null) state.me.dayEarned = m.dayEarned;
        if (m.streak != null) state.me.streak = m.streak;
        if (m.msgs != null) state.me.msgs = m.msgs;
        setTablePot(m.table);
        renderMe();
        chime('coin');
        break;
      case 'table': setTablePot(m.pot); break;
      case 'decide': openPick(m); break;
      case 'picked': lockPick(m.choice); break;
      case 'they_picked': theyPicked(); break;
      case 'reveal': onReveal(m); break;
      case 'noearn': setHint(HINTS[m.reason] || ''); if (m.id) setTag(m.id, '', false); break;
      case 'dropped': setTag(m.id, 'not sent · slow down', false); setHint(HINTS.too_fast); break;
      case 'profile': onProfile(m); break;
      case 'ended': endRoom(m.reason === 'skipped' ? 'They moved on.' : 'They left the chat.'); break;
      case 'withdrawn': onWithdrawn(m); break;
      case 'pot': state.me.pot = m.pot; state.me.withdrawn = m.withdrawn; renderPot(); break;
      case 'withdraw_error': $('w-msg').textContent = m.message; $('w-submit').disabled = false; $('w-submit').textContent = 'Withdraw everything'; break;
      case 'replaced':
        state.replaced = true;
        if (state.phase !== 'home') goHome();
        toast('Yoink is open in another tab. Refresh to use it here.', 0);
        break;
    }
  }

  const HINTS = {
    low_effort: 'Very short or mashed messages don’t add to the pot.',
    duplicate: 'Repeats don’t add to the pot. Say something new.',
    too_fast: 'Slow down a little. Rapid-fire messages don’t add to the pot.',
    waiting: 'Your messages add to the pot once they reply. Conversations go both ways.',
    same_network: 'You two share a network, so this chat doesn’t fill a pot.',
    cap: 'You’ve hit today’s cap for adding to pots. Come back tomorrow!',
    pool: 'The reward pool is empty right now. It refills as creator fees come in.',
  };

  // ───────────── rendering ─────────────

  function onStats(m) {
    const online = m.online.toLocaleString();
    $('nav-online').textContent = online;
    $('flow-pool').textContent = fmtShort(m.pool);
    state.reward = m.reward;
    $('pool-paid').textContent = fmtShort(m.paidOut);
    const g = m.game;
    // Split rate: of every pick made, how many were split.
    const picks = g ? g.rounds * 2 : 0;
    const rate = picks ? Math.round(((picks - g.yoinks - g.clashes * 2) / picks) * 100) + '%' : null;
    if (g) $('pool-back').textContent = fmtShort(g.burned);
    renderTicker([
      [online, 'online now'],
      [`${fmtShort(m.pool)} SOL`, 'in the pool'],
      [`${fmt(m.reward)} SOL`, 'per reply'],
      rate && [rate, 'split rate'],
      g && g.rounds ? [g.rounds.toLocaleString(), 'pots settled'] : null,
      [`${fmtShort(m.paidOut)} SOL`, 'paid out'],
      ['100%', 'of fees to players'],
    ].filter(Boolean));
    renderEconomics();
    $('search-sub').textContent = m.online > 1
      ? `${online} people online right now.`
      : 'You’re the first one here. Stay put, someone will show up.';
  }

  // The ticker under the hero: the list twice over, so the loop never shows a seam.
  let tickerKey = '';
  function renderTicker(items) {
    const key = JSON.stringify(items);
    if (key === tickerKey) return;
    tickerKey = key;
    const track = $('ticker');
    track.textContent = '';
    for (let copy = 0; copy < 2; copy++) {
      for (const [value, label] of items) {
        const it = document.createElement('span'); it.className = 'tk-item';
        const b = document.createElement('b'); b.textContent = value;
        it.append(b, ' ' + label);
        const sep = document.createElement('span'); sep.className = 'tk-sep'; sep.textContent = '✦';
        track.append(it, sep);
      }
    }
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
    $('chat-streak').textContent = `🔥 ${me.streak}-day streak`;
    const r = me.record || { games: 0, yoinks: 0 };
    $('me-games').textContent = r.games.toLocaleString();
    $('me-splits').textContent = (r.games - r.yoinks).toLocaleString();
    $('me-yoinks').textContent = r.yoinks.toLocaleString();
  }

  function renderConfig() {
    const c = state.cfg;
    $('demo-pill').hidden = !c.demo;
    if (c.pumpUrl) { $('pump-link').href = c.pumpUrl; $('pump-link').hidden = false; }
    $('ca-chip').hidden = !c.mint;
    if (c.mint) {
      $('ca-chip').dataset.ca = c.mint;
      $('ca-text').textContent = `${c.mint.slice(0, 4)}…${c.mint.slice(-4)}`;
      $('ca-chip').title = `Copy the contract address: ${c.mint}`;
    }
    if (c.treasury) { $('treasury-link').href = `https://solscan.io/account/${c.treasury}`; $('treasury-link').hidden = false; }
    if (c.table) {
      document.querySelectorAll('.min-label').forEach((el) => { el.textContent = durationLabel(c.table.minMs); });
      document.querySelectorAll('.decide-label').forEach((el) => { el.textContent = durationLabel(c.table.decideMs); });
    }
    renderEconomics();
  }

  function renderEconomics() {
    const c = state.cfg;
    if (!c || state.reward == null) return;
    $('fine-economics').textContent = state.reward > 0
      ? `Right now each reply adds ${fmt(state.reward)} SOL to the pot on the table. That figure tracks the pool, up to ${c.maxReward / LAMPORTS} SOL. You can add up to ${c.dailyCap / LAMPORTS} SOL to pots a day, and withdraw what you win from ${c.minWithdraw / LAMPORTS} SOL.`
      : `The reward pool is empty right now, so pots stop filling until creator fees refill it. Anything already in your pot is still yours to withdraw from ${c.minWithdraw / LAMPORTS} SOL.`;
  }

  function durationLabel(ms) {
    const secs = Math.round(ms / 1000);
    if (secs < 60 || secs % 60) return `${secs} seconds`;
    return secs === 60 ? '1 minute' : `${secs / 60} minutes`;
  }
  const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  // A stranger's record, as a short label and a mood: saint (mostly splits), snake (mostly yoinks).
  function recordLabel(r) {
    if (!r || !r.games) return { text: 'new here', mood: '' };
    const splits = r.games - r.yoinks;
    const mood = r.games >= 3 && r.yoinks / r.games >= 0.5 ? 'snake' : r.games >= 3 && r.yoinks / r.games <= 0.2 ? 'saint' : '';
    return { text: `split ${splits} / ${r.games}`, mood };
  }

  // ───────────── topics & name ─────────────

  function renderTopics() {
    const list = (state.cfg && state.cfg.topics) || DEFAULT_TOPICS;
    const max = (state.cfg && state.cfg.maxTopics) || 3;
    for (const box of [$('hero-topics'), $('lobby-topics')].filter(Boolean)) {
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
  for (const box of [$('hero-topics'), $('lobby-topics')].filter(Boolean)) {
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
    'Check their <b>record</b> before you trust them.',
    'The pot unlocks after a minute. Leave earlier and <b>nobody gets it</b>.',
    'A message adds to the pot once they <b>reply</b> to it.',
    'Both yoink and <b>nobody</b> gets it.',
    'Stuck for words? <b>✦</b> suggests a question.',
    'No pick in time counts as a <b>split</b>.',
    'Pick a <b>name</b> to show up on the leaderboard.',
  ];
  const ORBIT_FILL = ['🤝', '🫳', '🪙', '🔥', '👀', '🐍'];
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
    $('stage-room').hidden = !(phase === 'chatting' || phase === 'ended' || phase === 'deciding' || phase === 'reveal');
    $('composer').hidden = phase !== 'chatting';
    $('ended').hidden = phase !== 'ended';
    $('showdown').hidden = !(phase === 'deciding' || phase === 'reveal');
    if (phase !== 'deciding' && phase !== 'reveal') state.queued = false;
    if (phase !== 'chatting') stopLockTimer();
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
    const rec = recordLabel(partner.record);
    $('p-rec').textContent = rec.text;
    $('p-rec').className = `rec ${rec.mood}`;
    $('p-rec').title = partner.record && partner.record.games ? `Split ${partner.record.games - partner.record.yoinks} times, yoinked ${partner.record.yoinks} times` : 'Hasn’t played a pot yet';
    state.partnerName = partner.name || 'the stranger';
    const tcfg = m.table || (state.cfg && state.cfg.table) || { minMs: 60000 };
    state.table = { pot: 0, at: Date.now(), minMs: tcfg.minMs };
    setTablePot(0, true);
    startLockTimer();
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
    addSys(partner.name ? `You’re talking to ${partner.name}${where ? ` from ${where}` : ''}. Every reply fills the pot. Say hi!` : 'Say hi! Every reply fills the pot you share.');
    // The server only sends an alert to the person matched with a serial yoinker, never to the yoinker.
    state.alert = m.alert || null;
    renderSnakeAlert();
    if (!state.alert && partner.record && partner.record.games >= 3 && partner.record.yoinks === 0) {
      addSys(`🤝 They’ve split every pot so far (${partner.record.games}).`);
    }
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

  // ───────────── snake alert ─────────────

  function snakeText(a) {
    if (!a) return '';
    const recentHeavy = a.recentGames >= 3 && a.recentYoinks >= 3;
    const base = recentHeavy && a.recentYoinks / a.recentGames > a.yoinks / a.games
      ? `This stranger yoinked ${a.recentYoinks} of their last ${a.recentGames} pots`
      : `This stranger has yoinked ${a.yoinks} of ${a.games} pots`;
    return base + (a.lastWasYoink ? ', including their last one.' : '.');
  }
  function renderSnakeAlert() {
    const a = state.alert;
    $('snake-alert').hidden = !a;
    if (a) { $('sa-text').textContent = `${snakeText(a)} They can’t see this warning.`; chime('react'); }
  }
  $('sa-x').addEventListener('click', () => { $('snake-alert').hidden = true; });

  $('ca-chip').addEventListener('click', async () => {
    const ca = $('ca-chip').dataset.ca;
    if (!ca) return;
    try { await navigator.clipboard.writeText(ca); } catch { window.prompt('Contract address', ca); return; }
    $('ca-chip').classList.add('copied');
    $('ca-text').textContent = 'Copied!';
    setTimeout(() => { $('ca-chip').classList.remove('copied'); $('ca-text').textContent = `${ca.slice(0, 4)}…${ca.slice(-4)}`; }, 1400);
  });

  // ───────────── the table ─────────────

  function setTablePot(pot, quiet) {
    if (!state.table) return;
    const grew = pot > state.table.pot;
    state.table.pot = pot;
    const el = $('tb-pot');
    el.innerHTML = `${fmt(pot)} <small>SOL</small>`;
    if (grew && !quiet) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
  }

  let lockTimer = null;
  function renderLock() {
    const t = state.table;
    if (!t) return;
    const left = t.minMs - (Date.now() - t.at);
    const open = left <= 0;
    $('table-bar').classList.toggle('unlocked', open);
    $('tb-fill').style.width = (t.minMs ? Math.min(100, ((Date.now() - t.at) / t.minMs) * 100) : 100) + '%';
    $('tb-lock-text').innerHTML = open ? 'Unlocked · <b>split or yoink</b> when you’re done' : `Unlocks in <b>${clock(left)}</b>`;
    if (open) stopLockTimer();
  }
  function startLockTimer() { stopLockTimer(); renderLock(); lockTimer = setInterval(renderLock, 500); }
  function stopLockTimer() { clearInterval(lockTimer); lockTimer = null; }

  // Leaving before the pot unlocks loses it for both of you: say so first.
  function okToLeave() {
    const t = state.table;
    if (state.phase !== 'chatting' || !t || t.pot <= 0) return true;
    const left = t.minMs - (Date.now() - t.at);
    if (left <= 0) return true;
    return confirm(`The pot hasn’t unlocked yet (${clock(left)} to go). Leave now and nobody gets the ${fmt(t.pot)} SOL pot. Leave anyway?`);
  }

  // ───────────── the showdown ─────────────

  let pickTimer = null;
  function openPick(m) {
    closeReactBar();
    showTyping(false);
    $('sd-pot').textContent = fmt(m.pot);
    $('sd-who').textContent = state.partnerName;
    $('sd-warn').hidden = !state.alert;
    if (state.alert) $('sd-warn').textContent = `🐍 ${snakeText(state.alert)}`;
    $('sd-pick').hidden = false; $('sd-reveal').hidden = true;
    $('showdown').className = 'showdown';
    $('sd-btns').classList.remove('locked');
    document.querySelectorAll('#sd-btns .pick').forEach((b) => { b.disabled = false; b.classList.remove('chosen'); });
    $('sd-them').classList.remove('ready');
    $('sd-them-text').textContent = 'They’re deciding…';
    setPhase('deciding');
    const bar = $('sd-clock');
    bar.style.transition = 'none'; bar.style.transform = 'scaleX(1)'; void bar.offsetWidth;
    bar.style.transition = `transform ${m.ms}ms linear`; bar.style.transform = 'scaleX(0)';
    clearTimeout(pickTimer);
    pickTimer = setTimeout(() => { if (state.phase === 'deciding' && !$('sd-btns').classList.contains('locked')) $('sd-them-text').textContent = 'Time’s up. No pick counts as split…'; }, m.ms);
    chime('match');
    notify('Split or yoink?');
  }
  function lockPick(choice) {
    $('sd-btns').classList.add('locked');
    document.querySelectorAll('#sd-btns .pick').forEach((b) => { b.disabled = true; b.classList.toggle('chosen', b.dataset.choice === choice); });
  }
  function theyPicked() {
    $('sd-them').classList.add('ready');
    $('sd-them-text').textContent = 'They’ve locked in.';
    chime('react');
  }
  $('sd-btns').addEventListener('click', (e) => {
    const b = e.target.closest('.pick');
    if (!b || b.disabled || state.phase !== 'deciding') return;
    lockPick(b.dataset.choice);
    send({ type: 'pick', choice: b.dataset.choice });
  });

  let lastReveal = null, nextTimer = null;
  function onReveal(m) {
    clearTimeout(pickTimer);
    state.me.pot = m.me.pot; state.me.earned = m.me.earned; state.me.record = m.me.record;
    renderPot(m.got || 0); renderMe();
    state.table = null;
    if (m.outcome !== 'picked') {
      // No pick happened: the chat ended early, was empty, was reported, or the server updated.
      const msg = m.outcome === 'early' && m.burned ? `The chat ended before the pot unlocked, so nobody gets its ${fmt(m.burned)} SOL. It went back into the pool.`
        : m.outcome === 'update' && m.got ? `Yoink updated mid-chat, so the pot was split: +${fmt(m.got)} SOL to you.`
          : m.outcome === 'report' ? (m.got ? `You kept the ${fmt(m.got)} SOL you added; the rest went back into the pool.` : 'The pot went back into the pool.') : '';
      if (msg) {
        if (state.phase === 'searching' || state.queued) { $('search-burn').textContent = msg; $('search-burn').hidden = false; setTimeout(() => { $('search-burn').hidden = true; }, 7000); }
        else if (state.phase === 'ended') { const el = document.createElement('div'); el.className = 'sys burnt'; el.textContent = msg; $('messages').appendChild(el); $('messages').scrollTop = 1e9; }
        else toast(msg, 6000);
      }
      if (state.phase === 'deciding') setPhase('ended');
      return;
    }
    lastReveal = m;
    const youY = m.mine === 'yoink', themY = m.theirs === 'yoink';
    const cards = $('rv-cards');
    cards.textContent = '';
    for (const [who, pick] of [['You', m.mine], [state.partnerName === 'the stranger' ? 'Them' : state.partnerName, m.theirs]]) {
      const card = document.createElement('div'); card.className = 'rv-card';
      const face = document.createElement('div'); face.className = `rv-face ${pick}`;
      const lab = document.createElement('span'); lab.textContent = who;
      const big = document.createElement('strong'); big.textContent = pick.toUpperCase();
      face.append(lab, big);
      const back = document.createElement('div'); back.className = 'rv-face rv-back';
      card.append(face, back);
      cards.appendChild(card);
    }
    let cls, title, sub;
    if (!youY && !themY) { cls = 'split'; title = 'Split! 🤝'; sub = `You both played fair. <b>+${fmt(m.got)} SOL</b> each.`; }
    else if (youY && !themY) { cls = 'won'; title = 'Yoink! 🫳'; sub = `You took the whole pot: <b>+${fmt(m.got)} SOL</b>. They’ll see it on your record.`; }
    else if (!youY && themY) { cls = 'lost'; title = 'Yoinked. 🫠'; sub = `They took the whole <b>${fmt(m.pot)} SOL</b>. It’s on their record now.`; }
    else { cls = 'burned'; title = 'Both yoinked. 💥'; sub = `Nobody gets it. <b>${fmt(m.burned)} SOL</b> goes back into the pool.`; }
    $('showdown').className = `showdown ${cls}`;
    $('rv-title').textContent = title;
    $('rv-title').classList.toggle('shake', cls === 'lost' || cls === 'burned');
    $('rv-sub').innerHTML = sub;
    $('sd-pick').hidden = true; $('sd-reveal').hidden = false;
    setPhase('reveal');
    if (cls === 'won' || cls === 'split') setTimeout(() => confetti(cls === 'won' ? ['#ffd43b', '#fff1a8', '#ff4d6d'] : ['#3fe0a2', '#ffd43b', '#f6f3e9']), 1150);
    setTimeout(() => chime(cls === 'won' || cls === 'split' ? 'coin' : 'react'), 1100);
    // They pressed Next before the pick: carry on to the next stranger once the reveal has played.
    clearTimeout(nextTimer);
    $('rv-next').textContent = state.queued ? 'Finding your next stranger in a moment…' : '';
    if (state.queued) nextTimer = setTimeout(() => { if (state.phase === 'reveal') setPhase('searching'); }, 5200);
  }

  function confetti(colors) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const box = document.createElement('div'); box.className = 'confetti';
    for (let i = 0; i < 60; i++) {
      const c = document.createElement('i');
      c.style.left = Math.random() * 100 + '%';
      c.style.background = colors[i % colors.length];
      c.style.animationDelay = Math.random() * 0.5 + 's';
      c.style.animationDuration = 1.4 + Math.random() * 1.2 + 's';
      box.appendChild(c);
    }
    $('showdown').appendChild(box);
    setTimeout(() => box.remove(), 3500);
  }

  $('rv-again').addEventListener('click', () => { clearTimeout(nextTimer); find(); });
  $('rv-home').addEventListener('click', () => { clearTimeout(nextTimer); send({ type: 'stop' }); goHome(); });
  $('rv-share').addEventListener('click', () => {
    const m = lastReveal;
    if (!m) return;
    const youY = m.mine === 'yoink', themY = m.theirs === 'yoink';
    const amt = `${fmt(m.pot)} SOL`;
    const text = !youY && !themY ? `A stranger and I just split a ${amt} pot on Yoink 🤝`
      : youY && !themY ? `Just yoinked a ${amt} pot from a stranger on Yoink 🫳 sorry not sorry`
        : !youY && themY ? `Got yoinked by a stranger for ${amt} on Yoink 🫠 trust nobody`
          : `Me and a stranger both yoinked, so nobody got the ${amt} pot on Yoink 💥`;
    window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(location.origin)}&via=yoinkbuzz`, '_blank', 'noopener');
  });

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
    document.title = `(${state.unread}) ${text} · Yoink`;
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

  // ───────────── actions ─────────────

  function find() {
    if (state.replaced) return toast('Yoink is open in another tab. Refresh to use it here.');
    closeReactBar();
    $('search-burn').hidden = true;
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
    document.querySelectorAll('.round, .po, .fineprint p, .board-panel, .fn-n, .faq details, .finale')
      .forEach((el, i) => { el.classList.add('reveal'); el.style.transitionDelay = `${(i % 3) * 70}ms`; seen.observe(el); });
  }

  $('cancel-search').addEventListener('click', () => { state.wantFind = false; send({ type: 'stop' }); goHome(); });
  $('next-btn').addEventListener('click', () => {
    if (!okToLeave()) return;
    // The pick (if any) comes first; the server holds the next match until the reveal has played.
    if (state.phase === 'chatting') { endRoom('You moved on.'); state.queued = true; send({ type: 'find', ...profile() }); return; }
    find();
  });
  $('again-btn').addEventListener('click', find);
  $('stop-btn').addEventListener('click', () => { if (!okToLeave()) return; send({ type: 'stop' }); endRoom('You left the chat.'); });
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
    if (state.phase === 'deciding') return toast('Pick split or yoink first.');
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
    $('leaders-empty').textContent = period === 'today' ? 'Nobody has won a pot yet today. That could be you.' : 'Nobody has won a pot yet. That could be you.';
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
      if (r.games) {
        const rec = recordLabel(r);
        const s = document.createElement('span'); s.className = `l-rec ${rec.mood}`;
        s.textContent = rec.mood === 'snake' ? `🐍 ${r.yoinks}/${r.games}` : rec.mood === 'saint' ? `🤝 ${r.games - r.yoinks}/${r.games}` : rec.text;
        s.title = `Split ${r.games - r.yoinks}, yoinked ${r.yoinks}`;
        li.appendChild(s);
      }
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
    $('w-totals').textContent = `Won so far ${fmt(state.me.earned)} SOL · Withdrawn ${fmt(state.me.withdrawn)} SOL`;
    renderMe();
    if (c) {
      const low = state.me.pot < c.minWithdraw;
      $('w-submit').disabled = low;
      $('w-note').textContent = low
        ? `Withdrawals open at ${c.minWithdraw / LAMPORTS} SOL. You’re ${fmt(c.minWithdraw - state.me.pot)} SOL away, so go win a pot.`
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

  window.addEventListener('beforeunload', (e) => { if (state.phase === 'chatting' || state.phase === 'deciding') { e.preventDefault(); e.returnValue = ''; } });

  renderTopics();
  loadLive();
  connect();
})();
