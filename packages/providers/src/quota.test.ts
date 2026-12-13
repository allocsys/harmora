import assert from "node:assert/strict";
import { test } from "node:test";
import { QuotaBusyError, createDeezerProvider, createQuota, quotaFetch } from "./index.ts";

function clocked() {
  const clock = { time: 0 };
  return {
    clock,
    now: () => clock.time,
    sleep: async (ms: number) => {
      clock.time += ms;
    },
  };
}

test("a quota lets its requests through, then waits for the window to pass", async () => {
  const { clock, now, sleep } = clocked();
  const quota = createQuota({ requests: 2, windowMs: 1000, maxWaiting: 5, now, sleep });
  await quota.take();
  await quota.take();
  assert.equal(clock.time, 0);
  await quota.take();
  assert.equal(clock.time, 1000);
});

test("a quota refuses at once when too many already wait", async () => {
  const { now } = clocked();
  const quota = createQuota({ requests: 1, windowMs: 1000, maxWaiting: 1, now, sleep: () => new Promise(() => {}) });
  await quota.take();
  void quota.take(); // waits for good
  await assert.rejects(quota.take(), QuotaBusyError);
});

test("quotaFetch takes a slot for the host and its subdomains only", async () => {
  let taken = 0;
  const sent: string[] = [];
  const base = (async (input: string | URL | Request) => {
    sent.push(String(input instanceof Request ? input.url : input));
    return new Response("{}");
  }) as typeof fetch;
  const wrapped = quotaFetch(base, { take: async () => void taken++ }, "deezer.com");
  await wrapped("https://api.deezer.com/track/1");
  await wrapped("https://deezer.com/track/1");
  assert.equal(taken, 2);
  await wrapped("https://www.youtube.com/oembed");
  await wrapped("https://notdeezer.com/x");
  await wrapped("https://evil.example/?u=api.deezer.com");
  assert.equal(taken, 2);
  assert.equal(sent.length, 5);
});

test("requests made through quotaFetch use up the allowance the provider shares", async () => {
  const { now, sleep, clock } = clocked();
  const quota = createQuota({ requests: 3, windowMs: 5000, maxWaiting: 10, now, sleep });
  const fake = (async () => new Response(JSON.stringify({ data: [] }))) as typeof fetch;
  const provider = createDeezerProvider({ fetch: fake, quota });
  const outside = quotaFetch(fake, quota, "deezer.com");
  await outside("https://api.deezer.com/track/1");
  await outside("https://api.deezer.com/track/2");
  await provider.search!("a", 1);
  assert.equal(clock.time, 0);
  // The allowance is spent: the provider's next call has to wait the window out.
  await provider.search!("b", 1);
  assert.equal(clock.time, 5000);
});
