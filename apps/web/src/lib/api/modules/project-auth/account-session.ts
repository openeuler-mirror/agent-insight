import { sessionExpiredEvent } from '../../../shared/errors/api-request';

const inputs = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;

// Polls and tab switches only check the server deadline. A different tab may have extended it.
export function monitorAccountSession(
  events: EventTarget, onExpired: () => void, transport: typeof fetch = fetch, account = true,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  let pendingActivity = false;
  let nextActivity = 0;
  let throttle = 30_000;

  function stop() {
    controller.abort();
    clearTimeout(timer);
  }

  function expire() {
    if (signal.aborted) return;
    stop();
    onExpired();
  }

  function schedule(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(() => void check(), Math.min(Math.max(ms, 100), 2_147_483_647));
  }

  async function check(renew = false) {
    if (signal.aborted || !account) return;
    if (checking) {
      if (renew) pendingActivity = true;
      return;
    }
    checking = true;
    try {
      const response = await transport('/v1/auth/session', {
        method: renew ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (signal.aborted) return;
      if (response.status === 204) {
        account = false;
        clearTimeout(timer);
        return;
      }
      const data = await response.json();
      if (signal.aborted) return;
      if (response.status === 401 && data?.code === 'AUTH_REQUIRED') return expire();
      if (response.ok && Number.isFinite(data?.remainingMs) && Number.isFinite(data?.idleSeconds)) {
        throttle = Math.min(30_000, data.idleSeconds * 100);
        schedule(data.remainingMs);
        return;
      }
    } catch {
      // Offline, timeout and service failures are not evidence of a signed-out user.
    } finally {
      checking = false;
      if (pendingActivity && !signal.aborted) {
        pendingActivity = false;
        void check(true);
      }
    }
    if (!signal.aborted) schedule(30_000);
  }

  function activity(event: Pick<Event, 'isTrusted'>) {
    if (!event.isTrusted || Date.now() < nextActivity) return;
    nextActivity = Date.now() + throttle;
    void check(true);
  }

  events.addEventListener(sessionExpiredEvent, expire, { signal });
  if (account) {
    for (const input of inputs) events.addEventListener(input, activity, { capture: true, passive: true, signal });
    events.addEventListener('pageshow', event => {
      if ((event as PageTransitionEvent).persisted) void check();
    }, { signal });
    events.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void check();
    }, { signal });
    void check();
  }
  return { stop, check, activity };
}
