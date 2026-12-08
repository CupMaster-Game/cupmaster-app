import { cn } from '@/lib/cn';
import { Shield } from 'lucide-react';
import { useState } from 'react';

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
      src={`/assets/team-logos/${logo}`}
      alt={name}
      className={cn('shrink-0 object-contain', className)}
      onError={() => {
        setFailed(true);
      }}
    />
  );
}
