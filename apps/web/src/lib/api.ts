/** Thin fetch wrapper. Cookies carry the session; no tokens or secrets live in frontend code. */
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch {
    throw new ApiError(0, "Can't reach the HoopIQ server. Check your connection and try again.", 'network');
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    const d = (data ?? {}) as { message?: string; error?: string; details?: unknown };
    throw new ApiError(res.status, d.message ?? `Request failed (${res.status})`, d.error, d.details);
  }
  return data as T;
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * GET with an on-device fallback: successful responses are cached in IndexedDB,
 * and when the network is unreachable the last cached copy is returned instead.
 * Used for data the app needs to open offline (user, teams, roster).
 */
export async function cachedGet<T>(path: string): Promise<T> {
  const { cacheGet, cachePut } = await import('./db.ts');
  try {
    const data = await api<T>(path);
    await cachePut(`GET ${path}`, data);
    return data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 0) {
      const hit = await cacheGet<T>(`GET ${path}`);
      if (hit !== undefined) return hit;
    }
    throw e;
  }
}
