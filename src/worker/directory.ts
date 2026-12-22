import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

export interface ProjectEntry {
  id: string;
  name: string;
  openedAt: number;
}

/**
 * One instance per signed-in user: the projects they created or opened, so the home page looks
 * the same on every device. It is only a list of links; the projects themselves live elsewhere.
 */
export class UserDirectory extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, opened_at INTEGER NOT NULL)',
    );
  }

  async touch(id: string, name: string): Promise<void> {
    this.sql.exec(
      `INSERT INTO projects (id, name, opened_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, opened_at = excluded.opened_at`,
      id,
      name,
      Date.now(),
    );
  }

  async list(): Promise<ProjectEntry[]> {
    return this.sql
      .exec<{ id: string; name: string; opened_at: number }>(
        'SELECT id, name, opened_at FROM projects ORDER BY opened_at DESC LIMIT 500',
      )
      .toArray()
      .map((row) => ({ id: row.id, name: row.name, openedAt: row.opened_at }));
  }

  async remove(id: string): Promise<void> {
    this.sql.exec('DELETE FROM projects WHERE id = ?', id);
  }
}
