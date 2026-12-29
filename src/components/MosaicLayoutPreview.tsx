import React from 'react';
import type { MosaicAudioMode, MosaicLayoutId, MosaicSlot } from '../apiClient';

export interface LayoutBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MosaicLayoutPreset {
  id: Exclude<MosaicLayoutId, 'custom'>;
  label: string;
  description: string;
  boxes: LayoutBox[];
}

export const MOSAIC_PRESETS: MosaicLayoutPreset[] = [
  {
    id: '2x1',
    label: 'Side by side',
    description: '2 equal columns',
    boxes: [
      { x: 0, y: 0, w: 0.5, h: 1 },
      { x: 0.5, y: 0, w: 0.5, h: 1 },
    ],
  },
  {
    id: '1x2',
    label: 'Stacked',
    description: '2 equal rows',
    boxes: [
      { x: 0, y: 0, w: 1, h: 0.5 },
      { x: 0, y: 0.5, w: 1, h: 0.5 },
    ],
  },
  {
    id: 'pip',
    label: 'Picture-in-Picture',
    description: 'Main + corner inset',
    boxes: [
      { x: 0, y: 0, w: 1, h: 1 },
      { x: 0.65, y: 0.62, w: 0.32, h: 0.33 },
    ],
  },
  {
    id: '1+2-right',
    label: 'Main + 2 side',
    description: 'Large left + 2 stacked right',
    boxes: [
      { x: 0, y: 0, w: 2 / 3, h: 1 },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 0.5 },
      { x: 2 / 3, y: 0.5, w: 1 / 3, h: 0.5 },
    ],
  },
  {
    id: '3x1',
    label: '3 columns',
    description: '3 equal columns',
    boxes: [
      { x: 0, y: 0, w: 1 / 3, h: 1 },
      { x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
    ],
  },
  {
    id: '2x2',
    label: '2×2 grid',
    description: '4 equal tiles',
    boxes: [
      { x: 0, y: 0, w: 0.5, h: 0.5 },
      { x: 0.5, y: 0, w: 0.5, h: 0.5 },
      { x: 0, y: 0.5, w: 0.5, h: 0.5 },
      { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ],
  },
  {
    id: '1+3-right',
    label: 'Main + 3 side',
    description: 'Large left + 3 stacked right',
    boxes: [
      { x: 0, y: 0, w: 2 / 3, h: 1 },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 1 / 3 },
      { x: 2 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 2 / 3, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
    ],
  },
  {
    id: '1+3-bottom',
    label: 'Main + 3 bottom',
    description: 'Large top + 3 across bottom',
    boxes: [
      { x: 0, y: 0, w: 1, h: 2 / 3 },
      { x: 0, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 1 / 3, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 2 / 3, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
    ],
  },
  {
    id: '3x2',
    label: '3×2 grid',
    description: '6 equal tiles',
    boxes: [
      { x: 0, y: 0, w: 1 / 3, h: 0.5 },
      { x: 1 / 3, y: 0, w: 1 / 3, h: 0.5 },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 0.5 },
      { x: 0, y: 0.5, w: 1 / 3, h: 0.5 },
      { x: 1 / 3, y: 0.5, w: 1 / 3, h: 0.5 },
      { x: 2 / 3, y: 0.5, w: 1 / 3, h: 0.5 },
    ],
  },
  {
    id: '3x3',
    label: '3×3 grid',
    description: '9 equal tiles',
    boxes: [
      { x: 0, y: 0, w: 1 / 3, h: 1 / 3 },
      { x: 1 / 3, y: 0, w: 1 / 3, h: 1 / 3 },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 1 / 3 },
      { x: 0, y: 1 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 1 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 2 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 0, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 1 / 3, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
      { x: 2 / 3, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
    ],
  },
];

export function getPresetById(id: MosaicLayoutId): MosaicLayoutPreset | undefined {
  return MOSAIC_PRESETS.find(p => p.id === id);
}

export function layoutLabel(id: MosaicLayoutId): string {
  if (id === 'custom') return 'Custom layout';
  return getPresetById(id)?.label || id;
}

function initialsOf(name: string): string {
  const words = (name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * Lightweight 16:9 SVG preview of a mosaic layout. Used both for tiny layout picker thumbnails
 * (boxes only) and for mosaic cards (with miniature channel logos and initials fallbacks).
 * Never spins up FFmpeg or loads video streams.
 */
export default function MosaicLayoutPreview({
  boxes,
  slots,
  gapPx = 2,
  audioMode,
  audioSlotIndex = 0,
  compact = false,
  className = '',
}: {
  boxes?: LayoutBox[];
  slots?: MosaicSlot[];
  gapPx?: number;
  audioMode?: MosaicAudioMode;
  audioSlotIndex?: number;
  /** True for miniature layout-picker buttons (plain geometric blocks, no logos/text). */
  compact?: boolean;
  className?: string;
}) {
  const items: { box: LayoutBox; slot?: MosaicSlot }[] = slots
    ? slots.map(s => ({ box: { x: s.x, y: s.y, w: s.w, h: s.h }, slot: s }))
    : (boxes || []).map(b => ({ box: b }));

  const W = 160;
  const H = 90;
  const pad = compact ? 1.5 : Math.max(1.5, Math.min(4, gapPx * 0.65 + 1));

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className={`block w-full aspect-video select-none ${className}`}
      aria-hidden="true"
    >
      <rect x={0} y={0} width={W} height={H} rx={compact ? 4 : 8} fill="var(--md-surface-container-highest)" />
      {items.map(({ box, slot }, idx) => {
        const x = box.x * W + pad;
        const y = box.y * H + pad;
        const w = Math.max(8, box.w * W - pad * 2);
        const h = Math.max(8, box.h * H - pad * 2);
        const isPrimaryAudio = !compact && (audioMode === 'slot' || audioMode === 'tracks') && idx === audioSlotIndex;
        const logoSize = Math.min(w * 0.48, h * 0.56, 26);

        return (
          <g key={idx}>
            <rect
              x={x}
              y={y}
              width={w}
              height={h}
              rx={compact ? 2.5 : 4.5}
              fill={compact ? 'var(--md-secondary-container)' : 'var(--md-surface-container)'}
              stroke={isPrimaryAudio ? 'var(--md-primary)' : 'var(--md-outline-variant)'}
              strokeWidth={compact ? 0.8 : isPrimaryAudio ? 1.4 : 0.9}
            />
            {!compact && slot && (
              <>
                {slot.snapshot.logo ? (
                  <>
                    <rect
                      x={x + (w - logoSize) / 2 - 2}
                      y={y + (h - logoSize) / 2 - 2}
                      width={logoSize + 4}
                      height={logoSize + 4}
                      rx={4}
                      fill="var(--md-surface-container-lowest)"
                      opacity={0.9}
                    />
                    <image
                      href={slot.snapshot.logo}
                      x={x + (w - logoSize) / 2}
                      y={y + (h - logoSize) / 2}
                      width={logoSize}
                      height={logoSize}
                      preserveAspectRatio="xMidYMid meet"
                    />
                  </>
                ) : (
                  <text
                    x={x + w / 2}
                    y={y + h / 2}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="var(--md-on-surface-variant)"
                    fontSize={Math.max(7, Math.min(12, Math.min(w, h) * 0.28))}
                    fontWeight="600"
                    fontFamily="var(--font-sans)"
                  >
                    {initialsOf(slot.snapshot.name)}
                  </text>
                )}
                {/* Subtle tile number in top-left corner */}
                {w >= 26 && h >= 20 && (
                  <text
                    x={x + 4}
                    y={y + 10}
                    fill="var(--md-on-surface-variant)"
                    opacity={0.7}
                    fontSize="7"
                    fontWeight="600"
                    fontFamily="var(--font-sans)"
                  >
                    {idx + 1}
                  </text>
                )}
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}
