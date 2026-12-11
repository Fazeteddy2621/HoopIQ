/** All configuration comes from environment variables (see .env.example). Secrets never reach the frontend. */
function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export const config = {
  port: Number(env('PORT', '3001')),
  host: env('HOST', '0.0.0.0'),
  databaseUrl: env('DATABASE_URL', 'postgres://hoopiq:hoopiq@localhost:5432/hoopiq'),
  /** Comma-separated allowed origins for the web app (dev). In production serve web + API from one origin. */
  corsOrigins: env('CORS_ORIGINS', 'http://localhost:5173').split(',').map((s) => s.trim()),
  cookieSecure: env('COOKIE_SECURE', process.env.NODE_ENV === 'production' ? 'true' : 'false') === 'true',
  sessionDays: Number(env('SESSION_DAYS', '30')),
  logLevel: env('LOG_LEVEL', 'info'),
  /** Max sign-in / sign-up attempts per IP per minute (brute-force protection). */
  authRateLimit: Number(env('AUTH_RATE_LIMIT_PER_MIN', '10')),
};
