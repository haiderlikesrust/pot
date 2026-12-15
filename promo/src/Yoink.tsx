import React from 'react';
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { loadFont as loadUnbounded } from '@remotion/google-fonts/Unbounded';
import { loadFont as loadGrotesk } from '@remotion/google-fonts/SpaceGrotesk';
import { loadFont as loadMono } from '@remotion/google-fonts/JetBrainsMono';

// Yoink — 13 s promo, one continuous camera move through a single world (no cuts):
//   0–3.3 s   two strangers chat, every reply flings coins into the shared pot in the middle
//   3.3–5.7 s the camera pushes into the pot: chat's over, pick a side (a cursor hovers, tempted)
//   5.7–11 s  whip pans across three tables: both split, one yoinks, both yoink
//   11–13 s   the camera lands on the coin, the name and the address

const { fontFamily: DISPLAY } = loadUnbounded('normal', { weights: ['700', '800', '900'] });
const { fontFamily: BODY } = loadGrotesk('normal', { weights: ['500', '700'] });
const { fontFamily: MONO } = loadMono('normal', { weights: ['500', '700'] });

export const YOINK_FRAMES = 390;
const URL = 'yoink.buzz';

const C = {
  bg: '#0d0d10', surface: '#17171d', surface2: '#202028', line: '#2c2c36', ink: '#f6f3e9', muted: '#8f8b80',
  yolk: '#ffd43b', split: '#3fe0a2', yoink: '#ff4d6d', burn: '#ff8a3d',
};
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
const WHIP = Easing.bezier(0.8, 0, 0.2, 1);
const DRIFT = Easing.bezier(0.45, 0, 0.55, 1);
const OUT = Easing.bezier(0.2, 0.8, 0.2, 1);

// ───────── the camera ─────────
// [frame, x, y, scale, easing into this key]
const T = (k: number) => 960 + 2400 * k;   // table k's centre in the world
const POT = { x: 960, y: 600 };
const END = { x: T(4), y: 540 };
const KEYS: [number, number, number, number, (t: number) => number][] = [
  [0, 960, 560, 0.9, DRIFT],
  [96, 960, 548, 1.0, DRIFT],
  [122, POT.x, POT.y, 1.36, OUT],
  [152, POT.x, POT.y, 1.44, DRIFT],
  [172, T(1), 540, 1.0, WHIP],
  [212, T(1), 540, 1.05, DRIFT],
  [230, T(2), 540, 1.0, WHIP],
  [270, T(2), 540, 1.05, DRIFT],
  [288, T(3), 540, 1.0, WHIP],
  [326, T(3), 540, 1.06, DRIFT],
  [348, END.x, END.y, 1.0, WHIP],
  [390, END.x, END.y, 1.05, DRIFT],
];
function cam(f: number) {
  if (f <= KEYS[0][0]) return { x: KEYS[0][1], y: KEYS[0][2], s: KEYS[0][3] };
  for (let i = 1; i < KEYS.length; i++) {
    const [f1, x1, y1, s1, ease] = KEYS[i];
    const [f0, x0, y0, s0] = KEYS[i - 1];
    if (f <= f1) {
      const t = ease((f - f0) / (f1 - f0));
      return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, s: s0 + (s1 - s0) * t };
    }
  }
  const k = KEYS[KEYS.length - 1];
  return { x: k[1], y: k[2], s: k[3] };
}

function usePop(at: number, damping = 13, stiffness = 170) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - at, fps, config: { damping, stiffness, mass: 0.7 } });
}

const Abs: React.FC<{ x: number; y: number; style?: React.CSSProperties; children?: React.ReactNode }> = ({ x, y, style, children }) => (
  <div style={{ position: 'absolute', left: x, top: y, ...style }}>{children}</div>
);

const Coin: React.FC<{ size?: number; rot?: number; style?: React.CSSProperties }> = ({ size = 70, rot = 0, style }) => (
  <Img src={staticFile('yoink-coin.png')} style={{
    position: 'absolute', width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2,
    transform: `rotate(${rot}deg)`, filter: 'drop-shadow(0 8px 10px rgba(0,0,0,.5))', ...style,
  }} />
);

