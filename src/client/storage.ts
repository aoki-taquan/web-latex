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

export interface User {
  name: string;
  color: string;
}

const COLORS = ['#d9480f', '#1971c2', '#2f9e44', '#9c36b5', '#c2255c', '#0c8599', '#e67700', '#5f3dc4'];

export function getUser(): User {
  let user = store.get<User | null>('wl:user', null);
  if (!user?.name || !user.color) {
    user = {
      name: `ゲスト${Math.floor(100 + Math.random() * 900)}`,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    };
    store.set('wl:user', user);
  }
  return user;
}

export function setUserName(name: string): void {
  store.set('wl:user', { ...getUser(), name });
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
