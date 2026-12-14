function waitMs(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createPollingRunner({
  telegram,
  botHandler,
  logger,
  pollTimeoutSec = 25,
}) {
  let abortController = null;
  let loopPromise = null;
  const inFlightUpdates = new Set();

  async function start() {
    if (loopPromise) return;
    abortController = new AbortController();
    const signal = abortController.signal;

    // Ensure no webhook blocks getUpdates
    await telegram.deleteWebhook({ dropPendingUpdates: false }, { signal });

    let offset = 0;
    let consecutiveErrors = 0;

    loopPromise = (async () => {
      logger?.info("Telegram long-polling started", { pollTimeoutSec });
      while (!signal.aborted) {
        try {
          if (inFlightUpdates.size >= 32) { await Promise.race(inFlightUpdates); continue; }
          const updates = await telegram.getUpdates(
            { offset, timeout: pollTimeoutSec },
            { signal }
          );
          consecutiveErrors = 0;

          if (Array.isArray(updates) && updates.length > 0) {
            for (const update of updates) {
              if (typeof update?.update_id === "number" && update.update_id >= offset) {
                offset = update.update_id + 1;
              }
              const p = Promise.resolve(botHandler.handleUpdate(update))
                .catch((err) => {
                  logger?.error("Error handling polled update", { status:Number(err?.status) || 0 });
                })
                .finally(() => {
                  inFlightUpdates.delete(p);
                });
              inFlightUpdates.add(p);
            }
          }
        } catch (err) {
          if (signal.aborted) break;
          consecutiveErrors += 1;
          const backoffMs = Math.min(30_000, 1_000 * 2 ** Math.min(consecutiveErrors, 5));
          logger?.warn("Telegram getUpdates failed; backing off", {
            attempt: consecutiveErrors,
            backoffMs,
            status: Number(err?.status) || 0,
          });
          await waitMs(backoffMs, signal);
        }
      }
      logger?.info("Telegram long-polling loop stopped");
    })();
  }

  async function stop({ drainTimeoutMs = 15_000 } = {}) {
    if (abortController && !abortController.signal.aborted) {
      abortController.abort(new Error("Shutting down"));
    }
    if (loopPromise) {
      await loopPromise.catch(() => {});
      loopPromise = null;
    }
    if (inFlightUpdates.size > 0) {
      let timer;
      try {
        await Promise.race([
          Promise.allSettled([...inFlightUpdates]),
          new Promise(resolve => { timer = setTimeout(resolve, drainTimeoutMs); }),
        ]);
      } finally { clearTimeout(timer); }
    }
  }

  return {
    start,
    stop,
  };
}
