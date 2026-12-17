import { useId } from 'react';
import '@fontsource/exo-2/600.css';
import '@fontsource/exo-2/700.css';

/**
 * HoopIQ mark: vector redraw of the supplied logo (assets/brand/hoopiq-logo-original.png).
 * Silver gradient on dark backgrounds; solid charcoal in light mode (see .logo-mark in app.css).
 * The gaps between peak, ball, and swoosh are true transparency (masks), so it works on any background.
 */
const SWOOSH = 'M205 556 C420 482 760 375 900 318 C1010 272 1060 222 1052 176 C1042 122 930 93 790 86 C905 104 996 140 996 181 C996 216 952 252 882 287 C742 352 432 462 205 556 Z';

export function LogoMark({ size = 32 }: { size?: number }) {
  // `size` is the height; the mark is ~1.75:1.
  // IDs are unique per instance: a copy hidden with display:none (e.g. the sidebar on iPhone) would
  // otherwise own the shared gradient/masks and blank every other copy.
  const u = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const id = (n: string) => `hq-${n}-${u}`;
  return (
    <svg className="logo-mark" viewBox="30 15 1040 595" height={size} width={Math.round((size * 1040) / 595)} aria-hidden="true">
      <defs>
        <linearGradient id={id('grad')} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#F7F7F9" />
          <stop offset="1" stopColor="#A7A7AE" />
        </linearGradient>
        <path id={id('swoosh')} d={SWOOSH} />
        <mask id={id('peak-cut')} maskUnits="userSpaceOnUse" x="0" y="0" width="1100" height="620">
          <rect width="1100" height="620" fill="#fff" />
          <circle cx="795" cy="340" r="212" fill="#000" />
          <use href={`#${id('swoosh')}`} fill="#000" stroke="#000" strokeWidth="36" strokeLinejoin="round" />
        </mask>
        <mask id={id('ball-cut')} maskUnits="userSpaceOnUse" x="0" y="0" width="1100" height="620">
          <rect width="1100" height="620" fill="#fff" />
          <g fill="none" stroke="#000" strokeWidth="17" transform="rotate(-28 795 340)">
            <path d="M605 340 H985" />
            <path d="M795 150 V530" />
            <path d="M672 190 C735 270 735 410 672 490" />
            <path d="M918 190 C855 270 855 410 918 490" />
          </g>
          <use href={`#${id('swoosh')}`} fill="#000" stroke="#000" strokeWidth="36" strokeLinejoin="round" />
        </mask>
      </defs>
      <g className="logo-fill" fill={`url(#${id('grad')})`}>
        <path mask={`url(#${id('peak-cut')})`} d="M40 600 L392 52 Q412 25 446 25 L602 25 L676 146 L580 262 L497 150 L272 500 Z" />
        <circle mask={`url(#${id('ball-cut')})`} cx="795" cy="340" r="190" />
        <use href={`#${id('swoosh')}`} />
      </g>
    </svg>
  );
}

export function Wordmark({ size = 20 }: { size?: number }) {
  return (
    <span className="wordmark" style={{ fontSize: size }}>
      Hoop<span className="wordmark-iq">IQ</span>
    </span>
  );
}

export const TAGLINE = 'TRACK • ANALYZE • IMPROVE';

/** Sidebar lockup: mark + wordmark + tagline. */
export function Brand() {
  return (
    <div className="brand">
      <LogoMark size={30} />
      <div>
        <Wordmark size={21} />
        <div className="brand-tag">{TAGLINE}</div>
      </div>
    </div>
  );
}

/** Full stacked lockup for sign-in and splash screens, mirroring the supplied logo. */
export function BrandHero({ markSize = 84 }: { markSize?: number }) {
  return (
    <div className="brand-hero">
      <LogoMark size={markSize} />
      <Wordmark size={Math.round(markSize * 0.5)} />
      <div className="brand-hero-tag">{TAGLINE}</div>
    </div>
  );
}