// 12 coins piled in a little pyramid around (cx, cy).
const ROWS = [5, 4, 3];
function heapPos(i: number, cx: number, cy: number) {
  let r = 0, n = i;
  while (n >= ROWS[r]) { n -= ROWS[r]; r++; }
  return { x: cx + (n - (ROWS[r] - 1) / 2) * 50, y: cy + 34 - r * 28 };
}

// ───────── scene 1: the chat ─────────

const MSGS = [
  { at: 6, side: 'L', y: 330, text: 'hi stranger 👋' },
  { at: 26, side: 'R', y: 420, text: 'do you trust me?' },
  { at: 46, side: 'L', y: 520, text: 'obviously 😇' },
  { at: 66, side: 'R', y: 610, text: 'good. we split, right?' },
] as const;
const COINS_PER_MSG = 3;
const PER_COIN = 0.004;

const Bubble: React.FC<{ at: number; side: 'L' | 'R'; y: number; text: string }> = ({ at, side, y, text }) => {
  const p = usePop(at);
  const tag = usePop(at + 9, 10);
  const left = side === 'L';
  return (
    <Abs x={left ? 210 : 1710} y={y} style={{
      transform: `translate(${left ? 0 : -100}%, 0) translateY(${(1 - p) * 30}px) scale(${0.85 + p * 0.15})`,
      transformOrigin: left ? '0% 100%' : '100% 100%', opacity: p,
    }}>
      <div style={{
        padding: '22px 30px', fontFamily: BODY, fontWeight: 500, fontSize: 36, color: left ? '#0d0d10' : C.ink, whiteSpace: 'nowrap',
        borderRadius: left ? '30px 30px 30px 8px' : '30px 30px 8px 30px',
        background: left ? C.yolk : C.surface2, border: left ? 'none' : `2px solid ${C.line}`,
        boxShadow: '0 24px 50px -20px rgba(0,0,0,.8)',
      }}>{text}</div>
      <div style={{
        position: 'absolute', top: -22, [left ? 'right' : 'left']: -30, padding: '8px 14px', borderRadius: 12,
        background: '#0d0d10', border: `2px solid ${C.yolk}`, color: C.yolk, fontFamily: MONO, fontWeight: 700, fontSize: 22,
        opacity: tag, transform: `scale(${0.6 + tag * 0.4}) rotate(${left ? 6 : -6}deg)`, whiteSpace: 'nowrap',
      } as React.CSSProperties}>+{(COINS_PER_MSG * PER_COIN).toFixed(3)} SOL</div>
    </Abs>
  );
};

const FlyingCoins: React.FC = () => {
  const f = useCurrentFrame();
  const out: React.ReactNode[] = [];
  MSGS.forEach((m, mi) => {
    for (let k = 0; k < COINS_PER_MSG; k++) {
      const i = mi * COINS_PER_MSG + k;
      const launch = m.at + 10 + k * 3;
      if (f < launch) continue;
      const t = Math.min(1, (f - launch) / 16);
      const e = OUT(t);
      const from = { x: m.side === 'L' ? 640 : 1280, y: m.y + 40 };
      const to = heapPos(i, POT.x, POT.y);
      const x = from.x + (to.x - from.x) * e;
      const y = from.y + (to.y - from.y) * e - Math.sin(Math.PI * t) * 160;
      out.push(<Coin key={i} size={64} rot={(1 - e) * (m.side === 'L' ? 540 : -540)} style={{ left: x, top: y }} />);
    }
  });
  return <>{out}</>;
};

function landedCoins(f: number) {
  let n = 0;
  MSGS.forEach((m) => { for (let k = 0; k < COINS_PER_MSG; k++) if (f >= m.at + 10 + k * 3 + 16) n++; });
  return n;
}

