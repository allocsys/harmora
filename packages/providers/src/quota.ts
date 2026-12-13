/** Thrown by `Quota.take` when so many requests already wait that another would only add to the line. */
export class QuotaBusyError extends Error {
  constructor() {
    super("too many requests waiting for a free slot");
    this.name = "QuotaBusyError";
  }
}

export interface QuotaOptions {
  /** Requests that may start within one window. */
  readonly requests: number;
  readonly windowMs: number;
  /** Requests allowed to wait for a slot; past it `take` fails at once. */
  readonly maxWaiting: number;
  /** Clock and timer, injectable so tests don't wait out the window. */
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** A sliding-window allowance of requests to one source, shared by everything that calls it. */
export interface Quota {
  /** Resolves when a request may start. */
  take(): Promise<void>;
}

export function createQuota(options: QuotaOptions): Quota {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const starts: number[] = [];
  let waiting = 0;
  return {
    async take() {
      for (;;) {
        const at = now();
        while (starts.length > 0 && at - starts[0]! >= options.windowMs) starts.shift();
        if (starts.length < options.requests) return void starts.push(at);
        if (waiting >= options.maxWaiting) throw new QuotaBusyError();
        waiting++;
        try {
          await sleep(options.windowMs - (at - starts[0]!));
        } finally {
          waiting--;
        }
      }
    },
  };
}

/**
 * A fetch that takes a slot of `quota` before every request to `host` (or one of
 * its subdomains), so requests made outside a provider count against the same limit.
 */
export function quotaFetch(doFetch: typeof fetch, quota: Quota, host: string): typeof fetch {
  return async (input, init) => {
    const raw = input instanceof Request ? input.url : String(input);
    let target: string | undefined;
    try {
      target = new URL(raw).hostname;
    } catch {
      target = undefined;
    }
    if (target === host || target?.endsWith(`.${host}`)) await quota.take();
    return doFetch(input, init);
  };
}

/** Deezer allows 50 requests per 5 seconds; stay under. */
export function createDeezerQuota(options: Pick<QuotaOptions, "now" | "sleep"> = {}): Quota {
  return createQuota({ requests: 45, windowMs: 5_000, maxWaiting: 60, ...options });
}
