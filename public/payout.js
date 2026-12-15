// loudr payouts page: every completed withdrawal and every buyback-and-burn, with their Solana transactions.
(() => {
  const $ = (id) => document.getElementById(id);
  const LAMPORTS = 1e9;
  const PAGE = 50;
  const REFRESH_MS = 30_000;
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

  const rows = $('p-rows');
  const shown = new Map();   // payout number → table row
  let loading = false;

  const sol = (lamports) => (lamports / LAMPORTS).toFixed(5);
  const short = (s, n) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
  const isAddress = (s) => typeof s === 'string' && s.length >= 32 && s.length <= 44 && BASE58.test(s);
  const isSignature = (s) => typeof s === 'string' && s.length >= 64 && s.length <= 90 && BASE58.test(s);

  function ago(iso) {
    const secs = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (secs < 60) return 'just now';
    if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
    if (secs < 86400) return `${Math.floor(secs / 3600)} h ago`;
    if (secs < 86400 * 30) return `${Math.floor(secs / 86400)} d ago`;
    return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function link(href, text, title) {
    const a = document.createElement('a');
    a.className = 'proof';
    a.href = href; a.target = '_blank'; a.rel = 'noopener';
    a.textContent = text;
    if (title) a.title = title;
    return a;
  }

  function cell(tr, className, child) {
    const td = document.createElement('td');
    if (className) td.className = className;
    if (child instanceof Node) td.append(child); else td.textContent = child;
    tr.append(td);
    return td;
  }

  function buildRow(p) {
    const tr = document.createElement('tr');
    cell(tr, 'c-n', String(p.n));

    const time = document.createElement('time');
    time.dateTime = p.at;
    time.dataset.at = p.at;
    time.textContent = ago(p.at);
    time.title = new Date(p.at).toLocaleString();
    cell(tr, 'c-when', time);

    const amt = document.createElement('span');
    amt.append(`${sol(p.amount)} `);
    const unit = document.createElement('small');
    unit.textContent = 'SOL';
    amt.append(unit);
    cell(tr, 'c-amt', amt);

    cell(tr, 'c-to', isAddress(p.to) ? link(`https://solscan.io/account/${p.to}`, short(p.to, 4), p.to) : '–');

    if (isSignature(p.signature)) {
      const a = link(`https://solscan.io/tx/${p.signature}`, '', 'Open this transaction on Solscan');
      a.classList.add('proof-tx');
      // Wide screens show the signature; narrow ones a short label that fits.
      const full = document.createElement('span');
      full.className = 'sig-full';
      full.textContent = short(p.signature, 6);
      const mini = document.createElement('span');
      mini.className = 'sig-mini';
      mini.textContent = 'View proof';
      a.append(full, mini);
      a.setAttribute('aria-label', `Transaction for payout ${p.n}`);
      cell(tr, 'c-tx', a);
    } else {
      const tag = document.createElement('span');
      tag.className = 'tag-sim';
      tag.textContent = 'Simulated';
      cell(tr, 'c-tx', tag);
    }
    return tr;
  }

  // Adds payouts the page doesn't have yet, keeping the newest at the top.
  function merge(items) {
    for (const p of items) {
      if (shown.has(p.n)) continue;
      const tr = buildRow(p);
      shown.set(p.n, tr);
      const after = [...rows.children].find((el) => Number(el.dataset.n) < p.n);
      tr.dataset.n = String(p.n);
      rows.insertBefore(tr, after || null);
    }
  }

  function summary(d) {
    $('p-total').textContent = (d.total / LAMPORTS).toFixed(4);
    $('p-count').textContent = String(d.count);
    $('demo-pill').hidden = !d.demo;
    $('p-demo-note').hidden = !d.demo;
    const t = $('p-treasury');
    if (isAddress(d.treasury)) {
      t.href = `https://solscan.io/account/${d.treasury}`;
      t.textContent = short(d.treasury, 4);
      t.title = d.treasury;
    }
    t.hidden = !isAddress(d.treasury);
    $('p-treasury-none').hidden = isAddress(d.treasury);
    $('p-treasury-none').textContent = d.demo ? 'None (demo)' : '–';
    $('ledger').hidden = d.count === 0;
    $('p-empty').hidden = d.count !== 0;
  }

  async function load(older) {
    if (loading) return;
    loading = true;
    const more = $('p-more');
    more.disabled = true;
    try {
      const oldest = Math.min(...shown.keys());
      const query = older && shown.size ? `?limit=${PAGE}&before=${oldest}` : `?limit=${PAGE}`;
      const res = await fetch('/api/payouts' + query, { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const d = await res.json();
      summary(d);
      merge(d.items);
      more.hidden = !(shown.size && Math.min(...shown.keys()) > 1);
      $('p-status').textContent = d.count ? `Showing ${shown.size} of ${d.count}. Updates every 30 seconds.` : '';
    } catch {
      $('p-status').textContent = shown.size ? 'Couldn’t refresh just now. Trying again shortly.' : 'Couldn’t load payouts. Trying again shortly.';
    } finally {
      loading = false;
      more.disabled = false;
    }
  }

  // ── buybacks & burns ──
  function tokenAmount(raw, decimals) {
    if (raw == null) return '–';
    const v = decimals ? raw / 10 ** decimals : raw;
    return v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0);
  }
  function txLink(sig, label) {
    if (!isSignature(sig)) return '–';
    const a = link(`https://solscan.io/tx/${sig}`, label, 'Open this transaction on Solscan');
    a.classList.add('proof-tx');
    return a;
  }
  async function loadBurns() {
    try {
      const res = await fetch('/api/burns', { cache: 'no-store' });
      if (!res.ok) return;
      const d = await res.json();
      $('b-spent').textContent = (d.spent / LAMPORTS).toFixed(4);
      $('b-sub').textContent = d.enabled
        ? `${Math.round(d.share * 100)}% of every earning message · ${(d.fund / LAMPORTS).toFixed(4)} SOL waiting to buy`
        : 'Switches on once the token is live';
      const body = $('b-rows');
      body.textContent = '';
      for (const r of d.items) {
        const tr = document.createElement('tr');
        const time = document.createElement('time');
        time.dateTime = r.at; time.dataset.at = r.at; time.textContent = ago(r.at); time.title = new Date(r.at).toLocaleString();
        cell(tr, 'c-when', time);
        cell(tr, 'c-amt', `${sol(r.sol)} SOL`);
        cell(tr, 'c-to', r.status === 'burned' ? `🔥 ${tokenAmount(r.tokens, d.decimals)}` : '–');
        if (r.status === 'simulated') {
          const tag = document.createElement('span'); tag.className = 'tag-sim'; tag.textContent = 'Simulated';
          cell(tr, '', tag); cell(tr, '', '–');
        } else {
          cell(tr, '', txLink(r.swapSig, 'Swap'));
          if (r.burnSig) cell(tr, '', txLink(r.burnSig, 'Burn'));
          else { const t = document.createElement('span'); t.className = 'tag-burn'; t.textContent = 'Burning…'; cell(tr, '', t); }
        }
        body.appendChild(tr);
      }
      $('b-ledger').hidden = d.items.length === 0;
      $('b-empty').hidden = d.items.length !== 0;
      if (!d.enabled) $('b-empty-text').textContent = 'The buyback switches on once the token is live. Burns will show up here with their transactions.';
    } catch { /* next round */ }
  }

  $('theme-btn').addEventListener('click', () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('loudr.theme', root.dataset.theme); } catch {}
  });

  $('p-more').addEventListener('click', () => load(true));
  setInterval(() => {
    if (document.hidden) return;
    load(false);
    loadBurns();
    for (const t of document.querySelectorAll('.ledger time')) t.textContent = ago(t.dataset.at);
  }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { load(false); loadBurns(); } });
  load(false);
  loadBurns();
})();