const Pot: React.FC = () => {
  const f = useCurrentFrame();
  const n = landedCoins(f);
  const bump = n ? spring({ frame: f - (MSGS[Math.floor((n - 1) / COINS_PER_MSG)].at + 26), fps: 30, config: { damping: 8, stiffness: 300 } }) : 0;
  const appear = usePop(0, 16);
  // The pick's countdown ring, once the chat is over.
  const ring = interpolate(f, [112, 172], [1, 0], clamp);
  const ringOn = interpolate(f, [104, 114], [0, 1], clamp);
  const R = 200, CIRC = 2 * Math.PI * R;
  return (
    <>
      <Abs x={POT.x} y={POT.y} style={{ transform: `translate(-50%, -50%) scale(${appear})` }}>
        <div style={{
          width: 340, height: 340, borderRadius: '50%',
          background: 'radial-gradient(circle at 50% 40%, rgba(255,212,59,.22), rgba(255,212,59,.04) 60%, transparent 72%)',
          border: `3px dashed rgba(255,212,59,.35)`,
        }} />
        <svg width={440} height={440} style={{ position: 'absolute', left: -50, top: -50, opacity: ringOn, transform: 'rotate(-90deg)' }}>
          <circle cx={220} cy={220} r={R} fill="none" stroke={C.line} strokeWidth={10} />
          <circle cx={220} cy={220} r={R} fill="none" stroke={ring < 0.3 ? C.yoink : C.yolk} strokeWidth={10} strokeLinecap="round"
            strokeDasharray={CIRC} strokeDashoffset={CIRC * (1 - ring)} />
        </svg>
      </Abs>
      <Abs x={POT.x} y={POT.y - 210} style={{ transform: 'translateX(-50%)', opacity: appear }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 24, letterSpacing: '0.14em', color: C.muted, whiteSpace: 'nowrap' }}>SHARED POT</div>
      </Abs>
      <Abs x={POT.x} y={POT.y + 130} style={{ transform: `translateX(-50%) scale(${1 + bump * 0.12 - (n ? 0.12 : 0)})`, opacity: appear }}>
        <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: 58, color: C.yolk, whiteSpace: 'nowrap', textShadow: '0 0 40px rgba(255,212,59,.45)' }}>
          {(n * PER_COIN).toFixed(3)} <span style={{ fontSize: 30, color: C.muted }}>SOL</span>
        </div>
      </Abs>
    </>
  );
};

// ───────── scene 2: pick a side ─────────

const Pick: React.FC = () => {
  const f = useCurrentFrame();
  const title = usePop(104, 12);
  const l = usePop(110, 11), r = usePop(115, 11);
  // A cursor drifts toward split, gets tempted by yoink, and clicks.
  const cx = interpolate(f, [112, 126, 140, 150], [960, 700, 1230, 1250], { ...clamp, easing: DRIFT });
  const cy = interpolate(f, [112, 126, 140, 150], [860, 640, 640, 650], { ...clamp, easing: DRIFT });
  const press = interpolate(f, [148, 151, 155], [1, 0.82, 1], clamp);
  const cursorOn = interpolate(f, [110, 116], [0, 1], clamp);
  const hoverY = f >= 134;
  const btn = (x: number, label: string, color: string, p: number, hot: boolean) => (
    <Abs x={x} y={POT.y} style={{ transform: `translate(-50%, -50%) scale(${p * (hot ? 1.08 * (x > 960 ? press : 1) : 1)}) rotate(${x < 960 ? -3 : 3}deg)` }}>
      <div style={{
        width: 280, padding: '30px 0 26px', borderRadius: 28, textAlign: 'center', background: color, color: '#0d0d10',
        fontFamily: DISPLAY, fontWeight: 900, fontSize: 52, letterSpacing: '0.02em',
        boxShadow: `0 10px 0 rgba(0,0,0,.45), 0 0 ${hot ? 70 : 0}px ${color}`,
      }}>{label}</div>
    </Abs>
  );
  return (
    <>
      <Abs x={POT.x} y={POT.y - 300} style={{ transform: `translateX(-50%) translateY(${(1 - title) * -40}px)`, opacity: title }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 54, color: C.ink, whiteSpace: 'nowrap' }}>
          Chat’s over. <span style={{ color: C.yolk }}>Pick a side.</span>
        </div>
      </Abs>
      {btn(640, 'SPLIT', C.split, l, !hoverY && f >= 122)}
      {btn(1280, 'YOINK', C.yoink, r, hoverY)}
      <Abs x={cx} y={cy} style={{ opacity: cursorOn, transform: `scale(${press})`, transformOrigin: '0 0' }}>
        <svg width={56} height={64} viewBox="0 0 28 32" style={{ filter: 'drop-shadow(0 6px 10px rgba(0,0,0,.6))' }}>
          <path d="M2 2 L2 26 L8.5 20 L13 30 L17.5 28 L13 18.5 L22 18.5 Z" fill="#fff" stroke="#0d0d10" strokeWidth={2} strokeLinejoin="round" />
        </svg>
      </Abs>
    </>
  );
};

