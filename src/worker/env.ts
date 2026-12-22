import type { LatexCompiler } from './compiler';
import type { ProjectRoom } from './room';
import type { UserDirectory } from './directory';

export interface Env {
  ASSETS: Fetcher;
  ROOM: DurableObjectNamespace<ProjectRoom>;
  COMPILER: DurableObjectNamespace<LatexCompiler>;
  USERS: DurableObjectNamespace<UserDirectory>;
  /** Upper bound for one compile, seconds. */
  COMPILE_TIMEOUT_SEC?: string;
  /** Dev only: talk to a compile server at this URL instead of starting a container. */
  COMPILER_URL?: string;
  /** Cloudflare Zero Trust team: "myteam" or "myteam.cloudflareaccess.com". */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application protecting this Worker. */
  ACCESS_AUD?: string;
  /** Dev only: "true" skips Access entirely. Never set this on a deployed Worker. */
  AUTH_DISABLED?: string;
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}
