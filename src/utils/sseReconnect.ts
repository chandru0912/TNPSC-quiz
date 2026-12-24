export type ResilientSseStatus = 'connecting' | 'connected' | 'reconnecting' | 'polling';

export interface ResilientSseOptions {
  url: string;
  events?: Record<string, (ev: MessageEvent) => void>;
  maxReconnectAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldReconnect?: () => boolean;
  onStatusChange?: (status: ResilientSseStatus) => void;
  onMaxRetriesExceeded?: () => void;
}

/**
 * Computes exponential backoff with +/-20% jitter so reconnecting dashboards
 * do not synchronize into tight thundering-herd retry loops.
 */
export function computeBackoffWithJitter(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = exp * (0.8 + Math.random() * 0.4);
  return Math.round(Math.min(maxDelayMs, jitter));
}

/**
 * Manages an EventSource stream with bounded exponential backoff, jitter,
 * and automatic pause while the browser tab is hidden.
 */
export function createResilientSseConnection(options: ResilientSseOptions): { close: () => void; reconnectNow: () => void } {
  const {
    url,
    events = {},
    maxReconnectAttempts = 4,
    baseDelayMs = 3000,
    maxDelayMs = 45000,
    shouldReconnect = () => true,
    onStatusChange,
    onMaxRetriesExceeded,
  } = options;

  if (typeof EventSource === 'undefined') {
    onStatusChange?.('polling');
    return { close: () => {}, reconnectNow: () => {} };
  }

  let es: EventSource | null = null;
  let timerId: number | null = null;
  let attempts = 0;
  let closed = false;

  const clearTimer = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const closeCurrentStream = () => {
    if (es) {
      es.close();
      es = null;
    }
  };

  const scheduleReconnect = () => {
    if (closed || timerId !== null) return;
    if (!shouldReconnect()) {
      onStatusChange?.('polling');
      return;
    }

    attempts += 1;
    if (attempts > maxReconnectAttempts) {
      onStatusChange?.('polling');
      onMaxRetriesExceeded?.();
      return;
    }

    onStatusChange?.('reconnecting');
    const delay = computeBackoffWithJitter(attempts, baseDelayMs, maxDelayMs);
    timerId = window.setTimeout(() => {
      timerId = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (closed) return;
    clearTimer();
    closeCurrentStream();

    if (!shouldReconnect()) {
      onStatusChange?.('polling');
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      onStatusChange?.('polling');
      return;
    }

    onStatusChange?.(attempts > 0 ? 'reconnecting' : 'connecting');

    try {
      const stream = new EventSource(url);
      es = stream;

      stream.addEventListener('connected', (ev: MessageEvent) => {
        if (closed) return;
        attempts = 0;
        onStatusChange?.('connected');
        events.connected?.(ev);
      });

      for (const [eventName, handler] of Object.entries(events)) {
        if (eventName === 'connected') continue;
        stream.addEventListener(eventName, (ev: MessageEvent) => {
          if (!closed) handler(ev);
        });
      }

      stream.onerror = () => {
        closeCurrentStream();
        if (!closed) {
          scheduleReconnect();
        }
      };
    } catch {
      onStatusChange?.('polling');
    }
  };

  const handleVisibilityChange = () => {
    if (closed) return;
    if (document.visibilityState === 'hidden') {
      clearTimer();
      closeCurrentStream();
      return;
    }
    if (!es && shouldReconnect() && attempts <= maxReconnectAttempts) {
      connect();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  connect();

  return {
    close: () => {
      closed = true;
      clearTimer();
      closeCurrentStream();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    },
    reconnectNow: () => {
      if (closed) return;
      attempts = 0;
      connect();
    },
  };
}
