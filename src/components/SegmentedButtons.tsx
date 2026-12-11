import type { CSSProperties, ReactNode } from 'react';

/**
 * M3 Expressive "connected button group" (it replaced Material's segmented buttons): 2–4
 * choices side by side with 2px gaps. The group's outer ends are round and the joins between
 * buttons are small 8px corners. The others sit on the strongest surface tone (Material's
 * own surface-container would vanish into the app's dark panes, which are that colour); the
 * chosen button fills with the primary colour and becomes
 * fully round, so the shape itself shows which one is on (no tick). Pressing a button squeezes
 * its corners a little. The corner and colour changes animate through `.md-btn`'s springs.
 * Used for small either/or settings (theme, font, Find and Replace's field, importing from a
 * link or a file, the first-run setup's theme).
 */
export default function SegmentedButtons<T extends string>({
  options,
  value,
  onChange,
  className = '',
}: {
  options: { value: T; label: ReactNode; style?: CSSProperties }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const last = options.length - 1;
  return (
    <div className={`flex gap-0.5 ${className}`} role="radiogroup">
      {options.map((option, index) => {
        const selected = option.value === value;
        // Round outside, 8px at the joins; the selected one is round all over.
        const shape = selected
          ? 'rounded-[20px]'
          : index === 0
            ? 'rounded-l-[20px] rounded-r-lg'
            : index === last
              ? 'rounded-l-lg rounded-r-[20px]'
              : 'rounded-lg';
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={`md-btn flex-1 min-w-0 h-10 flex items-center justify-center px-3 active:rounded-md ${shape} ${
              selected ? 'bg-primary text-on-primary text-label-lg-emph' : 'bg-surface-container-highest text-on-surface-variant text-label-lg'
            }`}
            style={option.style}
          >
            <span className="min-w-0 inline-flex items-center gap-1.5 overflow-hidden whitespace-nowrap">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
