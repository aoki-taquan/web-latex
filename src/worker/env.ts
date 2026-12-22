import type { LatexCompiler } from './compiler';
import type { ProjectRoom } from './room';

export interface Env {
  ASSETS: Fetcher;
  ROOM: DurableObjectNamespace<ProjectRoom>;
  COMPILER: DurableObjectNamespace<LatexCompiler>;
  /** Upper bound for one compile, seconds. */
  COMPILE_TIMEOUT_SEC?: string;
  /** Dev only: talk to a compile server at this URL instead of starting a container. */
  COMPILER_URL?: string;
  /** Optional shared password protecting the whole API (set with `wrangler secret put`). */
  ACCESS_PASSWORD?: string;
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}
