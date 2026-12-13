import React from 'react';
import {
  AbsoluteFill, Easing, Freeze, Img, OffthreadVideo, interpolate, random, spring, staticFile, useCurrentFrame, useVideoConfig,
} from 'remotion';
import { loadFont as loadUnbounded } from '@remotion/google-fonts/Unbounded';
import { loadFont as loadManrope } from '@remotion/google-fonts/Manrope';
import { loadFont as loadMono } from '@remotion/google-fonts/JetBrainsMono';

const { fontFamily: DISPLAY } = loadUnbounded('normal', { weights: ['700', '800'], subsets: ['latin'] });
const { fontFamily: BODY } = loadManrope('normal', { weights: ['500', '600', '700'], subsets: ['latin'] });
const { fontFamily: MONO } = loadMono('normal', { weights: ['500', '700'], subsets: ['latin'] });

const C = {
  bg: '#0b0b0e', panel: '#141418', panel2: '#1d1d23', line: '#2a2a33', line2: '#3a3a45',
  text: '#f4f2ec', muted: '#9b99a7', volt: '#d6ff3f',
};

type Person = { name: string; country: string; flag: string; pot: number };
export type PromoProps = { a: Person; b: Person; reward: number; url: string; heroVideo: boolean };

// ── timeline (frames at 30 fps) ──
const CHAT_IN = 46;          // chat windows rise in
const PAYOUT = 204;          // the "they get paid" beat
const WIPE = 258;            // volt wipe starts covering the chat
const END = 274;             // ending is underneath from here; the wipe opens to reveal it
export const TOTAL_FRAMES = 390;
const CLIP_SPEED = Number(process.env.REMOTION_CLIP_SPEED) || 0.75; // playback speed of hero.mp4 on the ending

type Msg = { from: 'a' | 'b'; text: (p: PromoProps) => string; typeFrom: number; at: number; earnAt: number };
const MSGS: Msg[] = [
  { from: 'a', text: (p) => `gm, ${p.a.name} here`, typeFrom: 58, at: 70, earnAt: 100 },
  { from: 'b', text: (p) => `gm ${p.a.name}, ${p.b.name} here`, typeFrom: 82, at: 98, earnAt: 130 },
  { from: 'a', text: () => 'hows market? you?', typeFrom: 112, at: 128, earnAt: 170 },
  { from: 'b', text: () => 'im up decent devved few runners', typeFrom: 146, at: 168, earnAt: PAYOUT },
];

const sol = (lamports: number) => (lamports / 1e9).toFixed(5);
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;

const Mark: React.FC<{ size: number; fill?: string; slot?: string }> = ({ size, fill = C.volt, slot = C.bg }) => (
  <svg viewBox="0 0 32 32" width={size} height={size} style={{ display: 'block', flex: 'none' }}>
    <path d="M9 3h14a7 7 0 0 1 7 7v7a7 7 0 0 1-7 7H14l-7.5 6v-6.45A7 7 0 0 1 2 17v-7a7 7 0 0 1 7-7z" fill={fill} />
    <rect x="9.5" y="11.6" width="13" height="3.6" rx="1.8" fill={slot} />
  </svg>
);

const Coin: React.FC<{ size: number }> = ({ size }) => (
  <div style={{
    width: size, height: size, borderRadius: '50%', background: C.volt,
    boxShadow: `inset 0 0 0 ${Math.max(2, size * 0.1)}px rgba(11,11,14,.28), 0 0 ${size * 0.8}px rgba(214,255,63,.55)`,
  }} />
);

