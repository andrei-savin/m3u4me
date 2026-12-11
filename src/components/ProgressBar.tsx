import { useId } from 'react';

/**
 * M3 Expressive linear progress indicator, for a job whose progress is known (e.g. "37 of 120
 * streams checked"). The done part is a primary line (wavy and gently flowing when `wavy` is
 * set, as Material suggests for longer jobs), then a 4px gap, then the remaining track in
 * secondary-container with a small dot at its end marking where it finishes.
 *
 * The wave is drawn in real pixels (so it keeps the same shape on any width) as a sine line
 * longer than any screen, clipped to the done part and slid sideways by one wavelength in a loop (`.md-wave-flow` in
 * index.css, which reduced-motion settings stop).
 */
const HEIGHT = 10;          // room for the wave's up and down movement
const MID = HEIGHT / 2;
const STROKE = 4;
const GAP = 4;
const WAVELENGTH = 40;
const AMPLITUDE = 2.5;

export default function ProgressBar({
  value,
  max,
  wavy = false,
  label,
  className = '',
}: {
  value: number;
  max: number;
  wavy?: boolean;
  /** What's progressing, for screen readers ("Checking streams"). */
  label: string;
  className?: string;
}) {
  // Each bar needs its own clip id, in case two are on screen at once.
  const clipId = `md-wave-${useId().replace(/:/g, '')}`;
  const fraction = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  // A wave wider than any screen, plus one wavelength to slide through.
  let wave = '';
  for (let x = -WAVELENGTH; x <= 2400; x += 4) {
    wave += `${wave ? 'L' : 'M'}${x} ${(MID + AMPLITUDE * Math.sin((x / WAVELENGTH) * Math.PI * 2)).toFixed(2)}`;
  }
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className={`relative h-2.5 ${className}`}
    >
      {/* Track and stop dot: plain HTML so their rounded ends keep their shape when stretched. */}
      {fraction < 1 && (
        <>
          <span
            className="absolute top-1/2 -translate-y-1/2 right-0 h-1 rounded-full bg-secondary-container"
            style={{ left: `calc(${fraction * 100}% + ${fraction > 0 ? GAP : 0}px)` }}
          />
          <span className="absolute top-1/2 -translate-y-1/2 right-0 w-1 h-1 rounded-full bg-primary" />
        </>
      )}
      {fraction > 0 && (
        wavy ? (
          <svg className="absolute inset-0 w-full h-full overflow-visible" aria-hidden="true">
            <clipPath id={clipId}>
              <rect x="-2" y="-4" width={`${fraction * 100}%`} height={HEIGHT + 8} />
            </clipPath>
            <g clipPath={`url(#${clipId})`}>
              <path
                className="md-wave-flow stroke-primary"
                d={wave}
                fill="none"
                strokeWidth={STROKE}
                strokeLinecap="round"
              />
            </g>
          </svg>
        ) : (
          <span className="absolute top-1/2 -translate-y-1/2 left-0 h-1 rounded-full bg-primary" style={{ width: `${fraction * 100}%` }} />
        )
      )}
    </div>
  );
}
