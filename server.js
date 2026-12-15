'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const web3 = require('@solana/web3.js');
const bs58 = require('bs58');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env file */ }

let geoip = null;
try { geoip = require('geoip-lite'); } catch { /* optional: falls back to proxy headers */ }

// ───────────────────────────── config ─────────────────────────────

const LAMPORTS = 1_000_000_000;
const sol = (v, fallback) => Math.round((Number(v) > 0 ? Number(v) : fallback) * LAMPORTS);

function loadTreasury() {
  const raw = (process.env.TREASURY_SECRET_KEY || '').trim();
  if (!raw) return null;
  try {
    const bytes = raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw);
    return web3.Keypair.fromSecretKey(bytes);
  } catch {
    console.error('TREASURY_SECRET_KEY is set but could not be read (expected a base58 string or a JSON byte array). Refusing to start.');
    process.exit(1);
  }
}

const treasury = loadTreasury();
const DEMO = !treasury;

function positive(value, fallback) {
  const n = Number(value);
  return n > 0 ? n : fallback;
}

const cfg = {
  port: Number(process.env.PORT) || 3000,
  rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
  // The public origin (e.g. https://loudr.online). When set, only pages on it, or on the domain the request came in on, may open a chat connection.
  // Several origins can be listed, separated by commas.
  appOrigins: (process.env.APP_ORIGIN || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
  // Each earning message pays this share of whatever is in the pool right now, so rewards rise
  // automatically as creator fees come in, up to the ceiling below.
  // The share is POOL_SHARE_PER_MESSAGE times REWARD_BOOST, and never more than 1% of the pool.
  poolShare: Math.min(positive(process.env.POOL_SHARE_PER_MESSAGE, 0.00001) * positive(process.env.REWARD_BOOST, 100), 0.01),
  maxReward: sol(process.env.MAX_REWARD_PER_MESSAGE_SOL, 0.005),
  minWithdraw: sol(process.env.MIN_WITHDRAW_SOL, 0.001),
  dailyCap: sol(process.env.DAILY_CAP_SOL, 0.5),
  demoPool: sol(process.env.DEMO_POOL_SOL, 25),
  trustProxy: process.env.TRUST_PROXY === '1',
  // Two people on the same network can't earn from each other once real SOL is on the line.
  allowSameIp: process.env.ALLOW_SAME_IP ? process.env.ALLOW_SAME_IP === '1' : DEMO,
  pumpUrl: /^https:\/\/pump\.fun\//.test(process.env.PUMP_FUN_URL || '') ? process.env.PUMP_FUN_URL : '',

  // Buyback and burn. Of everything an earning message takes from the pool, BUYBACK_SHARE (default
  // 20%) goes into a buyback fund and the rest (80%) to the person who earned it. The fund is
  // swapped into the token and burned in batches of at least BUYBACK_MIN_SOL, because one swap per
  // message would cost more in network fees than it buys. On a live server nothing is bought until
  // BUYBACK_ENABLED=1 and the token's mint is known (BUYBACK_MINT, or read from PUMP_FUN_URL).
  buybackShare: Math.min(Math.max(Number(process.env.BUYBACK_SHARE ?? 0.2) || 0, 0), 0.5),
  buybackEnabled: process.env.BUYBACK_ENABLED === '1',
  buybackMint: validMint(process.env.BUYBACK_MINT) || validMint(mintFromPumpUrl(process.env.PUMP_FUN_URL)),
  buybackMin: sol(process.env.BUYBACK_MIN_SOL, 0.02),
  buybackSlippageBps: Math.min(Math.max(parseInt(process.env.BUYBACK_SLIPPAGE_BPS, 10) || 300, 10), 2000),
  jupiterUrl: (process.env.JUPITER_API_URL || 'https://lite-api.jup.ag/swap/v1').replace(/\/+$/, ''),
  jupiterKey: process.env.JUPITER_API_KEY || '',
};

function mintFromPumpUrl(url) {
  const m = /pump\.fun\/(?:coin\/)?([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(url || '');
  return m ? m[1] : '';
}
function validMint(s) {
  try { return s ? new web3.PublicKey(String(s).trim()).toBase58() : ''; } catch { return ''; }
}

// Yoink has no buyback: 100% of the creator fees go into the game. Every reply pays its full share
// into the pot, and a pot nobody gets (both yoinked, or a chat that ended too early) goes back into
// the pool for the next pairs. The buyback code is left in place but switched off.
const BUYBACK = false;
if (cfg.buybackEnabled) console.warn('BUYBACK_ENABLED is set but Yoink has no buyback: 100% of the fees go into the game.');

const REWARD_UNIT = 10_000;        // rewards move in steps of 0.00001 SOL
const FEE_RESERVE = 1_000_000;     // lamports kept back in the treasury for network fees
const MAX_TEXT = 500;
const QUAL_GAP_MS = 1500;          // min gap between two earning messages
const MAX_PENDING = 2;             // messages that can wait on a reply before earning pauses
const WITHDRAW_COOLDOWN_MS = 30_000;
const MAX_SOCKETS_PER_IP = 8;
const STOP_GRACE_MS = 8000;        // how long a stopping server waits for a withdrawal in flight
const TOPIC_WAIT_MS = 6000;        // how long two people with no topic in common hold out for a better match
const MAX_TOPICS = 3;
// Split or yoink: a chat's pot is only up for grabs once it has lasted this long; end it sooner and it burns.
const TABLE_MIN_MS = Math.max(0, Number(process.env.TABLE_MIN_SECS ?? 60) || 0) * 1000;
const DECIDE_MS = 12_000;          // how long both people have to pick split or yoink
const REVEAL_HOLD_MS = 5000;       // nobody gets matched again while the reveal plays

// What people can say they're into. Matching prefers someone who shares one.
const TOPICS = ['crypto', 'music', 'gaming', 'movies', 'sports', 'tech', 'art', 'food', 'travel', 'memes', 'books', 'fitness'];
const REACTIONS = ['❤️', '😂', '🔥', '👀', '🙏'];

// One of these is handed to both people when they're matched, so nobody stares at an empty chat.
const ICEBREAKERS = [
  'What’s the best thing you ate this week?',
  'What are you supposed to be doing right now?',
  'What’s a hill you’d die on?',
  'What’s the last song you had on repeat?',
  'If you could live anywhere for a year, where?',
  'What’s your most useless talent?',
  'What’s the worst trade you ever made?',
  'What’s something you’re weirdly good at?',
  'Coffee, tea, or chaos?',
  'What did you want to be when you were ten?',
  'What’s the best show nobody you know has seen?',
  'What’s the time where you are, and what’s it like outside?',
  'What’s a small thing that made your day better recently?',
  'Pineapple on pizza: defend your answer.',
  'What would you do with a completely free day tomorrow?',
  'What’s the most overrated thing everyone loves?',
  'What’s a skill you wish you could learn overnight?',
  'What’s the strangest food you’ve ever tried?',
  'Cats or dogs, and why are you wrong?',
  'What’s one app you couldn’t live without?',
  'What’s the best advice you’ve ever been given?',
  'Early bird or night owl?',
  'What’s the last thing that made you laugh out loud?',
  'What’s your go-to karaoke song?',
];

// Names show up on the public leaderboard, so a few obvious slurs are turned away.
const BLOCKED_NAME = /(nigg|fagg|retard|hitler|nazi|kike|chink|spic|tranny|rape|cunt|whore)/;

const connection = DEMO ? null : new web3.Connection(cfg.rpcUrl, 'confirmed');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────── storage ─────────────────────────────

// Demo and live pots never share a file, so play money can't become a real liability.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, DEMO ? 'demo.json' : 'live.json');
const LOCK_FILE = path.join(DATA_DIR, DEMO ? 'demo.lock' : 'live.lock');

const emptyBuyback = () => ({ pending: 0, spent: 0, burned: 0, decimals: null, runs: [] });
const emptyGame = () => ({ rounds: 0, splits: 0, yoinks: 0, clashes: 0, burned: 0 });
const emptyDb = () => ({ users: {}, stats: { paidOut: 0, earned: 0, messages: 0 }, demoSpent: 0, withdrawals: [], reports: [], buyback: emptyBuyback(), game: emptyGame() });
let db = emptyDb();
let totalPots = 0;

// starting → standby (waiting for the data) → active (serving) → stopping.
let state = 'starting';
let hasLock = false;

function loadDb() {
  try {
    db = { ...emptyDb(), ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
    db.buyback = { ...emptyBuyback(), ...db.buyback };
    db.game = { ...emptyGame(), ...db.game };
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`Could not read ${DB_FILE}: ${e.message}`);
    db = emptyDb();
  }
  totalPots = Object.values(db.users).reduce((n, u) => n + u.pot, 0);
}

// One-time clean start for Yoink: wipes everything carried over from loudr once per DATA_EPOCH:
// every pot (unwithdrawn ones included), payouts, totals, leaderboard, records, reports and the
// buyback history and fund. The only things kept are transfers already on their way (withdrawals
// and buyback swaps still being confirmed), so they finish or get refunded instead of vanishing.
// The data as it was is saved next to it first (live.before-<epoch>.json on the data volume).
const DATA_EPOCH = 'yoink-1';
function startEpoch() {
  if (db.epoch === DATA_EPOCH) return;
  const backup = DB_FILE.replace(/\.json$/, `.before-${DATA_EPOCH}.json`);
  if (!fs.existsSync(backup)) fs.writeFileSync(backup, JSON.stringify(db));
  const open = (st) => st === 'pending' || st === 'unconfirmed';
  const withdrawals = db.withdrawals.filter((w) => open(w.status));
  const users = {};
  for (const w of withdrawals) {
    const u = db.users[w.uid];
    if (u) users[w.uid] = { pot: 0, earned: 0, withdrawn: 0, day: today(), dayEarned: 0, created: Date.now(), name: u.name };   // somewhere for a refund to land
  }
  const runs = (db.buyback.runs || []).filter((r) => r.status === 'pending');
  const before = { users: Object.keys(db.users).length, payouts: db.withdrawals.length, paidOut: db.stats.paidOut, pots: totalPots };
  db = { ...emptyDb(), users, withdrawals, buyback: { ...emptyBuyback(), decimals: db.buyback.decimals, runs } };
  db.epoch = DATA_EPOCH;
  totalPots = 0;
  saveNow();
  console.log(`[yoink] fresh start (${DATA_EPOCH}): wiped ${before.users} users (${before.pots / 1e9} SOL in pots), ${before.payouts} payouts (${before.paidOut / 1e9} SOL), all history and the buyback fund. Kept ${withdrawals.length} withdrawals and ${runs.length} buyback swaps still in flight. Backup: ${backup}`);
}

let saveTimer = null;
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!hasLock) return;   // only the server that owns the data may write it
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}
function save() { if (!saveTimer) saveTimer = setTimeout(saveNow, 800); }

// ───────────────────────────── data lock (zero-downtime hand-over) ─────────────────────────────
//
// During an update two servers run side by side for a moment. Only one may own the pots, so the
// owner holds a lock file next to the data. The new server waits in standby (healthy, serving the
// page, holding chat connections) until the old one saves and lets go, then loads the data and takes over.

const LOCK_ID = crypto.randomBytes(8).toString('hex');
const LOCK_STALE_MS = 10_000;
let heartbeat = null;

const readLock = () => { try { return JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8')); } catch { return null; } };
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function tryLock() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    fs.writeFileSync(LOCK_FILE, JSON.stringify({ id: LOCK_ID, host: os.hostname(), pid: process.pid }), { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  // Someone holds it. Clear it only if they are certainly gone (crashed without letting go).
  try {
    const age = Date.now() - fs.statSync(LOCK_FILE).mtimeMs;
    const owner = readLock();
    const ownerDied = owner && owner.host === os.hostname() && owner.pid !== process.pid && !pidAlive(owner.pid);
    if (age > LOCK_STALE_MS || ownerDied) fs.unlinkSync(LOCK_FILE);
  } catch { /* it changed under us; the next attempt sorts it out */ }
  return false;
}

function keepLock() {
  heartbeat = setInterval(() => {
    const owner = readLock();
    if (!owner || owner.id !== LOCK_ID) {
      console.error('[yoink] lost the data lock to another server; stopping so the pots are never written twice');
      hasLock = false;
      process.exit(1);
    }
    try { const now = new Date(); fs.utimesSync(LOCK_FILE, now, now); } catch { /* next beat */ }
  }, 2000);
}

function releaseLock() {
  clearInterval(heartbeat);
  if (!hasLock) return;
  hasLock = false;
  const owner = readLock();
  if (owner && owner.id === LOCK_ID) { try { fs.unlinkSync(LOCK_FILE); } catch { /* already gone */ } }
}

// ───────────────────────────── reward pool ─────────────────────────────

let treasuryBalance = 0;
async function refreshTreasury() {
  if (DEMO) return;
  try { treasuryBalance = await connection.getBalance(treasury.publicKey, 'confirmed'); }
  catch (e) { console.warn('Treasury balance check failed:', e.message); }
}

let buybackInFlight = 0;            // lamports of a buyback swap that is being sent right now
let onTables = 0;                   // lamports sitting in the pots of chats that haven't been settled yet

// SOL that is in the pool and not yet promised to anyone's pot or to the buyback fund.
function poolAvailable() {
  if (DEMO) return Math.max(0, cfg.demoPool - db.demoSpent);
  return Math.max(0, treasuryBalance - totalPots - onTables - FEE_RESERVE - db.buyback.pending - buybackInFlight);
}

// The buyback's cut of a message whose earner gets `amount`: 20/80 of it with the default split.
const buybackCut = (amount) => (BUYBACK ? Math.round(amount * cfg.buybackShare / (1 - cfg.buybackShare)) : 0);

// What one earning message pays right now: the biggest amount the pool can sustain.
function currentReward() {
  // The earner's part of the pool: the rest is kept for the buyback that comes with every message.
  const pool = poolAvailable() * (BUYBACK ? 1 - cfg.buybackShare : 1);
  if (pool < REWARD_UNIT) return 0;
  const share = Math.max(REWARD_UNIT, pool * cfg.poolShare);
  const amount = Math.round(Math.min(share, cfg.maxReward) / REWARD_UNIT) * REWARD_UNIT;
  return Math.min(amount, Math.floor(pool / REWARD_UNIT) * REWARD_UNIT);
}

// ───────────────────────────── helpers ─────────────────────────────

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);
const send = (s, msg) => { if (s.ws.readyState === 1) s.ws.send(JSON.stringify(msg)); };
const normalize = (t) => t.toLowerCase().replace(/\s+/g, ' ').trim();

function clientIp(req) {
  if (cfg.trustProxy) {
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
  }
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

const isPrivateIp = (ip) =>
  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip) || ip === '';

function countryFor(req, ip, hint) {
  const cf = String(req.headers['cf-ipcountry'] || '').toUpperCase();
  if (cfg.trustProxy && /^[A-Z]{2}$/.test(cf) && cf !== 'XX' && cf !== 'T1') return cf;
  const hit = geoip && geoip.lookup(ip);
  if (hit && hit.country) return hit.country;
  // Local development only: there is no public IP to look up, so take the browser's region.
  if (isPrivateIp(ip) && typeof hint === 'string' && /^[A-Z]{2}$/.test(hint)) return hint;
  return null;
}

function rollDay(u) {
  const d = today();
  if (u.day !== d) { u.day = d; u.dayEarned = 0; }
}

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

// Days in a row with at least one earning message. A streak survives until a full day is missed.
function streakOf(u) {
  return u.streakDay === today() || u.streakDay === yesterday() ? (u.streak || 0) : 0;
}
function bumpStreak(u) {
  const d = today();
  if (u.streakDay === d) return;
  u.streak = u.streakDay === yesterday() ? (u.streak || 0) + 1 : 1;
  u.streakDay = d;
}

function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFKC').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 18).trim();
  if (name.length < 2) return null;
  if (BLOCKED_NAME.test(name.toLowerCase().replace(/[\s_-]/g, ''))) return null;
  return name;
}

function cleanTopics(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((t) => TOPICS.includes(t)))].slice(0, MAX_TOPICS);
}