// ── backdrop: the generated plate, drifting slowly ──
const Plate: React.FC = () => {
  const frame = useCurrentFrame();
  const scale = interpolate(frame, [0, END + 20], [1.06, 1.2]);
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      <Img src={staticFile('plate.png')} style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${scale})`, opacity: 0.9 }} />
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse at 50% 50%, rgba(11,11,14,.72) 0%, rgba(11,11,14,.25) 70%, rgba(11,11,14,0) 100%)' }} />
    </AbsoluteFill>
  );
};

// ── scene 1: logo ──
const Intro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 11, stiffness: 150 } });
  const word = spring({ frame: frame - 6, fps, config: { damping: 16, stiffness: 120 } });
  const tag = interpolate(frame, [16, 28], [0, 1], clamp);
  const out = interpolate(frame, [CHAT_IN - 6, CHAT_IN + 6], [0, 1], { ...clamp, easing: Easing.in(Easing.cubic) });
  if (frame > CHAT_IN + 8) return null;
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: 1 - out, transform: `scale(${1 + out * 0.25})` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 36 }}>
        <div style={{ transform: `scale(${pop}) rotate(${(1 - pop) * -30}deg)` }}><Mark size={190} /></div>
        <div style={{
          font: `800 176px/1 ${DISPLAY}`, letterSpacing: '-0.05em', color: C.text,
          opacity: word, transform: `translateX(${(1 - word) * 60}px)`,
        }}>banter</div>
      </div>
      <div style={{
        marginTop: 44, font: `700 30px ${MONO}`, letterSpacing: '0.22em', textTransform: 'uppercase', color: C.volt,
        border: `2px solid ${C.line2}`, borderRadius: 999, padding: '14px 30px', opacity: tag, transform: `translateY(${(1 - tag) * 16}px)`,
      }}>Socialize and earn</div>
    </AbsoluteFill>
  );
};

// ── scene 2: two screens, one chat ──
const CARD_W = 820;
const CARD_H = 726;

const Typing: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <div style={{ alignSelf: 'flex-start', display: 'flex', gap: 8, padding: '22px 24px', background: C.panel2, borderRadius: 26, borderBottomLeftRadius: 6 }}>
      {[0, 1, 2].map((i) => (
        <div key={i} style={{
          width: 11, height: 11, borderRadius: '50%', background: C.muted,
          transform: `translateY(${Math.sin((frame - i * 3) / 2.6) * -4}px)`, opacity: 0.55 + 0.45 * Math.max(0, Math.sin((frame - i * 3) / 2.6)),
        }} />
      ))}
    </div>
  );
};

const Screen: React.FC<{ p: PromoProps; me: 'a' | 'b' }> = ({ p, me }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const self = p[me];
  const other = p[me === 'a' ? 'b' : 'a'];
  const otherKey = me === 'a' ? 'b' : 'a';

  const earned = (who: 'a' | 'b') => MSGS.filter((m) => m.from === who)
    .reduce((sum, m) => sum + p.reward * interpolate(frame, [m.earnAt, m.earnAt + 14], [0, 1], { ...clamp, easing: Easing.out(Easing.cubic) }), 0);
  const myPot = self.pot + earned(me);
  const theirPot = other.pot + earned(otherKey);

  // The pot chip jumps a little on every payout and a lot on the final one.
  const bump = MSGS.filter((m) => m.from === me).reduce((b, m) => {
    const s = spring({ frame: frame - m.earnAt, fps, config: { damping: 9, stiffness: 180 }, durationInFrames: 22 });
    return Math.max(b, frame >= m.earnAt && frame < m.earnAt + 22 ? Math.sin(s * Math.PI) * 0.09 : 0);
  }, 0);
  const big = frame >= PAYOUT ? Math.sin(interpolate(frame, [PAYOUT + 10, PAYOUT + 34], [0, Math.PI], clamp)) * 0.16 : 0;
  const glow = interpolate(frame, [PAYOUT + 6, PAYOUT + 22, PAYOUT + 50], [0, 1, 0.35], clamp);

  const rise = spring({ frame: frame - CHAT_IN - (me === 'a' ? 0 : 5), fps, config: { damping: 15, stiffness: 110 } });
  const typingMine = MSGS.find((m) => m.from === me && frame >= m.typeFrom && frame < m.at);
  const typingTheirs = MSGS.find((m) => m.from !== me && frame >= m.typeFrom + 3 && frame < m.at);
  const draft = typingMine
    ? typingMine.text(p).slice(0, Math.ceil(interpolate(frame, [typingMine.typeFrom, typingMine.at - 3], [0, typingMine.text(p).length], clamp)))
    : '';
  const totalPaid = MSGS.filter((m) => m.from === me).length * p.reward;

  return (
    <div style={{ position: 'relative', width: CARD_W, opacity: rise, transform: `translateY(${(1 - rise) * 120}px)` }}>
      {/* whose screen + their pot */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 78, marginBottom: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ width: 54, height: 54, borderRadius: 16, background: C.volt, color: C.bg, display: 'grid', placeItems: 'center', font: `800 26px ${DISPLAY}` }}>
            {self.name.slice(0, 1).toUpperCase()}
          </div>
          <div>
            <div style={{ font: `700 34px/1.1 ${DISPLAY}`, letterSpacing: '-0.03em', color: C.text }}>{self.name}</div>
            <div style={{ font: `700 16px ${MONO}`, letterSpacing: '0.16em', textTransform: 'uppercase', color: C.muted, marginTop: 4 }}>what {self.name} sees</div>
          </div>
        </div>
        <div style={{
          position: 'relative', display: 'flex', alignItems: 'center', gap: 18, height: 74, padding: '0 24px',
          background: C.panel, border: `2px solid ${glow > 0.05 ? C.volt : C.line2}`, borderRadius: 20,
          transform: `scale(${1 + bump + big})`, boxShadow: `0 0 ${60 * glow}px rgba(214,255,63,${0.45 * glow})`,
        }}>
          <span style={{ font: `700 16px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: C.muted }}>Your pot</span>
          <span style={{ font: `700 34px ${MONO}`, color: C.volt }}>{sol(myPot)}</span>
          <span style={{ font: `500 18px ${MONO}`, color: C.muted }}>SOL</span>
          {frame >= PAYOUT + 8 && (
            <div style={{
              position: 'absolute', right: 22, top: -40, font: `700 28px ${MONO}`, color: C.volt, whiteSpace: 'nowrap',
              opacity: interpolate(frame, [PAYOUT + 8, PAYOUT + 14, PAYOUT + 40, PAYOUT + 50], [0, 1, 1, 0], clamp),
              transform: `translateY(${interpolate(frame, [PAYOUT + 8, PAYOUT + 50], [0, -34], clamp)}px)`,
            }}>+{sol(totalPaid)} SOL</div>
          )}
        </div>
      </div>

      {/* the chat window */}
      <div style={{ height: CARD_H, display: 'flex', flexDirection: 'column', background: C.panel, border: `2px solid ${C.line}`, borderRadius: 32, overflow: 'hidden', boxShadow: '0 50px 120px rgba(0,0,0,.6)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, padding: '20px 26px', borderBottom: `2px solid ${C.line}` }}>
          <Img src={staticFile(other.flag)} style={{ width: 52, height: 39, borderRadius: 8, objectFit: 'cover' }} />
          <div>
            <div style={{ font: `700 27px/1.2 ${BODY}`, color: C.text }}>Stranger from {other.country}</div>
            <div style={{ font: `500 21px ${BODY}`, color: C.muted }}>Their pot · <span style={{ font: `700 21px ${MONO}`, color: C.text }}>{sol(theirPot)}</span> SOL</div>
          </div>
          <div style={{ marginLeft: 'auto', background: C.volt, color: C.bg, font: `700 23px ${BODY}`, padding: '11px 24px', borderRadius: 14 }}>Next</div>
        </div>

        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 12, padding: '24px 26px' }}>
          <div style={{ alignSelf: 'center', font: `500 20px ${BODY}`, color: C.muted, border: `2px solid ${C.line}`, borderRadius: 999, padding: '8px 20px', marginBottom: 6 }}>
            You’re talking to a stranger from {other.country}. Say hi!
          </div>
          {MSGS.map((m, i) => {
            if (frame < m.at) return null;
            const mine = m.from === me;
            const s = spring({ frame: frame - m.at, fps, config: { damping: 14, stiffness: 190 } });
            const paid = frame >= m.earnAt;
            const tagPop = spring({ frame: frame - m.earnAt, fps, config: { damping: 9, stiffness: 220 } });
            return (
              <div key={i} style={{
                display: 'flex', flexDirection: 'column', maxWidth: '84%', alignSelf: mine ? 'flex-end' : 'flex-start', alignItems: mine ? 'flex-end' : 'flex-start',
                opacity: s, transform: `translateY(${(1 - s) * 18}px) scale(${0.92 + s * 0.08})`, transformOrigin: mine ? 'right bottom' : 'left bottom',
              }}>
                <div style={{
                  padding: '15px 24px', borderRadius: 26, font: `${mine ? 600 : 500} 29px/1.35 ${BODY}`,
                  background: mine ? C.volt : C.panel2, color: mine ? C.bg : C.text,
                  borderBottomRightRadius: mine ? 6 : 26, borderBottomLeftRadius: mine ? 26 : 6,
                }}>{m.text(p)}</div>
                {mine && (
                  <div style={{
                    height: 30, marginTop: 6, padding: '0 4px', whiteSpace: 'nowrap',
                    font: `${paid ? 700 : 500} ${paid ? 22 : 19}px ${MONO}`, color: paid ? C.volt : C.muted,
                    transform: paid ? `scale(${0.6 + tagPop * 0.4})` : undefined, transformOrigin: 'right center',
                  }}>{paid ? `+${sol(p.reward)} SOL` : 'earns when they reply'}</div>
                )}
              </div>
            );
          })}
          {typingTheirs && <Typing />}
        </div>

        <div style={{ display: 'flex', gap: 12, padding: '16px 20px 20px', borderTop: `2px solid ${C.line}` }}>
          <div style={{
            flex: 1, height: 72, display: 'flex', alignItems: 'center', padding: '0 24px', background: C.bg,
            border: `2px solid ${typingMine ? C.volt : C.line2}`, borderRadius: 18, font: `500 27px ${BODY}`, color: draft ? C.text : '#6d6b78',
            boxShadow: typingMine ? '0 0 0 6px rgba(214,255,63,.12)' : 'none',
          }}>
            {draft || 'Say something…'}
            {typingMine && <span style={{ width: 3, height: 34, marginLeft: 3, background: C.volt, opacity: Math.floor(frame / 8) % 2 ? 0.2 : 1 }} />}
          </div>
          <div style={{ height: 72, padding: '0 30px', display: 'grid', placeItems: 'center', background: C.volt, color: C.bg, borderRadius: 18, font: `700 26px ${BODY}` }}>Send</div>
        </div>
      </div>

      {/* coins fly from the chat up into the pot */}
      {frame >= PAYOUT && frame < PAYOUT + 60 && new Array(14).fill(0).map((_, i) => {
        const seed = `${me}-${i}`;
        const start = PAYOUT + Math.floor(random(seed + 't') * 14);
        const t = interpolate(frame, [start, start + 26], [0, 1], { ...clamp, easing: Easing.inOut(Easing.cubic) });
        if (frame < start || t >= 1) return null;
        const x0 = 120 + random(seed + 'x') * 580;
        const y0 = 360 + random(seed + 'y') * 360;
        const x1 = CARD_W - 190 + random(seed + 'e') * 60;
        const arc = Math.sin(t * Math.PI) * (60 + random(seed + 'a') * 120);
        const size = 26 + random(seed + 's') * 22;
        return (
          <div key={i} style={{
            position: 'absolute', left: x0 + (x1 - x0) * t - arc * 0.4, top: y0 + (38 - y0) * t - arc,
            opacity: interpolate(t, [0, 0.12, 0.85, 1], [0, 1, 1, 0]), transform: `scale(${1 - t * 0.35})`,
          }}><Coin size={size} /></div>
        );
      })}
    </div>
  );
};

