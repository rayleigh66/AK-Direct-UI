import { useCallback, useEffect, useState } from 'react';
import { getSessionState, type MfaStateDto } from '../../../auth/api';

/**
 * Loads the signed-in account's P09 MFA state (`GET /api/auth/session`) so the
 * account settings / security views can show 2FA status and the correct
 * 12-vs-15 password policy. Read-only GET: does not extend the idle session.
 */
export function useMyMfaState(): {
  mfa: MfaStateDto | null;
  loading: boolean;
  setMfa: React.Dispatch<React.SetStateAction<MfaStateDto | null>>;
  refresh: () => void;
} {
  const [mfa, setMfa] = useState<MfaStateDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getSessionState()
      .then(state => {
        if (!cancelled) setMfa(state?.mfa ?? null);
      })
      .catch(() => {
        if (!cancelled) setMfa(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const refresh = useCallback(() => setTick(value => value + 1), []);
  return { mfa, loading, setMfa, refresh };
}