const shared = (a, b) => a.topics.filter((t) => b.topics.includes(t));

// ───────────────────────────── sessions & matching ─────────────────────────────

const sessions = new Set();
const byUid = new Map();
const ipCounts = new Map();
const waiting = [];
const withdrawing = new Set();   // uids with a withdrawal in progress
const inFlight = new Set();      // withdrawal records this server is working on right now

function dequeue(s) {
  const i = waiting.indexOf(s);
  if (i >= 0) waiting.splice(i, 1);
}

function enqueue(s) {
  if (s.partner) endChat(s, 'skipped');
  if (!waiting.includes(s)) { s.waitingSince = Date.now(); waiting.push(s); }
  send(s, { type: 'searching' });
  matchmake();
}

function compatible(a, b, now) {
  if (a.uid === b.uid) return false;
  // Still picking split or yoink, or watching the reveal: not ready for the next stranger yet.
  if (deciding.has(a.uid) || deciding.has(b.uid)) return false;
  if (now < (a.holdUntil || 0) || now < (b.holdUntil || 0)) return false;
  const justMet = a.lastPartnerUid === b.uid || b.lastPartnerUid === a.uid;
  // Don't hand someone straight back to the person they skipped, unless nobody else turns up.
  if (justMet && !(now - a.waitingSince > 4000 && now - b.waitingSince > 4000)) return false;
  // Two people who both picked topics but share none hold out a few seconds for a better match.
  if (a.topics.length && b.topics.length && !shared(a, b).length) {
    return now - a.waitingSince > TOPIC_WAIT_MS || now - b.waitingSince > TOPIC_WAIT_MS;
  }
  return true;
}