const Caption: React.FC<{ from: number; to: number; children: React.ReactNode; accent?: boolean }> = ({ from, to, children, accent }) => {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [from, from + 10, to - 8, to], [0, 1, 1, 0], clamp);
  if (o <= 0) return null;
  return (
    <div style={{
      position: 'absolute', left: 0, right: 0, bottom: 34, textAlign: 'center', opacity: o,
      transform: `translateY(${(1 - interpolate(frame, [from, from + 10], [0, 1], clamp)) * 14}px)`,
      font: `700 38px ${DISPLAY}`, letterSpacing: '-0.02em', color: accent ? C.volt : C.text,
    }}>{children}</div>
  );
};

const Chat: React.FC<{ p: PromoProps }> = ({ p }) => {
  const frame = useCurrentFrame();
  if (frame < CHAT_IN - 2 || frame > END) return null;
  const head = interpolate(frame, [CHAT_IN + 4, CHAT_IN + 18], [0, 1], clamp);
  return (
    <AbsoluteFill>
      <div style={{ position: 'absolute', top: 26, left: 0, right: 0, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 12, opacity: head }}>
        <Mark size={40} />
        <span style={{ font: `700 31px ${DISPLAY}`, letterSpacing: '-0.04em', color: C.text }}>banter</span>
      </div>
      <div style={{ position: 'absolute', top: 112, left: 0, right: 0, display: 'flex', justifyContent: 'center', gap: 76 }}>
        <Screen p={p} me="a" />
        <Screen p={p} me="b" />
      </div>
      <Caption from={CHAT_IN + 14} to={PAYOUT - 2}>Two strangers. One chat.</Caption>
      <Caption from={PAYOUT + 2} to={WIPE + 12} accent>Every reply pays. Straight into your pot.</Caption>
    </AbsoluteFill>
  );
};

