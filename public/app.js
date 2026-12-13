(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LAMPORTS = 1e9;
  const fmt = (lamports) => (lamports / LAMPORTS).toFixed(5);
  const fmtShort = (lamports) => {
    const v = lamports / LAMPORTS;
    return v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(4);
  };
  // Keys used to live under "potluck." (the old name). Reads fall back to them so
  // nobody loses the token that owns their pot.
  const store = {
    get: (k) => { try { return localStorage.getItem('banter.' + k) ?? localStorage.getItem('potluck.' + k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem('banter.' + k, v); } catch {} },
  };

  const state = {
    ws: null, ready: false, replaced: false, retry: 0,
    token: store.get('token'),
    me: { pot: 0, earned: 0, withdrawn: 0 },
    cfg: null,
    phase: 'home',            // home | searching | chatting | ended
    wantFind: false,
    seq: 0,
    typingSent: 0,
  };

  const regionNames = (() => {
    try { return new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' }); } catch { return null; }
  })();
  const countryName = (cc) => { try { return (cc && regionNames && regionNames.of(cc)) || null; } catch { return null; } };
  const regionHint = (() => {
    try { return new Intl.Locale(navigator.language).maximize().region || null; } catch { return null; }
  })();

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
      if (state.phase === 'chatting') endRoom(updated ? 'Banter just updated, so this chat ended. Your pot is safe.' : 'You got disconnected.');
      else if (state.phase === 'searching') { state.wantFind = true; }
      setTimeout(connect, Math.min(8000, 600 * 2 ** state.retry++));
    };
  }
  function send(m) { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(m)); }

  function handle(m) {
    switch (m.type) {
      case 'welcome':
        state.ready = true;
        state.token = m.token; store.set('token', m.token);
        state.me = m.me; state.cfg = m.config;
        renderPot(); renderConfig();
        if (state.wantFind) { state.wantFind = false; send({ type: 'find' }); }
        break;
      case 'stats':
        $('stat-online').textContent = $('nav-online').textContent = m.online.toLocaleString();
        $('stat-pool').textContent = fmtShort(m.pool);
        $('stat-paid').textContent = fmtShort(m.paidOut);
        $('flow-pool').textContent = fmtShort(m.pool) + ' SOL';
        state.reward = m.reward;
        $('stat-reward').textContent = fmt(m.reward);
        renderEconomics();
        $('search-sub').textContent = m.online > 1
          ? `${m.online.toLocaleString()} people online right now.`
          : 'You’re the first one here. Stay put, someone will show up.';
        break;
      case 'searching': setPhase('searching'); break;
      case 'matched': startRoom(m.partner); break;
      case 'msg': showTyping(false); addMsg('them', m.text); break;
      case 'typing': showTyping(m.on); break;
      case 'queued': setTag(m.id, 'earns when they reply', false); break;
      case 'earn':
        m.items.forEach((it) => setTag(it.id, `+${fmt(it.amount)} SOL`, true));
        state.me.pot = m.pot; state.me.earned += m.amount;
        renderPot(m.amount);
        break;
      case 'noearn': setHint(HINTS[m.reason] || ''); if (m.id) setTag(m.id, '', false); break;
      case 'dropped': setTag(m.id, 'not sent · slow down', false); setHint(HINTS.too_fast); break;
      case 'partner_pot': {
        const el = $('p-pot');
        el.textContent = fmt(m.pot);
        el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick');
        break;
      }
      case 'ended': endRoom(m.reason === 'skipped' ? 'The stranger moved on.' : 'The stranger left.'); break;
      case 'withdrawn': onWithdrawn(m); break;
      case 'pot': state.me.pot = m.pot; state.me.withdrawn = m.withdrawn; renderPot(); break;
      case 'withdraw_error': $('w-msg').textContent = m.message; $('w-submit').disabled = false; $('w-submit').textContent = 'Withdraw everything'; break;
      case 'replaced':
        state.replaced = true;
        if (state.phase !== 'home') goHome();
        toast('Banter is open in another tab. Refresh to use it here.', 0);
        break;
    }
  }

  const HINTS = {
    low_effort: 'Very short or mashed messages don’t add to your pot.',
    duplicate: 'Repeats don’t earn. Say something new.',
    too_fast: 'Slow down a little. Rapid-fire messages don’t earn.',
    waiting: 'You’ll earn once they reply. Conversations go both ways.',
    same_network: 'You and this stranger share a network, so this chat doesn’t earn.',
    cap: 'You’ve hit today’s earning cap. Come back tomorrow!',
    pool: 'The reward pool is empty right now. It refills as creator fees come in.',
  };

  // ───────────── rendering ─────────────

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

  function renderConfig() {
    const c = state.cfg;
    $('demo-pill').hidden = !c.demo;
    if (c.pumpUrl) { $('pump-link').href = c.pumpUrl; $('pump-link').hidden = false; }
    if (c.treasury) { $('treasury-link').href = `https://solscan.io/account/${c.treasury}`; $('treasury-link').hidden = false; }
    renderEconomics();
  }

  function renderEconomics() {
    const c = state.cfg;
    if (!c || state.reward == null) return;
    $('fine-economics').textContent = state.reward > 0
      ? `Right now each message that earns adds ${fmt(state.reward)} SOL. That figure tracks the pool: the more creator fees flow in, the more every message pays, up to ${c.maxReward / LAMPORTS} SOL. You can earn up to ${c.dailyCap / LAMPORTS} SOL a day and withdraw once your pot reaches ${c.minWithdraw / LAMPORTS} SOL.`
      : `The reward pool is empty right now, so earning is paused until creator fees refill it. Anything already in your pot is still yours to withdraw from ${c.minWithdraw / LAMPORTS} SOL.`;
  }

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
    if (inChat) window.scrollTo(0, 0);
  }

  function startRoom(partner) {
    const name = countryName(partner.cc);
    $('p-name').textContent = name ? `Stranger from ${name}` : 'Stranger from somewhere';
    $('p-pot').textContent = fmt(partner.pot);
    const flag = $('p-flag');
    $('p-flag-fallback').textContent = partner.cc || '?';
    if (partner.cc) { flag.hidden = false; flag.src = `https://flagcdn.com/${partner.cc.toLowerCase()}.svg`; }
    else { flag.hidden = true; flag.removeAttribute('src'); }
    $('messages').textContent = '';
    addSys(name ? `You’re talking to a stranger from ${name}. Say hi!` : 'You’re talking to a stranger. Say hi!');
    setHint('');
    showTyping(false);
    setPhase('chatting');
    $('msg-input').value = '';
    $('msg-input').focus();
  }

  function endRoom(text) {
    if (state.phase !== 'chatting') return;
    document.querySelectorAll('#messages .tag:not(.earned)').forEach((t) => { t.textContent = ''; });
    $('ended-text').textContent = text;
    showTyping(false);
    setHint('');
    setPhase('ended');
    $('again-btn').focus();
  }

  function goHome() { setPhase('home'); }

  function addMsg(who, text, id) {
    const box = $('messages');
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const row = document.createElement('div');
    row.className = `msg ${who}`;
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = text;
    row.appendChild(bubble);
    if (who === 'me') {
      row.dataset.id = id;
      const tag = document.createElement('span');
      tag.className = 'tag';
      row.appendChild(tag);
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

  // ───────────── actions ─────────────

  function find() {
    if (state.replaced) return toast('Banter is open in another tab. Refresh to use it here.');
    setPhase('searching');
    if (state.ready) send({ type: 'find' }); else state.wantFind = true;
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

  // Navbar: lift off the page once you scroll, and highlight the section you're reading.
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
  $('cancel-search').addEventListener('click', () => { state.wantFind = false; send({ type: 'stop' }); goHome(); });
  $('next-btn').addEventListener('click', find);
  $('again-btn').addEventListener('click', find);
  $('stop-btn').addEventListener('click', () => { send({ type: 'stop' }); endRoom('You left the chat.'); });
  $('home-btn').addEventListener('click', goHome);
  $('report-btn').addEventListener('click', () => {
    if (!confirm('Report this stranger and leave the chat?')) return;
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

  // ───────────── withdraw ─────────────

  function openWithdraw() {
    const c = state.cfg;
    $('w-entry').hidden = false; $('w-done').hidden = true;
    $('w-msg').textContent = '';
    $('w-submit').disabled = false; $('w-submit').textContent = 'Withdraw everything';
    $('w-address').value = store.get('address') || '';
    $('w-totals').textContent = `Earned so far ${fmt(state.me.earned)} SOL · Withdrawn ${fmt(state.me.withdrawn)} SOL`;
    if (c) {
      const short = state.me.pot < c.minWithdraw;
      $('w-submit').disabled = short;
      $('w-note').textContent = short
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

  connect();
})();
