import { useEffect, useState, useCallback } from 'react';
import { notifyError, AuthExpiredError } from './store';

// ── Session token management ────────────────────────────────────────
const SESSION_KEY = 'm3u4me-session-token';

export function getSessionToken(): string | null {
  return sessionStorage.getItem(SESSION_KEY);
}

export function setSessionToken(token: string) {
  sessionStorage.setItem(SESSION_KEY, token);
}

export function clearSessionToken() {
  sessionStorage.removeItem(SESSION_KEY);
}

function authHeaders(): Record<string, string> {
  const token = getSessionToken();
  return token ? { 'Authorization': `Bearer ${token}` } : {};
}

/** Pulls the `{ error }` message out of a failed JSON response, falling back to a generic one. */
async function extractErrorMessage(res: Response): Promise<string> {
  try {
    const data = await res.clone().json();
    if (data && typeof data.error === 'string') return data.error;
  } catch {
    // Response body wasn't JSON — fall through to the generic message below.
  }
  return `Request failed (${res.status})`;
}

/**
 * Wraps fetch to inject auth token, handle 401s globally, and throw on non-2xx responses so
 * failures actually reach callers' catch blocks instead of being treated as success. The
 * /api/auth/ endpoints are exempted since their callers inspect `ok`/`status` themselves to
 * show inline form errors (wrong password, etc.) rather than a generic failure.
 */
async function authFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const headers = { ...authHeaders(), ...(options.headers as Record<string, string> || {}) };
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && !url.includes('/api/auth/')) {
    clearSessionToken();
    window.dispatchEvent(new Event('auth-expired'));
    throw new AuthExpiredError(await extractErrorMessage(res));
  }
  if (!res.ok && !url.includes('/api/auth/')) {
    throw new Error(await extractErrorMessage(res));
  }
  return res;
}

export interface Playlist {
  id: string;
  name: string;
  userId: string;
  categories: string[];
  exportId: string;
  shortId: number;
  lastDownloadedAt: number | null;
  syncLogReadAt?: number | null;
  defaultMosaicCategory?: string | null;
  createdAt: number;
  updatedAt: number;
  /** Response-only (GET /api/playlists): every channel in the playlist, hidden ones included. */
  channelCount?: number;
  /** Response-only (GET /api/playlists): channels with a sync suggestion waiting. */
  pendingSyncCount?: number;
  /** Response-only (GET /api/playlists): sync log entries newer than syncLogReadAt. */
  unreadSyncLogCount?: number;
}

// ── Channel sync ("linking") ──
// Mirrors the types in server.ts; see the comments there for how sync uses each field.
export type SyncField = 'url' | 'name' | 'logo' | 'tvgId';
export const SYNC_FIELDS: SyncField[] = ['url', 'name', 'logo', 'tvgId'];
export type SyncFieldToggles = Record<SyncField, boolean>;

export interface PoolSnapshot {
  name: string;
  url: string;
  logo: string | null;
  tvgId: string | null;
  category: string;
  httpReferrer?: string | null;
  httpUserAgent?: string | null;
}

export interface ChannelLink {
  sourceId: string;
  poolEntryId: string;
  fields: SyncFieldToggles;
  lastPool: PoolSnapshot;
  pending: Partial<Record<SyncField, string | null>>;
  lost: boolean;
  missingRefreshes?: number;
}

export interface SyncLogEntry {
  id: string;
  playlistId: string;
  channelId: string | null;
  channelName: string;
  sourceName: string;
  timestamp: number;
  type: 'updated' | 'suggested' | 'applied' | 'dismissed' | 'lost' | 'returned' | 'held' | 'linked' | 'unlinked';
  field?: SyncField;
  oldValue?: string | null;
  newValue?: string | null;
  count?: number;
  reason?: 'source-deleted';
}

export interface AppSettings {
  defaultSyncFields: SyncFieldToggles;
  plugins?: {
    mosaic?: MosaicPluginSettings;
  };
  /** False until the first-run setup is finished; making the first playlist finishes it. Only
   * the server sets it (PUT /api/settings ignores it). */
  onboardingDone: boolean;
}

