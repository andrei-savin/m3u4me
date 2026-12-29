/**
 * Stream Mosaics integration for m3u4me (main server side).
 *
 * Keeps all mosaic definitions and settings inside m3u4me's data/db.json while delegating
 * FFmpeg transcoding to the optional, separately installed m3u4me-mosaic companion service.
 * When the plugin is disabled (the default), nothing here probes the network or runs timers.
 */
import type express from "express";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { v4 as uuidv4 } from "uuid";

// ── Types (mirrored in src/apiClient.ts) ─────────────────────────────────────

export type MosaicLayoutId =
  | "2x1"
  | "1x2"
  | "pip"
  | "1+2-right"
  | "3x1"
  | "2x2"
  | "1+3-right"
  | "1+3-bottom"
  | "3x2"
  | "3x3"
  | "custom";

export type MosaicAudioMode = "slot" | "tracks" | "mix" | "mute";
export type MosaicResolution = "540p" | "720p" | "1080p";
export type MosaicFps = 15 | 20 | 25 | 30;
export type MosaicHwEncoder = "vaapi" | "nvenc" | "videotoolbox" | "v4l2m2m";
export type MosaicHwAccel = "auto" | "none" | MosaicHwEncoder;

export interface MosaicPluginSettings {
  enabled: boolean;
  /** Empty string = auto-detect (data/mosaic-endpoint.json → m3u4me-mosaic:8085 → 127.0.0.1:8085). */
  companionUrl: string;
  /** Optional shared secret matching MOSAIC_SECRET on m3u4me-mosaic. */
  companionSecret: string;
  resolution: MosaicResolution;
  fps: MosaicFps;
  hwAccel: MosaicHwAccel;
  /** Skips non-reference B-frames before decoding and uses baseline H.264 to slash CPU load on weak hosts. */
  lowCpuMode: boolean;
  maxConcurrentStreams: number;
  idleTimeoutSeconds: number;
}

export interface MosaicPoolSnapshot {
  name: string;
  url: string;
  logo: string | null;
  tvgId: string | null;
  category: string;
  httpReferrer?: string | null;
  httpUserAgent?: string | null;
}

export interface MosaicSlot {
  /** Normalized canvas box (0..1). */
  x: number;
  y: number;
  w: number;
  h: number;
  sourceId: string;
  poolEntryId: string;
  snapshot: MosaicPoolSnapshot;
  fit: "contain" | "cover";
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
  recommendedEncoder: MosaicHwEncoder | "software" | null;
  platform: string;
  arch: string;
  service: string;
  version: string;
  activeStreams: number;
}

