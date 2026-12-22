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