// ── Stream Mosaics integration types (mirrors mosaic.ts) ──
export const MOSAICS_SOURCE_ID = '__mosaics__';

/** Returns the mosaic's numeric shortId when a channel's stream link points to a local
 * Stream Mosaics stream ("/mosaic/1.ts" or "http://.../mosaic/1.ts"), or null otherwise. */
export function parseMosaicShortId(url?: string | null): number | null {
  const m = (url || '').trim().match(/^(?:https?:\/\/[^/]+)?\/mosaic\/(\d+)\.ts$/i);
  return m ? parseInt(m[1], 10) : null;
}

export type MosaicLayoutId =
  | '2x1'
  | '1x2'
  | 'pip'
  | '1+2-right'
  | '3x1'
  | '2x2'
  | '1+3-right'
  | '1+3-bottom'
  | '3x2'
  | '3x3'
  | 'custom';

export type MosaicAudioMode = 'slot' | 'tracks' | 'mix' | 'mute';
export type MosaicResolution = '540p' | '720p' | '1080p';
export type MosaicFps = 15 | 20 | 25 | 30;
export type MosaicHwEncoder = 'vaapi' | 'nvenc' | 'videotoolbox' | 'v4l2m2m';
export type MosaicHwAccel = 'auto' | 'none' | MosaicHwEncoder;

export interface MosaicPluginSettings {
  enabled: boolean;
  companionUrl: string;
  companionSecret: string;
  resolution: MosaicResolution;
  fps: MosaicFps;
  hwAccel: MosaicHwAccel;
  lowCpuMode: boolean;
  maxConcurrentStreams: number;
  idleTimeoutSeconds: number;
}

export interface MosaicSlot {
  x: number;
  y: number;
  w: number;
  h: number;
  sourceId: string;
  poolEntryId: string;
  snapshot: PoolSnapshot;
  fit: 'contain' | 'cover';
}

export interface Mosaic {
  id: string;
  shortId: number;
  name: string;
  logo: string | null;
  category: string;
  layout: MosaicLayoutId;
  slots: MosaicSlot[];
  audioMode: MosaicAudioMode;
  audioSlotIndex: number;
  backgroundColor: string;
  gapPx: number;
  resolutionOverride: MosaicResolution | null;
  fpsOverride: MosaicFps | null;
  createdAt: number;
  updatedAt: number;
}

export interface MosaicCompanionCapabilities {
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  cpuCount: number;
  hwEncoders: MosaicHwEncoder[];
  vaapiDevice: string | null;
  recommendedEncoder: MosaicHwEncoder | 'software' | null;
  platform: string;
  arch: string;
  service: string;
  version: string;
  activeStreams: number;
}

export interface MosaicRuntimeStatus {
  mosaicId: string;
  state: 'starting' | 'running' | 'draining';
  viewers: number;
  encoder: MosaicHwEncoder | 'software';
  startedAt: number;
  offlineSlots: number[];
  lastError: string | null;
}

export interface MosaicCompanionCheck {
  reachable: boolean;
  url: string | null;
  autoDetected: boolean;
  authRequired: boolean;
  authError: boolean;
  capabilities: MosaicCompanionCapabilities | null;
  error: string | null;
}

export interface MosaicListItem extends Mosaic {
  playlistCount: number;
  missingSlots: number[];
  runtime: MosaicRuntimeStatus | null;
}

export interface MosaicsResponse {
  mosaics: MosaicListItem[];
  companionReachable: boolean;
  companionUrl: string | null;
  activeStreams: MosaicRuntimeStatus[];
}

export type MosaicDraft = Omit<Mosaic, 'id' | 'shortId' | 'createdAt' | 'updatedAt'>;