// ── scene 3: ending ──
const Ending: React.FC<{ p: PromoProps }> = ({ p }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (frame < END) return null;
  const f = frame - END;
  const inn = (delay: number) => spring({ frame: f - delay, fps, config: { damping: 16, stiffness: 120 } });
  // The generated clip (coins dropping into the bank, slow push-in), slowed a little so it stays wide.
  const clipFrame = Math.round(f * CLIP_SPEED);
  const zoom = p.heroVideo ? 1.03 : interpolate(f, [0, TOTAL_FRAMES - END], [1.16, 1.03], { ...clamp, easing: Easing.out(Easing.cubic) });
  const row = (delay: number): React.CSSProperties => ({ opacity: inn(delay), transform: `translateY(${(1 - inn(delay)) * 40}px)` });
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      {p.heroVideo
        ? (
          <Freeze frame={clipFrame}>
            <OffthreadVideo src={staticFile('hero.mp4')} muted style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${zoom})`, transformOrigin: '70% 55%' }} />
          </Freeze>
        )
        : <Img src={staticFile('hero.png')} style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${zoom})`, transformOrigin: '70% 55%' }} />}
      <AbsoluteFill style={{ background: 'linear-gradient(90deg, rgba(11,11,14,.96) 0%, rgba(11,11,14,.86) 34%, rgba(11,11,14,.2) 58%, rgba(11,11,14,0) 75%)' }} />
      <div style={{ position: 'absolute', left: 110, top: 0, bottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, ...row(8) }}>
          <Mark size={82} />
          <span style={{ font: `800 70px/1 ${DISPLAY}`, letterSpacing: '-0.05em', color: C.text }}>banter</span>
        </div>
        <div style={{ marginTop: 44, font: `800 104px/1 ${DISPLAY}`, letterSpacing: '-0.05em', color: C.text, ...row(14) }}>Small talk.</div>
        <div style={{ marginTop: 6, font: `800 104px/1 ${DISPLAY}`, letterSpacing: '-0.05em', color: C.volt, ...row(19) }}>Real SOL.</div>
        <div style={{ marginTop: 40, font: `700 26px ${MONO}`, letterSpacing: '0.2em', textTransform: 'uppercase', color: C.muted, ...row(26) }}>Socialize and earn</div>
        <div style={{
          marginTop: 34, background: C.volt, color: C.bg, font: `700 46px ${DISPLAY}`, letterSpacing: '-0.03em', padding: '20px 36px', borderRadius: 22,
          boxShadow: '0 20px 70px rgba(214,255,63,.3)', opacity: inn(34), transform: `scale(${0.8 + inn(34) * 0.2})`, transformOrigin: 'left center',
        }}>{p.url}</div>
      </div>
    </AbsoluteFill>
  );
};

