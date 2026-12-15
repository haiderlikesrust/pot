import React from 'react';
import {
  AbsoluteFill, Easing, Img, OffthreadVideo, Sequence, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig,
} from 'remotion';
import { loadFont as loadBricolage } from '@remotion/google-fonts/BricolageGrotesque';
import { loadFont as loadFigtree } from '@remotion/google-fonts/Figtree';
import { loadFont as loadMono } from '@remotion/google-fonts/DMMono';

// loudr — 10 s promo. Two Higgsfield shots cut together with the app's chat UI on top:
//   0–4.4 s  someone laughing at a chat on the couch, messages and earnings pop up beside her
//   ~4 s     an iris opens out of her phone into the next shot
//   4–7.7 s  the clay chat bubble with coins bursting out, "Say it loud. / Get paid for it."
//   7.7–10 s the logo, the line and the address

const { fontFamily: DISPLAY } = loadBricolage('normal', { weights: ['600', '700'] });
const { fontFamily: BODY } = loadFigtree('normal', { weights: ['500', '600', '700'] });
const { fontFamily: MONO } = loadMono('normal', { weights: ['500'] });

export const LOUDR_FRAMES = 300;
const IRIS = 118;        // the bubble shot starts opening out of the phone
const SHOT2 = 118;
const END = 232;         // end card fades in over the bubble shot

const C = {
  bg: '#f6f4ef', surface: '#fffefb', line: '#e8e3d9', ink: '#23211d', muted: '#6f6a60',
  accent: '#3e6a56', honey: '#d89a3a', honeySoft: '#f7ecd8', honeyText: '#8a5b12', burn: '#c4532f', burnSoft: '#f9e4dc',
};

const ease = Easing.bezier(0.2, 0.8, 0.2, 1);
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;

function usePop(at: number, damping = 14) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - at, fps, config: { damping, stiffness: 160, mass: 0.7 } });
}

// ───────── shot 1: the couch, with the chat floating beside her ─────────

const Bubble: React.FC<{ at: number; mine?: boolean; text: string; children?: React.ReactNode }> = ({ at, mine, text, children }) => {
  const p = usePop(at);
  return (
    <div style={{
      alignSelf: mine ? 'flex-end' : 'flex-start', display: 'flex', flexDirection: 'column', alignItems: mine ? 'flex-end' : 'flex-start',
      opacity: p, transform: `translateY(${(1 - p) * 26}px) scale(${0.9 + p * 0.1})`, transformOrigin: mine ? '100% 100%' : '0% 100%',
      position: 'relative',
    }}>
      <div style={{
        maxWidth: 560, padding: '20px 28px', fontFamily: BODY, fontWeight: 500, fontSize: 34, lineHeight: 1.3,
        borderRadius: mine ? '34px 34px 10px 34px' : '34px 34px 34px 10px',
        background: mine ? C.accent : 'rgba(255, 254, 251, 0.94)', color: mine ? '#fff' : C.ink,
        boxShadow: '0 20px 50px -18px rgba(35, 33, 29, .45)', backdropFilter: 'blur(8px)',
      }}>{text}</div>
      {children}
    </div>
  );
};

const EarnTag: React.FC<{ at: number; text: string }> = ({ at, text }) => {
  const p = usePop(at, 11);
  return (
    <div style={{
      marginTop: 12, padding: '8px 18px', borderRadius: 999, fontFamily: MONO, fontSize: 26, fontWeight: 500,
      background: C.honeySoft, color: C.honeyText, opacity: p, transform: `scale(${0.6 + p * 0.4})`, transformOrigin: '100% 0%',
      boxShadow: '0 12px 30px -14px rgba(138, 91, 18, .5)',
    }}>{text}</div>
  );
};

