import { useEffect, useState } from 'react';

/**
 * SSR/jsdom-safe media query hook. When `matchMedia` is missing (some jsdom
 * configurations) it keeps the desktop default (`false`) so tables and layout
 * remain deterministic in unit tests.
 */
export function useMediaQuery(query: string): boolean {
  const read = () => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia(query).matches;
  };
  const [matches, setMatches] = useState<boolean>(read);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, [query]);

  return matches;
}

/** Matches the Tailwind `md` breakpoint used by the ops views (768px). */
export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 767px)');
}
