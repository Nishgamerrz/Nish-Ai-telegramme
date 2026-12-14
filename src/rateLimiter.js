const WINDOW_MS = 60_000;
const MAX_BUCKETS = 4_000;

export function createUserRateLimiter({ maxPerMinute = 10, nowFn = Date.now } = {}) {
  const buckets = new Map();

  function check(userKey) {
    const key = String(userKey || "unknown");
    const now = nowFn();
    const recent = (buckets.get(key) || []).filter((ts) => now - ts < WINDOW_MS);

    if (recent.length >= maxPerMinute) {
      const retryAfterSeconds = Math.max(1, Math.ceil((recent[0] + WINDOW_MS - now) / 1000));
      buckets.set(key, recent);
      return { limited: true, retryAfterSeconds, remaining: 0 };
    }

    recent.push(now);
    buckets.set(key, recent);

    if (buckets.size > MAX_BUCKETS) {
      for (const [k, times] of buckets) {
        if (!times.some((ts) => now - ts < WINDOW_MS)) {
          buckets.delete(k);
        }
      }
      if (buckets.size > MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
    }

    return {
      limited: false,
      retryAfterSeconds: 0,
      remaining: Math.max(0, maxPerMinute - recent.length),
    };
  }

  return { check, clear() { buckets.clear(); } };
}

export function createConcurrencyLimiter({ maxConcurrent = 4 } = {}) {
  let active = 0;
  const waiting = [];

  async function run(task, { maxQueue = 32 } = {}) {
    if (active >= maxConcurrent) {
      if (waiting.length >= maxQueue) {
        const err = new Error("Bot is currently busy with other requests. Please try again in a few seconds.");
        err.code = "QUEUE_FULL";
        throw err;
      }
      await new Promise((resolve) => waiting.push(resolve));
    } else active += 1;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  }

  return {
    run,
    get activeCount() {
      return active;
    },
    get queuedCount() {
      return waiting.length;
    },
  };
}
