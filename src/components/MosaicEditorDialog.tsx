import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  api,
  ChannelPoolEntry,
  ChannelPoolSource,
  Mosaic,
  MosaicAudioMode,
  MosaicDraft,
  MosaicFps,
  MosaicLayoutId,
  MosaicResolution,
  MosaicSlot,
} from '../apiClient';
import { notifyError, useStore } from '../store';
import Dialog from './Dialog';
import BottomSheet from './BottomSheet';
import SegmentedButtons from './SegmentedButtons';
import ChannelLogo from './ChannelLogo';
import Icon from './Icon';
import LoadingIndicator from './LoadingIndicator';
import MosaicLayoutPreview, { LayoutBox, MOSAIC_PRESETS, getPresetById } from './MosaicLayoutPreview';
import { useIsPhone } from '../utils/useIsPhone';
import { useDebouncedValue } from '../utils/useDebouncedValue';

const GRID_COLS = 12;
const GRID_ROWS = 12;
const MIN_CELLS = 2;

interface DraftSlot {
  x: number;
  y: number;
  w: number;
  h: number;
  sourceId: string;
  poolEntryId: string;
  snapshot: MosaicSlot['snapshot'] | null;
  fit: 'contain' | 'cover';
}

function snapBoxToGrid(box: LayoutBox): LayoutBox {
  const col = Math.max(0, Math.min(GRID_COLS - MIN_CELLS, Math.round(box.x * GRID_COLS)));
  const row = Math.max(0, Math.min(GRID_ROWS - MIN_CELLS, Math.round(box.y * GRID_ROWS)));
  const colSpan = Math.max(MIN_CELLS, Math.min(GRID_COLS - col, Math.round(box.w * GRID_COLS)));
  const rowSpan = Math.max(MIN_CELLS, Math.min(GRID_ROWS - row, Math.round(box.h * GRID_ROWS)));
  return {
    x: col / GRID_COLS,
    y: row / GRID_ROWS,
    w: colSpan / GRID_COLS,
    h: rowSpan / GRID_ROWS,
  };
}

function makeInitialSlots(mosaic: Mosaic | null): DraftSlot[] {
  if (mosaic && mosaic.slots.length >= 2) {
    return mosaic.slots.map(s => ({
      x: s.x,
      y: s.y,
      w: s.w,
      h: s.h,
      sourceId: s.sourceId,
      poolEntryId: s.poolEntryId,
      snapshot: s.snapshot,
      fit: s.fit || 'contain',
    }));
  }
  const preset = getPresetById('2x2')!;
  return preset.boxes.map(b => ({
    ...b,
    sourceId: '',
    poolEntryId: '',
    snapshot: null,
    fit: 'contain',
  }));
}

const AUDIO_DESCRIPTIONS: Record<MosaicAudioMode, string> = {
  slot: 'Plays audio from the chosen tile only. Lowest CPU and works on every player.',
  tracks: 'Includes every tile as a separate audio track so you can switch which one you hear with your TV remote (TiviMate, VLC, Kodi, UHF).',
  mix: 'Blends audio from all tiles together at the same time.',
  mute: 'Video only — no audio stream.',
};

interface MosaicEditorDialogProps {
  open: boolean;
  editing: Mosaic | null;
  sources: ChannelPoolSource[];
  onClose: () => void;
  onSaved: () => void;
}