export interface MosaicRuntimeStatus {
  mosaicId: string;
  state: "starting" | "running" | "draining";
  viewers: number;
  encoder: MosaicHwEncoder | "software";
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

// ── Defaults & normalization ─────────────────────────────────────────────────

export const DEFAULT_MOSAIC_SETTINGS: MosaicPluginSettings = {
  enabled: false,
  companionUrl: "",
  companionSecret: "",
  resolution: "720p",
  fps: 25,
  hwAccel: "auto",
  lowCpuMode: false,
  maxConcurrentStreams: 1,
  idleTimeoutSeconds: 15,
};

const VALID_LAYOUTS = new Set<MosaicLayoutId>([
  "2x1", "1x2", "pip", "1+2-right", "3x1", "2x2", "1+3-right", "1+3-bottom", "3x2", "3x3", "custom",
]);
const VALID_AUDIO_MODES = new Set<MosaicAudioMode>(["slot", "tracks", "mix", "mute"]);
const VALID_RESOLUTIONS = new Set<MosaicResolution>(["540p", "720p", "1080p"]);
const VALID_FPS = new Set<MosaicFps>([15, 20, 25, 30]);
const VALID_HW_ACCEL = new Set<MosaicHwAccel>(["auto", "none", "vaapi", "nvenc", "videotoolbox", "v4l2m2m"]);

export const RESOLUTION_PROFILES: Record<MosaicResolution, { width: number; height: number; bitrateKbps: number }> = {
  "540p": { width: 960, height: 540, bitrateKbps: 1500 },
  "720p": { width: 1280, height: 720, bitrateKbps: 2500 },
  "1080p": { width: 1920, height: 1080, bitrateKbps: 4500 },
};

export function normalizeMosaicSettings(raw: unknown, fallback: MosaicPluginSettings = DEFAULT_MOSAIC_SETTINGS): MosaicPluginSettings {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const resolution = VALID_RESOLUTIONS.has(src.resolution as MosaicResolution)
    ? (src.resolution as MosaicResolution)
    : fallback.resolution;
  const fpsNum = Number(src.fps);
  const fps = VALID_FPS.has(fpsNum as MosaicFps) ? (fpsNum as MosaicFps) : fallback.fps;
  const hwAccel = VALID_HW_ACCEL.has(src.hwAccel as MosaicHwAccel)
    ? (src.hwAccel as MosaicHwAccel)
    : fallback.hwAccel;
  const maxConcurrent = Number.isFinite(Number(src.maxConcurrentStreams))
    ? Math.max(1, Math.min(4, Math.round(Number(src.maxConcurrentStreams))))
    : fallback.maxConcurrentStreams;
  const idleTimeout = Number.isFinite(Number(src.idleTimeoutSeconds))
    ? Math.max(5, Math.min(120, Math.round(Number(src.idleTimeoutSeconds))))
    : fallback.idleTimeoutSeconds;

  return {
    enabled: typeof src.enabled === "boolean" ? src.enabled : fallback.enabled,
    companionUrl: typeof src.companionUrl === "string" ? src.companionUrl.trim().replace(/\/+$/, "") : fallback.companionUrl,
    companionSecret: typeof src.companionSecret === "string" ? src.companionSecret.trim() : fallback.companionSecret,
    resolution,
    fps,
    hwAccel,
    lowCpuMode: typeof src.lowCpuMode === "boolean" ? src.lowCpuMode : fallback.lowCpuMode,
    maxConcurrentStreams: maxConcurrent,
    idleTimeoutSeconds: idleTimeout,
  };
}

// ── Geometry & even-pixel rounding for YUV420 ────────────────────────────────

function roundEven(n: number): number {
  return Math.round(n / 2) * 2;
}

export interface TilePixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Converts normalized tile boxes (0..1) to even pixel coordinates inside canvasW x canvasH.
 * YUV420 H.264 encoders require even dimensions, so every x, y, w, h is snapped to a multiple
 * of 2 and clamped safely inside the canvas.
 */
export function computeTileRects(slots: Pick<MosaicSlot, "x" | "y" | "w" | "h">[], canvasW: number, canvasH: number, gapPx: number): TilePixelRect[] {
  const halfGap = Math.max(0, Math.min(16, Math.round(gapPx / 2)));
  return slots.map((s) => {
    const nx = Math.max(0, Math.min(0.95, Number(s.x) || 0));
    const ny = Math.max(0, Math.min(0.95, Number(s.y) || 0));
    const nw = Math.max(0.05, Math.min(1 - nx, Number(s.w) || 0.5));
    const nh = Math.max(0.05, Math.min(1 - ny, Number(s.h) || 0.5));

    const insetLeft = nx > 0.001 ? halfGap : 0;
    const insetTop = ny > 0.001 ? halfGap : 0;
    const insetRight = nx + nw < 0.999 ? halfGap : 0;
    const insetBottom = ny + nh < 0.999 ? halfGap : 0;

    let x = roundEven(nx * canvasW + insetLeft);
    let y = roundEven(ny * canvasH + insetTop);
    let x2 = roundEven((nx + nw) * canvasW - insetRight);
    let y2 = roundEven((ny + nh) * canvasH - insetBottom);

    x = Math.max(0, Math.min(canvasW - 16, x));
    y = Math.max(0, Math.min(canvasH - 16, y));
    x2 = Math.max(x + 16, Math.min(canvasW, x2));
    y2 = Math.max(y + 16, Math.min(canvasH, y2));

    const w = Math.max(16, roundEven(x2 - x));
    const h = Math.max(16, roundEven(y2 - y));
    return {
      x,
      y,
      w: Math.min(w, canvasW - x),
      h: Math.min(h, canvasH - y),
    };
  });
}

// ── M3U URL & health-check helpers ───────────────────────────────────────────

const MOSAIC_PATH_RE = /^\/mosaic\/(\d+)\.ts$/;

export function parseMosaicShortId(url: string): number | null {
  const m = (url || "").trim().match(MOSAIC_PATH_RE);
  return m ? parseInt(m[1], 10) : null;
}

/**
 * Expands a stored relative mosaic link ("/mosaic/1.ts") into a full URL using the incoming
 * request's Host and protocol, so playlists stay valid across LAN IPs and server moves.
 */
export function resolveMosaicStreamUrlForRequest(rawUrl: string, req: express.Request): string {
  if (!MOSAIC_PATH_RE.test(rawUrl.trim())) return rawUrl;
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const proto = forwardedProto || req.protocol || "http";
  const forwardedHost = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim();
  const host = forwardedHost || req.get("host") || `localhost:${process.env.PORT || 8080}`;
  return `${proto}://${host}${rawUrl.trim()}`;
}

// ── Companion discovery & HTTP helpers ───────────────────────────────────────

interface CachedCompanion {
  url: string;
  autoDetected: boolean;
  checkedAt: number;
}

const DISCOVERY_CACHE_MS = 5_000;
let cachedCompanion: CachedCompanion | null = null;

export function clearCompanionDiscoveryCache() {
  cachedCompanion = null;
}

function readLocalEndpointFile(dataDir: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(dataDir, "mosaic-endpoint.json"), "utf-8");
    const parsed = JSON.parse(raw);
    if (typeof parsed?.url === "string" && /^https?:\/\//i.test(parsed.url)) {
      return parsed.url.trim().replace(/\/+$/, "");
    }
  } catch {
    // Absent or stale — fall through to standard candidates.
  }
  return null;
}

