import { Container } from '@cloudflare/containers';
import type { Env } from './env';

/**
 * One container instance per project. It keeps the project's build directory between compiles
 * (so latexmk only reruns what changed) and goes to sleep after a period without compiles.
 */
export class LatexCompiler extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = '15m';
  // Deliberately open: packages that download resources or shell out (minted, \write18 + curl ...) work.
  enableInternet = true;

  override async fetch(request: Request): Promise<Response> {
    // The TeX Live image is large, so a cold start can take much longer than the library defaults.
    await this.startAndWaitForPorts({
      ports: 8080,
      cancellationOptions: { instanceGetTimeoutMS: 90_000, portReadyTimeoutMS: 180_000 },
    });
    return this.containerFetch(request, 8080);
  }

  /** True when the sandbox is up, i.e. the build directory of the last compile still exists. */
  async isAwake(): Promise<boolean> {
    return this.ctx.container?.running ?? false;
  }

  override onError(error: unknown): void {
    console.error('compiler container error', error);
  }
}