// ───────── scene 3: three tables ─────────

type Pick = 'split' | 'yoink';
const Card: React.FC<{ x: number; who: string; pick: Pick; flipAt: number }> = ({ x, who, pick, flipAt }) => {
  const f = useCurrentFrame();
  const enter = usePop(flipAt - 16, 14);
  const flip = interpolate(f, [flipAt, flipAt + 8], [0, 180], { ...clamp, easing: OUT });
  const land = spring({ frame: f - flipAt - 8, fps: 30, config: { damping: 7, stiffness: 260 } });
  const color = pick === 'split' ? C.split : C.yoink;
  const face: React.CSSProperties = {
    position: 'absolute', inset: 0, borderRadius: 30, backfaceVisibility: 'hidden', display: 'flex', flexDirection: 'column',
    alignItems: 'center', justifyContent: 'center', gap: 14,
  };
  return (
    <Abs x={x} y={500} style={{ transform: `translate(-50%, -50%) translateY(${(1 - enter) * 60}px) scale(${0.9 + enter * 0.1 + (flip >= 180 ? (1 - land) * 0.08 : 0)})`, opacity: enter, perspective: 1400 }}>
      <div style={{ width: 300, height: 360, position: 'relative', transformStyle: 'preserve-3d', transform: `rotateY(${flip}deg)` }}>
        <div style={{ ...face, background: C.surface2, border: `3px solid ${C.line}` }}>
          <div style={{ fontFamily: DISPLAY, fontWeight: 900, fontSize: 130, color: C.line }}>?</div>
        </div>
        <div style={{ ...face, transform: 'rotateY(180deg)', background: color, boxShadow: `0 0 80px ${color}66` }}>
          <div style={{ fontSize: 96 }}>{pick === 'split' ? '🤝' : '🫳'}</div>
          <div style={{ fontFamily: DISPLAY, fontWeight: 900, fontSize: 54, color: '#0d0d10' }}>{pick.toUpperCase()}</div>
        </div>
      </div>
      <div style={{ position: 'absolute', left: 0, right: 0, top: -58, textAlign: 'center', fontFamily: DISPLAY, fontWeight: 700, fontSize: 26, letterSpacing: '0.12em', color: C.muted }}>{who}</div>
    </Abs>
  );
};

const TABLES = [
  { k: 1, at: 172, left: 'split', right: 'split', head: ['BOTH SPLIT', C.split, 'half each'], result: `+${(6 * PER_COIN).toFixed(3)} SOL each` },
  { k: 2, at: 230, left: 'split', right: 'yoink', head: ['ONE YOINKS', C.yoink, 'takes it all'], result: `+${(12 * PER_COIN).toFixed(3)} SOL to the yoinker` },
  { k: 3, at: 288, left: 'yoink', right: 'yoink', head: ['BOTH YOINK', C.burn, 'nobody gets it'], result: 'back into the pool' },
] as const;