interface HealthReply {
  ok: boolean;
  service?: string;
  version?: string;
  authRequired?: boolean;
}

async function fetchCompanionJson<T>(
  baseUrl: string,
  route: string,
  secret: string,
  timeoutMs = 2000,
  method: "GET" | "POST" = "GET"
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {};
    if (secret) headers["x-mosaic-secret"] = secret;
    const res = await fetch(`${baseUrl}${route}`, { method, headers, signal: controller.signal });
    clearTimeout(timer);
    let data: T | null = null;
    try { data = (await res.json()) as T; } catch { /* non-JSON body */ }
    return { ok: res.ok, status: res.status, data };
  } catch {
    clearTimeout(timer);
    return { ok: false, status: 0, data: null };
  }
}

async function probeCandidate(baseUrl: string): Promise<{ matched: boolean; authRequired: boolean }> {
  const res = await fetchCompanionJson<HealthReply>(baseUrl, "/health", "", 1500);
  // Strictly verify service identity so an unrelated app on port 8085 is never mistaken for it.
  if (res.ok && res.data?.ok === true && res.data?.service === "m3u4me-mosaic") {
    return { matched: true, authRequired: Boolean(res.data.authRequired) };
  }
  return { matched: false, authRequired: false };
}

export async function discoverCompanion(
  settings: MosaicPluginSettings,
  dataDir: string,
  forceRefresh = false
): Promise<{ url: string; autoDetected: boolean; authRequired: boolean } | null> {
  const manualUrl = settings.companionUrl.trim().replace(/\/+$/, "");
  if (manualUrl) {
    if (!forceRefresh && cachedCompanion && cachedCompanion.url === manualUrl && !cachedCompanion.autoDetected && Date.now() - cachedCompanion.checkedAt < DISCOVERY_CACHE_MS) {
      return { url: manualUrl, autoDetected: false, authRequired: false };
    }
    const probe = await probeCandidate(manualUrl);
    if (!probe.matched) return null;
    cachedCompanion = { url: manualUrl, autoDetected: false, checkedAt: Date.now() };
    return { url: manualUrl, autoDetected: false, authRequired: probe.authRequired };
  }

  if (!forceRefresh && cachedCompanion && cachedCompanion.autoDetected && Date.now() - cachedCompanion.checkedAt < DISCOVERY_CACHE_MS) {
    return { url: cachedCompanion.url, autoDetected: true, authRequired: false };
  }

  const candidates: string[] = [];
  const fromFile = readLocalEndpointFile(dataDir);
  if (fromFile) candidates.push(fromFile);
  for (const fallback of ["http://m3u4me-mosaic:8085", "http://127.0.0.1:8085"]) {
    if (!candidates.includes(fallback)) candidates.push(fallback);
  }

  for (const candidate of candidates) {
    const probe = await probeCandidate(candidate);
    if (probe.matched) {
      cachedCompanion = { url: candidate, autoDetected: true, checkedAt: Date.now() };
      return { url: candidate, autoDetected: true, authRequired: probe.authRequired };
    }
  }

  cachedCompanion = null;
  return null;
}