function matchmake() {
  const now = Date.now();
  for (let i = 0; i < waiting.length; i++) {
    const a = waiting[i];
    let best = -1;
    for (let j = i + 1; j < waiting.length; j++) {
      const b = waiting[j];
      if (!compatible(a, b, now)) continue;
      if (best < 0) best = j;
      if (a.topics.length && shared(a, b).length) { best = j; break; }   // a shared topic beats the first come
    }
    if (best < 0) continue;
    const b = waiting[best];
    waiting.splice(best, 1); waiting.splice(i, 1);
    pair(a, b);
    i--;
  }
}

function pair(a, b) {
  const common = shared(a, b);
  const prompt = ICEBREAKERS[crypto.randomInt(ICEBREAKERS.length)];
  const table = newTable(a, b);
  for (const [me, them] of [[a, b], [b, a]]) {
    me.partner = them;
    me.table = table;
    me.pending = []; me.recent = []; me.lastQualAt = 0;
    me.user.chats = (me.user.chats || 0) + 1;
    send(me, {
      type: 'matched', partner: { cc: them.cc, name: them.name, record: recordOf(them.user) }, shared: common, prompt,
      alert: snakeAlert(them.user),
      table: { minMs: TABLE_MIN_MS, decideMs: DECIDE_MS },
    });
  }
  save();
}

function endChat(s, reason) {
  const p = s.partner;
  if (!p) return;
  const t = s.table;
  s.partner = null; p.partner = null;
  s.table = null; p.table = null;
  s.pending = []; p.pending = [];
  s.lastPartnerUid = p.uid; p.lastPartnerUid = s.uid;
  send(p, { type: 'ended', reason });
  closeTable(t, reason, s.uid);
}

// Tells someone what their pot holds after it changed outside a chat.
function pushPot(uid) {
  const s = byUid.get(uid);
  if (!s) return;
  send(s, { type: 'pot', pot: s.user.pot, withdrawn: s.user.withdrawn });
}

// ───────────────────────────── the table: split or yoink ─────────────────────────────
//
// Replies in a chat don't go to either person's own pot. They pile up in one pot on the table
// between the two of them. When the chat ends, each picks split or yoink in secret:
//   both split → half each · one yoinks → they take it all · both yoink → it all gets burned.
// A chat that ends before TABLE_MIN_MS never reaches the pick: its pot is burned.
// Until a table is settled its pot is promised, so it is kept out of the pool (onTables).

const openTables = new Set();
const deciding = new Map();   // uid → the table they're picking on

const recordOf = (u) => ({ games: u.games || 0, yoinks: u.yoinks || 0 });

// A serial yoinker: at least 3 pots played, and yoinked half or more of them, or 3 of their last 5.
// Only the person matched with them is told; the yoinker never learns they were flagged.
const SNAKE_MIN_GAMES = 3;
function snakeAlert(u) {
  const games = u.games || 0, yoinks = u.yoinks || 0;
  const recent = Array.isArray(u.recentPicks) ? u.recentPicks : [];
  const recentYoinks = recent.filter(Boolean).length;
  if (games < SNAKE_MIN_GAMES) return null;
  if (yoinks / games < 0.5 && recentYoinks < 3) return null;
  return { games, yoinks, recentGames: recent.length, recentYoinks, lastWasYoink: recent[recent.length - 1] === 1 };
}

function newTable(a, b) {
  const t = { pot: 0, by: { [a.uid]: 0, [b.uid]: 0 }, uids: [a.uid, b.uid], at: Date.now(), picks: {}, phase: 'live', timer: null, deadline: 0 };
  openTables.add(t);
  return t;
}

