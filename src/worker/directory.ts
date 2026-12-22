import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';

export interface ProjectEntry {
  id: string;
  name: string;
  openedAt: number;
  archived: boolean;
  tags: string[];
  /** When the owner put it in the trash, if they did. */
  trashedAt: number | null;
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
    for (const column of ["archived INTEGER NOT NULL DEFAULT 0", "tags TEXT NOT NULL DEFAULT '[]'", 'trashed_at INTEGER NOT NULL DEFAULT 0']) {
      try {
        this.sql.exec(`ALTER TABLE projects ADD COLUMN ${column}`);
      } catch {
        /* already there */
      }
    }
  }

  async setTrashed(id: string, trashed: boolean): Promise<void> {
    this.sql.exec('UPDATE projects SET trashed_at = ? WHERE id = ?', trashed ? Date.now() : 0, id);
  }

  /** This user's own labels for a project. */
  async setTags(id: string, tags: string[]): Promise<void> {
    this.sql.exec('UPDATE projects SET tags = ? WHERE id = ?', JSON.stringify(tags), id);
  }

  /** Move a project to or from this user's archive; it stays in the list but out of the way. */
  async setArchived(id: string, archived: boolean): Promise<void> {
    this.sql.exec('UPDATE projects SET archived = ? WHERE id = ?', archived ? 1 : 0, id);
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
      .exec<{ id: string; name: string; opened_at: number; archived: number; tags: string; trashed_at: number }>(
        'SELECT id, name, opened_at, archived, tags, trashed_at FROM projects ORDER BY opened_at DESC LIMIT 500',
      )
      .toArray()
      .map((row) => ({ id: row.id, name: row.name, openedAt: row.opened_at, archived: row.archived === 1, tags: JSON.parse(row.tags) as string[], trashedAt: row.trashed_at || null }));
  }

  async remove(id: string): Promise<void> {
    this.sql.exec('DELETE FROM projects WHERE id = ?', id);
  }
}