export async function checkCompanionStatus(
  settings: MosaicPluginSettings,
  dataDir: string,
  forceRefresh = false
): Promise<MosaicCompanionCheck> {
  const found = await discoverCompanion(settings, dataDir, forceRefresh);
  if (!found) {
    const manual = settings.companionUrl.trim();
    return {
      reachable: false,
      url: manual || null,
      autoDetected: !manual,
      authRequired: false,
      authError: false,
      capabilities: null,
      error: manual
        ? `Couldn't reach m3u4me-mosaic at ${manual}. Check that it's running and the address is right.`
        : "m3u4me-mosaic wasn't detected yet. Follow the steps below to install and start it.",
    };
  }

  const capRoute = forceRefresh ? "/capabilities?refresh=1" : "/capabilities";
  const capsRes = await fetchCompanionJson<MosaicCompanionCapabilities>(found.url, capRoute, settings.companionSecret, 3000);
  if (capsRes.status === 401) {
    return {
      reachable: true,
      url: found.url,
      autoDetected: found.autoDetected,
      authRequired: true,
      authError: true,
      capabilities: null,
      error: "The companion requires a secret. Enter the MOSAIC_SECRET value below.",
    };
  }
  if (!capsRes.ok || !capsRes.data) {
    return {
      reachable: false,
      url: found.url,
      autoDetected: found.autoDetected,
      authRequired: found.authRequired,
      authError: false,
      capabilities: null,
      error: "m3u4me-mosaic responded to health checks, but couldn't report its capabilities.",
    };
  }

  return {
    reachable: true,
    url: found.url,
    autoDetected: found.autoDetected,
    authRequired: found.authRequired,
    authError: false,
    capabilities: capsRes.data,
    error: capsRes.data.ffmpegAvailable ? null : "FFmpeg wasn't found where m3u4me-mosaic is running. Install ffmpeg and restart the companion.",
  };
}

export async function stopCompanionStreams(settings: MosaicPluginSettings, dataDir: string, mosaicId?: string) {
  const found = await discoverCompanion(settings, dataDir);
  if (!found) return;
  const route = mosaicId ? `/stop/${encodeURIComponent(mosaicId)}` : "/stop-all";
  await fetchCompanionJson(found.url, route, settings.companionSecret, 2000, "POST");
}

// ── Route registration & live stream proxy ───────────────────────────────────

export interface MosaicRouteDeps {
  dataDir: string;
  readDb: () => {
    mosaics: Mosaic[];
    channels: { playlistId: string; url: string }[];
    settings: { plugins?: { mosaic?: MosaicPluginSettings } };
  };
  writeDb: (db: any) => void;
  getPoolEntries: (sourceId: string) => {
    id: string;
    name: string;
    url: string;
    logo: string | null;
    tvgId: string | null;
    category: string;
    httpReferrer?: string | null;
    httpUserAgent?: string | null;
  }[];
}

function getSettings(deps: MosaicRouteDeps): MosaicPluginSettings {
  return normalizeMosaicSettings(deps.readDb().settings.plugins?.mosaic, DEFAULT_MOSAIC_SETTINGS);
}

/** Resolves each slot's latest stream URL & headers from channelPoolCache (falling back to snapshot). */
export function resolveMosaicSlots(mosaic: Mosaic, deps: MosaicRouteDeps) {
  const missingSlots: number[] = [];
  const resolved = mosaic.slots.map((slot, idx) => {
    const entries = deps.getPoolEntries(slot.sourceId);
    const live = entries.find(e => e.id === slot.poolEntryId);
    if (!live) {
      missingSlots.push(idx);
      return {
        ...slot,
        url: slot.snapshot.url,
        name: slot.snapshot.name,
        logo: slot.snapshot.logo,
        httpReferrer: slot.snapshot.httpReferrer || null,
        httpUserAgent: slot.snapshot.httpUserAgent || null,
      };
    }
    return {
      ...slot,
      url: live.url,
      name: live.name,
      logo: live.logo,
      httpReferrer: live.httpReferrer || null,
      httpUserAgent: live.httpUserAgent || null,
    };
  });
  return { resolved, missingSlots };
}