// ── transition: a volt iris closes over the chat, then opens onto the ending ──
const Wipe: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (frame < WIPE || frame > END + 22) return null;
  const R = 1180;
  const close = interpolate(frame, [WIPE, END], [0, R], { ...clamp, easing: Easing.inOut(Easing.cubic) });
  const open = interpolate(frame, [END + 2, END + 22], [0, R], { ...clamp, easing: Easing.inOut(Easing.cubic) });
  const mark = spring({ frame: frame - WIPE - 6, fps, config: { damping: 10, stiffness: 160 } });
  const style: React.CSSProperties = frame < END + 2
    ? { clipPath: `circle(${close}px at 50% 50%)` }
    : { WebkitMaskImage: `radial-gradient(circle at 50% 50%, transparent ${open}px, #000 ${open + 2}px)`, maskImage: `radial-gradient(circle at 50% 50%, transparent ${open}px, #000 ${open + 2}px)` };
  return (
    <AbsoluteFill style={{ background: C.volt, alignItems: 'center', justifyContent: 'center', ...style }}>
      <div style={{ transform: `scale(${mark * (1 + open / 300)}) rotate(${(1 - mark) * -40}deg)`, opacity: interpolate(frame, [END + 2, END + 10], [1, 0], clamp) }}>
        <Mark size={300} fill={C.bg} slot={C.volt} />
      </div>
    </AbsoluteFill>
  );
};

export const Promo: React.FC<PromoProps> = (p) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ background: C.bg, fontFamily: BODY }}>
      {frame <= END && <Plate />}
      <Intro />
      <Chat p={p} />
      <Ending p={p} />
      <Wipe />
    </AbsoluteFill>
  );
};
