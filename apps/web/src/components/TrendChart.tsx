import { useEffect, useId, useMemo, useRef, useState } from 'react';

/**
 * Game-by-game line chart (one or two series on one axis).
 * - 2px lines, 8px markers with a 2px surface ring, hairline solid grid.
 * - Crosshair snaps to the nearest game; tooltip lists every series' value.
 * - Two series: legend + direct labels at the line ends (identity is never color alone).
 * - "Table" toggle shows the same numbers as a table (accessible + print friendly).
 * Series colors come from --series-1 / --series-2 (validated for color-vision deficiency on both themes).
 */
export interface TrendPoint { label: string; sublabel?: string }
export interface TrendSeries { name: string; values: (number | null)[] }

interface Props {
  title: string;
  points: TrendPoint[];
  series: TrendSeries[];
  /** Optional dashed reference line, e.g. a season average. */
  reference?: { label: string; value: number };
  format?: (v: number) => string;
  height?: number;
  /** Draw at a fixed width (scaled to fit). Used by printable reports, where the on-screen width doesn't apply. */
  fixedWidth?: number;
}

const BASE_PAD = { top: 16, right: 20, bottom: 28, left: 36 };
const clip = (s: string, n = 14) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function niceMax(v: number) {
  if (v <= 0) return 4;
  const pow = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= v) return m * pow;
  return 10 * pow;
}

export function TrendChart({ title, points, series, reference, format = (v) => String(Math.round(v * 10) / 10), height = 220, fixedWidth }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [measured, setWidth] = useState(600);
  const width = fixedWidth ?? measured;
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const id = useId();

  useEffect(() => {
    const el = wrap.current;
    if (!el || fixedWidth) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(260, Math.floor(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fixedWidth]);

  const max = useMemo(() => niceMax(Math.max(0, reference?.value ?? 0, ...series.flatMap((s) => s.values.filter((v): v is number => v != null)))), [series, reference]);
  const n = points.length;
  // Room on the right for direct end labels / the reference label, sized to the text.
  const endText = [...(series.length > 1 ? series.map((s) => clip(s.name)) : []), ...(reference ? [`${reference.label} ${format(reference.value)}`] : [])];
  const PAD = { ...BASE_PAD, right: Math.min(130, BASE_PAD.right + Math.max(0, ...endText.map((t) => t.length * 6.6))) };
  const innerW = width - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i * innerW) / (n - 1));
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const ticks = [0, max / 4, max / 2, (3 * max) / 4, max];
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(innerW / 64))));

  // Direct end labels sit at each line's last value, nudged apart so they never overlap.
  const endLabels = (() => {
    if (series.length < 2) return [];
    const items = series.map((s, si) => {
      let last = -1;
      s.values.forEach((v, i) => { if (v != null) last = i; });
      return last < 0 ? null : { si, x: x(last) + 9, y: y(s.values[last]!) + 4 };
    }).filter((v): v is { si: number; x: number; y: number } => v !== null).sort((a, b) => a.y - b.y);
    for (let i = 1; i < items.length; i++) if (items[i]!.y - items[i - 1]!.y < 13) items[i]!.y = items[i - 1]!.y + 13;
    return items;
  })();

  if (n === 0) return <p className="muted" style={{ margin: 0 }}>No completed games yet.</p>;

  const pick = (clientX: number) => {
    const r = wrap.current!.getBoundingClientRect();
    const px = ((clientX - r.left) * width) / r.width; // the SVG scales with its container (e.g. when printing)
    const i = n <= 1 ? 0 : Math.round(((px - PAD.left) / innerW) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };

  return (
    <figure className="chart" aria-labelledby={`${id}-t`}>
      <figcaption className="chart-head">
        <span id={`${id}-t`} className="chart-title">{title}</span>
        {series.length > 1 && (
          <span className="chart-legend" aria-hidden="true">
            {series.map((s, i) => <span key={s.name}><i className={`key key-${i + 1}`} />{s.name}</span>)}
          </span>
        )}
        <button type="button" className="btn btn-ghost btn-sm no-print" aria-pressed={table} onClick={() => setTable((t) => !t)}>{table ? 'Chart' : 'Table'}</button>
      </figcaption>
      {table ? (
        <div className="table-wrap">
          <table className="box">
            <thead><tr><th>Game</th>{series.map((s) => <th key={s.name}>{s.name}</th>)}</tr></thead>
            <tbody>{points.map((p, i) => (
              <tr key={i}><td>{p.label}{p.sublabel ? <span className="subtle"> · {p.sublabel}</span> : null}</td>{series.map((s) => <td key={s.name}>{s.values[i] == null ? '—' : format(s.values[i]!)}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <div ref={wrap} className="chart-plot"
          onPointerMove={(e) => pick(e.clientX)} onPointerDown={(e) => pick(e.clientX)} onPointerLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 'auto' }} role="img" aria-label={`${title}: ${series.map((s) => `${s.name} ${s.values.map((v) => (v == null ? 'none' : format(v))).join(', ')}`).join('; ')}`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className="grid-line" />
                <text x={PAD.left - 8} y={y(t)} className="axis-text" textAnchor="end" dominantBaseline="middle">{format(t)}</text>
              </g>
            ))}
            {points.map((p, i) => (i % labelEvery === 0 || i === n - 1) && (
              <text key={i} x={x(i)} y={height - 8} className="axis-text" textAnchor="middle">{p.label}</text>
            ))}
            {reference && (
              <g>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(reference.value)} y2={y(reference.value)} className="ref-line" />
                <text x={width - PAD.right + 4} y={y(reference.value)} className="axis-text" dominantBaseline="middle">{reference.label} {format(reference.value)}</text>
              </g>
            )}
            {hover != null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + innerH} className="crosshair" />}
            {series.map((s, si) => {
              const segs: string[] = [];
              let d = '';
              s.values.forEach((v, i) => {
                if (v == null) { if (d) segs.push(d); d = ''; return; }
                d += `${d ? 'L' : 'M'}${x(i)},${y(v)}`;
              });
              if (d) segs.push(d);
              return (
                <g key={s.name} className={`series series-${si + 1}`}>
                  {segs.map((p, k) => <path key={k} d={p} className="series-line" />)}
                  {s.values.map((v, i) => v != null && (n <= 24 || hover === i) && (
                    <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 5 : 4} className="series-dot" />
                  ))}
                  {endLabels.filter((l) => l.si === si).map((l) => <text key="end" x={l.x} y={l.y} className="end-label">{clip(s.name)}</text>)}
                </g>
              );
            })}
          </svg>
          {hover != null && (
            <div className="chart-tip" style={{ left: Math.min(Math.max(x(hover), 90), width - 90), top: 4 }} role="status">
              <div className="tip-title">{points[hover]!.label}{points[hover]!.sublabel ? ` · ${points[hover]!.sublabel}` : ''}</div>
              {series.map((s, si) => (
                <div key={s.name} className="tip-row"><i className={`key key-${si + 1}`} />{s.name}<b>{s.values[hover] == null ? '—' : format(s.values[hover]!)}</b></div>
              ))}
            </div>
          )}
        </div>
      )}
    </figure>
  );
}