export interface Channel {
  id: string;
  playlistId: string;
  name: string;
  url: string;
  logo: string | null;
  tvgId: string | null;
  category: string;
  /** Headers some providers need before they'll serve the stream. Absent when not needed. */
  httpReferrer?: string | null;
  httpUserAgent?: string | null;
  order: number;
  isHidden?: boolean;
  link?: ChannelLink;
  hiddenBySync?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EpgSource {
  id: string;
  name: string;
  url: string;
  type: 'xml' | 'xtream';
  xtreamCredentials?: {
    username: string;
    password: string;
  };
  refreshIntervalHours: number;
  lastFetched: number | null;
  lastFetchError: string | null;
  channelCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface EpgChannel {
  id: string;
  displayName: string;
  icon: string | null;
  sourceId: string;
  sourceName: string;
}

export interface EpgProgramme {
  channel: string;
  title: string;
  desc: string | null;
  start: string;
  stop: string;
  category: string | null;
  date: string | null;
  episodeNum: string | null;
  icon: string | null;
  rating: string | null;
  [key: string]: any;
}

export interface ChannelPoolSource {
  id: string;
  name: string;
  type: 'xtream' | 'playlist-url' | 'playlist-file';
  url: string | null;
  xtreamCredentials?: { username: string; password: string };
  /** Sent as the User-Agent header when downloading. Absent/empty = the app's default. */
  userAgent?: string | null;
  refreshIntervalHours: number;
  lastFetched: number | null;
  /** A plain-language reason the last download failed; null once one succeeds. */
  lastFetchError: string | null;
  lastFetchErrorAt?: number | null;
  channelCount: number;
  createdAt: number;
  updatedAt: number;
  /** Response-only (GET /api/channel-pool/sources): playlist channels linked to this source. */
  linkedChannelCount?: number;
}

export interface ChannelPoolEntry {
  id: string;
  sourceId: string;
  name: string;
  url: string;
  logo: string | null;
  category: string;
  tvgId: string | null;
  httpReferrer?: string | null;
  httpUserAgent?: string | null;
  /** Response-only (source channels list): playlists with a channel linked to this entry. */
  linkedPlaylistIds?: string[];
}

/** A pool channel offered by the "Link to source" dialog. */
export interface LinkCandidate extends ChannelPoolEntry {
  sourceName: string;
  match: 'url' | 'name' | 'search';
}

export interface ChannelPoolChangeLog {
  id: string;
  sourceId: string;
  sourceName: string;
  timestamp: number;
  added: { name: string; category: string }[];
  removed: { name: string; category: string }[];
  renamed: { oldName: string; newName: string; category: string }[];
}

/** One hit from /api/search — a channel from a playlist, channel pool source, or EPG
 * source. `containerId`/`containerName` point at whichever playlist/source it belongs
 * to; `category` is null for `epg` results since EPG channels aren't categorized. */
export interface SearchResult {
  kind: 'playlist' | 'channelPool' | 'epg';
  id: string;
  containerId: string;
  containerName: string;
  category: string | null;
  name: string;
  url: string | null;
  tvgId: string | null;
  logo: string | null;
  isHidden?: boolean;
}

/** Response shape of GET /api/stats — powers the homescreen's stat tiles. */
export interface Stats {
  playlistCount: number;
  playlistChannelCount: number;
  channelPoolSourceCount: number;
  channelPoolChannelCount: number;
  epgSourceCount: number;
  epgChannelCount: number;
  lastPlaylistDownload: number | null;
  latestChannelPoolAdditions: ChannelPoolChangeLog | null;
  /** Linked channels with a sync suggestion waiting, across all playlists. */
  pendingSyncCount: number;
  pendingSyncPlaylists: { id: string; name: string; count: number }[];
}

/** Response shape of POST /api/backup/restore: what the restored backup contains. */
export interface RestoreResult {
  playlists: number;
  channels: number;
  channelPoolSources: number;
  epgSources: number;
  onboardingDone: boolean;
}

// Custom event target for triggering refetches across components
export const dbEvents = new EventTarget();
export const triggerRefresh = () => dbEvents.dispatchEvent(new Event('refresh'));
// For a change to one channel's own fields (name, link, logo, TV guide id, hidden). The server
// answers such a save with the saved channel, so instead of downloading the whole playlist
// again (and the sources and guides, which can't have changed), every loaded channel list just
// swaps that one channel in, and only the small playlist list and Home's numbers are fetched
// again, for their counts and badges. Typing quickly through many channels stays instant.
export const applySavedChannel = (channel: Channel) => {
  dbEvents.dispatchEvent(new CustomEvent('channel-saved', { detail: channel }));
  dbEvents.dispatchEvent(new Event('counts-changed'));
};
export const epgEvents = new EventTarget();
export const triggerEpgRefresh = () => epgEvents.dispatchEvent(new Event('refresh'));
export const channelPoolEvents = new EventTarget();
export const triggerChannelPoolRefresh = () => channelPoolEvents.dispatchEvent(new Event('refresh'));
export const mosaicEvents = new EventTarget();
export const triggerMosaicRefresh = () => mosaicEvents.dispatchEvent(new Event('refresh'));
export const settingsEvents = new EventTarget();
export const triggerSettingsRefresh = () => settingsEvents.dispatchEvent(new Event('refresh'));

export const api = {
  getPlaylists: () => authFetch('/api/playlists').then(r => r.json()),
  createPlaylist: (name: string) => authFetch('/api/playlists', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({name}) }).then(r=>r.json()),
  importPlaylist: (data: { name: string; url?: string; content?: string; confirmWarning?: boolean }) =>
    authFetch('/api/playlists/import', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }).then(r => r.json()) as Promise<Playlist | { warning: string } | { error: string }>,
  updatePlaylist: (playlistId: string, updates: any) => authFetch(`/api/playlists/${playlistId}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(updates) }),
  /** Saves the order playlists are listed in. Their links don't change. */
  reorderPlaylists: (ids: string[]) => authFetch('/api/playlists/reorder', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ids}) }),
  deletePlaylist: (playlistId: string) => authFetch(`/api/playlists/${playlistId}`, { method: 'DELETE' }),
  getChannels: (playlistId: string) => authFetch(`/api/playlists/${playlistId}/channels`).then(r => r.json()),
  // Answers with the channel as saved, for applySavedChannel().
  updateChannel: (playlistId: string, channelId: string, updates: any) => authFetch(`/api/playlists/${playlistId}/channels/${channelId}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(updates) }).then(r => r.json()) as Promise<Channel>,
  deleteChannel: (playlistId: string, channelId: string) => authFetch(`/api/playlists/${playlistId}/channels/${channelId}`, { method: 'DELETE' }),
  bulkAddChannels: (playlistId: string, channels: any[]) => authFetch(`/api/playlists/${playlistId}/channels/bulk`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({channels}) }),
  bulkUpdateChannels: (playlistId: string, ids: string[], updates: any) => authFetch(`/api/playlists/${playlistId}/channels/bulk-update`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ids, updates}) }),
  bulkUpdateManyChannels: (playlistId: string, updates: { id: string, changes: any }[]) => authFetch(`/api/playlists/${playlistId}/channels/bulk-update-many`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({updates}) }),
  bulkDeleteChannels: (playlistId: string, ids: string[]) => authFetch(`/api/playlists/${playlistId}/channels/bulk-delete`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ids}) }),
  reorderChannels: (playlistId: string, orders: Record<string, number>) => authFetch(`/api/playlists/${playlistId}/channels/reorder`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({orders}) }),
  search: (q: string) => authFetch(`/api/search?q=${encodeURIComponent(q)}`).then(r => r.json()) as Promise<SearchResult[]>,
  healthCheck: (channels: { id: string; url: string; referrer?: string | null; userAgent?: string | null }[]) =>
    authFetch('/api/health-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channels }) }).then(r => r.json()),
  bulkReplace: (playlistId: string, search: string, replace: string, field: string, ids?: string[]) =>
    authFetch(`/api/playlists/${playlistId}/channels/bulk-replace`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ search, replace, field, ...(ids ? { ids } : {}) }) }).then(r => r.json()),

  // Auth
  getAuthStatus: () => fetch('/api/auth/status').then(r => r.json()),
  login: (password: string) => fetch('/api/auth/login', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ password }) }).then(r => r.json().then(data => ({ ...data, ok: r.ok, status: r.status }))),
  setPassword: (password: string, currentPassword?: string) => authFetch('/api/auth/set-password', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ password, currentPassword }) }).then(r => r.json().then(data => ({ ...data, ok: r.ok, status: r.status }))),
  recover: (recoveryKey: string, newPassword: string) => fetch('/api/auth/recover', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ recoveryKey, newPassword }) }).then(r => r.json().then(data => ({ ...data, ok: r.ok, status: r.status }))),
  removePassword: (currentPassword: string) => authFetch('/api/auth/remove-password', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ currentPassword }) }).then(r => r.json().then(data => ({ ...data, ok: r.ok, status: r.status }))),
  logout: () => authFetch('/api/auth/logout', { method: 'POST' }),

  // EPG Sources
  getEpgSources: () => authFetch('/api/epg-sources').then(r => r.json()) as Promise<EpgSource[]>,
  createEpgSource: (data: { name: string; url: string; type: 'xml' | 'xtream'; xtreamCredentials?: { username: string; password: string }; refreshIntervalHours?: number }) =>
    authFetch('/api/epg-sources', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }).then(r => r.json()) as Promise<EpgSource>,
  updateEpgSource: (id: string, updates: Partial<EpgSource>) =>
    authFetch(`/api/epg-sources/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(updates) }).then(r => r.json()),
  deleteEpgSource: (id: string) => authFetch(`/api/epg-sources/${id}`, { method: 'DELETE' }),
  refreshEpgSource: (id: string) =>
    authFetch(`/api/epg-sources/${id}/refresh`, { method: 'POST' }).then(r => r.json()),
  getEpgChannels: (sourceId: string) =>
    authFetch(`/api/epg-sources/${sourceId}/channels`).then(r => r.json()) as Promise<EpgChannel[]>,
  getEpgPrograms: (sourceId: string, channelId: string) =>
    authFetch(`/api/epg-sources/${sourceId}/programs/${encodeURIComponent(channelId)}`).then(r => r.json()) as Promise<EpgProgramme[]>,
  searchTvgIds: (query: string) =>
    authFetch(`/api/epg/tvg-ids?q=${encodeURIComponent(query)}`).then(r => r.json()) as Promise<EpgChannel[]>,
  resolveTvgIds: (ids: string[]) =>
    authFetch('/api/epg/resolve-tvg-ids', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ ids }) }).then(r => r.json()) as Promise<Record<string, { displayName: string; sourceName: string }>>,
  // What's on around now for the given guide channels (at most 200 per call). The guide view
  // asks for the rows on screen only; a big guide has far too many programmes to send at once.
  getEpgNow: (sourceId: string, channelIds: string[]) =>
    authFetch(`/api/epg-sources/${sourceId}/now`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ channelIds }) }).then(r => r.json()) as Promise<{ programmes: Record<string, EpgProgramme[]> }>,

  // Channel Pool Sources
  getChannelPoolSources: () => authFetch('/api/channel-pool/sources').then(r => r.json()) as Promise<ChannelPoolSource[]>,
  validateChannelPoolSourceUrl: (url: string, userAgent?: string | null) =>
    authFetch('/api/channel-pool/validate-url', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ url, userAgent }) }).then(r => r.json()) as Promise<{ warning: string | null }>,
  createChannelPoolSource: (data: { name: string; type: 'xtream' | 'playlist-url' | 'playlist-file'; url?: string; xtreamCredentials?: { username: string; password: string }; userAgent?: string | null; refreshIntervalHours?: number }) =>
    authFetch('/api/channel-pool/sources', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }).then(r => r.json()) as Promise<ChannelPoolSource>,
  updateChannelPoolSource: (id: string, updates: Partial<ChannelPoolSource>) =>
    authFetch(`/api/channel-pool/sources/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(updates) }).then(r => r.json()),
  deleteChannelPoolSource: (id: string) => authFetch(`/api/channel-pool/sources/${id}`, { method: 'DELETE' }),
  refreshChannelPoolSource: (id: string) =>
    authFetch(`/api/channel-pool/sources/${id}/refresh`, { method: 'POST' }).then(r => r.json()) as Promise<{ success: boolean; channelCount: number; changed: boolean }>,
  getChannelPoolChannels: (sourceId: string, search?: string, category?: string, sort?: 'name' | 'original') => {
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (category) params.set('category', category);
    if (sort) params.set('sort', sort);
    const qs = params.toString();
    return authFetch(`/api/channel-pool/sources/${sourceId}/channels${qs ? '?' + qs : ''}`).then(r => r.json()) as Promise<ChannelPoolEntry[]>;
  },
  getChannelPoolCategories: (sourceId: string) =>
    authFetch(`/api/channel-pool/sources/${sourceId}/categories`).then(r => r.json()) as Promise<string[]>,
  getChannelPoolChangelog: (page?: number) =>
    authFetch(`/api/channel-pool/changelog${page ? '?page=' + page : ''}`).then(r => r.json()) as Promise<{ logs: ChannelPoolChangeLog[]; hasMore: boolean }>,
  uploadChannelPoolSource: (data: { name: string; content: string; filename: string }) =>
    authFetch('/api/channel-pool/sources/upload', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }).then(r => r.json()) as Promise<ChannelPoolSource>,

  // App version (package.json), for the update check in AppInfo.tsx. Behind the password like
  // the rest of /api, so it has to send the session token too.
  getVersion: () => authFetch('/api/version').then(r => r.json()) as Promise<{ version: string }>,

  // Homescreen
  getStats: () => authFetch('/api/stats').then(r => r.json()) as Promise<Stats>,

  // Settings
  getSettings: () => authFetch('/api/settings').then(r => r.json()) as Promise<AppSettings>,
  updateSettings: (updates: Partial<AppSettings>) =>
    authFetch('/api/settings', { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(updates) }).then(r => r.json()) as Promise<AppSettings>,

  // Stream Mosaics plugin
  getMosaicPluginStatus: (opts?: { url?: string; secret?: string; refresh?: boolean }) => {
    const params = new URLSearchParams();
    if (opts?.url !== undefined) params.set('url', opts.url);
    if (opts?.secret !== undefined) params.set('secret', opts.secret);
    if (opts?.refresh) params.set('refresh', '1');
    const qs = params.toString();
    return authFetch(`/api/plugins/mosaic/status${qs ? '?' + qs : ''}`).then(r => r.json()) as Promise<MosaicCompanionCheck>;
  },
  getMosaics: () => authFetch('/api/mosaics').then(r => r.json()) as Promise<MosaicsResponse>,
  createMosaic: (data: MosaicDraft) =>
    authFetch('/api/mosaics', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }).then(r => r.json()) as Promise<Mosaic>,
  updateMosaic: (id: string, data: MosaicDraft) =>
    authFetch(`/api/mosaics/${id}`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }).then(r => r.json()) as Promise<Mosaic>,
  deleteMosaic: (id: string) => authFetch(`/api/mosaics/${id}`, { method: 'DELETE' }),
  stopMosaic: (id: string) => authFetch(`/api/mosaics/${id}/stop`, { method: 'POST' }).then(r => r.json()),
  stopAllMosaics: () => authFetch('/api/mosaics/stop-all', { method: 'POST' }).then(r => r.json()),

  // Backup & restore
  downloadBackup: () => authFetch('/api/backup').then(r => r.blob()),
  // Sent as the raw file rather than JSON, see POST /api/backup/restore in server.ts.
  restoreBackup: (file: File) =>
    authFetch('/api/backup/restore', { method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: file }).then(r => r.json()) as Promise<RestoreResult>,

  // Channel sync
  getLinkCandidates: (playlistId: string, channelId: string, q?: string) =>
    authFetch(`/api/playlists/${playlistId}/channels/${channelId}/link/candidates${q ? '?q=' + encodeURIComponent(q) : ''}`).then(r => r.json()) as Promise<LinkCandidate[]>,
  linkChannel: (playlistId: string, channelId: string, data: { poolEntryId: string; fields: SyncFieldToggles; useSourceValues: SyncField[] }) =>
    authFetch(`/api/playlists/${playlistId}/channels/${channelId}/link`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data) }).then(r => r.json()) as Promise<Channel>,
  updateChannelLink: (playlistId: string, channelId: string, fields: SyncFieldToggles) =>
    authFetch(`/api/playlists/${playlistId}/channels/${channelId}/link`, { method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ fields }) }).then(r => r.json()) as Promise<Channel>,
  unlinkChannel: (playlistId: string, channelId: string) =>
    authFetch(`/api/playlists/${playlistId}/channels/${channelId}/link`, { method: 'DELETE' }),
  applySyncSuggestion: (playlistId: string, channelId: string, field: SyncField) =>
    authFetch(`/api/playlists/${playlistId}/channels/${channelId}/link/apply`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ field }) }).then(r => r.json()) as Promise<Channel>,
  dismissSyncSuggestion: (playlistId: string, channelId: string, field: SyncField) =>
    authFetch(`/api/playlists/${playlistId}/channels/${channelId}/link/dismiss`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ field }) }).then(r => r.json()) as Promise<Channel>,
  bulkUpdateLinkSettings: (playlistId: string, ids: string[], fields: Partial<SyncFieldToggles>) =>
    authFetch(`/api/playlists/${playlistId}/channels/bulk-link-settings`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ ids, fields }) }).then(r => r.json()) as Promise<{ success: boolean; updated: number }>,
  bulkUnlinkChannels: (playlistId: string, ids: string[]) =>
    authFetch(`/api/playlists/${playlistId}/channels/bulk-unlink`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ ids }) }).then(r => r.json()) as Promise<{ success: boolean; unlinked: number }>,
  getSyncLog: (playlistId: string, page?: number) =>
    authFetch(`/api/playlists/${playlistId}/sync-log${page ? '?page=' + page : ''}`).then(r => r.json()) as Promise<{ entries: SyncLogEntry[]; hasMore: boolean; readAt: number | null }>,
  markSyncLogRead: (playlistId: string) =>
    authFetch(`/api/playlists/${playlistId}/sync-log/read`, { method: 'POST' }),
};