function validateMosaicBody(body: any): { error?: string; data?: Omit<Mosaic, "id" | "shortId" | "createdAt" | "updatedAt"> } {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return { error: "Give your mosaic a name." };

  const layout = VALID_LAYOUTS.has(body?.layout) ? (body.layout as MosaicLayoutId) : "2x2";
  const rawSlots = Array.isArray(body?.slots) ? body.slots : [];
  if (rawSlots.length < 2) return { error: "Pick at least 2 channels for a mosaic." };
  if (rawSlots.length > 9) return { error: "A mosaic can have at most 9 channels." };

  const slots: MosaicSlot[] = [];
  for (let i = 0; i < rawSlots.length; i++) {
    const s = rawSlots[i];
    const snap = s?.snapshot;
    if (!snap || typeof snap.url !== "string" || !snap.url.trim()) {
      return { error: `Tile ${i + 1} needs a channel.` };
    }
    slots.push({
      x: Math.max(0, Math.min(0.95, Number(s.x) || 0)),
      y: Math.max(0, Math.min(0.95, Number(s.y) || 0)),
      w: Math.max(0.05, Math.min(1, Number(s.w) || 0.5)),
      h: Math.max(0.05, Math.min(1, Number(s.h) || 0.5)),
      sourceId: typeof s.sourceId === "string" ? s.sourceId : "",
      poolEntryId: typeof s.poolEntryId === "string" ? s.poolEntryId : "",
      snapshot: {
        name: typeof snap.name === "string" ? snap.name.trim() : `Channel ${i + 1}`,
        url: snap.url.trim(),
        logo: typeof snap.logo === "string" && snap.logo.trim() ? snap.logo.trim() : null,
        tvgId: typeof snap.tvgId === "string" && snap.tvgId.trim() ? snap.tvgId.trim() : null,
        category: typeof snap.category === "string" ? snap.category.trim() : "",
        ...(typeof snap.httpReferrer === "string" && snap.httpReferrer.trim() ? { httpReferrer: snap.httpReferrer.trim() } : {}),
        ...(typeof snap.httpUserAgent === "string" && snap.httpUserAgent.trim() ? { httpUserAgent: snap.httpUserAgent.trim() } : {}),
      },
      fit: s.fit === "cover" ? "cover" : "contain",
    });
  }

  const audioMode = VALID_AUDIO_MODES.has(body?.audioMode) ? (body.audioMode as MosaicAudioMode) : "slot";
  const audioSlotIndex = Math.max(0, Math.min(slots.length - 1, Math.floor(Number(body?.audioSlotIndex) || 0)));
  const backgroundColor = typeof body?.backgroundColor === "string" && /^#[0-9a-fA-F]{6}$/.test(body.backgroundColor.trim())
    ? body.backgroundColor.trim()
    : "#000000";
  const gapPx = Math.max(0, Math.min(8, Math.round(Number(body?.gapPx) || 0)));
  const resolutionOverride = VALID_RESOLUTIONS.has(body?.resolutionOverride) ? (body.resolutionOverride as MosaicResolution) : null;
  const fpsNum = Number(body?.fpsOverride);
  const fpsOverride = VALID_FPS.has(fpsNum as MosaicFps) ? (fpsNum as MosaicFps) : null;

  return {
    data: {
      name,
      logo: typeof body?.logo === "string" && body.logo.trim() ? body.logo.trim() : null,
      category: typeof body?.category === "string" && body.category.trim() ? body.category.trim() : "Mosaics",
      layout,
      slots,
      audioMode,
      audioSlotIndex,
      backgroundColor,
      gapPx,
      resolutionOverride,
      fpsOverride,
    },
  };
}