const Table: React.FC<{ t: typeof TABLES[number] }> = ({ t }) => {
  const f = useCurrentFrame();
  const cx = T(t.k);
  const head = usePop(t.at - 10, 12);
  const res = usePop(t.at + 26, 11);
  const move = (i: number) => OUT(interpolate(f, [t.at + 16 + i * 0.8, t.at + 30 + i * 0.8], [0, 1], clamp));
  const both = t.left === 'yoink' && t.right === 'yoink';
  const flash = both ? interpolate(f, [t.at + 16, t.at + 19, t.at + 30], [0, 1, 0], clamp) : 0;
  const coins: React.ReactNode[] = [];
  for (let i = 0; i < 12; i++) {
    const from = heapPos(i, cx, 560);
    let to = from, rot = 0, op = 1, size = 56;
    const p = move(i);
    if (t.left === 'split' && t.right === 'split') {
      const side = i % 2 ? 1 : -1;
      to = heapPos(Math.floor(i / 2), cx + side * 520, 780);
      rot = side * 360 * p;
    } else if (t.right === 'yoink' && t.left === 'split') {
      to = heapPos(i, cx + 520, 780);
      rot = 540 * p;
    } else {
      const a = (i / 12) * Math.PI * 2 + 0.4;
      to = { x: from.x + Math.cos(a) * 520, y: from.y + Math.sin(a) * 340 };
      rot = 720 * p;
      op = 1 - interpolate(p, [0.4, 1], [0, 1], clamp);
      size = 56 * (1 - p * 0.5);
    }
    // Shake in place a moment before they go.
    const shake = f > t.at + 8 && f < t.at + 16 ? Math.sin(f * 3 + i) * 4 : 0;
    const x = from.x + (to.x - from.x) * p + shake;
    const y = from.y + (to.y - from.y) * p - Math.sin(Math.PI * p) * (both ? 0 : 120);
    const enter = usePop(t.at - 18 + i, 12);
    coins.push(<Coin key={i} size={size} rot={rot} style={{ left: x, top: y + (1 - enter) * -80, opacity: op * enter }} />);
  }
  return (
    <>
      <Abs x={cx} y={150} style={{ transform: `translateX(-50%) scale(${0.8 + head * 0.2})`, opacity: head, whiteSpace: 'nowrap', textAlign: 'center' }}>
        <span style={{ fontFamily: DISPLAY, fontWeight: 900, fontSize: 82, color: t.head[1] }}>{t.head[0]}</span>
        <span style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 82, color: C.ink }}> → {t.head[2]}</span>
      </Abs>
      <Card x={cx - 520} who="YOU" pick={t.left} flipAt={t.at + 2} />
      <Card x={cx + 520} who="STRANGER" pick={t.right} flipAt={t.at + 7} />
      {both && (
        <Abs x={cx} y={560} style={{ transform: `translate(-50%, -50%) scale(${0.4 + flash * 1.4})`, opacity: flash }}>
          <div style={{ width: 420, height: 420, borderRadius: '50%', background: `radial-gradient(circle, #fff 0%, ${C.burn} 35%, transparent 70%)` }} />
        </Abs>
      )}
      {coins}
      <Abs x={cx} y={930} style={{ transform: `translateX(-50%) translateY(${(1 - res) * 30}px)`, opacity: res, whiteSpace: 'nowrap' }}>
        <div style={{ fontFamily: MONO, fontWeight: 700, fontSize: 42, color: both ? C.burn : C.yolk, padding: '14px 28px', borderRadius: 18, background: 'rgba(255,255,255,.05)', border: `2px solid ${C.line}` }}>{t.result}</div>
      </Abs>
    </>
  );
};

// ───────── scene 4: the end card ─────────

const EndCard: React.FC = () => {
  const f = useCurrentFrame();
  const coin = usePop(330, 10, 120);
  const word = usePop(340, 11);
  const line = usePop(350, 13);
  const url = usePop(360, 11);
  const sway = Math.sin((f - 330) / 9) * 18;
  const rain: React.ReactNode[] = [];
  for (let i = 0; i < 16; i++) {
    const x = END.x - 900 + ((i * 137) % 1800);
    const start = 326 + (i % 8) * 4;
    const y = interpolate(f, [start, start + 70], [-120, 1260], clamp);
    rain.push(<Coin key={i} size={40 + (i % 4) * 14} rot={(f - start) * (i % 2 ? 9 : -9)} style={{ left: x, top: y, opacity: 0.55, filter: `blur(${(i % 3) * 1.4}px)` }} />);
  }
  return (
    <>
      {rain}
      <Abs x={END.x} y={360} style={{ transform: `translate(-50%, -50%) translateY(${(1 - coin) * -500}px) perspective(900px) rotateY(${sway}deg) rotateZ(${sway / 4}deg)` }}>
        <Img src={staticFile('yoink-coin.png')} style={{ width: 360, height: 360, filter: 'drop-shadow(0 30px 40px rgba(0,0,0,.6)) drop-shadow(0 0 70px rgba(255,212,59,.35))' }} />
      </Abs>
      <Abs x={END.x} y={590} style={{ transform: `translateX(-50%) scale(${0.6 + word * 0.4})`, opacity: word, whiteSpace: 'nowrap' }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 900, fontSize: 168, color: C.ink, lineHeight: 1, letterSpacing: '-0.02em' }}>yoink<span style={{ color: C.yolk }}>!</span></div>
      </Abs>
      <Abs x={END.x} y={800} style={{ transform: `translateX(-50%) translateY(${(1 - line) * 24}px)`, opacity: line, whiteSpace: 'nowrap' }}>
        <div style={{ fontFamily: BODY, fontWeight: 700, fontSize: 46, color: C.ink }}>
          Talk to a stranger. <span style={{ color: C.split }}>Split</span> the pot, or <span style={{ color: C.yoink }}>yoink</span> it.
        </div>
      </Abs>
      <Abs x={END.x} y={900} style={{ transform: `translateX(-50%) scale(${url})`, whiteSpace: 'nowrap' }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 40, color: '#0d0d10', background: C.yolk, padding: '18px 40px', borderRadius: 20, boxShadow: '0 8px 0 rgba(0,0,0,.45)' }}>{URL}</div>
      </Abs>
    </>
  );
};