export default function MosaicEditorDialog({ open, editing, sources, onClose, onSaved }: MosaicEditorDialogProps) {
  const isPhone = useIsPhone();
  const logoBgColor = useStore(s => s.logoBgColor);
  const [name, setName] = useState(editing?.name || '');
  const [category, setCategory] = useState(editing?.category || 'Mosaics');
  const [logo, setLogo] = useState(editing?.logo || '');
  const [layout, setLayout] = useState<MosaicLayoutId>(editing?.layout || '2x2');
  const [slots, setSlots] = useState<DraftSlot[]>(() => makeInitialSlots(editing));
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [swapFromIdx, setSwapFromIdx] = useState<number | null>(null);
  const [audioMode, setAudioMode] = useState<MosaicAudioMode>(editing?.audioMode || 'slot');
  const [audioSlotIndex, setAudioSlotIndex] = useState(editing?.audioSlotIndex || 0);
  const [gapPx, setGapPx] = useState(editing?.gapPx ?? 2);
  const [backgroundColor, setBackgroundColor] = useState(editing?.backgroundColor || '#000000');
  const [resolutionOverride, setResolutionOverride] = useState<MosaicResolution | ''>(editing?.resolutionOverride || '');
  const [fpsOverride, setFpsOverride] = useState<string>(editing?.fpsOverride ? String(editing.fpsOverride) : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [nameInvalid, setNameInvalid] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Channel picker state (for assigning a source channel to the selected tile)
  const [pickerSourceId, setPickerSourceId] = useState<string>(sources[0]?.id || '');
  const [pickerSearch, setPickerSearch] = useState('');
  const debouncedSearch = useDebouncedValue(pickerSearch, 200);
  const [pickerCategory, setPickerCategory] = useState('');
  const [pickerCategories, setPickerCategories] = useState<string[]>([]);
  const [pickerChannels, setPickerChannels] = useState<ChannelPoolEntry[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerLimit, setPickerLimit] = useState(60);

  // Reset form when dialog opens or switches between new/edit.
  useEffect(() => {
    if (!open) return;
    setName(editing?.name || '');
    setCategory(editing?.category || 'Mosaics');
    setLogo(editing?.logo || '');
    setLayout(editing?.layout || '2x2');
    setSlots(makeInitialSlots(editing));
    setSelectedIdx(0);
    setSwapFromIdx(null);
    setAudioMode(editing?.audioMode || 'slot');
    setAudioSlotIndex(editing?.audioSlotIndex || 0);
    setGapPx(editing?.gapPx ?? 2);
    setBackgroundColor(editing?.backgroundColor || '#000000');
    setResolutionOverride(editing?.resolutionOverride || '');
    setFpsOverride(editing?.fpsOverride ? String(editing.fpsOverride) : '');
    setError('');
    setNameInvalid(false);
    setPickerSourceId(prev => (prev && sources.some(s => s.id === prev) ? prev : sources[0]?.id || ''));
    setPickerSearch('');
    setPickerCategory('');
  }, [open, editing, sources]);

  useEffect(() => {
    if (!open || !pickerSourceId) {
      setPickerCategories([]);
      return;
    }
    let cancelled = false;
    api.getChannelPoolCategories(pickerSourceId)
      .then(cats => { if (!cancelled) setPickerCategories(cats); })
      .catch(() => { if (!cancelled) setPickerCategories([]); });
    return () => { cancelled = true; };
  }, [open, pickerSourceId]);

  useEffect(() => {
    if (!open || !pickerSourceId) {
      setPickerChannels([]);
      return;
    }
    let cancelled = false;
    setPickerLoading(true);
    setPickerLimit(60);
    api.getChannelPoolChannels(pickerSourceId, debouncedSearch.trim() || undefined, pickerCategory || undefined, 'name')
      .then(list => { if (!cancelled) setPickerChannels(list); })
      .catch(e => { console.error(e); if (!cancelled) setPickerChannels([]); })
      .finally(() => { if (!cancelled) setPickerLoading(false); });
    return () => { cancelled = true; };
  }, [open, pickerSourceId, debouncedSearch, pickerCategory]);

  // ── Layout switching & custom 12x12 snap-to-grid editing ──────────────────

  const handleSelectLayout = (nextLayout: MosaicLayoutId) => {
    setLayout(nextLayout);
    setSwapFromIdx(null);
    if (nextLayout === 'custom') {
      // Snap current boxes onto the 12x12 grid so the user starts from whatever preset they liked.
      setSlots(prev => prev.map(s => ({ ...s, ...snapBoxToGrid(s) })));
      return;
    }
    const preset = getPresetById(nextLayout);
    if (!preset) return;
    setSlots(prev => preset.boxes.map((box, idx) => ({
      ...box,
      sourceId: prev[idx]?.sourceId || '',
      poolEntryId: prev[idx]?.poolEntryId || '',
      snapshot: prev[idx]?.snapshot || null,
      fit: prev[idx]?.fit || 'contain',
    })));
    setSelectedIdx(idx => Math.min(idx, preset.boxes.length - 1));
    setAudioSlotIndex(idx => Math.min(idx, preset.boxes.length - 1));
  };

  const handleAddCustomTile = () => {
    if (slots.length >= 9) return;
    // Place new tile neatly on a 3x3 cadence across the 12x12 grid.
    const idx = slots.length;
    const col = (idx % 3) * 4;
    const row = Math.floor(idx / 3) * 4;
    const nextBox = snapBoxToGrid({ x: col / 12, y: row / 12, w: 4 / 12, h: 4 / 12 });
    setSlots(prev => [...prev, { ...nextBox, sourceId: '', poolEntryId: '', snapshot: null, fit: 'contain' }]);
    setSelectedIdx(slots.length);
  };

  const handleRemoveCustomTile = (idx: number) => {
    if (slots.length <= 2) return;
    setSlots(prev => prev.filter((_, i) => i !== idx));
    setSelectedIdx(cur => Math.max(0, Math.min(cur, slots.length - 2)));
    setAudioSlotIndex(cur => (cur === idx ? 0 : cur > idx ? cur - 1 : cur));
  };

  const handleResetCustomGrid = () => {
    const count = slots.length;
    const cols = count <= 2 ? 2 : count <= 4 ? 2 : 3;
    const rows = Math.ceil(count / cols);
    const cellW = Math.floor(GRID_COLS / cols);
    const cellH = Math.floor(GRID_ROWS / rows);
    setSlots(prev => prev.map((s, i) => ({
      ...s,
      x: ((i % cols) * cellW) / GRID_COLS,
      y: (Math.floor(i / cols) * cellH) / GRID_ROWS,
      w: cellW / GRID_COLS,
      h: cellH / GRID_ROWS,
    })));
  };

  // Pointer drag/resize inside the 12x12 snap-to-grid canvas
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<{
    mode: 'move' | 'resize';
    idx: number;
    startClientX: number;
    startClientY: number;
    origCol: number;
    origRow: number;
    origColSpan: number;
    origRowSpan: number;
  } | null>(null);

  const startTilePointer = (e: React.PointerEvent, idx: number, mode: 'move' | 'resize') => {
    if (layout !== 'custom') return;
    e.stopPropagation();
    const s = slots[idx];
    setSelectedIdx(idx);
    dragStateRef.current = {
      mode,
      idx,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origCol: Math.round(s.x * GRID_COLS),
      origRow: Math.round(s.y * GRID_ROWS),
      origColSpan: Math.max(MIN_CELLS, Math.round(s.w * GRID_COLS)),
      origRowSpan: Math.max(MIN_CELLS, Math.round(s.h * GRID_ROWS)),
    };
    const onMove = (ev: PointerEvent) => {
      const st = dragStateRef.current;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!st || !rect || rect.width === 0 || rect.height === 0) return;
      const dCol = Math.round(((ev.clientX - st.startClientX) / rect.width) * GRID_COLS);
      const dRow = Math.round(((ev.clientY - st.startClientY) / rect.height) * GRID_ROWS);

      setSlots(prev => prev.map((tile, i) => {
        if (i !== st.idx) return tile;
        if (st.mode === 'move') {
          const nextCol = Math.max(0, Math.min(GRID_COLS - st.origColSpan, st.origCol + dCol));
          const nextRow = Math.max(0, Math.min(GRID_ROWS - st.origRowSpan, st.origRow + dRow));
          return { ...tile, x: nextCol / GRID_COLS, y: nextRow / GRID_ROWS };
        }
        const nextW = Math.max(MIN_CELLS, Math.min(GRID_COLS - st.origCol, st.origColSpan + dCol));
        const nextH = Math.max(MIN_CELLS, Math.min(GRID_ROWS - st.origRow, st.origRowSpan + dRow));
        return { ...tile, w: nextW / GRID_COLS, h: nextH / GRID_ROWS };
      }));
    };
    const onUp = () => {
      dragStateRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // ── Slot assignment & swapping ────────────────────────────────────────────

  const handleTileClick = (idx: number) => {
    if (swapFromIdx !== null) {
      if (swapFromIdx !== idx) {
        setSlots(prev => {
          const next = [...prev];
          const a = next[swapFromIdx];
          const b = next[idx];
          next[swapFromIdx] = { ...a, sourceId: b.sourceId, poolEntryId: b.poolEntryId, snapshot: b.snapshot, fit: b.fit };
          next[idx] = { ...b, sourceId: a.sourceId, poolEntryId: a.poolEntryId, snapshot: a.snapshot, fit: a.fit };
          return next;
        });
      }
      setSwapFromIdx(null);
      setSelectedIdx(idx);
      return;
    }
    setSelectedIdx(idx);
  };

  const handlePickChannel = (entry: ChannelPoolEntry) => {
    setError('');
    setSlots(prev => {
      const next = prev.map((s, i) => i === selectedIdx ? {
        ...s,
        sourceId: entry.sourceId,
        poolEntryId: entry.id,
        snapshot: {
          name: entry.name,
          url: entry.url,
          logo: entry.logo,
          tvgId: entry.tvgId,
          category: entry.category,
          ...(entry.httpReferrer ? { httpReferrer: entry.httpReferrer } : {}),
          ...(entry.httpUserAgent ? { httpUserAgent: entry.httpUserAgent } : {}),
        },
      } : s);
      // Jump straight to the next empty tile so filling a 2x2 grid takes 4 quick clicks.
      const nextEmpty = next.findIndex((s, i) => i > selectedIdx && !s.snapshot);
      const anyEmpty = nextEmpty !== -1 ? nextEmpty : next.findIndex(s => !s.snapshot);
      if (anyEmpty !== -1) setSelectedIdx(anyEmpty);
      return next;
    });
  };

  const handleClearTile = (idx: number) => {
    setSlots(prev => prev.map((s, i) => i === idx ? { ...s, sourceId: '', poolEntryId: '', snapshot: null } : s));
  };

  const toggleSelectedFit = (fit: 'contain' | 'cover') => {
    setSlots(prev => prev.map((s, i) => i === selectedIdx ? { ...s, fit } : s));
  };

  const sourceNameById = useMemo(() => new Map(sources.map(s => [s.id, s.name])), [sources]);

  // Provider connection warning when multiple tiles come from the same provider source.
  const sharedSourceWarnings = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of slots) {
      if (!s.snapshot || !s.sourceId) continue;
      counts.set(s.sourceId, (counts.get(s.sourceId) || 0) + 1);
    }
    return [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .map(([sourceId, count]) => ({
        sourceName: sourceNameById.get(sourceId) || 'this source',
        count,
      }));
  }, [slots, sourceNameById]);

  const missingTileIndex = slots.findIndex(s => !s.snapshot);
  const selectedSlot = slots[selectedIdx];

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameInvalid(true);
      setError('Give your mosaic a name first.');
      nameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      nameInputRef.current?.focus();
      return;
    }
    if (missingTileIndex !== -1) {
      setSelectedIdx(missingTileIndex);
      setError(`Pick a channel for tile ${missingTileIndex + 1} (or choose a layout with fewer tiles).`);
      canvasRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setSaving(true);
    setError('');
    try {
      const payload: MosaicDraft = {
        name: trimmedName,
        logo: logo.trim() || null,
        category: category.trim() || 'Mosaics',
        layout,
        slots: slots.map(s => ({
          x: s.x,
          y: s.y,
          w: s.w,
          h: s.h,
          sourceId: s.sourceId,
          poolEntryId: s.poolEntryId,
          snapshot: s.snapshot!,
          fit: s.fit,
        })),
        audioMode,
        audioSlotIndex: Math.min(audioSlotIndex, slots.length - 1),
        backgroundColor,
        gapPx,
        resolutionOverride: resolutionOverride || null,
        fpsOverride: fpsOverride ? (Number(fpsOverride) as MosaicFps) : null,
      };
      if (editing) {
        await api.updateMosaic(editing.id, payload);
      } else {
        await api.createMosaic(payload);
      }
      onSaved();
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "Couldn't save the mosaic. Try again.");
      notifyError(e, "Couldn't save the mosaic.");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const content = (
    <div className="space-y-5">
      {/* ── Name & category row ───────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="sm:col-span-2">
          <label className="field-label">
            Mosaic name <span className="text-error">*</span>
          </label>
          <input
            ref={nameInputRef}
            type="text"
            value={name}
            onChange={e => { setName(e.target.value); setNameInvalid(false); setError(''); }}
            placeholder="e.g. Sunday Football 4-up"
            aria-invalid={nameInvalid}
            className={`field h-11 max-md:text-base ${nameInvalid ? 'border-error focus:border-error' : ''}`}
            autoFocus={!isPhone}
          />
          {nameInvalid && (
            <p className="mt-1 text-body-sm text-error">Give your mosaic a name.</p>
          )}
        </div>
        <div>
          <label className="field-label">Default category</label>
          <input
            type="text"
            value={category}
            onChange={e => setCategory(e.target.value)}
            placeholder="Mosaics"
            className="field h-11 max-md:text-base"
          />
        </div>
      </div>

      {/* ── Layout picker (9 presets + Custom 12x12 snap-to-grid) ──────── */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-label-lg text-on-surface">Layout</span>
          <span className="text-body-sm text-on-surface-variant">
            {layout === 'custom' ? 'Drag tiles to move, drag corner to resize (12×12 grid)' : `${slots.length} tiles`}
          </span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2">
          {MOSAIC_PRESETS.map(preset => {
            const selected = layout === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectLayout(preset.id)}
                aria-pressed={selected}
                className={`md-btn flex flex-col items-center gap-1.5 p-2 border text-center transition-colors ${
                  selected
                    ? 'border-transparent rounded-2xl bg-primary-container text-on-primary-container'
                    : 'rounded-xl border-outline-variant text-on-surface'
                }`}
              >
                <MosaicLayoutPreview boxes={preset.boxes} compact className="max-w-[76px]" />
                <span className={`text-label-sm leading-tight truncate w-full ${selected ? 'font-semibold' : ''}`}>
                  {preset.label}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => handleSelectLayout('custom')}
            aria-pressed={layout === 'custom'}
            className={`md-btn flex flex-col items-center justify-center gap-1.5 p-2 border text-center transition-colors ${
              layout === 'custom'
                ? 'border-transparent rounded-2xl bg-primary-container text-on-primary-container'
                : 'rounded-xl border-outline-variant text-on-surface'
            }`}
          >
            <div className="w-full max-w-[76px] aspect-video rounded bg-surface-container-highest flex items-center justify-center">
              <Icon name="dashboard_customize" className="text-[22px] text-primary" />
            </div>
            <span className={`text-label-sm leading-tight truncate w-full ${layout === 'custom' ? 'font-semibold' : ''}`}>
              Custom
            </span>
          </button>
        </div>
      </div>

      {/* ── Main split: Interactive 16:9 canvas + Channel picker ───────── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">

        {/* Left: Interactive 16:9 canvas + selected tile controls */}
        <div className="lg:col-span-7 space-y-2.5">
          <div
            ref={canvasRef}
            className="relative w-full aspect-video rounded-2xl overflow-hidden border border-outline-variant select-none"
            style={{ backgroundColor }}
          >
            {/* 12x12 snap grid overlay when editing a custom layout */}
            {layout === 'custom' && (
              <div
                className="pointer-events-none absolute inset-0 opacity-25"
                style={{
                  backgroundImage:
                    'linear-gradient(to right, var(--md-outline) 1px, transparent 1px), linear-gradient(to bottom, var(--md-outline) 1px, transparent 1px)',
                  backgroundSize: `${100 / GRID_COLS}% ${100 / GRID_ROWS}%`,
                }}
              />
            )}

            {slots.map((slot, idx) => {
              const isSelected = idx === selectedIdx;
              const isSwapSource = swapFromIdx === idx;
              const isPrimaryAudio = (audioMode === 'slot' || audioMode === 'tracks') && idx === audioSlotIndex;
              const sourceName = slot.sourceId ? sourceNameById.get(slot.sourceId) : undefined;
              const denseTile = slots.length >= 6 || slot.w <= 0.35 || slot.h <= 0.35;
              return (
                <div
                  key={idx}
                  onClick={() => handleTileClick(idx)}
                  onPointerDown={layout === 'custom' ? e => startTilePointer(e, idx, 'move') : undefined}
                  style={{
                    left: `${slot.x * 100}%`,
                    top: `${slot.y * 100}%`,
                    width: `${slot.w * 100}%`,
                    height: `${slot.h * 100}%`,
                    padding: `${Math.max(2, gapPx)}px`,
                    zIndex: isSelected ? 20 : 10 + idx,
                  }}
                  className={`absolute box-border ${layout === 'custom' ? 'cursor-move touch-none' : 'cursor-pointer'}`}
                >
                  <div
                    className={`relative w-full h-full rounded-xl flex flex-col items-center justify-center ${denseTile ? 'p-1.5' : 'p-2'} text-center overflow-hidden transition-shadow ${
                      slot.snapshot
                        ? 'bg-surface-container/95 text-on-surface'
                        : 'bg-surface-container-highest/80 text-on-surface-variant border border-dashed border-outline'
                    } ${
                      isSwapSource
                        ? 'ring-2 ring-tertiary shadow-level-2'
                        : isSelected
                          ? 'ring-2 ring-primary shadow-level-2'
                          : 'ring-1 ring-outline-variant/80'
                    }`}
                  >
                    {/* Top-left slot number + audio indicator */}
                    <div className="absolute top-1 left-1 flex items-center gap-1">
                      <span className={`inline-flex items-center justify-center ${denseTile ? 'w-4 h-4 text-[10px]' : 'w-5 h-5 text-[11px]'} rounded-full font-semibold ${
                        isSelected ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                      }`}>
                        {idx + 1}
                      </span>
                      {isPrimaryAudio && (
                        <span
                          className={`inline-flex items-center justify-center ${denseTile ? 'w-4 h-4' : 'w-5 h-5'} rounded-full bg-secondary-container text-on-secondary-container`}
                          title={audioMode === 'tracks' ? 'Default audio track' : 'Audio source'}
                        >
                          <Icon name="volume_up" className={denseTile ? 'text-[11px]' : 'text-[13px]'} />
                        </span>
                      )}
                    </div>

                    {slot.snapshot ? (
                      <>
                        <ChannelLogo
                          logo={slot.snapshot.logo ?? undefined}
                          name={slot.snapshot.name}
                          logoBgColor={logoBgColor}
                          className={`${denseTile ? 'w-6 h-6 rounded-md' : 'w-8 h-8 rounded-lg'} shrink-0`}
                        />
                        <span
                          className={`${denseTile ? 'mt-0.5 text-[11px] line-clamp-1' : 'mt-1 text-label-md line-clamp-2'} leading-tight max-w-full px-1 font-medium`}
                          title={sourceName ? `${slot.snapshot.name} (${sourceName})` : slot.snapshot.name}
                        >
                          {slot.snapshot.name}
                        </span>
                        {sourceName && (
                          <span className={`${denseTile ? 'text-[10px]' : 'text-[11px]'} leading-tight text-on-surface-variant truncate max-w-full px-1`}>
                            {sourceName}
                          </span>
                        )}
                        {!denseTile && (
                          <span className="text-[10px] text-on-surface-variant opacity-70">
                            {slot.fit === 'cover' ? 'Fill' : 'Fit'}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <Icon name="add_circle" className={`${denseTile ? 'text-[18px]' : 'text-[22px]'} text-primary`} />
                        <span className={`mt-0.5 ${denseTile ? 'text-[10px]' : 'text-label-sm'}`}>
                          {isSelected ? 'Pick channel →' : `Tile ${idx + 1}`}
                        </span>
                      </>
                    )}

                    {/* Bottom-right resize grip in custom 12x12 mode */}
                    {layout === 'custom' && (
                      <div
                        onPointerDown={e => startTilePointer(e, idx, 'resize')}
                        title="Drag to resize"
                        className="absolute right-0.5 bottom-0.5 w-6 h-6 rounded-lg flex items-center justify-center cursor-nwse-resize touch-none bg-primary-container/90 text-on-primary-container"
                      >
                        <Icon name="open_in_full" className="text-[14px]" />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Selected tile bar + custom grid actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-container p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-label-md-emph text-on-surface px-1">
                Tile {selectedIdx + 1}
                {selectedSlot?.snapshot && selectedSlot.sourceId && sourceNameById.get(selectedSlot.sourceId) && (
                  <span className="font-normal text-on-surface-variant"> · {sourceNameById.get(selectedSlot.sourceId)}</span>
                )}
              </span>
              {selectedSlot?.snapshot && (
                <>
                  <button
                    type="button"
                    onClick={() => toggleSelectedFit(selectedSlot.fit === 'contain' ? 'cover' : 'contain')}
                    className="md-btn btn btn-xs btn-outlined"
                    title="Switch between letterboxed (Fit) and cropped (Fill)"
                  >
                    <Icon name={selectedSlot.fit === 'cover' ? 'crop' : 'fit_screen'} className="text-[16px]" />
                    {selectedSlot.fit === 'cover' ? 'Fill' : 'Fit'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSwapFromIdx(cur => cur === selectedIdx ? null : selectedIdx)}
                    aria-pressed={swapFromIdx === selectedIdx}
                    className="md-btn btn btn-xs btn-outlined"
                  >
                    <Icon name="swap_horiz" className="text-[16px]" />
                    {swapFromIdx === selectedIdx ? 'Click another tile…' : 'Swap'}
                  </button>
                  {(audioMode === 'slot' || audioMode === 'tracks') && (
                    <button
                      type="button"
                      onClick={() => setAudioSlotIndex(selectedIdx)}
                      aria-pressed={audioSlotIndex === selectedIdx}
                      className="md-btn btn btn-xs btn-outlined"
                    >
                      <Icon name="volume_up" className="text-[16px]" />
                      {audioSlotIndex === selectedIdx ? (audioMode === 'tracks' ? 'Default audio' : 'Audio on') : 'Use audio'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleClearTile(selectedIdx)}
                    className="md-btn btn btn-xs btn-text text-error"
                  >
                    Clear
                  </button>
                </>
              )}
            </div>

            {layout === 'custom' && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleAddCustomTile}
                  disabled={slots.length >= 9}
                  className="md-btn btn btn-xs btn-tonal"
                >
                  <Icon name="add" className="text-[16px]" />
                  Add tile
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveCustomTile(selectedIdx)}
                  disabled={slots.length <= 2}
                  className="md-btn btn btn-xs btn-outlined"
                >
                  Remove
                </button>
                <button
                  type="button"
                  onClick={handleResetCustomGrid}
                  className="md-btn btn btn-xs btn-text"
                  title="Arrange tiles evenly on the 12×12 grid"
                >
                  Reset grid
                </button>
              </div>
            )}
          </div>

          {/* Provider connection count notice */}
          {sharedSourceWarnings.length > 0 && (
            <div className="flex items-start gap-2.5 rounded-xl bg-tertiary-container text-on-tertiary-container px-3.5 py-2.5 text-body-sm">
              <Icon name="info" className="text-[20px] shrink-0 mt-0.5" />
              <p>
                {sharedSourceWarnings.map(w => `${w.count} simultaneous connections to ${w.sourceName}`).join(' · ')} while this mosaic is playing. Make sure your provider allows multiple connections, or mix channels from different sources.
              </p>
            </div>
          )}
        </div>

        {/* Right: Channel picker from the user's own Sources */}
        <div className="lg:col-span-5 rounded-2xl border border-outline-variant bg-surface-container/40 flex flex-col overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-outline-variant flex items-center justify-between gap-2">
            <span className="text-label-lg text-on-surface">
              Pick channel for tile {selectedIdx + 1}
            </span>
          </div>

          {sources.length === 0 ? (
            <div className="p-6 text-center text-body-sm text-on-surface-variant">
              Add a channel source first, then come back to pick channels for your mosaic.
            </div>
          ) : (
            <>
              <div className="p-2.5 space-y-2 border-b border-outline-variant">
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={pickerSourceId}
                    onChange={e => { setPickerSourceId(e.target.value); setPickerCategory(''); }}
                    className="field bg-dialog h-10 text-body-sm max-md:text-base"
                    aria-label="Channel source"
                  >
                    {sources.map(src => (
                      <option key={src.id} value={src.id}>{src.name}</option>
                    ))}
                  </select>
                  <select
                    value={pickerCategory}
                    onChange={e => setPickerCategory(e.target.value)}
                    className="field bg-dialog h-10 text-body-sm max-md:text-base"
                    aria-label="Category filter"
                  >
                    <option value="">All categories</option>
                    {pickerCategories.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div className="relative">
                  <Icon name="search" className="text-[20px] text-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={pickerSearch}
                    onChange={e => setPickerSearch(e.target.value)}
                    placeholder="Search channels…"
                    className="field h-10 pl-9 pr-8 text-body-sm max-md:text-base"
                  />
                  {pickerSearch && (
                    <button
                      type="button"
                      onClick={() => setPickerSearch('')}
                      className="md-btn icon-btn w-7 h-7 absolute right-1.5 top-1/2 -translate-y-1/2"
                      aria-label="Clear search"
                    >
                      <Icon name="close" className="text-[18px]" />
                    </button>
                  )}
                </div>
              </div>

              <div className="h-64 overflow-y-auto p-1.5 space-y-0.5">
                {pickerLoading ? (
                  <div className="h-full flex items-center justify-center">
                    <LoadingIndicator size={32} />
                  </div>
                ) : pickerChannels.length === 0 ? (
                  <p className="p-6 text-center text-body-sm text-on-surface-variant">
                    No matching channels.
                  </p>
                ) : (
                  <>
                    {pickerChannels.slice(0, pickerLimit).map(entry => {
                      const assignedTile = slots.findIndex(s => s.sourceId === entry.sourceId && s.poolEntryId === entry.id);
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => handlePickChannel(entry)}
                          className={`md-btn w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left ${
                            assignedTile === selectedIdx ? 'bg-primary-container text-on-primary-container' : 'text-on-surface'
                          }`}
                        >
                          <ChannelLogo logo={entry.logo ?? undefined} name={entry.name} logoBgColor={logoBgColor} className="w-7 h-7 rounded-md shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body-sm font-medium">{entry.name}</span>
                            <span className="block truncate text-[11px] opacity-75">{entry.category}</span>
                          </span>
                          {assignedTile !== -1 && (
                            <span className="tag shrink-0">Tile {assignedTile + 1}</span>
                          )}
                        </button>
                      );
                    })}
                    {pickerChannels.length > pickerLimit && (
                      <button
                        type="button"
                        onClick={() => setPickerLimit(l => l + 80)}
                        className="md-btn btn btn-text w-full h-9 text-body-sm"
                      >
                        Show more ({pickerChannels.length - pickerLimit} remaining)
                      </button>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ── Audio mode ────────────────────────────────────────────────── */}
      <div className="space-y-2">
        <span className="block text-label-lg text-on-surface">Audio</span>
        <SegmentedButtons
          className="w-full"
          options={[
            { value: 'slot', label: 'One channel' },
            { value: 'tracks', label: 'Switchable' },
            { value: 'mix', label: 'Mix all' },
            { value: 'mute', label: 'Muted' },
          ]}
          value={audioMode}
          onChange={v => setAudioMode(v as MosaicAudioMode)}
        />
        <p className="text-body-sm text-on-surface-variant">{AUDIO_DESCRIPTIONS[audioMode]}</p>
      </div>

      {/* ── Appearance & optional per-mosaic quality overrides ────────── */}
      <details className="rounded-xl border border-outline-variant p-3.5">
        <summary className="cursor-pointer text-label-lg text-on-surface select-none">
          More options (logo, gap, quality override)
        </summary>
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className="field-label">Mosaic logo URL (optional)</label>
            <input
              type="text"
              value={logo}
              onChange={e => setLogo(e.target.value)}
              placeholder="https://…"
              className="field h-11 max-md:text-base"
            />
          </div>
          <div>
            <label className="field-label">Gap between tiles</label>
            <SegmentedButtons
              className="w-full"
              options={[
                { value: '0', label: 'None' },
                { value: '2', label: 'Thin (2px)' },
                { value: '4', label: 'Wide (4px)' },
              ]}
              value={String(gapPx)}
              onChange={v => setGapPx(Number(v))}
            />
          </div>
          <div>
            <label className="field-label">Background colour</label>
            <div className="flex items-center gap-2 h-10">
              {['#000000', '#111827', '#1e293b'].map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setBackgroundColor(c)}
                  className={`md-btn w-9 h-9 rounded-lg border ${backgroundColor === c ? 'ring-2 ring-primary ring-offset-2 ring-offset-dialog border-transparent' : 'border-outline-variant'}`}
                  style={{ backgroundColor: c }}
                  title={c}
                />
              ))}
            </div>
          </div>
          <div>
            <label className="field-label">Resolution override</label>
            <select
              value={resolutionOverride}
              onChange={e => setResolutionOverride(e.target.value as MosaicResolution | '')}
              className="field bg-dialog h-11 max-md:text-base"
            >
              <option value="">Use plugin default</option>
              <option value="540p">Lite (540p)</option>
              <option value="720p">Balanced (720p)</option>
              <option value="1080p">HD (1080p)</option>
            </select>
          </div>
          <div>
            <label className="field-label">Frame rate override</label>
            <select
              value={fpsOverride}
              onChange={e => setFpsOverride(e.target.value)}
              className="field bg-dialog h-11 max-md:text-base"
            >
              <option value="">Use plugin default</option>
              <option value="15">15 fps</option>
              <option value="20">20 fps</option>
              <option value="25">25 fps</option>
              <option value="30">30 fps</option>
            </select>
          </div>
        </div>
      </details>

    </div>
  );

  // Keep validation errors right in the sticky footer so they are never hidden below the fold.
  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        {error && (
          <p role="alert" className="text-body-sm text-error flex items-center gap-1.5">
            <Icon name="warning" className="text-[18px] shrink-0" />
            <span>{error}</span>
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button type="button" onClick={onClose} disabled={saving} className="md-btn btn btn-text">
          Cancel
        </button>
        <button type="button" onClick={handleSave} disabled={saving} className="md-btn btn btn-filled">
          {saving && <LoadingIndicator size={20} className="text-current" />}
          {editing ? 'Save mosaic' : 'Create mosaic'}
        </button>
      </div>
    </div>
  );

  if (isPhone) {
    return (
      <BottomSheet
        title={editing ? 'Edit mosaic' : 'New mosaic'}
        onClose={onClose}
        dismissible={!saving}
        fullHeight
        footer={footer}
      >
        <div className="px-4 py-3">{content}</div>
      </BottomSheet>
    );
  }

  return (
    <Dialog onClose={onClose} dismissible={!saving} maxWidth="max-w-4xl">
      <div className="flex items-center justify-between pl-6 pr-3 pt-4 pb-2">
        <h2 className="text-headline-sm text-on-surface">
          {editing ? 'Edit mosaic' : 'New mosaic'}
        </h2>
        <button type="button" onClick={onClose} disabled={saving} className="md-btn icon-btn" aria-label="Close">
          <Icon name="close" className="text-[24px]" />
        </button>
      </div>
      <div className="px-6 py-3 max-h-[75vh] overflow-y-auto">{content}</div>
      <div className="px-6 py-4 border-t border-outline-variant">{footer}</div>
    </Dialog>
  );
}
