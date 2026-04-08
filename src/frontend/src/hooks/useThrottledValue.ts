import { useEffect, useRef, useState } from "react";

/**
 * Returns a throttled version of `value` that updates at most once per `delayMs`.
 * The latest value is always emitted after the delay elapses.
 */
export function useThrottledValue<T>(value: T, delayMs: number): T {
  const [throttled, setThrottled] = useState<T>(value);
  const lastUpdated = useRef<number>(0);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestValue = useRef<T>(value);

  latestValue.current = value;

  useEffect(() => {
    const now = Date.now();
    const elapsed = now - lastUpdated.current;

    if (elapsed >= delayMs) {
      // Enough time has passed — update immediately
      lastUpdated.current = now;
      setThrottled(value);
    } else {
      // Schedule an update for the remainder of the delay
      if (pendingTimer.current !== null) {
        clearTimeout(pendingTimer.current);
      }
      pendingTimer.current = setTimeout(() => {
        lastUpdated.current = Date.now();
        setThrottled(latestValue.current);
        pendingTimer.current = null;
      }, delayMs - elapsed);
    }

    return () => {
      if (pendingTimer.current !== null) {
        clearTimeout(pendingTimer.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, delayMs]);

  return throttled;
}