const Reaction: React.FC<{ at: number; emoji: string }> = ({ at, emoji }) => {
  const p = usePop(at, 9);
  return (
    <div style={{
      position: 'absolute', left: -26, bottom: 46, fontSize: 30, width: 58, height: 58, borderRadius: 999, display: 'grid', placeItems: 'center',
      background: C.surface, boxShadow: '0 10px 26px -10px rgba(35, 33, 29, .5)', transform: `scale(${p})`,
    }}>{emoji}</div>
  );
};

const PotChip: React.FC = () => {
  const frame = useCurrentFrame();
  const p = usePop(6);
  const earned = interpolate(frame, [64, 76], [0, 0.001], clamp);
  const bump = interpolate(frame, [64, 70, 78], [1, 1.08, 1], clamp);
  return (
    <div style={{
      position: 'absolute', right: 70, top: 60, display: 'flex', alignItems: 'center', gap: 16, padding: '16px 28px 16px 18px',
      borderRadius: 999, background: 'rgba(255, 254, 251, 0.95)', boxShadow: '0 20px 50px -20px rgba(35, 33, 29, .5)',
      opacity: p, transform: `translateY(${(1 - p) * -20}px) scale(${bump})`,
    }}>
      <div style={{ width: 40, height: 40, borderRadius: 999, background: `radial-gradient(circle at 35% 35%, #f3c978, ${C.honey})` }} />
      <div style={{ fontFamily: MONO, fontSize: 34, color: C.ink }}>{(0.00436 + earned).toFixed(5)} <span style={{ fontSize: 22, color: C.muted }}>SOL</span></div>
    </div>
  );
};

const Couch: React.FC = () => {
  const frame = useCurrentFrame();
  const zoom = interpolate(frame, [0, IRIS + 12], [1.04, 1.12]);
  return (
    <AbsoluteFill>
      <OffthreadVideo src={staticFile('shot-couch.mp4')} muted style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${zoom})`, transformOrigin: '40% 55%' }} />
      <AbsoluteFill style={{ background: 'linear-gradient(90deg, rgba(20, 22, 18, .30) 0%, transparent 48%)' }} />
      <PotChip />
      <div style={{ position: 'absolute', left: 80, top: 120, width: 600, display: 'flex', flexDirection: 'column', gap: 22 }}>
        <Bubble at={14} text="ok be honest, what are you listening to rn" />
        <Bubble at={40} mine text="city pop at 2am. obviously.">
          <EarnTag at={64} text="+0.00100 SOL" />
          <Reaction at={84} emoji="❤️" />
        </Bubble>
        <Bubble at={88} text="ok you get it 😭" />
      </div>
    </AbsoluteFill>
  );
};

// ───────── shot 2: the bubble and the coins ─────────

const Line: React.FC<{ at: number; children: React.ReactNode; color?: string }> = ({ at, children, color }) => {
  const frame = useCurrentFrame();
  const t = interpolate(frame, [at, at + 16], [0, 1], { ...clamp, easing: ease });
  return (
    <div style={{ overflow: 'hidden', paddingBottom: 8 }}>
      <div style={{ transform: `translateY(${(1 - t) * 110}%)`, color: color || C.ink }}>{children}</div>
    </div>
  );
};

const BubbleShot: React.FC = () => {
  const frame = useCurrentFrame();
  const zoom = interpolate(frame, [SHOT2, END + 40], [1.0, 1.1]);
  const chip = usePop(SHOT2 + 64, 12);
  return (
    <AbsoluteFill>
      <Sequence from={SHOT2} layout="none">
        <OffthreadVideo src={staticFile('shot-bubble.mp4')} muted style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${zoom})` }} />
      </Sequence>
      <AbsoluteFill style={{ background: `radial-gradient(1200px 520px at 50% 100%, rgba(246, 244, 239, .92), transparent 70%)` }} />
      <div style={{
        position: 'absolute', left: 0, right: 0, bottom: 110, textAlign: 'center', fontFamily: DISPLAY, fontWeight: 700,
        fontSize: 118, lineHeight: 0.98, letterSpacing: '-0.045em',
      }}>
        <Line at={SHOT2 + 18}>Say it loud.</Line>
        <Line at={SHOT2 + 34} color={C.accent}>Get paid for it.</Line>
      </div>
      <div style={{
        position: 'absolute', right: 120, top: 120, padding: '16px 28px', borderRadius: 999, fontFamily: MONO, fontSize: 30,
        background: C.burnSoft, color: C.burn, boxShadow: '0 18px 40px -18px rgba(150, 60, 30, .45)',
        opacity: chip, transform: `scale(${0.7 + chip * 0.3})`,
      }}>🔥 20% bought &amp; burned</div>
    </AbsoluteFill>
  );
};

