/** HoopIQ geometric basketball mark. Uses the accent color so it adapts to light and dark themes. */
export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} fill="none" stroke="var(--accent)" strokeWidth={4} strokeLinecap="round" aria-hidden="true">
      <circle cx="32" cy="32" r="24" />
      <path d="M32 8v48M8 32h48" />
      <path d="M15.5 14.5C22 19.5 25.5 25.5 25.5 32s-3.5 12.5-10 17.5M48.5 14.5C42 19.5 38.5 25.5 38.5 32s3.5 12.5 10 17.5" />
    </svg>
  );
}

export function Brand({ size = 32 }: { size?: number }) {
  return (
    <div className="brand">
      <LogoMark size={size} />
      <div>
        <div className="brand-name">HoopIQ</div>
        <div className="brand-tag">TRACK. ANALYZE. IMPROVE.</div>
      </div>
    </div>
  );
}
