import { buildApp } from '../src/app.ts';
import { TEST_DB } from './global-setup.ts';

export type App = Awaited<ReturnType<typeof buildApp>>;

export async function makeApp() {
  return buildApp({ databaseUrl: TEST_DB, logLevel: 'silent', cookieSecure: false });
}

let counter = 0;
/** Registers a fresh user and returns a request helper carrying their session cookie. */
export async function makeClient(app: App) {
  const email = `coach${Date.now()}_${counter++}@example.test`;
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password: 'correct horse battery', displayName: 'Coach' } });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === 'hoopiq_session')!;
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const r = await app.inject({ method, url: `/api${url}`, payload: payload as object, cookies: { hoopiq_session: cookie.value } });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  return { email, call, user: JSON.parse(res.body).user as { id: string } };
}

export async function makeTeam(client: Awaited<ReturnType<typeof makeClient>>, name = 'Eagles') {
  const r = await client.call('POST', '/teams', { name, seasonName: '2026–27' });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.team as { id: string; currentSeasonId: string };
}
