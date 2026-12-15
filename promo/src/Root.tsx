import React from 'react';
import { Composition } from 'remotion';
import { Promo, PromoProps, TOTAL_FRAMES } from './Promo';
import { Loudr, LOUDR_FRAMES } from './Loudr';
import { Yoink, YOINK_FRAMES } from './Yoink';

const defaults: PromoProps = {
  // The two people in the chat. Left screen is `a`, right screen is `b`.
  a: { name: 'cupsey', country: 'United States', flag: 'us.svg', pot: 1_240_000 },
  b: { name: 'DV', country: 'United Kingdom', flag: 'gb.svg', pot: 3_310_000 },
  // What each earning message pays, in lamports (0.001 SOL, what the live site pays with about 1 SOL in the pool).
  reward: 1_000_000,
  url: 'usebanter.lol',
  // Set to false to use the still image (hero.png) instead of the clip (hero.mp4) on the ending.
  heroVideo: true,
};

export const Root: React.FC = () => (
  <>
  <Composition
    id="Yoink"
    component={Yoink}
    durationInFrames={YOINK_FRAMES}
    fps={30}
    width={1920}
    height={1080}
  />
  <Composition
    id="Loudr"
    component={Loudr}
    durationInFrames={LOUDR_FRAMES}
    fps={30}
    width={1920}
    height={1080}
  />
  <Composition
    id="Promo"
    component={Promo}
    durationInFrames={TOTAL_FRAMES}
    fps={30}
    width={1920}
    height={1080}
    defaultProps={defaults}
  />
  </>
);