// A pot nobody gets goes straight back into the pool (on a live server, closing the table frees it).
function burnFromTable(amount) {
  if (amount <= 0) return;
  db.game.burned += amount;
  if (BUYBACK) db.buyback.pending += amount;
  else if (DEMO) db.demoSpent -= amount;
}

function creditFromTable(uid, amount) {
  if (amount <= 0) return;
  const u = db.users[uid];
  if (!u) return burnFromTable(amount);
  u.pot += amount; u.earned += amount;
  totalPots += amount;
  db.stats.earned += amount;
}

function closeTable(t, reason, leaverUid) {
  if (!t || t.phase !== 'live') return;
  if (t.pot <= 0) return finishTable(t, 'empty');
  if (state === 'stopping') return finishTable(t, 'update');
  if (reason === 'report') return finishTable(t, 'report', leaverUid);
  if (Date.now() - t.at < TABLE_MIN_MS) return finishTable(t, 'early');
  t.phase = 'deciding';
  t.deadline = Date.now() + DECIDE_MS;
  for (const uid of t.uids) {
    deciding.set(uid, t);
    const s = byUid.get(uid);
    if (s) send(s, { type: 'decide', pot: t.pot, ms: DECIDE_MS });
  }
  // A little grace past the countdown for slow connections. Nobody picked = split.
  t.timer = setTimeout(() => finishTable(t, 'picked'), DECIDE_MS + 800);
}

function onPick(s, m) {
  const t = deciding.get(s.uid);
  if (!t || t.phase !== 'deciding' || t.picks[s.uid]) return;
  if (m.choice !== 'split' && m.choice !== 'yoink') return;
  t.picks[s.uid] = m.choice;
  send(s, { type: 'picked', choice: m.choice });
  const other = byUid.get(t.uids.find((u) => u !== s.uid));
  if (other) send(other, { type: 'they_picked' });
  if (t.uids.every((u) => t.picks[u])) finishTable(t, 'picked');
}

function finishTable(t, outcome, reporterUid) {
  if (t.phase === 'done') return;
  clearTimeout(t.timer);
  t.phase = 'done';
  openTables.delete(t);
  onTables -= t.pot;
  const [a, b] = t.uids;
  for (const uid of t.uids) if (deciding.get(uid) === t) deciding.delete(uid);

  const got = { [a]: 0, [b]: 0 };
  const picks = { [a]: t.picks[a] || 'split', [b]: t.picks[b] || 'split' };
  let burned = 0;
  const half = () => { got[a] = Math.floor(t.pot / 2); got[b] = t.pot - got[a]; };

  if (outcome === 'picked') {
    const ya = picks[a] === 'yoink', yb = picks[b] === 'yoink';
    if (ya && yb) { burned = t.pot; db.game.clashes++; }
    else if (ya) { got[a] = t.pot; db.game.yoinks++; }
    else if (yb) { got[b] = t.pot; db.game.yoinks++; }
    else { half(); db.game.splits++; }
    db.game.rounds++;
    for (const uid of t.uids) {
      const u = db.users[uid];
      if (!u) continue;
      u.games = (u.games || 0) + 1;
      if (picks[uid] === 'yoink') u.yoinks = (u.yoinks || 0) + 1;
      u.recentPicks = [...(Array.isArray(u.recentPicks) ? u.recentPicks : []), picks[uid] === 'yoink' ? 1 : 0].slice(-5);
    }
  } else if (outcome === 'update') {
    half();                                     // the server restarted mid-chat: nobody's fault, share it
  } else if (outcome === 'report') {
    got[reporterUid] = t.by[reporterUid] || 0;  // the reporter keeps what they put in; the rest burns
    burned = t.pot - got[reporterUid];
  } else if (outcome === 'early') {
    burned = t.pot;
  }

  for (const uid of t.uids) creditFromTable(uid, got[uid]);
  burnFromTable(burned);
  save();

  const now = Date.now();
  for (const uid of t.uids) {
    const s = byUid.get(uid);
    if (!s) continue;
    const other = uid === a ? b : a;
    if (outcome === 'picked') s.holdUntil = now + REVEAL_HOLD_MS;
    send(s, {
      type: 'reveal', outcome, pot: t.pot, got: got[uid], burned,
      mine: picks[uid], theirs: picks[other],
      me: { pot: s.user.pot, earned: s.user.earned, record: recordOf(s.user) },
    });
  }
}

// ───────────────────────────── earning ─────────────────────────────

// Returns null if the message can earn, otherwise the reason it can't.
function judge(s, norm) {
  const p = s.partner;
  const letters = (norm.match(/[\p{L}\p{N}]/gu) || []).length;
  if (norm.length < 3 || letters < 2) return 'low_effort';
  if (/(.)\1{5,}/u.test(norm)) return 'low_effort';
  if (norm.length >= 6 && new Set(norm.replace(/\s/g, '')).size <= 2) return 'low_effort';
  if (s.recent.includes(norm)) return 'duplicate';
  if (p.recent.length && p.recent[p.recent.length - 1] === norm) return 'duplicate';
  if (!cfg.allowSameIp && p.ip === s.ip) return 'same_network';
  if (Date.now() - s.lastQualAt < QUAL_GAP_MS) return 'too_fast';
  if (s.pending.length >= MAX_PENDING) return 'waiting';
  return null;
}

// Pays out messages that were waiting on a reply.
function settle(s) {
  if (!s.pending.length) return;
  const t = s.table;
  if (!t || t.phase !== 'live') { s.pending = []; return; }
  const u = s.user;
  rollDay(u);
  const paid = [];
  let total = 0;
  let blocked = null;
  for (const id of s.pending) {
    const room = Math.floor((cfg.dailyCap - u.dayEarned) / REWARD_UNIT) * REWARD_UNIT;
    if (room <= 0) { blocked = 'cap'; break; }
    const amount = Math.min(currentReward(), room);
    if (amount <= 0) { blocked = 'pool'; break; }
    // Onto the table, not into their own pot: who walks away with it is settled when the chat ends.
    u.dayEarned += amount;
    t.pot += amount; t.by[s.uid] += amount;
    onTables += amount;
    const cut = buybackCut(amount);
    db.buyback.pending += cut;
    if (DEMO) db.demoSpent += amount + cut;
    total += amount;
    paid.push({ id, amount });
  }
  s.pending = [];
  if (paid.length) {
    u.msgs = (u.msgs || 0) + paid.length;
    bumpStreak(u);
    save();
    send(s, { type: 'earn', items: paid, amount: total, table: t.pot, dayEarned: u.dayEarned, streak: streakOf(u), msgs: u.msgs });
    if (s.partner) send(s.partner, { type: 'table', pot: t.pot, amount: total });
  }
  if (blocked) send(s, { type: 'noearn', reason: blocked });
}

