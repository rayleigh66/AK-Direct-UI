import { useCallback, useEffect, useRef, useState } from 'react';

export interface AsyncDataState<T> {
  data: T | null;
  loading: boolean;
  error: unknown;
  /** Re-run the loader; keeps the previous data visible while refreshing. */
  reload: () => void;
  /** Replace the current data locally (e.g. after a mutation). */
  setData: React.Dispatch<React.SetStateAction<T | null>>;
  /** Set an error locally. */
  setError: React.Dispatch<React.SetStateAction<unknown>>;
}

/**
 * Small data-loading hook for the ops views: resolves a loader whenever its
 * dependency list (or `reloadGeneration`) changes, ignores stale responses and
 * keeps previous data visible while a refresh is in flight.
 */
export function useAsyncData<T>(
  loader: () => Promise<T>,
  deps: React.DependencyList,
  options: { enabled?: boolean; initial?: T | null } = {}
): AsyncDataState<T> {
  const { enabled = true, initial = null } = options;
  const [data, setData] = useState<T | null>(initial);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<unknown>(null);
  const [generation, setGeneration] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const reload = useCallback(() => setGeneration(value => value + 1), []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loaderRef
      .current()
      .then(result => {
        if (cancelled) return;
        setData(result);
      })
      .catch(err => {
        if (cancelled) return;
        setError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, generation, ...deps]);

  return { data, loading, error, reload, setData, setError };
}

/** Debounced value helper for search inputs. */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