// ───────── the world and the frame ─────────

const BigWord: React.FC<{ x: number; y: number; text: string; color: string; rot: number }> = ({ x, y, text, color, rot }) => (
  <Abs x={x} y={y} style={{ transform: `translate(-50%, -50%) rotate(${rot}deg)`, fontFamily: DISPLAY, fontWeight: 900, fontSize: 520, color: 'transparent', WebkitTextStroke: `3px ${color}`, opacity: 0.12, whiteSpace: 'nowrap', letterSpacing: '-0.03em' }}>{text}</Abs>
);

export const Yoink: React.FC = () => {
  const f = useCurrentFrame();
  const c = cam(f), p = cam(Math.max(0, f - 1));
  const speed = Math.hypot(c.x - p.x, c.y - p.y) * c.s;
  const blur = Math.min(speed / 22, 16);
  const fadeIn = interpolate(f, [0, 8], [0, 1], clamp);
  return (
    <AbsoluteFill style={{ background: C.bg, overflow: 'hidden' }}>
      <div style={{
        position: 'absolute', left: 0, top: 0, width: 12400, height: 1080, transformOrigin: '0 0',
        transform: `translate(960px, 540px) scale(${c.s}) translate(${-c.x}px, ${-c.y}px)`,
        filter: blur > 0.3 ? `blur(${blur}px)` : undefined, opacity: fadeIn,
      }}>
        {/* the floor: a dot grid and giant outlined words, so every camera move reads */}
        <div style={{ position: 'absolute', left: -2000, top: -1200, width: 16400, height: 3480, backgroundImage: 'radial-gradient(rgba(255,255,255,.09) 2px, transparent 2.5px)', backgroundSize: '56px 56px' }} />
        <BigWord x={T(1)} y={560} text="SPLIT" color={C.split} rot={-4} />
        <BigWord x={T(2)} y={560} text="YOINK" color={C.yoink} rot={3} />
        <BigWord x={T(3)} y={560} text="NOPE" color={C.burn} rot={-3} />
        {/* soft colour pools under each scene */}
        {[[960, C.yolk], [T(1), C.split], [T(2), C.yoink], [T(3), C.burn], [END.x, C.yolk]].map(([x, col], i) => (
          <div key={i} style={{ position: 'absolute', left: (x as number) - 900, top: 540 - 600, width: 1800, height: 1200, background: `radial-gradient(closest-side, ${col}22, transparent)` }} />
        ))}

        {MSGS.map((m, i) => <Bubble key={i} at={m.at} side={m.side} y={m.y} text={m.text} />)}
        <Abs x={210} y={230} style={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 26, letterSpacing: '0.12em', color: C.yolk, opacity: interpolate(f, [2, 10], [0, 1], clamp) }}>YOU</Abs>
        <Abs x={1710} y={320} style={{ transform: 'translateX(-100%)', fontFamily: DISPLAY, fontWeight: 700, fontSize: 26, letterSpacing: '0.12em', color: C.muted, opacity: interpolate(f, [20, 28], [0, 1], clamp), whiteSpace: 'nowrap' }}>STRANGER</Abs>
        <Pot />
        {f < 176 && <FlyingCoins />}
        <Pick />

        {TABLES.map((t) => <Table key={t.k} t={t} />)}
        <EndCard />
      </div>

      {/* lens: vignette and a little grain */}
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,.55) 100%)', pointerEvents: 'none' }} />
      <AbsoluteFill style={{ opacity: 0.07, mixBlendMode: 'overlay', pointerEvents: 'none' }}>
        <svg width="100%" height="100%">
          <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed={f % 12} /></filter>
          <rect width="100%" height="100%" filter="url(#grain)" />
        </svg>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
