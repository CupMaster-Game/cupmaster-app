import { cn } from '@/lib/cn';

// Small round "G$" badge used wherever a G$ amount is shown.
export function GdIcon({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex h-5 w-5 flex-none items-center justify-center rounded-full bg-accent-blue/20 text-[9px] font-black leading-none text-accent-blue ring-1 ring-accent-blue/40',
        className
      )}
    >
      G$
    </span>
  );
}
