/** localStorage wrapper that never throws (private mode, quota, disabled storage). */
export const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore */
    }
  },
};

/** The signed-in person, as Cloudflare Access reported them. */
export interface User {
  id: string;
  name: string;
  email: string;
}

const COLORS = ['#d9480f', '#1971c2', '#2f9e44', '#9c36b5', '#c2255c', '#0c8599', '#e67700', '#5f3dc4'];

/** Cursor colour derived from the account, so a person looks the same on every device. */
export function colorFor(user: User): string {
  let hash = 0;
  for (const ch of user.id || user.email || user.name) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return COLORS[hash % COLORS.length];
}

export interface RecentProject {
  id: string;
  name: string;
  openedAt: number;
}

export function recentProjects(): RecentProject[] {
  return store.get<RecentProject[]>('wl:recent', []).sort((a, b) => b.openedAt - a.openedAt);
}

/** There are no accounts: the list of "my projects" is simply what this browser has opened. */
export function rememberProject(id: string, name: string): void {
  const list = recentProjects().filter((p) => p.id !== id);
  list.unshift({ id, name, openedAt: Date.now() });
  store.set('wl:recent', list.slice(0, 100));
}

export function forgetProject(id: string): void {
  store.set('wl:recent', recentProjects().filter((p) => p.id !== id));
}
