import { api } from '@/lib/api';
import type { Competition } from '@/types';
import { useEffect, useState } from 'react';

// The current competition is loaded once per page load and shared by every
// caller (Fixtures, Standings, Help, ...). It changes at most a few times a
// year, so there is no refresh.
let cached: Competition | null = null;
let pending: Promise<Competition | null> | null = null;

function loadCompetition(): Promise<Competition | null> {
  pending ??= api.competitions.current
    .$get()
    .then(async (res) => {
      if (!res.ok) return null;
      const body = await res.json();
      return 'competition' in body ? body.competition : null;
    })
    .then((c) => {
      cached = c;
      return c;
    })
    .catch((err: unknown) => {
      console.error('[useCompetition] failed to load competition', err);
      pending = null; // allow a retry on the next mount
      return null;
    });
  return pending;
}

export function useCompetition(): { competition: Competition | null; loading: boolean } {
  const [competition, setCompetition] = useState<Competition | null>(cached);
  const [loading, setLoading] = useState(cached === null);

  useEffect(() => {
    if (cached) return;
    let cancelled = false;
    void loadCompetition().then((c) => {
      if (cancelled) return;
      setCompetition(c);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { competition, loading };
}