/** Registers authenticated /api routes for the Stream Mosaics plugin. */
export function registerMosaicApiRoutes(app: express.Express, deps: MosaicRouteDeps) {
  app.get("/api/plugins/mosaic/status", async (req, res) => {
    const settings = getSettings(deps);
    // Allow testing an unsaved URL/secret from Settings before clicking Save.
    const testUrl = typeof req.query.url === "string" ? req.query.url.trim().replace(/\/+$/, "") : undefined;
    const testSecret = typeof req.query.secret === "string" ? req.query.secret.trim() : undefined;
    const effective: MosaicPluginSettings = {
      ...settings,
      ...(testUrl !== undefined ? { companionUrl: testUrl } : {}),
      ...(testSecret !== undefined ? { companionSecret: testSecret } : {}),
    };
    const refresh = req.query.refresh === "1" || testUrl !== undefined;
    const status = await checkCompanionStatus(effective, deps.dataDir, refresh);
    res.json(status);
  });

  app.get("/api/mosaics", async (_req, res) => {
    const db = deps.readDb();
    const settings = getSettings(deps);

    let companionReachable = false;
    let companionUrl: string | null = null;
    let activeStreams: MosaicRuntimeStatus[] = [];

    if (settings.enabled) {
      const found = await discoverCompanion(settings, deps.dataDir);
      if (found) {
        companionUrl = found.url;
        const st = await fetchCompanionJson<{ streams: MosaicRuntimeStatus[] }>(found.url, "/status", settings.companionSecret, 1500);
        if (st.ok && Array.isArray(st.data?.streams)) {
          companionReachable = true;
          activeStreams = st.data.streams;
        }
      }
    }

    const activeById = new Map(activeStreams.map(s => [s.mosaicId, s]));
    const playlistIdsByShortId = new Map<number, Set<string>>();
    for (const ch of db.channels) {
      const sid = parseMosaicShortId(ch.url);
      if (sid === null) continue;
      if (!playlistIdsByShortId.has(sid)) playlistIdsByShortId.set(sid, new Set());
      playlistIdsByShortId.get(sid)!.add(ch.playlistId);
    }

    const mosaics = db.mosaics.map(m => {
      const { missingSlots } = resolveMosaicSlots(m, deps);
      return {
        ...m,
        playlistCount: playlistIdsByShortId.get(m.shortId)?.size || 0,
        missingSlots,
        runtime: activeById.get(m.id) || null,
      };
    });

    res.json({ mosaics, companionReachable, companionUrl, activeStreams });
  });

  app.post("/api/mosaics", (req, res) => {
    const parsed = validateMosaicBody(req.body);
    if (parsed.error || !parsed.data) return res.status(400).json({ error: parsed.error || "Invalid mosaic" });

    const db = deps.readDb();
    const nextShortId = Math.max(0, ...db.mosaics.map(m => m.shortId || 0)) + 1;
    const now = Date.now();
    const mosaic: Mosaic = {
      id: uuidv4(),
      shortId: nextShortId,
      ...parsed.data,
      createdAt: now,
      updatedAt: now,
    };
    db.mosaics.push(mosaic);
    deps.writeDb(db);
    res.json(mosaic);
  });

  app.put("/api/mosaics/:id", async (req, res) => {
    const parsed = validateMosaicBody(req.body);
    if (parsed.error || !parsed.data) return res.status(400).json({ error: parsed.error || "Invalid mosaic" });

    const db = deps.readDb();
    const idx = db.mosaics.findIndex(m => m.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: "Mosaic not found" });

    db.mosaics[idx] = {
      ...db.mosaics[idx],
      ...parsed.data,
      updatedAt: Date.now(),
    };
    deps.writeDb(db);

    // Stop if currently running so any connected player immediately gets the updated layout on reconnect.
    const settings = getSettings(deps);
    if (settings.enabled) {
      stopCompanionStreams(settings, deps.dataDir, req.params.id).catch(() => {});
    }
    res.json(db.mosaics[idx]);
  });

  app.delete("/api/mosaics/:id", async (req, res) => {
    const db = deps.readDb();
    const existing = db.mosaics.find(m => m.id === req.params.id);
    if (!existing) return res.status(404).json({ error: "Mosaic not found" });

    db.mosaics = db.mosaics.filter(m => m.id !== req.params.id);
    deps.writeDb(db);

    const settings = getSettings(deps);
    if (settings.enabled) {
      stopCompanionStreams(settings, deps.dataDir, req.params.id).catch(() => {});
    }
    res.json({ success: true });
  });

  app.post("/api/mosaics/:id/stop", async (req, res) => {
    const settings = getSettings(deps);
    await stopCompanionStreams(settings, deps.dataDir, req.params.id);
    res.json({ success: true });
  });

  app.post("/api/mosaics/stop-all", async (_req, res) => {
    const settings = getSettings(deps);
    await stopCompanionStreams(settings, deps.dataDir);
    res.json({ success: true });
  });
}