function onMsg(s, m) {
  const p = s.partner;
  if (!p) return;
  const text = typeof m.text === 'string' ? m.text.trim().slice(0, MAX_TEXT) : '';
  if (!text) return;
  const id = typeof m.id === 'string' ? m.id.slice(0, 16) : '';

  // Flood guard: drop anything past 6 messages in 4 seconds.
  const now = Date.now();
  s.flood = s.flood.filter((t) => now - t < 4000);
  if (s.flood.length >= 6) return send(s, { type: 'dropped', id });
  s.flood.push(now);

  send(p, { type: 'msg', text, id });
  db.stats.messages++;

  const norm = normalize(text);
  const verdict = judge(s, norm);
  s.recent.push(norm);
  if (s.recent.length > 8) s.recent.shift();

  if (verdict) {
    send(s, { type: 'noearn', reason: verdict, id });
  } else {
    // A message only earns once the other person answers — talking *with* someone, not at them.
    s.lastQualAt = now;
    s.pending.push(id);
    send(s, { type: 'queued', id });
  }

  // This message is a reply to whatever the partner had waiting.
  settle(p);
}

// ───────────────────────────── withdrawals ─────────────────────────────
//
// The SOL leaves the pot before anything is sent, and the transfer's signature is saved before it
// goes out. So whatever happens next (a crash, an update, a lost connection) the transfer can be
// looked up on-chain and is either completed or refunded, never paid twice and never lost.

function refundWithdrawal(w, status) {
  const u = db.users[w.uid];
  w.status = status;
  if (u) { u.pot += w.amount; totalPots += w.amount; }
  saveNow();
  pushPot(w.uid);
}

function completeWithdrawal(w) {
  const u = db.users[w.uid];
  w.status = DEMO ? 'simulated' : 'confirmed';
  if (u) u.withdrawn += w.amount;
  db.stats.paidOut += w.amount;
  saveNow();
  pushPot(w.uid);
}

// Looks a sent transfer up on-chain: 'confirmed', 'failed', 'expired', or null while still undecided.
async function chainOutcome(w) {
  const height = await connection.getBlockHeight('finalized');
  const st = (await connection.getSignatureStatuses([w.signature], { searchTransactionHistory: true })).value[0];
  if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return st.err ? 'failed' : 'confirmed';
  // Not on-chain, and the chain has moved past the last block it could have landed in: it never will.
  if (!st && w.lastValidBlockHeight && height > w.lastValidBlockHeight) return 'expired';
  return null;
}

function applyOutcome(w, outcome) {
  if (outcome === 'confirmed') completeWithdrawal(w); else refundWithdrawal(w, outcome);
}

// Finishes withdrawals left open by a restart, an update or a flaky connection.
let reconciling = false;
async function reconcileWithdrawals() {
  if (DEMO || state !== 'active' || reconciling) return;
  reconciling = true;
  try {
    for (const w of db.withdrawals) {
      if ((w.status !== 'pending' && w.status !== 'unconfirmed') || inFlight.has(w)) continue;
      if (!w.signature) { refundWithdrawal(w, 'failed'); continue; }   // stopped before anything was signed
      try {
        const outcome = await chainOutcome(w);
        if (outcome) { applyOutcome(w, outcome); console.log(`[yoink] withdrawal ${w.signature} resolved: ${outcome}`); }
      } catch (e) { console.warn('Could not check a pending withdrawal:', e.message); }
    }
  } finally { reconciling = false; }
}

