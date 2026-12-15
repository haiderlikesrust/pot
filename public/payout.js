// Yoink payouts page: every completed withdrawal, with its Solana transaction.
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

  // ── the reward pool (100% of the creator fees) ──
  async function loadPool() {
    try {
      const res = await fetch('/api/stats', { cache: 'no-store' });
      if (!res.ok) return;
      const d = await res.json();
      $('b-pool').textContent = (d.pool / LAMPORTS).toFixed(4);
    } catch { /* next round */ }
  }

  $('p-more').addEventListener('click', () => load(true));
  setInterval(() => {
    if (document.hidden) return;
    load(false);
    loadPool();
    for (const t of document.querySelectorAll('.ledger time')) t.textContent = ago(t.dataset.at);
  }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { load(false); loadPool(); } });
  load(false);
  loadPool();
})();