/**
 * Registers the public on-demand MPEG-TS route (`GET /mosaic/:shortId.ts`), outside /api so
 * IPTV players can tune in without a session token (just like /:shortId and /:shortId/epg).
 * Must be registered before the Vite/SPA catch-all.
 */
export function registerMosaicStreamRoute(app: express.Express, deps: MosaicRouteDeps) {
  app.get(/^\/mosaic\/(\d+)\.ts$/, async (req, res) => {
    const settings = getSettings(deps);
    if (!settings.enabled) {
      return res.status(503).type("text/plain").send("Stream mosaics plugin is turned off in Settings.");
    }

    const shortId = parseInt(req.params[0], 10);
    const db = deps.readDb();
    const mosaic = db.mosaics.find(m => m.shortId === shortId);
    if (!mosaic) {
      return res.status(404).type("text/plain").send("Mosaic not found.");
    }

    const found = await discoverCompanion(settings, deps.dataDir);
    if (!found) {
      return res.status(503).type("text/plain").send("m3u4me-mosaic companion service is not reachable.");
    }

    const resolution = mosaic.resolutionOverride || settings.resolution;
    const profile = RESOLUTION_PROFILES[resolution];
    const fps = mosaic.fpsOverride || settings.fps;
    const { resolved } = resolveMosaicSlots(mosaic, deps);
    const rects = computeTileRects(resolved, profile.width, profile.height, mosaic.gapPx);

    const specBody = {
      name: mosaic.name,
      width: profile.width,
      height: profile.height,
      fps,
      videoBitrateKbps: profile.bitrateKbps,
      hwAccel: settings.hwAccel,
      lowCpuMode: settings.lowCpuMode,
      audioMode: mosaic.audioMode,
      audioSlotIndex: mosaic.audioSlotIndex,
      backgroundColor: mosaic.backgroundColor,
      idleTimeoutSeconds: settings.idleTimeoutSeconds,
      maxConcurrentStreams: settings.maxConcurrentStreams,
      tiles: resolved.map((slot, i) => ({
        ...rects[i],
        url: slot.url,
        name: slot.name,
        fit: slot.fit,
        httpReferrer: slot.httpReferrer,
        httpUserAgent: slot.httpUserAgent,
      })),
    };

    const specHash = crypto.createHash("sha256").update(JSON.stringify(specBody)).digest("hex").slice(0, 16);
    const payload = JSON.stringify({ ...specBody, specHash });

    const target = new URL(`/stream/${encodeURIComponent(mosaic.id)}`, found.url);
    const transport = target.protocol === "https:" ? https : http;

    const headers: Record<string, string | number> = {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
    };
    if (settings.companionSecret) {
      headers["x-mosaic-secret"] = settings.companionSecret;
    }

    const upstream = transport.request(target, { method: "POST", headers }, (upRes) => {
      if (upRes.statusCode !== 200) {
        const chunks: Buffer[] = [];
        upRes.on("data", (c: Buffer) => chunks.push(c));
        upRes.on("end", () => {
          if (!res.headersSent) {
            res.status(upRes.statusCode || 502).type("text/plain").send(Buffer.concat(chunks).toString("utf-8") || "Mosaic stream failed.");
          }
        });
        return;
      }

      res.setHeader("Content-Type", "video/mp2t");
      res.setHeader("Cache-Control", "no-store, no-cache");
      const enc = upRes.headers["x-mosaic-encoder"];
      if (typeof enc === "string") res.setHeader("X-Mosaic-Encoder", enc);
      upRes.pipe(res);
    });

    upstream.on("error", (err) => {
      clearCompanionDiscoveryCache();
      if (!res.headersSent) {
        res.status(502).type("text/plain").send(`Couldn't connect to m3u4me-mosaic (${err.message}).`);
      } else {
        res.destroy();
      }
    });

    // When the IPTV player stops playing, abort the upstream companion connection right away
    // so m3u4me-mosaic starts its idle shutdown timer immediately.
    const abortUpstream = () => {
      if (!upstream.destroyed) upstream.destroy();
    };
    req.once("close", abortUpstream);
    res.once("close", abortUpstream);

    upstream.end(payload);
  });
}