export function usePlaylists() {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchPl = useCallback(async () => {
    try {
      const data = await api.getPlaylists();
      setPlaylists(data);
      setError(null);
    } catch (e) {
      console.error(e);
      setError('Failed to load playlists.');
      notifyError(e, 'Failed to load playlists.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPl();
    dbEvents.addEventListener('refresh', fetchPl);
    dbEvents.addEventListener('counts-changed', fetchPl);
    return () => {
      dbEvents.removeEventListener('refresh', fetchPl);
      dbEvents.removeEventListener('counts-changed', fetchPl);
    };
  }, [fetchPl]);

  return { playlists, loading, error, refetch: fetchPl };
}

// Stable placeholder so the "wrong playlist" branch below always returns the *same* array
// reference. Returning a fresh `[]` on every call (as this used to) makes the hook's result
// change identity on every render for as long as `fetchedFor !== playlistId` (i.e. the whole
// time a fetch is in flight) — any effect depending on `channels` then re-fires on every
// render too, and if that effect unconditionally calls setState (as the tvg-id resolution
// effect in PlaylistEditor did), the new state triggers another render, which produces
// another fresh `[]`, forever — a tight render loop that trips React's "Maximum update depth
// exceeded" guard.
const EMPTY_CHANNELS: Channel[] = [];

export function useChannels(playlistId: string | null) {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [fetchedFor, setFetchedFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchCh = useCallback(async () => {
    if (!playlistId) {
      setChannels([]);
      setFetchedFor(null);
      setLoading(false);
      setError(null);
      return;
    }
    try {
      const data = await api.getChannels(playlistId);
      setChannels(data);
      setFetchedFor(playlistId);
      setError(null);
    } catch (e) {
      console.error(e);
      setError('Failed to load channels.');
      notifyError(e, 'Failed to load channels.');
    } finally {
      setLoading(false);
    }
  }, [playlistId]);

  useEffect(() => {
    fetchCh();
    // One saved channel (see applySavedChannel): swap it into the list already here.
    const swapIn = (event: Event) => {
      const saved = (event as CustomEvent).detail as Channel;
      setChannels(list => list.some(c => c.id === saved.id) ? list.map(c => c.id === saved.id ? saved : c) : list);
    };
    dbEvents.addEventListener('refresh', fetchCh);
    dbEvents.addEventListener('channel-saved', swapIn);
    return () => {
      dbEvents.removeEventListener('refresh', fetchCh);
      dbEvents.removeEventListener('channel-saved', swapIn);
    };
  }, [fetchCh]);

  // Return empty channels synchronously when the fetched data is for a different playlist,
  // preventing stale channels from contaminating computations in the new playlist's context.
  return { channels: fetchedFor === playlistId ? channels : EMPTY_CHANNELS, loading, error, refetch: fetchCh };
}

export function useEpgSources() {
  const [sources, setSources] = useState<EpgSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchSources = useCallback(async () => {
    try {
      const data = await api.getEpgSources();
      setSources(data);
      setError(null);
    } catch (e) {
      console.error(e);
      setError('Failed to load EPG sources.');
      notifyError(e, 'Failed to load EPG sources.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSources();
    epgEvents.addEventListener('refresh', fetchSources);
    dbEvents.addEventListener('refresh', fetchSources);
    return () => {
      epgEvents.removeEventListener('refresh', fetchSources);
      dbEvents.removeEventListener('refresh', fetchSources);
    };
  }, [fetchSources]);

  return { sources, loading, error, refetch: fetchSources };
}

export function useChannelPoolSources() {
  const [sources, setSources] = useState<ChannelPoolSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchSources = useCallback(async () => {
    try {
      const data = await api.getChannelPoolSources();
      setSources(data);
      setError(null);
    } catch (e) {
      console.error(e);
      setError('Failed to load channel sources.');
      notifyError(e, 'Failed to load channel sources.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSources();
    channelPoolEvents.addEventListener('refresh', fetchSources);
    dbEvents.addEventListener('refresh', fetchSources);
    return () => {
      channelPoolEvents.removeEventListener('refresh', fetchSources);
      dbEvents.removeEventListener('refresh', fetchSources);
    };
  }, [fetchSources]);

  return { sources, loading, error, refetch: fetchSources };
}

/** Powers the homescreen — refetches on any of the three refresh buses, since a playlist,
 * channel-pool, or EPG mutation anywhere in the app can change what it shows. */
export function useStats() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchStats = useCallback(async () => {
    try {
      const data = await api.getStats();
      setStats(data);
      setError(null);
    } catch (e) {
      console.error(e);
      setError('Failed to load stats.');
      notifyError(e, 'Failed to load stats.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStats();
    dbEvents.addEventListener('refresh', fetchStats);
    dbEvents.addEventListener('counts-changed', fetchStats);
    epgEvents.addEventListener('refresh', fetchStats);
    channelPoolEvents.addEventListener('refresh', fetchStats);
    return () => {
      dbEvents.removeEventListener('refresh', fetchStats);
      dbEvents.removeEventListener('counts-changed', fetchStats);
      epgEvents.removeEventListener('refresh', fetchStats);
      channelPoolEvents.removeEventListener('refresh', fetchStats);
    };
  }, [fetchStats]);

  return { stats, loading, error, refetch: fetchStats };
}

/** Tracks whether the Stream Mosaics plugin is enabled and, only while enabled, its saved
 * mosaics and live companion status. When disabled, never hits /api/mosaics. */
export function useMosaicPlugin() {
  const [enabled, setEnabled] = useState(false);
  const [settings, setSettings] = useState<MosaicPluginSettings | null>(null);
  const [data, setData] = useState<MosaicsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchAll = useCallback(async () => {
    try {
      const appSettings = await api.getSettings();
      const mosaicSettings = appSettings.plugins?.mosaic ?? null;
      const isEnabled = Boolean(mosaicSettings?.enabled);
      setSettings(mosaicSettings);
      setEnabled(isEnabled);
      if (isEnabled) {
        const res = await api.getMosaics();
        setData(res);
      } else {
        setData(null);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
    settingsEvents.addEventListener('refresh', fetchAll);
    mosaicEvents.addEventListener('refresh', fetchAll);
    dbEvents.addEventListener('refresh', fetchAll);
    return () => {
      settingsEvents.removeEventListener('refresh', fetchAll);
      mosaicEvents.removeEventListener('refresh', fetchAll);
      dbEvents.removeEventListener('refresh', fetchAll);
    };
  }, [fetchAll]);

  return {
    enabled,
    settings,
    mosaics: data?.mosaics ?? [],
    companionReachable: data?.companionReachable ?? false,
    companionUrl: data?.companionUrl ?? null,
    activeStreams: data?.activeStreams ?? [],
    loading,
    refetch: fetchAll,
  };
}
