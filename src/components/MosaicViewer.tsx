import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api,
  ChannelPoolSource,
  Mosaic,
  MosaicAudioMode,
  MosaicListItem,
  MosaicRuntimeStatus,
  Playlist,
  triggerMosaicRefresh,
  triggerRefresh,
  usePlaylists,
} from '../apiClient';
import { notifyError, notifyInfo, useStore } from '../store';
import Dialog from './Dialog';
import ConfirmDialog from './ConfirmDialog';
import Icon from './Icon';
import LoadingIndicator from './LoadingIndicator';
import MosaicLayoutPreview, { layoutLabel } from './MosaicLayoutPreview';
import MosaicEditorDialog from './MosaicEditorDialog';
import { copyToClipboard } from '../utils/copyToClipboard';
import { useIsPhone } from '../utils/useIsPhone';

const AUDIO_LABELS: Record<MosaicAudioMode, string> = {
  slot: 'One channel audio',
  tracks: 'Switchable audio tracks',
  mix: 'Mixed audio',
  mute: 'Muted',
};

function AddMosaicToPlaylistModal({
  mosaic,
  playlists,
  onClose,
}: {
  mosaic: MosaicListItem;
  playlists: Playlist[];
  onClose: (added?: boolean) => void;
}) {
  const defaultCategoryFor = (pl?: Playlist) => {
    if (pl?.defaultMosaicCategory && pl.categories.includes(pl.defaultMosaicCategory)) {
      return pl.defaultMosaicCategory;
    }
    return '';
  };

  const [selectedPlaylist, setSelectedPlaylist] = useState(playlists[0]?.id ?? '');
  // Pre-selects this playlist's saved default mosaic category when configured, so users don't
  // get prompted to create a new "Mosaics" category every time.
  const [categoryOverride, setCategoryOverride] = useState(() => defaultCategoryFor(playlists[0]));
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [adding, setAdding] = useState(false);

  const playlist = playlists.find(p => p.id === selectedPlaylist);
  const defaultCategory = mosaic.category || 'Mosaics';
  const isAlreadyPlaylistDefault = Boolean(categoryOverride && playlist?.defaultMosaicCategory === categoryOverride);

  const handlePlaylistChange = (nextId: string) => {
    setSelectedPlaylist(nextId);
    const nextPl = playlists.find(p => p.id === nextId);
    setCategoryOverride(defaultCategoryFor(nextPl));
    setSaveAsDefault(false);
  };

  const handleAdd = async () => {
    if (!selectedPlaylist) return;
    setAdding(true);
    try {
      await api.bulkAddChannels(selectedPlaylist, [{
        name: mosaic.name,
        // Stored relative so serveM3U() expands it to whichever LAN IP / host the TV app fetches from.
        url: `/mosaic/${mosaic.shortId}.ts`,
        logo: mosaic.logo,
        tvgId: null,
        category: categoryOverride.trim() || defaultCategory,
      }]);
      if (saveAsDefault && categoryOverride) {
        await api.updatePlaylist(selectedPlaylist, { defaultMosaicCategory: categoryOverride });
      }
      triggerRefresh();
      triggerMosaicRefresh();
      notifyInfo(`Added "${mosaic.name}" to ${playlist?.name || 'playlist'}.`);
      onClose(true);
    } catch (e) {
      console.error(e);
      notifyError(e, "Couldn't add the mosaic to that playlist.");
      setAdding(false);
    }
  };

  return (
    <Dialog onClose={() => onClose()} dismissible={!adding} maxWidth="max-w-md">
      <div className="flex items-center justify-between pl-6 pr-3 pt-4 pb-2">
        <h2 className="text-headline-sm text-on-surface">Add to playlist</h2>
        <button type="button" onClick={() => onClose()} className="md-btn icon-btn" aria-label="Close">
          <Icon name="close" className="text-[24px]" />
        </button>
      </div>
      <div className="px-6 pt-2 pb-2 space-y-4">
        <p className="text-body-md text-on-surface-variant">
          Adds <span className="text-on-surface font-medium">{mosaic.name}</span> with its on-demand stream link. Editing this mosaic later updates it in every playlist automatically.
        </p>
        <div>
          <label className="field-label">Playlist</label>
          <select
            value={selectedPlaylist}
            onChange={e => handlePlaylistChange(e.target.value)}
            className="field bg-dialog max-md:text-base"
          >
            {playlists.map(pl => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
            {playlists.length === 0 && <option value="">No playlists yet</option>}
          </select>
        </div>
        <div>
          <label className="field-label">Category</label>
          <select
            value={categoryOverride}
            onChange={e => { setCategoryOverride(e.target.value); setSaveAsDefault(false); }}
            className="field bg-dialog max-md:text-base"
          >
            <option value="">Keep mosaic category ({defaultCategory})</option>
            {playlist?.categories?.map(cat => (
              <option key={cat} value={cat}>
                {cat}{playlist.defaultMosaicCategory === cat ? ' (default)' : ''}
              </option>
            ))}
          </select>
          {categoryOverride && !isAlreadyPlaylistDefault && playlist && (
            <label className="mt-2.5 flex items-center gap-2.5 cursor-pointer text-body-sm text-on-surface-variant">
              <input
                type="checkbox"
                checked={saveAsDefault}
                onChange={e => setSaveAsDefault(e.target.checked)}
                className="h-4 w-4 shrink-0 cursor-pointer accent-primary"
              />
              <span>Remember "{categoryOverride}" as the default mosaic category for {playlist.name}</span>
            </label>
          )}
          {isAlreadyPlaylistDefault && playlist && (
            <p className="mt-1.5 text-body-sm text-on-surface-variant">
              Saved as the default mosaic category for {playlist.name} (you can change this in Settings → Plugins).
            </p>
          )}
        </div>
      </div>
      <div className="flex justify-end gap-2 px-6 py-5">
        <button type="button" onClick={() => onClose()} disabled={adding} className="md-btn btn btn-text">
          Cancel
        </button>
        <button
          type="button"
          onClick={handleAdd}
          disabled={!selectedPlaylist || adding}
          className="md-btn btn btn-filled"
        >
          {adding && <LoadingIndicator size={20} className="text-current" />}
          Add
        </button>
      </div>
    </Dialog>
  );
}

interface MosaicViewerProps {
  mosaics: MosaicListItem[];
  companionReachable: boolean;
  activeStreams: MosaicRuntimeStatus[];
  sources: ChannelPoolSource[];
  loading: boolean;
  onRefresh: () => void;
}

export default function MosaicViewer({
  mosaics,
  companionReachable,
  activeStreams,
  sources,
  loading,
  onRefresh,
}: MosaicViewerProps) {
  const navigate = useNavigate();
  const isPhone = useIsPhone();
  const { hideUrls, scrollTarget, setScrollTarget } = useStore();
  const { playlists } = usePlaylists();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingMosaic, setEditingMosaic] = useState<Mosaic | null>(null);
  const [addingMosaic, setAddingMosaic] = useState<MosaicListItem | null>(null);
  const [deletingMosaic, setDeletingMosaic] = useState<MosaicListItem | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const cardRefs = useRef(new Map<string, HTMLDivElement>());

  // Poll live viewer counts only while at least one mosaic is actively running (zero polling while idle).
  useEffect(() => {
    if (activeStreams.length === 0) return;
    const timer = setInterval(() => onRefresh(), 5000);
    return () => clearInterval(timer);
  }, [activeStreams.length, onRefresh]);

  // Spotlight jump: scroll to and flash the requested mosaic card.
  useEffect(() => {
    if (scrollTarget?.kind !== 'channelPool') return;
    const target = mosaics.find(m => m.id === scrollTarget.id);
    if (!target) return;
    const el = cardRefs.current.get(target.id);
    if (el) el.scrollIntoView({ behavior: 'instant', block: 'center' });
    setHighlightedId(target.id);
    setScrollTarget(null);
    const timer = setTimeout(() => setHighlightedId(null), 1800);
    return () => clearTimeout(timer);
  }, [scrollTarget, mosaics, setScrollTarget]);

  const fullStreamUrl = (shortId: number) => `${window.location.origin}/mosaic/${shortId}.ts`;

  const handleCopyUrl = async (mosaic: MosaicListItem) => {
    if (await copyToClipboard(fullStreamUrl(mosaic.shortId))) {
      setCopiedId(mosaic.id);
      setTimeout(() => setCopiedId(cur => (cur === mosaic.id ? null : cur)), 2000);
    } else {
      notifyError(null, "Couldn't copy the link. Select it and copy it yourself.");
    }
  };

  const handleDuplicate = async (mosaic: MosaicListItem) => {
    try {
      await api.createMosaic({
        name: `${mosaic.name} (copy)`,
        logo: mosaic.logo,
        category: mosaic.category,
        layout: mosaic.layout,
        slots: mosaic.slots,
        audioMode: mosaic.audioMode,
        audioSlotIndex: mosaic.audioSlotIndex,
        backgroundColor: mosaic.backgroundColor,
        gapPx: mosaic.gapPx,
        resolutionOverride: mosaic.resolutionOverride,
        fpsOverride: mosaic.fpsOverride,
      });
      triggerMosaicRefresh();
      notifyInfo(`Duplicated "${mosaic.name}".`);
    } catch (e) {
      console.error(e);
      notifyError(e, "Couldn't duplicate that mosaic.");
    }
  };

  const handleDelete = async () => {
    if (!deletingMosaic) return;
    const target = deletingMosaic;
    setDeletingMosaic(null);
    try {
      await api.deleteMosaic(target.id);
      triggerMosaicRefresh();
      notifyInfo(`Deleted "${target.name}".`);
    } catch (e) {
      console.error(e);
      notifyError(e, "Couldn't delete that mosaic.");
    }
  };

  const handleStop = async (mosaicId: string) => {
    setStoppingId(mosaicId);
    try {
      await api.stopMosaic(mosaicId);
      triggerMosaicRefresh();
    } catch (e) {
      console.error(e);
      notifyError(e, "Couldn't stop that mosaic stream.");
    } finally {
      setStoppingId(null);
    }
  };

  const handleStopAll = async () => {
    setStoppingId('all');
    try {
      await api.stopAllMosaics();
      triggerMosaicRefresh();
    } catch (e) {
      console.error(e);
      notifyError(e, "Couldn't stop the running mosaic streams.");
    } finally {
      setStoppingId(null);
    }
  };

  const openNew = () => {
    setEditingMosaic(null);
    setEditorOpen(true);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 relative">
      {/* Desktop title header */}
      <div className="hidden md:flex items-center justify-between gap-3 px-6 pt-5 pb-4 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-headline-sm text-on-surface truncate">Mosaics</h1>
            <span className="tag">{mosaics.length}</span>
            {activeStreams.length > 0 && (
              <span className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-secondary-container text-on-secondary-container text-label-md">
                <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
                {activeStreams.length} live
              </span>
            )}
          </div>
          <p className="text-body-sm text-on-surface-variant mt-0.5">
            On-demand multi-view streams built from your sources. Streams start only while a player is watching.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeStreams.length > 0 && (
            <button
              type="button"
              onClick={handleStopAll}
              disabled={stoppingId === 'all'}
              className="md-btn btn btn-outlined"
            >
              <Icon name="stop_circle" className="text-[20px]" />
              Stop all
            </button>
          )}
          <button type="button" onClick={onRefresh} className="md-btn icon-btn" title="Refresh status" aria-label="Refresh status">
            <Icon name="refresh" className="text-[22px]" />
          </button>
          <button type="button" onClick={openNew} className="md-btn btn btn-filled">
            <Icon name="add" className="text-[20px]" />
            New mosaic
          </button>
        </div>
      </div>

      {/* Companion offline banner (still lets users organize & edit mosaics) */}
      {!loading && !companionReachable && (
        <div className="shrink-0 flex items-start gap-3 mx-6 max-md:mx-3 mb-3 px-4 py-3 rounded-xl bg-error-container text-on-error-container">
          <Icon name="warning" className="text-[22px] shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-label-lg">m3u4me-mosaic companion isn't connected</p>
            <p className="text-body-sm opacity-90 mt-0.5">
              You can still build and organize mosaics here, but players won't be able to stream them until the companion service is running.
            </p>
            <div className="flex items-center gap-1 mt-1.5 -ml-3">
              <button
                type="button"
                onClick={() => navigate('/settings')}
                className="md-btn btn btn-text text-on-error-container"
              >
                <Icon name="settings" className="text-[18px]" />
                Open plugin settings
              </button>
              <button
                type="button"
                onClick={onRefresh}
                className="md-btn btn btn-text text-on-error-container"
              >
                <Icon name="refresh" className="text-[18px]" />
                Check again
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 max-md:px-3 pb-24 md:pb-6">
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <LoadingIndicator size={48} />
          </div>
        ) : mosaics.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center px-6 max-w-md">
              <div className="mx-auto mb-5 w-16 h-16 rounded-full flex items-center justify-center bg-secondary-container text-on-secondary-container">
                <Icon name="grid_view" className="text-[28px]" />
              </div>
              <p className="text-title-md text-on-surface">No mosaics yet</p>
              <p className="mt-1 text-body-md text-on-surface-variant">
                Combine 2 or more channels from your sources into one custom multi-view stream, then add it to any playlist.
              </p>
              <button type="button" onClick={openNew} className="md-btn btn btn-filled mt-6">
                <Icon name="add" className="text-[20px]" />
                New mosaic
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
            {mosaics.map(mosaic => {
              const streamUrl = fullStreamUrl(mosaic.shortId);
              const runtime = mosaic.runtime;
              const isLive = Boolean(runtime);
              const isHighlighted = highlightedId === mosaic.id;
              return (
                <div
                  key={mosaic.id}
                  ref={el => {
                    if (el) cardRefs.current.set(mosaic.id, el);
                    else cardRefs.current.delete(mosaic.id);
                  }}
                  className={`rounded-2xl border p-4 flex flex-col gap-3.5 transition-colors ${
                    isHighlighted
                      ? 'bg-tertiary-container border-transparent'
                      : 'bg-surface-container/55 border-outline-variant'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row gap-3.5 min-w-0">
                    {/* Lightweight 16:9 SVG preview with channel logos */}
                    <div className="sm:w-44 shrink-0">
                      <MosaicLayoutPreview
                        slots={mosaic.slots}
                        gapPx={mosaic.gapPx}
                        audioMode={mosaic.audioMode}
                        audioSlotIndex={mosaic.audioSlotIndex}
                      />
                    </div>

                    <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-title-md text-on-surface truncate" title={mosaic.name}>
                          {mosaic.name}
                        </h3>
                        {isLive && runtime && (
                          <span className="shrink-0 inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-secondary-container text-on-secondary-container text-label-sm">
                            <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                            {runtime.state === 'starting'
                              ? 'Starting…'
                              : runtime.state === 'draining'
                                ? 'Stopping soon'
                                : `Live · ${runtime.viewers} viewer${runtime.viewers === 1 ? '' : 's'}`}
                            {' · '}
                            {runtime.encoder === 'software' ? 'CPU' : runtime.encoder.toUpperCase()}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-label-sm text-on-surface-variant">
                        <span className="tag">{layoutLabel(mosaic.layout)}</span>
                        <span className="tag">{mosaic.slots.length} channels</span>
                        <span className="tag">{AUDIO_LABELS[mosaic.audioMode]}</span>
                        {mosaic.playlistCount > 0 && (
                          <span className="tag">In {mosaic.playlistCount} playlist{mosaic.playlistCount === 1 ? '' : 's'}</span>
                        )}
                      </div>

                      <p className="text-body-sm text-on-surface-variant line-clamp-2">
                        {mosaic.slots.map(s => {
                          const srcName = sources.find(src => src.id === s.sourceId)?.name;
                          return srcName ? `${s.snapshot.name} (${srcName})` : s.snapshot.name;
                        }).join(' · ')}
                      </p>

                      {mosaic.missingSlots.length > 0 && (
                        <p className="text-body-sm text-warning flex items-center gap-1">
                          <Icon name="warning" className="text-[16px] shrink-0" />
                          {mosaic.missingSlots.length} source channel{mosaic.missingSlots.length === 1 ? '' : 's'} no longer in source (using saved link).
                        </p>
                      )}

                      {runtime && runtime.offlineSlots.length > 0 && (
                        <p className="text-body-sm text-warning flex items-center gap-1">
                          <Icon name="videocam_off" className="text-[16px] shrink-0" />
                          {runtime.offlineSlots.length === 1
                            ? `Tile ${runtime.offlineSlots[0] + 1} couldn't open — showing dark placeholder.`
                            : `Tiles ${runtime.offlineSlots.map(i => i + 1).join(', ')} couldn't open — showing dark placeholders.`}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Stream link row */}
                  {!hideUrls && (
                    <div className="flex items-center h-10 pl-3.5 pr-1 rounded-xl bg-surface-container-highest">
                      <span className="flex-1 min-w-0 truncate text-body-sm font-mono text-on-surface select-all" title={streamUrl}>
                        {streamUrl}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyUrl(mosaic)}
                        className="md-btn icon-btn w-8 h-8"
                        title="Copy stream link"
                        aria-label="Copy stream link"
                      >
                        {copiedId === mosaic.id
                          ? <Icon name="check" className="text-[18px] text-primary" />
                          : <Icon name="content_copy" className="text-[18px]" />}
                      </button>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAddingMosaic(mosaic)}
                        className="md-btn btn btn-tonal h-9 px-3.5"
                      >
                        <Icon name="playlist_add" className="text-[20px]" />
                        Add to playlist
                      </button>
                      {hideUrls && (
                        <button
                          type="button"
                          onClick={() => handleCopyUrl(mosaic)}
                          className="md-btn btn btn-outlined h-9 px-3"
                        >
                          <Icon name={copiedId === mosaic.id ? 'check' : 'content_copy'} className="text-[18px]" />
                          {copiedId === mosaic.id ? 'Copied' : 'Copy link'}
                        </button>
                      )}
                      {isLive && (
                        <button
                          type="button"
                          onClick={() => handleStop(mosaic.id)}
                          disabled={stoppingId === mosaic.id}
                          className="md-btn btn btn-outlined h-9 px-3"
                        >
                          <Icon name="stop_circle" className="text-[18px]" />
                          Stop
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => { setEditingMosaic(mosaic); setEditorOpen(true); }}
                        className="md-btn icon-btn w-9 h-9"
                        title="Edit mosaic"
                        aria-label="Edit mosaic"
                      >
                        <Icon name="edit" className="text-[20px]" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDuplicate(mosaic)}
                        className="md-btn icon-btn w-9 h-9"
                        title="Duplicate mosaic"
                        aria-label="Duplicate mosaic"
                      >
                        <Icon name="file_copy" className="text-[20px]" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingMosaic(mosaic)}
                        className="md-btn icon-btn w-9 h-9 hover:text-error"
                        title="Delete mosaic"
                        aria-label="Delete mosaic"
                      >
                        <Icon name="delete" className="text-[20px]" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Phone FAB for creating a new mosaic */}
      {isPhone && mosaics.length > 0 && (
        <button
          type="button"
          onClick={openNew}
          className="md-btn fab fixed right-4 bottom-20 z-30"
          aria-label="New mosaic"
          title="New mosaic"
        >
          <Icon name="add" className="text-[24px]" />
        </button>
      )}

      {/* Editor modal / sheet */}
      <MosaicEditorDialog
        open={editorOpen}
        editing={editingMosaic}
        sources={sources}
        onClose={() => setEditorOpen(false)}
        onSaved={() => {
          setEditorOpen(false);
          triggerMosaicRefresh();
          notifyInfo(editingMosaic ? 'Mosaic saved.' : 'Mosaic created.');
        }}
      />

      {/* Add to playlist dialog */}
      {addingMosaic && (
        <AddMosaicToPlaylistModal
          mosaic={addingMosaic}
          playlists={playlists}
          onClose={() => setAddingMosaic(null)}
        />
      )}

      {/* Delete confirmation */}
      {deletingMosaic && (
        <ConfirmDialog
          title="Delete mosaic"
          confirmLabel="Delete"
          danger
          onConfirm={handleDelete}
          onClose={() => setDeletingMosaic(null)}
        >
          <p>"{deletingMosaic.name}" will be removed and its stream link will stop working.</p>
          {deletingMosaic.playlistCount > 0 && (
            <div className="mt-4 flex gap-3 rounded-xl bg-tertiary-container text-on-tertiary-container p-3">
              <Icon name="warning" className="text-[24px] shrink-0" />
              <p>
                This mosaic is currently in {deletingMosaic.playlistCount} playlist{deletingMosaic.playlistCount === 1 ? '' : 's'}. You may want to remove it from {deletingMosaic.playlistCount === 1 ? 'that playlist' : 'those playlists'} too.
              </p>
            </div>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
