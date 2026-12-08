import { cn } from '@/lib/cn';
import { Shield } from 'lucide-react';
import { useState } from 'react';

// Bump to make every browser and the CDN fetch the crests again. A missing file
// is served as the app's index.html with a 4-hour cache, so a crest requested
// before it was deployed stays "missing" in caches until this URL changes.
// v2: UCL 2026/27 club crests, first deployed after the pages already asked
// for them.
const CREST_VERSION = 2;

interface TeamCrestProps {
  logo: string;
  name: string;
  className?: string;
}

/**
 * A team's flag or club crest from /assets/team-logos/. Falls back to a
 * neutral placeholder when the file is missing (a crest not downloaded yet, or
 * removed on request).
 */
export function TeamCrest({ logo, name, className }: TeamCrestProps) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-full bg-bg-elevated text-text-muted',
          className
        )}
        role="img"
        aria-label={name}
        title={name}
      >
        <Shield className="h-3/5 w-3/5" />
      </span>
    );
  }
  return (
    <img
      src={`/assets/team-logos/${logo}?v=${String(CREST_VERSION)}`}
      alt={name}
      className={cn('shrink-0 object-contain', className)}
      onError={() => {
        setFailed(true);
      }}
    />
  );
}