async function onWithdraw(s, m) {
  const u = s.user, uid = s.uid;
  const fail = (message) => send(s, { type: 'withdraw_error', message });

  let dest;
  try { dest = new web3.PublicKey(String(m.address || '').trim()); }
  catch { return fail('That doesn’t look like a Solana address.'); }
  if (!web3.PublicKey.isOnCurve(dest.toBytes())) return fail('Please use a regular wallet address.');
  if (state !== 'active') return fail('Yoink is updating. Try again in a few seconds.');
  if (withdrawing.has(uid)) return fail('A withdrawal is already on its way.');
  if (u.pot < cfg.minWithdraw) return fail(`You need at least ${cfg.minWithdraw / LAMPORTS} SOL in your pot to withdraw.`);
  if (Date.now() - (u.lastWithdrawAt || 0) < WITHDRAW_COOLDOWN_MS) return fail('Give it a moment before withdrawing again.');

  withdrawing.add(uid);
  let w = null;
  try {
    if (!DEMO) {
      await refreshTreasury();
      if (state !== 'active') return fail('Yoink is updating. Try again in a few seconds.');
    }
    const amount = u.pot;
    if (amount < cfg.minWithdraw) return fail('Your pot changed. Try again.');
    if (!DEMO && treasuryBalance < amount + 5000) return fail('The pool is being topped up. Try again shortly.');

    u.pot = 0; totalPots -= amount; u.lastWithdrawAt = Date.now();
    w = { uid, to: dest.toBase58(), amount, at: new Date().toISOString(), status: 'pending', signature: null, lastValidBlockHeight: null };
    db.withdrawals.push(w);
    inFlight.add(w);
    saveNow();

    const reply = (extra) => send(s, { type: 'withdrawn', amount, signature: w.signature, simulated: DEMO, pot: u.pot, ...extra });

    if (DEMO) { completeWithdrawal(w); return reply(); }

    let tx, blockhash, lastValidBlockHeight;
    try {
      ({ blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed'));
      tx = new web3.Transaction({ feePayer: treasury.publicKey, blockhash, lastValidBlockHeight })
        .add(web3.SystemProgram.transfer({ fromPubkey: treasury.publicKey, toPubkey: dest, lamports: amount }));
      tx.sign(treasury);
    } catch (e) {
      console.error('Withdrawal could not be prepared:', e.message);
      refundWithdrawal(w, 'failed');
      return fail('The Solana network didn’t respond. Your pot is untouched.');
    }
    w.signature = bs58.encode(tx.signature);
    w.lastValidBlockHeight = lastValidBlockHeight;
    saveNow();

    let outcome = null;
    try {
      await connection.sendRawTransaction(tx.serialize());
      const res = await connection.confirmTransaction({ signature: w.signature, blockhash, lastValidBlockHeight }, 'confirmed');
      outcome = res.value.err ? 'failed' : 'confirmed';
    } catch (e) {
      if (e instanceof web3.SendTransactionError) {
        // The RPC refused it outright, so it was never broadcast.
        console.error('Withdrawal rejected by the RPC:', e.message);
        outcome = 'failed';
      } else {
        // Unclear whether it went through: ask the chain rather than guess.
        console.error(`Withdrawal ${w.signature} outcome unclear:`, e.message);
        outcome = await chainOutcome(w).catch(() => null);
      }
    }

    if (outcome === 'confirmed') { completeWithdrawal(w); refreshTreasury(); return reply(); }
    if (outcome) { refundWithdrawal(w, outcome); return fail('The transfer didn’t go through. Your pot is untouched.'); }
    // Still undecided: reconcileWithdrawals() completes or refunds it once the chain settles.
    return reply({ pending: true });
  } catch (e) {
    console.error('Withdrawal error:', e);
    if (w && w.status === 'pending' && !w.signature) refundWithdrawal(w, 'failed');
    fail('Something went wrong. If your pot looks wrong, it will correct itself within a couple of minutes.');
  } finally {
    withdrawing.delete(uid);
    if (w) inFlight.delete(w);
  }
}

// ───────────────────────────── buyback & burn ─────────────────────────────
//
// The buyback fund (db.buyback.pending) grows with every earning message. Once it holds
// BUYBACK_MIN_SOL, it is swapped for the token through Jupiter (which routes through pump.fun's
// bonding curve or PumpSwap), and exactly the tokens that swap bought are burned. Like withdrawals,
// the swap's signature is saved before it goes out, so a crash mid-way is finished or refunded later.

const WSOL = 'So11111111111111111111111111111111111111112';
const MAX_SWAP_OVERHEAD = 30_000_000;   // fees and token-account rent a swap may add on top of its amount (0.03 SOL)
let buybackBusy = false;

async function jupiter(pathname, body) {
  const headers = { accept: 'application/json' };
  if (cfg.jupiterKey) headers['x-api-key'] = cfg.jupiterKey;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(cfg.jupiterUrl + pathname, {
    method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(`Jupiter ${pathname.split('?')[0]}: ${data.error || res.status}`);
  return data;
}

// The treasury's accounts for the token (classic SPL or Token-2022, whichever the mint uses).
async function tokenAccounts(mint) {
  const res = await connection.getParsedTokenAccountsByOwner(treasury.publicKey, { mint }, 'confirmed');
  return res.value.map((a) => ({
    pubkey: a.pubkey,
    programId: a.account.owner,
    amount: BigInt(a.account.data.parsed.info.tokenAmount.amount),
    decimals: a.account.data.parsed.info.tokenAmount.decimals,
  }));
}
const sumTokens = (accounts) => accounts.reduce((n, a) => n + a.amount, 0n);

// SPL "BurnChecked" (instruction 15); the same layout works for Token-2022.
function burnIx(acct, mint, amount) {
  const data = Buffer.alloc(10);
  data[0] = 15;
  data.writeBigUInt64LE(amount, 1);
  data[9] = acct.decimals;
  return new web3.TransactionInstruction({
    programId: acct.programId,
    keys: [
      { pubkey: acct.pubkey, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: true },
      { pubkey: treasury.publicKey, isSigner: true, isWritable: false },
    ],
    data,
  });
}

// Burns what a confirmed swap bought: the treasury's token balance above what it held before the swap,
// so tokens that were already in the wallet are never touched.
async function burnRun(run) {
  const mint = new web3.PublicKey(cfg.buybackMint);
  const accounts = (await tokenAccounts(mint)).filter((a) => a.amount > 0n).sort((a, b) => (b.amount > a.amount ? 1 : -1));
  let left = sumTokens(accounts) - BigInt(run.before || '0');
  if (left <= 0n) return false;   // not visible yet; the next pass tries again
  const total = left;
  const tx = new web3.Transaction();
  for (const acct of accounts) {
    if (left <= 0n) break;
    const take = acct.amount < left ? acct.amount : left;
    tx.add(burnIx(acct, mint, take));
    left -= take;
    db.buyback.decimals = acct.decimals;
  }
  const sig = await web3.sendAndConfirmTransaction(connection, tx, [treasury], { commitment: 'confirmed' });
  run.burnSig = sig;
  run.tokens = Number(total);
  run.status = 'burned';
  db.buyback.burned += Number(total);
  saveNow();
  console.log(`[yoink] burned ${total} tokens bought for ${run.sol / LAMPORTS} SOL: ${sig}`);
  return true;
}

// Finishes swaps and burns that a restart or a flaky connection left half done.
async function reconcileBuybacks() {
  for (const run of db.buyback.runs) {
    try {
      if (run.status === 'pending') {
        if (!run.swapSig) { db.buyback.pending += run.sol; run.status = 'failed'; saveNow(); continue; }
        const outcome = await chainOutcome({ signature: run.swapSig, lastValidBlockHeight: run.lastValidBlockHeight });
        if (outcome === 'confirmed') { run.status = 'swapped'; db.buyback.spent += run.sol; saveNow(); }
        else if (outcome) { run.status = outcome; db.buyback.pending += run.sol; saveNow(); }
      }
      if (run.status === 'swapped') await burnRun(run);
    } catch (e) { console.warn('Could not finish a buyback:', e.message); }
  }
}

async function runBuyback() {
  const bb = db.buyback;
  const amount = bb.pending;
  if (amount < cfg.buybackMin) return;

  if (DEMO) {
    bb.pending -= amount; bb.spent += amount;
    bb.runs.push({ at: new Date().toISOString(), sol: amount, status: 'simulated', swapSig: null, burnSig: null, tokens: null });
    save();
    return;
  }

  const balance = await connection.getBalance(treasury.publicKey, 'confirmed');
  if (balance < totalPots + FEE_RESERVE + amount + MAX_SWAP_OVERHEAD) return;   // never spend what pots are owed
  const mint = new web3.PublicKey(cfg.buybackMint);
  const before = sumTokens(await tokenAccounts(mint));

  const quote = await jupiter(`/quote?inputMint=${WSOL}&outputMint=${mint.toBase58()}&amount=${amount}&slippageBps=${cfg.buybackSlippageBps}`);
  const swap = await jupiter('/swap', {
    quoteResponse: quote,
    userPublicKey: treasury.publicKey.toBase58(),
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: 'auto',
  });
  const tx = web3.VersionedTransaction.deserialize(Buffer.from(swap.swapTransaction, 'base64'));
  if (!tx.message.staticAccountKeys[0].equals(treasury.publicKey)) throw new Error('swap fee payer is not the treasury');

  // Dry-run it first: the treasury must lose no more than the buyback amount plus fees.
  const sim = await connection.simulateTransaction(tx, {
    sigVerify: false, commitment: 'confirmed',
    accounts: { encoding: 'base64', addresses: [treasury.publicKey.toBase58()] },
  });
  if (sim.value.err) throw new Error('swap simulation failed: ' + JSON.stringify(sim.value.err));
  const after = sim.value.accounts && sim.value.accounts[0] ? sim.value.accounts[0].lamports : null;
  if (after == null || balance - after > amount + MAX_SWAP_OVERHEAD) throw new Error('swap would spend more than the buyback fund');

  tx.sign([treasury]);
  const run = {
    at: new Date().toISOString(), sol: amount, status: 'pending',
    swapSig: bs58.encode(tx.signatures[0]), lastValidBlockHeight: swap.lastValidBlockHeight || null,
    burnSig: null, tokens: null, before: before.toString(),
  };
  bb.pending -= amount;
  bb.runs.push(run);
  saveNow();

  buybackInFlight = amount;
  let outcome = null;
  try {
    await connection.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
    const res = await connection.confirmTransaction(
      { signature: run.swapSig, blockhash: tx.message.recentBlockhash, lastValidBlockHeight: swap.lastValidBlockHeight }, 'confirmed');
    outcome = res.value.err ? 'failed' : 'confirmed';
  } catch (e) {
    if (e instanceof web3.SendTransactionError) outcome = 'failed';
    else outcome = await chainOutcome({ signature: run.swapSig, lastValidBlockHeight: run.lastValidBlockHeight }).catch(() => null);   // unclear: ask the chain, or leave it to reconcile
  } finally { buybackInFlight = 0; }

  if (outcome === 'confirmed') {
    run.status = 'swapped'; bb.spent += amount; saveNow();
    console.log(`[yoink] bought back with ${amount / LAMPORTS} SOL: ${run.swapSig}`);
    refreshTreasury();
    await burnRun(run).catch((e) => console.warn('Burn will be retried:', e.message));
  } else if (outcome) {
    run.status = outcome; bb.pending += amount; saveNow();
    console.warn(`[yoink] buyback swap ${outcome}; the SOL stays in the fund`);
  }
}

async function buybackTick() {
  if (!BUYBACK || state !== 'active' || buybackBusy) return;
  buybackBusy = true;
  try {
    if (!DEMO) await reconcileBuybacks();
    await runBuyback();
  } catch (e) {
    console.warn('Buyback skipped:', e.message);
  } finally { buybackBusy = false; }
}

// ───────────────────────────── connection lifecycle ─────────────────────────────

// Name and topics come with "find" and with "profile" (changed while searching or chatting).
function applyProfile(s, m) {
  if ('name' in m) {
    const name = cleanName(m.name);
    s.name = name; s.user.name = name || undefined;
    save();
    send(s, { type: 'profile', name, rejected: !name && typeof m.name === 'string' && m.name.trim().length > 0 });
  }
  if ('topics' in m) s.topics = cleanTopics(m.topics);
}

function onHello(s, m) {
  if (s.user) return;
  const token = typeof m.token === 'string' && /^[a-f0-9]{64}$/.test(m.token)
    ? m.token : crypto.randomBytes(32).toString('hex');
  const uid = sha256(token).slice(0, 32);   // the token itself is never stored

  const older = byUid.get(uid);
  if (older) {
    send(older, { type: 'replaced' });
    dropSession(older);
    older.ws.close(4000, 'replaced');
  }

  let u = db.users[uid];
  if (!u) {
    u = db.users[uid] = { pot: 0, earned: 0, withdrawn: 0, day: today(), dayEarned: 0, created: Date.now() };
    save();
  }
  s.uid = uid; s.user = u;
  s.cc = countryFor(s.req, s.ip, m.region);
  s.name = u.name || null;
  if (s.cc) u.cc = s.cc;
  rollDay(u);
  byUid.set(uid, s);

  send(s, {
    type: 'welcome',
    token,
    me: {
      pot: u.pot, earned: u.earned, withdrawn: u.withdrawn, cc: s.cc, name: s.name,
      dayEarned: u.dayEarned, streak: streakOf(u), chats: u.chats || 0, msgs: u.msgs || 0, record: recordOf(u),
    },
    config: {
      demo: DEMO,
      maxReward: cfg.maxReward,
      minWithdraw: cfg.minWithdraw,
      dailyCap: cfg.dailyCap,
      pumpUrl: cfg.pumpUrl,
      // The token's contract address shown in the nav: exactly what BUYBACK_MINT is set to.
      mint: validMint(process.env.BUYBACK_MINT) || null,
      treasury: treasury ? treasury.publicKey.toBase58() : null,
      topics: TOPICS,
      maxTopics: MAX_TOPICS,
      reactions: REACTIONS,
      icebreakers: ICEBREAKERS,
      buyback: BUYBACK ? { share: cfg.buybackShare, mint: cfg.buybackMint || null } : null,
      table: { minMs: TABLE_MIN_MS, decideMs: DECIDE_MS },
    },
  });
  send(s, statsMsg());
  // Came back (a refresh, a new tab) while a pick was open: hand them the buttons again.
  const t = deciding.get(uid);
  if (t && !t.picks[uid]) send(s, { type: 'decide', pot: t.pot, ms: Math.max(0, t.deadline - Date.now()) });
}

function onMessage(s, raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (!m || typeof m.type !== 'string') return;
  if (m.type === 'hello') return onHello(s, m);
  if (!s.user) return;
  switch (m.type) {
    case 'find': applyProfile(s, m); return enqueue(s);
    case 'profile': applyProfile(s, m); if (waiting.includes(s)) matchmake(); return;
    case 'stop': dequeue(s); return endChat(s, 'left');
    case 'msg': return onMsg(s, m);
    case 'typing': if (s.partner) send(s.partner, { type: 'typing', on: !!m.on }); return;
    case 'react': {
      if (!s.partner || typeof m.id !== 'string' || !REACTIONS.includes(m.emoji)) return;
      const now = Date.now();
      if (now - (s.lastReactAt || 0) < 300) return;
      s.lastReactAt = now;
      return send(s.partner, { type: 'react', id: m.id.slice(0, 16), emoji: m.emoji });
    }
    case 'pick': return onPick(s, m);
    case 'withdraw': onWithdraw(s, m).catch((e) => console.error(e)); return;
    case 'report':
      if (!s.partner) return;
      // No transcript is kept — just who flagged whom, so repeat offenders can be spotted.
      db.reports.push({ by: s.uid, against: s.partner.uid, at: new Date().toISOString() });
      save();
      return endChat(s, 'report');
  }
}

function dropSession(s) {
  if (s.dropped) return;
  s.dropped = true;
  dequeue(s);
  endChat(s, 'left');
  sessions.delete(s);
  if (s.uid && byUid.get(s.uid) === s) byUid.delete(s.uid);
  const n = (ipCounts.get(s.ip) || 1) - 1;
  if (n <= 0) ipCounts.delete(s.ip); else ipCounts.set(s.ip, n);
}

function statsMsg() {
  return {
    type: 'stats', online: byUid.size, pool: poolAvailable(), paidOut: db.stats.paidOut, reward: currentReward(),
    buyback: BUYBACK ? { fund: db.buyback.pending, spent: db.buyback.spent, burned: db.buyback.burned, decimals: db.buyback.decimals } : null,
    game: db.game,
  };
}

// Top earners today and of all time. Only the name someone chose and their country are shown.
let boardCache = null, boardAt = 0;
function leaderboard() {
  if (boardCache && Date.now() - boardAt < 15_000) return boardCache;
  const d = today();
  const users = Object.values(db.users).filter((u) => u.earned > 0);
  const row = (u, amount) => ({ name: u.name || null, cc: u.cc || null, amount, streak: streakOf(u), ...recordOf(u) });
  boardCache = {
    today: users.filter((u) => u.day === d && u.dayEarned > 0).sort((a, b) => b.dayEarned - a.dayEarned).slice(0, 10).map((u) => row(u, u.dayEarned)),
    all: [...users].sort((a, b) => b.earned - a.earned).slice(0, 10).map((u) => row(u, u.earned)),
  };
  boardAt = Date.now();
  return boardCache;
}

// ───────────────────────────── http + ws ─────────────────────────────

const app = express();
app.disable('x-powered-by');

// Docker's health check. A standby (the new server during an update, waiting for the old one to
// hand over the data) counts as healthy: that is what lets the old one be stopped.
app.get('/api/health', (_req, res) => {
  const ok = state !== 'stopping';
  res.status(ok ? 200 : 503).set('Cache-Control', 'no-store').json({ ok, state, mode: DEMO ? 'demo' : 'live' });
});
app.get('/api/stats', (_req, res) => {
  if (state !== 'active') return res.status(503).set('Retry-After', '1').json({ ok: false, state });
  res.set('Cache-Control', 'no-store').json(statsMsg());
});
// Every completed payout, newest first, so anyone can check them on-chain. Wallets and signatures
// are public on Solana already; nothing here says who a person is or what they said.
app.get('/api/payouts', (req, res) => {
  if (state !== 'active') return res.status(503).set('Retry-After', '1').json({ ok: false, state });
  const done = db.withdrawals.filter((w) => w.status === 'confirmed' || w.status === 'simulated');
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
  // `before` is a payout number: the page asks for the ones older than the last it has.
  const before = Math.min(Math.max(parseInt(req.query.before, 10) || done.length + 1, 1), done.length + 1);
  const items = [];
  for (let n = before - 1; n >= 1 && items.length < limit; n--) {
    const w = done[n - 1];
    items.push({ n, at: w.at, amount: w.amount, to: w.to, signature: w.signature || null });
  }
  res.set('Cache-Control', 'no-store').json({
    demo: DEMO,
    treasury: treasury ? treasury.publicKey.toBase58() : null,
    count: done.length,
    total: done.reduce((sum, w) => sum + w.amount, 0),
    items,
    more: items.length ? items[items.length - 1].n > 1 : false,
  });
});
app.get('/payouts', (_req, res) => res.redirect(301, '/payout'));
app.get('/api/leaderboard', (_req, res) => {
  if (state !== 'active') return res.status(503).set('Retry-After', '1').json({ ok: false, state });
  res.set('Cache-Control', 'no-store').json(leaderboard());
});
// Every buyback, with its swap and burn transactions.
app.get('/api/burns', (_req, res) => {
  if (state !== 'active') return res.status(503).set('Retry-After', '1').json({ ok: false, state });
  const bb = db.buyback;
  const items = bb.runs.filter((r) => r.status === 'burned' || r.status === 'swapped' || r.status === 'simulated')
    .slice(-50).reverse()
    .map((r) => ({ at: r.at, sol: r.sol, status: r.status, swapSig: r.swapSig || null, burnSig: r.burnSig || null, tokens: r.tokens }));
  res.set('Cache-Control', 'no-store').json({
    enabled: BUYBACK, demo: DEMO, share: cfg.buybackShare, mint: cfg.buybackMint || null, min: cfg.buybackMin,
    fund: bb.pending, spent: bb.spent, burned: bb.burned, decimals: bb.decimals, items,
  });
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// Who may open a chat connection: the origins listed in APP_ORIGIN, plus a page served by this
// same server under whatever domain the request came in on (so a second domain pointed at the
// app works without a config change). Pages on any other site are turned away.
function originAllowed(origin, req) {
  if (cfg.appOrigins.includes(origin)) return true;
  const host = (cfg.trustProxy && req.headers['x-forwarded-host']) || req.headers.host;
  try { return !!host && new URL(origin).host === String(host).split(',')[0].trim(); } catch { return false; }
}

const server = http.createServer(app);
const wss = new WebSocketServer({
  server, path: '/ws', maxPayload: 8 * 1024,
  verifyClient: cfg.appOrigins.length ? ({ origin, req }) => originAllowed(origin, req) : undefined,
});

wss.on('connection', (ws, req) => {
  if (state === 'stopping') return ws.close(1012, 'restarting');
  const ip = clientIp(req);
  const count = (ipCounts.get(ip) || 0) + 1;
  if (count > MAX_SOCKETS_PER_IP) return ws.close(4008, 'too many connections');
  ipCounts.set(ip, count);

  const s = {
    ws, req, ip, uid: null, user: null, cc: null, name: null, topics: [], partner: null,
    waitingSince: 0, lastPartnerUid: null, pending: [], recent: [], lastQualAt: 0, flood: [], table: null, holdUntil: 0,
    backlog: [], alive: true, dropped: false,
  };
  sessions.add(s);

  ws.on('pong', () => { s.alive = true; });
  ws.on('close', () => dropSession(s));
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    if (state === 'active') return onMessage(s, raw);
    // Standby: hold what arrives and answer the moment this server takes over.
    if (state !== 'stopping' && s.backlog.length < 20) s.backlog.push(raw);
  });
});

setInterval(() => { if (state === 'active') matchmake(); }, 1000);
setInterval(() => {
  if (state !== 'active') return;
  const msg = statsMsg();
  for (const s of sessions) if (s.user) send(s, msg);
}, 4000);
setInterval(() => {
  for (const s of sessions) {
    if (!s.alive) { s.ws.terminate(); continue; }
    s.alive = false;
    s.ws.ping();
  }
}, 30_000);

// ───────────────────────────── start, take over, stop ─────────────────────────────

function activate() {
  hasLock = true;
  try { loadDb(); startEpoch(); }
  catch (e) { console.error(e.message); releaseLock(); process.exit(1); }
  keepLock();
  state = 'active';
  console.log(DEMO
    ? '[yoink] active — DEMO mode: pots and withdrawals are simulated. Set TREASURY_SECRET_KEY to pay out real SOL.'
    : `[yoink] active — LIVE mode: paying out from treasury ${treasury.publicKey.toBase58()}`);

  if (!DEMO) {
    refreshTreasury().then(reconcileWithdrawals);
    setInterval(refreshTreasury, 30_000);
    setInterval(reconcileWithdrawals, 30_000);
  }
  if (BUYBACK) {
    setInterval(buybackTick, DEMO ? 20_000 : 60_000);
    console.log(`[yoink] buyback on: ${cfg.buybackShare * 100}% of every message goes to buying back and burning${DEMO ? ' (simulated)' : ` ${cfg.buybackMint}`}`);
  }
  // Answer everyone who connected while this server was waiting.
  for (const s of sessions) {
    const held = s.backlog; s.backlog = [];
    for (const raw of held) onMessage(s, raw);
  }
}

function start() {
  server.listen(cfg.port, () => {
    console.log(`[yoink] listening on http://localhost:${cfg.port}`);
    if (!geoip) console.log('[yoink] geoip-lite not installed: countries come from proxy headers only.');
  });
  state = 'standby';
  let announced = false;
  const attempt = () => {
    if (state !== 'standby') return;
    let got = false;
    try { got = tryLock(); } catch (e) { console.error('[yoink] data lock error:', e.message); }
    if (got) return activate();
    if (!announced) { announced = true; console.log('[yoink] standby: waiting for the running server to hand over the data'); }
    setTimeout(attempt, 250);
  };
  attempt();
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const wasActive = state === 'active';
  state = 'stopping';
  console.log('[yoink] stopping');
  server.close();
  // Settle every chat still going: open picks count what was picked (anything else is a split),
  // and chats still talking are split evenly. Nobody loses a pot to an update.
  if (wasActive) for (const t of [...openTables]) finishTable(t, t.phase === 'deciding' ? 'picked' : 'update');
  // 1012 = "service restart": browsers reconnect straight away and land on the new server.
  for (const s of sessions) s.ws.close(1012, 'restarting');
  if (wasActive) {
    const deadline = Date.now() + STOP_GRACE_MS;
    while ((inFlight.size || buybackInFlight) && Date.now() < deadline) await sleep(100);
    try { saveNow(); } catch (e) { console.error('[yoink] final save failed:', e.message); }
    releaseLock();
    console.log('[yoink] data handed over');
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// Process managers that can't send signals (PM2 on Windows) ask for a clean stop this way.
process.on('message', (m) => { if (m === 'shutdown') shutdown(); });

start();
