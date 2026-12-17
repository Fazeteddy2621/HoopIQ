import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../lib/api.ts';
import { formatTime } from '../lib/videos.ts';
import { LogoMark } from '../components/Logo.tsx';
import { Icon } from '../components/Icon.tsx';

interface PublicShare {
  title: string; kind: 'clip' | 'folder'; teamName: string; status: 'queued' | 'rendering' | 'ready' | 'failed'; progress: number;
  error: string | null; expiresAt: string; durationMs: number; chapters: { title: string; startMs: number; endMs: number }[];
}

/** What someone opening a share link sees. No account, no app chrome, nothing but the shared clips. */
export function SharePage() {
  const { token = '' } = useParams();
  const ref = useRef<HTMLVideoElement>(null);
  const [now, setNow] = useState(0);
  const q = useQuery({
    queryKey: ['public-share', token],
    queryFn: () => api<{ share: PublicShare }>(`/public/shares/${encodeURIComponent(token)}`).then((r) => r.share),
    retry: false,
    refetchInterval: (s) => (s.state.data && (s.state.data.status === 'queued' || s.state.data.status === 'rendering') ? 2000 : false),
  });
  useEffect(() => {
    const m = document.createElement('meta');
    m.name = 'robots';
    m.content = 'noindex, nofollow';
    document.head.appendChild(m);
    return () => m.remove();
  }, []);
  useEffect(() => { if (q.data) document.title = `${q.data.title} · HoopIQ`; }, [q.data]);
  const s = q.data;
  const video = `/api/public/shares/${encodeURIComponent(token)}/video`;
  const gone = q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 400);

  return (
    <div className="share-page">
      <header className="share-head"><LogoMark size={32} /><span>HoopIQ</span></header>
      <main className="share-main">
        {q.isPending && <p className="muted">Loading…</p>}
        {q.error && (
          <div className="empty" data-testid="share-gone">
            <h1 style={{ fontSize: 22 }}>{gone ? 'This link is not available' : 'Could not load this link'}</h1>
            <p className="muted">{gone ? 'It may have expired or been turned off by the coach. Ask them for a new link.' : errorMessage(q.error)}</p>
          </div>
        )}
        {s && (
          <>
            <div className="eyebrow">{s.teamName}</div>
            <h1 style={{ margin: '2px 0 12px', overflowWrap: 'anywhere' }}>{s.title}</h1>
            {s.status === 'failed' && <div className="alert alert-error" role="alert">{s.error}</div>}
            {(s.status === 'queued' || s.status === 'rendering') && (
              <div className="card" data-testid="share-wait">
                <p style={{ marginTop: 0 }}>The video is being prepared. This page updates by itself.</p>
                <div className="progress" role="progressbar" aria-label="Preparing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.progress * 100)}>
                  <div style={{ width: `${Math.round(s.progress * 100)}%` }} />
                </div>
              </div>
            )}
            {s.status === 'ready' && (
              <>
                <div className="video-stage">
                  <video ref={ref} src={video} controls playsInline preload="metadata" data-testid="share-video" aria-label={s.title}
                    onTimeUpdate={(e) => setNow(e.currentTarget.currentTime * 1000)} />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0', flexWrap: 'wrap' }}>
                  <span className="subtle">{s.chapters.length} clip{s.chapters.length === 1 ? '' : 's'} · {formatTime(s.durationMs)} · Link expires {new Date(s.expiresAt).toLocaleDateString()}</span>
                  <a className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} href={`${video}?download=1`} download><Icon name="download" /> Download</a>
                </div>
                {s.chapters.length > 1 && (
                  <ol className="list" data-testid="share-chapters">
                    {s.chapters.map((c, i) => (
                      <li key={i}>
                        <button className="list-row" style={{ width: '100%', background: 'none', border: 0, color: 'inherit', textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
                          aria-current={now >= c.startMs && now < c.endMs ? 'true' : undefined}
                          onClick={() => { if (ref.current) { ref.current.currentTime = c.startMs / 1000; void ref.current.play().catch(() => {}); } }}>
                          <span className="num subtle" style={{ width: 52 }}>{formatTime(c.startMs)}</span>
                          <strong style={{ flex: 1 }}>{c.title}</strong>
                          <span className="num subtle">{formatTime(c.endMs - c.startMs)}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
