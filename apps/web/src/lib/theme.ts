export type Theme = 'dark' | 'light';
export const getTheme = (): Theme => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
export function setTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0B0B0E' : '#F5F5F7');
  localStorage.setItem('hoopiq.theme', t);
}
