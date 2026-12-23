import { cn } from '@/lib/utils';
import './HyperBotCoT.css';

export interface HyperBotSpinnerProps {
  /** Outer diameter in CSS pixels; defaults to Antigravity's 14px active arc. */
  size?: number;
  /** 'accent' renders Antigravity active blue (#2F71E3); 'muted' inherits currentColor. */
  tone?: 'accent' | 'muted';
  className?: string;
}

/**
 * Antigravity-matched rotating open-arc spinner (14px, ~265deg round-capped stroke, 1s linear infinite).
 * Marked with data-slot="spinner" and animate-spin so reduced-motion exemptions keep it rotating.
 */
export function HyperBotSpinner({ size = 14, tone = 'accent', className }: HyperBotSpinnerProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
      data-slot="spinner"
      className={cn('hb-spinner animate-spin', tone === 'accent' && 'hb-spinner--accent', className)}
    >
      <circle
        cx="8"
        cy="8"
        r="6"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
        strokeDasharray="28 38"
      />
    </svg>
  );
}