// The bubble shot opens out of her phone screen.
const Iris: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const frame = useCurrentFrame();
  const r = interpolate(frame, [IRIS, IRIS + 18], [0, 2300], { ...clamp, easing: Easing.bezier(0.6, 0, 0.3, 1) });
  return <AbsoluteFill style={{ clipPath: `circle(${r}px at 560px 700px)` }}>{children}</AbsoluteFill>;
};

// ───────── end card ─────────

const EndCard: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const fade = interpolate(frame, [END, END + 12], [0, 1], clamp);
  const icon = spring({ frame: frame - END - 4, fps, config: { damping: 12, stiffness: 120 } });
  const word = interpolate(frame, [END + 14, END + 30], [0, 1], { ...clamp, easing: ease });
  const sub = interpolate(frame, [END + 26, END + 42], [0, 1], { ...clamp, easing: ease });
  const pill = interpolate(frame, [END + 36, END + 50], [0, 1], { ...clamp, easing: ease });
  return (
    <AbsoluteFill style={{
      opacity: fade, alignItems: 'center', justifyContent: 'center',
      background: `radial-gradient(900px 600px at 50% 46%, rgba(62, 106, 86, .14), transparent 70%), ${C.bg}`,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 36 }}>
        <Img src={staticFile('icon-cut.png')} style={{
          width: 250, transform: `scale(${icon}) rotate(${(1 - icon) * -12}deg)`, filter: 'drop-shadow(0 30px 40px rgba(35, 33, 29, .2))',
        }} />
        <div style={{ overflow: 'hidden' }}>
          <div style={{
            fontFamily: DISPLAY, fontWeight: 700, fontSize: 190, letterSpacing: '-0.055em', color: C.ink, lineHeight: 1,
            transform: `translateX(${(1 - word) * -60}px)`, opacity: word,
          }}>loudr</div>
        </div>
      </div>
      <div style={{ marginTop: 26, fontFamily: BODY, fontWeight: 500, fontSize: 40, color: C.muted, opacity: sub, transform: `translateY(${(1 - sub) * 16}px)` }}>
        Talk to strangers. Every reply pays SOL.
      </div>
      <div style={{
        marginTop: 34, display: 'flex', alignItems: 'center', gap: 14, padding: '14px 30px 14px 22px', borderRadius: 999,
        background: C.surface, border: `2px solid ${C.line}`, fontFamily: BODY, fontWeight: 600, fontSize: 36, color: C.ink,
        opacity: pill, transform: `scale(${0.9 + pill * 0.1})`,
      }}>
        <span style={{ width: 16, height: 16, borderRadius: 99, background: '#4caf7d', boxShadow: '0 0 0 7px rgba(76,175,125,.2)' }} />
        loudr.online
      </div>
    </AbsoluteFill>
  );
};

// The later scenes read the composition's own frame numbers, so they are mounted by hand rather
// than in a <Sequence> (which would restart their clock at zero).
export const Loudr: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ background: C.bg }}>
      <Sequence durationInFrames={IRIS + 20}><Couch /></Sequence>
      {frame >= IRIS && <Iris><BubbleShot /></Iris>}
      {frame >= END && <EndCard />}
    </AbsoluteFill>
  );
};
