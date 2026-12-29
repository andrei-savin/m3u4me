/**
 * m3u4me-mosaic — stateless on-demand stream mosaic companion service.
 *
 * Kept separate from m3u4me so installations that never use mosaics don't carry FFmpeg,
 * hardware-acceleration drivers, or transcoding memory overhead. Uses only Node.js built-ins
 * (Node 22.18+ native TypeScript type stripping) — zero npm dependencies.
 */
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// ── Configuration ────────────────────────────────────────────────────────────

const DEFAULT_PORT = 8085;
const FALLBACK_PORT_END = 8099;
const STARTUP_TIMEOUT_MS = 20_000;
const MAX_TOTAL_STARTUP_MS = 65_000;
const RELAY_CONNECT_TIMEOUT_MS = 5_000;
const RELAY_PRE_CONNECT_BYTES = 512 * 1024;   // keep latest ~0.5 s while FFmpeg opens other inputs
const RELAY_MAX_QUEUE_BYTES = 8 * 1024 * 1024; // absorb up to ~8 s of HD bursts without back-pressuring upstream
const MAX_RING_BUFFER_BYTES = 1_500_000; // ~1.5 MB (~3-5 s of 720p TS) for fast late-joiner lock
const MAX_CLIENT_BUFFER_BYTES = 4 * 1024 * 1024; // drop stalled clients before RAM grows
const TS_PACKET_SIZE = 188;
const TS_SYNC_BYTE = 0x47;

let activeBoundPort = DEFAULT_PORT;

const EXPLICIT_PORT = process.env.MOSAIC_PORT || process.env.PORT || "";
const BIND_HOST = process.env.MOSAIC_HOST || "127.0.0.1";
const SECRET = (process.env.MOSAIC_SECRET || "").trim();
const ENDPOINT_FILE_OVERRIDE = process.env.MOSAIC_ENDPOINT_FILE || "";
const DISABLE_ENDPOINT_FILE = process.env.MOSAIC_DISABLE_ENDPOINT_FILE === "1";

function readVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return process.env.MOSAIC_VERSION || "1.0.0";
  }
}

const SERVICE_VERSION = readVersion();

// ── Types ────────────────────────────────────────────────────────────────────

type HwEncoder = "vaapi" | "nvenc" | "videotoolbox" | "v4l2m2m";
type HwAccelPreference = "auto" | "none" | HwEncoder;
type AudioMode = "slot" | "tracks" | "mix" | "mute";

interface ResolvedTileSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  url: string;
  name: string;
  fit: "contain" | "cover";
  httpReferrer?: string | null;
  httpUserAgent?: string | null;
}

interface StreamRequestSpec {
  specHash: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  videoBitrateKbps: number;
  hwAccel: HwAccelPreference;
  lowCpuMode?: boolean;
  audioMode: AudioMode;
  audioSlotIndex: number;
  backgroundColor: string;
  idleTimeoutSeconds: number;
  maxConcurrentStreams: number;
  tiles: ResolvedTileSpec[];
}

interface Capabilities {
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  cpuCount: number;
  hwEncoders: HwEncoder[];
  vaapiDevice: string | null;
  recommendedEncoder: HwEncoder | "software" | null;
  platform: string;
  arch: string;
}

interface ActiveStreamStatus {
  mosaicId: string;
  state: "starting" | "running" | "draining";
  viewers: number;
  encoder: HwEncoder | "software";
  startedAt: number;
  offlineSlots: number[];
  lastError: string | null;
}

// ── FFmpeg & hardware acceleration probe ─────────────────────────────────────

function findWritableVaapiDevice(): string | null {
  try {
    const entries = fs.readdirSync("/dev/dri").filter(n => n.startsWith("renderD")).sort();
    for (const name of entries) {
      const full = path.join("/dev/dri", name);
      try {
        fs.accessSync(full, fs.constants.R_OK | fs.constants.W_OK);
        return full;
      } catch {
        // Not accessible by this user; keep checking other render nodes.
      }
    }
  } catch {
    // /dev/dri absent (macOS, container without GPU passthrough, etc.)
  }
  return null;
}

function probeCapabilities(): Capabilities {
  const cpuCount = Math.max(1, os.cpus().length);
  const base: Capabilities = {
    ffmpegAvailable: false,
    ffmpegVersion: null,
    cpuCount,
    hwEncoders: [],
    vaapiDevice: null,
    recommendedEncoder: null,
    platform: process.platform,
    arch: process.arch,
  };

  try {
    const verOut = execFileSync("ffmpeg", ["-version"], { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] });
    const firstLine = verOut.split("\n")[0] || "";
    const match = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
    base.ffmpegAvailable = true;
    base.ffmpegVersion = match ? match[1] : firstLine.trim();
  } catch {
    return base;
  }

  let encodersOut = "";
  try {
    encodersOut = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    return base;
  }

  const hasEncoder = (name: string) => new RegExp(`\\b${name}\\b`).test(encodersOut);
  const vaapiDevice = findWritableVaapiDevice();
  if (vaapiDevice && hasEncoder("h264_vaapi")) {
    base.hwEncoders.push("vaapi");
    base.vaapiDevice = vaapiDevice;
  }
  if (process.platform === "darwin" && hasEncoder("h264_videotoolbox")) {
    base.hwEncoders.push("videotoolbox");
  }
  if (hasEncoder("h264_nvenc") && (fs.existsSync("/dev/nvidia0") || fs.existsSync("/dev/nvidiactl"))) {
    base.hwEncoders.push("nvenc");
  }
  if (hasEncoder("h264_v4l2m2m") && fs.existsSync("/dev/video11")) {
    base.hwEncoders.push("v4l2m2m");
  }

  if (base.hwEncoders.length > 0) {
    base.recommendedEncoder = base.hwEncoders[0];
  } else if (hasEncoder("libx264")) {
    base.recommendedEncoder = "software";
  }

  return base;
}

let cachedCapabilities: Capabilities | null = null;
function getCapabilities(refresh = false): Capabilities {
  if (!cachedCapabilities || refresh) cachedCapabilities = probeCapabilities();
  return cachedCapabilities;
}

// ── Geometry, color & FFmpeg argument builder ────────────────────────────────

function sanitizeHexColor(raw: string | undefined): string {
  const s = (raw || "#000000").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? `0x${s.slice(1)}` : "0x000000";
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function tilesOverlap(tiles: ResolvedTileSpec[]): boolean {
  for (let i = 0; i < tiles.length; i++) {
    for (let j = i + 1; j < tiles.length; j++) {
      const a = tiles[i];
      const b = tiles[j];
      if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) {
        return true;
      }
    }
  }
  return false;
}

function resolveEncoder(pref: HwAccelPreference, caps: Capabilities): HwEncoder | "software" {
  if (pref === "none") return "software";
  if (pref === "auto") return caps.recommendedEncoder || "software";
  if (caps.hwEncoders.includes(pref)) return pref;
  return "software";
}

/**
 * Parallel draining HTTP(S) -> loopback MPEG-TS relay.
 *
 * Why this exists: FFmpeg opens `-i` inputs sequentially (one by one). With 4-9 live HD
 * Tvheadend/IPTV streams, input #0 sits unread for 4-12 seconds while inputs #1..#8 open,
 * leaving input #0 permanently lagged behind live and overflowing Tvheadend's / Nginx's HTTP
 * buffer (causing PES packet size mismatch / macroblocking on HD channels even at low CPU).
 *
 * Opening all continuous HTTP(S) streams in parallel here drains every upstream socket at
 * full wire speed with zero backpressure, keeps each tile synced near the live edge before
 * FFmpeg attaches, moves TLS out of FFmpeg, and catches simultaneous tuner limits (503) in
 * ~2 seconds before FFmpeg even spawns. HLS (.m3u8) streams bypass the relay so FFmpeg's own
 * HLS demuxer handles playlists and segments natively.
 */
class UpstreamRelay {
  readonly tile: ResolvedTileSpec;
  readonly slotIndex: number;
  readonly mosaicId: string;
  private controller: AbortController | null = null;
  private consumer: http.ServerResponse | null = null;
  private closed = false;
  private flushing = false;
  private queue: Buffer[] = [];
  private queuedBytes = 0;
  private remainder: Buffer = Buffer.alloc(0);
  private draining = false;
  private overflowLoggedAt = 0;

  constructor(mosaicId: string, slotIndex: number, tile: ResolvedTileSpec) {
    this.mosaicId = mosaicId;
    this.slotIndex = slotIndex;
    this.tile = tile;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.tile.httpReferrer) headers["Referer"] = sanitizeHeaderValue(this.tile.httpReferrer);
    if (this.tile.httpUserAgent) headers["User-Agent"] = sanitizeHeaderValue(this.tile.httpUserAgent);
    return headers;
  }

  async open(): Promise<"relay" | "direct" | "offline"> {
    if (!/^https?:\/\//i.test(this.tile.url)) return "direct";
    if (/\.m3u8(\?|$)/i.test(this.tile.url)) return "direct";

    const controller = new AbortController();
    this.controller = controller;
    const timer = setTimeout(() => controller.abort(), RELAY_CONNECT_TIMEOUT_MS);
    try {
      const res = await fetch(this.tile.url, { headers: this.buildHeaders(), signal: controller.signal });
      clearTimeout(timer);
      if (this.closed) {
        controller.abort();
        return "offline";
      }
      if (!res.ok || !res.body) {
        controller.abort();
        console.warn(`[mosaic:${this.mosaicId}] Relay open failed for tile ${this.slotIndex + 1} ("${this.tile.name}"): HTTP ${res.status}`);
        return "offline";
      }
      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      if (ctype.includes("mpegurl") || ctype.includes("m3u") || ctype.includes("text/html") || ctype.includes("text/plain")) {
        controller.abort();
        return "direct";
      }
      // Keep this exact live HTTP stream open and start draining immediately in parallel.
      this.pumpLoop(res.body.getReader()).catch(() => {});
      return "relay";
    } catch (err) {
      clearTimeout(timer);
      const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
      const reason = cause?.code || cause?.message || (err as Error).message || "connection error";
      console.warn(`[mosaic:${this.mosaicId}] Relay open failed for tile ${this.slotIndex + 1} ("${this.tile.name}"): ${reason}`);
      return "offline";
    }
  }

  private alignTs(raw: Buffer): Buffer | null {
    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, raw]) : raw;
    let offset = 0;
    while (offset < combined.length && combined[offset] !== TS_SYNC_BYTE) {
      offset++;
    }
    const usableLen = Math.floor((combined.length - offset) / TS_PACKET_SIZE) * TS_PACKET_SIZE;
    if (usableLen <= 0) {
      // If upstream isn't MPEG-TS at all (e.g. Matroska/FLV), pass through raw once > 4 KB without sync.
      if (combined.length > 4096) {
        this.remainder = Buffer.alloc(0);
        return combined;
      }
      this.remainder = combined.subarray(offset);
      return null;
    }
    this.remainder = combined.subarray(offset + usableLen);
    return combined.subarray(offset, offset + usableLen);
  }

  private enqueue(raw: Buffer) {
    const aligned = this.alignTs(raw);
    if (!aligned || aligned.length === 0) return;

    this.queue.push(aligned);
    this.queuedBytes += aligned.length;

    const limit = this.consumer ? RELAY_MAX_QUEUE_BYTES : RELAY_PRE_CONNECT_BYTES;
    if (this.queuedBytes > limit) {
      while (this.queuedBytes > limit && this.queue.length > 1) {
        const dropped = this.queue.shift()!;
        this.queuedBytes -= dropped.length;
      }
      if (this.consumer && Date.now() - this.overflowLoggedAt > 10_000) {
        this.overflowLoggedAt = Date.now();
        console.warn(`[mosaic:${this.mosaicId}] Relay buffer cap reached on tile ${this.slotIndex + 1} ("${this.tile.name}") — FFmpeg is reading slower than live.`);
      }
    }

    this.flush();
  }

  private flush() {
    if (this.flushing || this.draining || !this.consumer || this.consumer.destroyed) return;
    this.flushing = true;
    try {
      while (this.queue.length > 0 && this.consumer && !this.consumer.destroyed) {
        const chunk = this.queue.shift()!;
        this.queuedBytes -= chunk.length;
        const ok = this.consumer.write(chunk);
        if (!ok) {
          this.draining = true;
          this.consumer.once("drain", () => {
            this.draining = false;
            this.flush();
          });
          break;
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private async pumpLoop(initialReader: ReadableStreamDefaultReader<Uint8Array>) {
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = initialReader;
    while (!this.closed) {
      if (reader) {
        try {
          while (!this.closed) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.length > 0) this.enqueue(Buffer.from(value));
          }
        } catch {
          // Upstream disconnected; fall through to reconnect below unless closed.
        }
        try { reader.releaseLock(); } catch { /* ignore */ }
        reader = null;
      }
      if (this.closed) break;

      // Brief pause before reconnecting an unexpectedly closed upstream stream.
      await new Promise(r => setTimeout(r, 1000));
      if (this.closed) break;
      this.remainder = Buffer.alloc(0);

      const controller = new AbortController();
      this.controller = controller;
      const timer = setTimeout(() => controller.abort(), RELAY_CONNECT_TIMEOUT_MS);
      try {
        const res = await fetch(this.tile.url, { headers: this.buildHeaders(), signal: controller.signal });
        clearTimeout(timer);
        if (res.ok && res.body && !this.closed) {
          reader = res.body.getReader();
        } else {
          controller.abort();
        }
      } catch {
        clearTimeout(timer);
      }
    }
  }

  attach(req: http.IncomingMessage, res: http.ServerResponse) {
    if (this.closed) {
      res.writeHead(410);
      res.end();
      return;
    }
    if (this.consumer && !this.consumer.destroyed) {
      try { this.consumer.end(); } catch { /* ignore */ }
    }
    this.consumer = res;
    this.draining = false;
    res.writeHead(200, {
      "Content-Type": "video/mp2t",
      "Cache-Control": "no-store",
      "Connection": "keep-alive",
    });
    const detach = () => {
      if (this.consumer === res) {
        this.consumer = null;
        this.draining = false;
      }
    };
    req.once("close", detach);
    res.once("close", detach);
    res.once("error", detach);
    this.flush();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.controller?.abort(); } catch { /* ignore */ }
    this.controller = null;
    if (this.consumer && !this.consumer.destroyed) {
      try { this.consumer.end(); } catch { /* ignore */ }
    }
    this.consumer = null;
    this.queue = [];
    this.queuedBytes = 0;
    this.remainder = Buffer.alloc(0);
  }
}

const activeRelays = new Map<string, UpstreamRelay>();

/**
 * Extracts which tile FFmpeg failed to open from its stderr (e.g. a Tvheadend 503 when
 * simultaneous tuners run out, or a provider connection cap hit mid-open). Supports both
 * FFmpeg 6+ ("Error opening input file <url>.") and older ("<url>: Server returned ...").
 */
function findFailedInputSlot(stderr: string, tiles: ResolvedTileSpec[], inputUrls: string[], alreadyOffline: Set<number>): number | null {
  if (!stderr) return null;

  const matchesSlot = (i: number, text: string) =>
    tiles[i].url === text || tiles[i].url === text.replace(/\.$/, "") ||
    inputUrls[i] === text || inputUrls[i] === text.replace(/\.$/, "");

  // 1. FFmpeg 6+: "Error opening input file <url>."
  const openMatches = [...stderr.matchAll(/Error opening input file\s+(.+?)\.?\s*$/gm)];
  for (let mIdx = openMatches.length - 1; mIdx >= 0; mIdx--) {
    const rawUrl = openMatches[mIdx][1].trim();
    // Walk backwards so if the same URL is used twice, we drop the later slot that hit the cap.
    for (let i = tiles.length - 1; i >= 0; i--) {
      if (alreadyOffline.has(i)) continue;
      if (matchesSlot(i, rawUrl)) return i;
    }
  }

  // 2. FFmpeg 4/5 fallback: "<url>: <error>" on any line
  const lines = stderr.split("\n").reverse();
  for (const line of lines) {
    if (!/(Server returned|Connection|timed out|Invalid data|No such file|Input\/output error|HTTP error|Failed to open|Immediate exit)/i.test(line)) {
      continue;
    }
    for (let i = tiles.length - 1; i >= 0; i--) {
      if (alreadyOffline.has(i)) continue;
      if (line.includes(tiles[i].url) || line.includes(inputUrls[i])) return i;
    }
  }

  return null;
}

function buildFfmpegArgs(
  spec: StreamRequestSpec,
  encoder: HwEncoder | "software",
  caps: Capabilities,
  offlineSlots: Set<number>,
  inputUrls: string[],
  relayedSlots: Set<number>
): string[] {
  const filterThreads = String(Math.max(1, Math.min(caps.cpuCount, 4)));
  const args: string[] = [
    "-hide_banner", "-loglevel", "warning", "-nostdin",
    // Cap filtergraph worker threads so 9 inputs on a 2-core CPU don't thrash the scheduler.
    "-filter_threads", filterThreads,
    "-filter_complex_threads", filterThreads,
  ];
  const bg = sanitizeHexColor(spec.backgroundColor);
  const lowCpu = Boolean(spec.lowCpuMode);

  if (encoder === "vaapi" && caps.vaapiDevice) {
    args.push("-vaapi_device", caps.vaapiDevice);
  }

  // Inputs:
  // - thread_queue_size 1024 (~200 KB per input) prevents the first inputs from overflowing
  //   their queues and dropping keyframes while FFmpeg opens 4-9 live DVB streams sequentially.
  // - Avoid -flags2 fast and -skip_loop_filter all: both corrupt H.264/MPEG-2 reference frames
  //   on interlaced DVB streams and cause macroblock smearing ("datamoshing") until the next IDR.
  // - lowCpuMode uses only spec-safe non-reference shortcuts (-skip_loop_filter nonref and
  //   -skip_frame noref) which never corrupt reference frames.
  // - Decoding stays on CPU even when VAAPI is used for encoding: opening 4-9 simultaneous
  //   -hwaccel vaapi contexts on older Intel GPUs (Haswell i965) frequently deadlocks or runs
  //   out of GPU surfaces on interlaced DVB feeds, whereas CPU decode + single-context VAAPI
  //   encode stays reliable while still offloading the heavy H.264 encode.
  for (let i = 0; i < spec.tiles.length; i++) {
    const tile = spec.tiles[i];
    if (offlineSlots.has(i)) {
      args.push("-f", "lavfi", "-i", `color=c=${bg}:s=${tile.w}x${tile.h}:r=${spec.fps}`);
      continue;
    }
    const inputUrl = inputUrls[i] || tile.url;
    const isRelayed = relayedSlots.has(i);
    args.push("-thread_queue_size", "4096");
    if (!isRelayed && /^https?:\/\//i.test(inputUrl)) {
      args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-rw_timeout", "10000000");
      if (tile.httpUserAgent) {
        args.push("-user_agent", sanitizeHeaderValue(tile.httpUserAgent));
      }
      if (tile.httpReferrer) {
        args.push("-headers", `Referer: ${sanitizeHeaderValue(tile.httpReferrer)}\r\n`);
      }
    }
    if (lowCpu) {
      args.push("-skip_loop_filter", "nonref", "-skip_frame", "noref");
    }
    args.push(
      "-fflags", "+genpts",
      "-analyzeduration", isRelayed ? "800000" : "1500000",
      "-probesize", isRelayed ? "1000000" : "1500000",
      "-threads", "1",
      "-i", inputUrl
    );
  }

  // Build video filtergraph: normalize fps, DAR-aware aspect scaling (so anamorphic PAL SD
  // 16:9 streams like 720x576 SAR 64:45 fill 16:9 tiles instead of being squished to 4:3!),
  // pixel format on the small scaled tile, and PTS per input, then composite.
  const filters: string[] = [];
  for (let i = 0; i < spec.tiles.length; i++) {
    const t = spec.tiles[i];
    const aspect = `${t.w}/${t.h}`;
    if (offlineSlots.has(i)) {
      filters.push(`[${i}:v]setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`);
    } else if (t.fit === "cover") {
      filters.push(
        `[${i}:v]fps=${spec.fps},scale=w='if(lte(dar,${aspect}),${t.w},max(${t.w},trunc(${t.h}*dar/2)*2))':h='if(lte(dar,${aspect}),max(${t.h},trunc(${t.w}/dar/2)*2),${t.h})':flags=fast_bilinear,crop=${t.w}:${t.h},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
      );
    } else {
      filters.push(
        `[${i}:v]fps=${spec.fps},scale=w='if(gte(dar,${aspect}),${t.w},min(${t.w},max(2,trunc(${t.h}*dar/2)*2)))':h='if(gte(dar,${aspect}),min(${t.h},max(2,trunc(${t.w}/dar/2)*2)),${t.h})':flags=fast_bilinear,pad=${t.w}:${t.h}:(ow-iw)/2:(oh-ih)/2:color=${bg},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
      );
    }
  }

  const useOverlay = tilesOverlap(spec.tiles);
  let composedLabel = "vcomp";
  if (useOverlay) {
    filters.push(`color=c=${bg}:s=${spec.width}x${spec.height}:r=${spec.fps},format=yuv420p[base0]`);
    for (let i = 0; i < spec.tiles.length; i++) {
      const t = spec.tiles[i];
      const next = i === spec.tiles.length - 1 ? composedLabel : `base${i + 1}`;
      filters.push(`[base${i}][v${i}]overlay=x=${t.x}:y=${t.y}:shortest=0:eof_action=pass[${next}]`);
    }
  } else {
    const inputs = spec.tiles.map((_, i) => `[v${i}]`).join("");
    const layout = spec.tiles.map(t => `${t.x}_${t.y}`).join("|");
    // Only run an outer pad when tiles don't reach the right/bottom edges of the canvas (e.g. a
    // sparse custom grid). Skipping it for standard full grids avoids copying a full frame every tick.
    const maxRight = Math.max(...spec.tiles.map(t => t.x + t.w));
    const maxBottom = Math.max(...spec.tiles.map(t => t.y + t.h));
    const needsOuterPad = maxRight < spec.width || maxBottom < spec.height;
    if (needsOuterPad) {
      filters.push(`${inputs}xstack=inputs=${spec.tiles.length}:layout=${layout}:fill=${bg}:shortest=0[xraw]`);
      filters.push(`[xraw]pad=${spec.width}:${spec.height}:0:0:color=${bg}[${composedLabel}]`);
    } else {
      filters.push(`${inputs}xstack=inputs=${spec.tiles.length}:layout=${layout}:fill=${bg}:shortest=0[${composedLabel}]`);
    }
  }

  // Upload to GPU surface only when VAAPI is encoding; software/other encoders already have yuv420p.
  if (encoder === "vaapi") {
    filters.push(`[${composedLabel}]format=nv12,hwupload[vout]`);
    composedLabel = "vout";
  }

  // Audio handling:
  // - 'slot': single selected channel
  // - 'tracks': every live channel mapped as its own switchable MPEG-TS audio track (preferred slot first!)
  // - 'mix': blends live channels via amix
  // - 'mute': video only
  const liveIndices = spec.tiles.map((_, i) => i).filter(i => !offlineSlots.has(i));
  const preferredSlot = Math.max(0, Math.min(spec.tiles.length - 1, spec.audioSlotIndex || 0));
  const audioMapArgs: string[] = [];
  const audioMetaArgs: string[] = [];
  let hasAudio = false;

  if (spec.audioMode === "slot" && liveIndices.length > 0) {
    const idx = offlineSlots.has(preferredSlot) ? liveIndices[0] : preferredSlot;
    audioMapArgs.push("-map", `${idx}:a:0?`);
    hasAudio = true;
  } else if (spec.audioMode === "tracks" && liveIndices.length > 0) {
    // Put preferred slot first so TV apps default to it, followed by the remaining slots.
    const ordered = [
      ...(offlineSlots.has(preferredSlot) ? [] : [preferredSlot]),
      ...liveIndices.filter(i => i !== preferredSlot),
    ];
    ordered.forEach((slotIdx, trackIdx) => {
      audioMapArgs.push("-map", `${slotIdx}:a:0?`);
      const label = (spec.tiles[slotIdx].name || `Channel ${slotIdx + 1}`).replace(/[\r\n]+/g, " ").slice(0, 64);
      audioMetaArgs.push(`-metadata:s:a:${trackIdx}`, `title=${label}`);
    });
    hasAudio = true;
  } else if (spec.audioMode === "mix" && liveIndices.length > 0) {
    if (liveIndices.length === 1) {
      audioMapArgs.push("-map", `${liveIndices[0]}:a:0?`);
    } else {
      const aInputs = liveIndices.map(i => `[${i}:a:0]`).join("");
      filters.push(`${aInputs}amix=inputs=${liveIndices.length}:duration=longest:dropout_transition=2:normalize=0,asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0[aout]`);
      audioMapArgs.push("-map", "[aout]");
    }
    hasAudio = true;
  }

  args.push("-filter_complex", filters.join(";"));
  args.push("-map", `[${composedLabel}]`);
  args.push(...audioMapArgs);
  // Align mapped audio tracks to video's 0-based PTS clock (otherwise raw DVB PTS timestamps
  // hours ahead of video stall FFmpeg's muxer interleaver and back-pressure HD input sockets).
  const usesAudioFilterComplex = spec.audioMode === "mix" && liveIndices.length > 1;
  if (hasAudio && !usesAudioFilterComplex) {
    args.push("-filter:a", "asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0");
  }
  args.push("-sn", "-dn");

  // Video encoder flags tuned for low latency and low CPU usage.
  const bitrate = Math.max(500, Math.min(12000, Math.round(spec.videoBitrateKbps || 2500)));
  const maxrate = Math.round(bitrate * 1.2);
  const gop = spec.fps * 2;

  if (encoder === "vaapi") {
    args.push("-c:v", "h264_vaapi", "-b:v", `${bitrate}k`, "-maxrate", `${maxrate}k`, "-bufsize", `${maxrate}k`, "-g", String(gop));
  } else if (encoder === "nvenc") {
    args.push("-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ull", "-zerolatency", "1", "-b:v", `${bitrate}k`, "-maxrate", `${maxrate}k`, "-bufsize", `${maxrate}k`, "-g", String(gop));
  } else if (encoder === "videotoolbox") {
    args.push("-c:v", "h264_videotoolbox", "-realtime", "true", "-b:v", `${bitrate}k`, "-maxrate", `${maxrate}k`, "-bufsize", `${maxrate}k`, "-g", String(gop));
  } else if (encoder === "v4l2m2m") {
    args.push("-c:v", "h264_v4l2m2m", "-b:v", `${bitrate}k`, "-g", String(gop));
  } else {
    const encThreads = Math.max(1, Math.min(caps.cpuCount, 4));
    args.push(
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-tune", "zerolatency",
      // Baseline (CAVLC instead of CABAC) saves ~10-15% CPU in Low-CPU mode on older CPUs.
      "-profile:v", lowCpu ? "baseline" : "main",
      "-bf", "0",
      "-threads", String(encThreads),
      "-b:v", `${bitrate}k`,
      "-maxrate", `${maxrate}k`,
      "-bufsize", `${maxrate}k`,
      "-g", String(gop)
    );
  }

  if (hasAudio) {
    args.push("-c:a", "aac", "-b:a", lowCpu ? "96k" : "128k", "-ac", "2", "-ar", "48000", ...audioMetaArgs);
  } else {
    args.push("-an");
  }

  args.push(
    "-max_interleave_delta", "0",
    "-f", "mpegts",
    "-mpegts_flags", "+resend_headers",
    "-muxdelay", "0",
    "-muxpreload", "0",
    "pipe:1"
  );

  return args;
}

// ── On-demand MPEG-TS stream manager ─────────────────────────────────────────

class MosaicStreamSession {
  readonly mosaicId: string;
  readonly spec: StreamRequestSpec;
  state: "starting" | "running" | "draining" = "starting";
  encoder: HwEncoder | "software";
  readonly startedAt = Date.now();
  offlineSlots: number[] = [];
  lastError: string | null = null;

  private readonly viewers = new Set<http.ServerResponse>();
  private readonly onClosed: (mosaicId: string) => void;
  private readonly relayToken = crypto.randomBytes(12).toString("hex");
  private readonly relays = new Map<number, UpstreamRelay>();
  private inputUrls: string[] = [];
  private relayedSlots = new Set<number>();
  private proc: ChildProcess | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private triedSoftwareFallback = false;
  private receivedBytes = false;
  private stderrTail = "";
  // Keeps recent MPEG-TS packets aligned on 188-byte 0x47 sync boundaries so late-joining
  // viewers lock onto video immediately without waiting for the next keyframe.
  private ringChunks: Buffer[] = [];
  private ringBytes = 0;
  private remainder: Buffer = Buffer.alloc(0);

  constructor(mosaicId: string, spec: StreamRequestSpec, onClosed: (id: string) => void) {
    this.mosaicId = mosaicId;
    this.spec = spec;
    this.onClosed = onClosed;
    this.encoder = resolveEncoder(spec.hwAccel, getCapabilities());
  }

  get viewerCount(): number {
    return this.viewers.size;
  }

  status(): ActiveStreamStatus {
    return {
      mosaicId: this.mosaicId,
      state: this.state,
      viewers: this.viewers.size,
      encoder: this.encoder,
      startedAt: this.startedAt,
      offlineSlots: this.offlineSlots,
      lastError: this.lastError,
    };
  }

  async start(): Promise<void> {
    const caps = getCapabilities();
    if (!caps.ffmpegAvailable) {
      throw new Error("FFmpeg is not installed where m3u4me-mosaic is running.");
    }

    // Open all continuous HTTP(S) inputs in parallel via UpstreamRelay so Tvheadend/IPTV
    // sockets drain at wire speed immediately and simultaneous tuner limits (503) are caught
    // up front in ~2 s instead of stalling FFmpeg.
    const candidates = this.spec.tiles.map((tile, idx) => new UpstreamRelay(this.mosaicId, idx, tile));
    const outcomes = await Promise.all(candidates.map(r => r.open()));
    if (this.stopped) {
      for (const r of candidates) r.close();
      return;
    }

    const anyReachable = outcomes.some(o => o !== "offline");
    const offline = new Set<number>();
    this.inputUrls = this.spec.tiles.map(t => t.url);
    this.relayedSlots = new Set<number>();

    const relayHost = BIND_HOST === "0.0.0.0" || BIND_HOST === "::" ? "127.0.0.1" : BIND_HOST;
    for (let i = 0; i < candidates.length; i++) {
      const outcome = outcomes[i];
      if (outcome === "relay") {
        const key = `${this.relayToken}/${i}`;
        this.relays.set(i, candidates[i]);
        activeRelays.set(key, candidates[i]);
        this.relayedSlots.add(i);
        this.inputUrls[i] = `http://${relayHost}:${activeBoundPort}/_relay/${key}`;
      } else {
        candidates[i].close();
        if (outcome === "offline" && anyReachable) {
          offline.add(i);
          console.warn(`[mosaic:${this.mosaicId}] Tile ${i + 1} ("${this.spec.tiles[i].name}") unavailable on open — using dark placeholder.`);
        }
      }
    }

    this.offlineSlots = [...offline].sort((a, b) => a - b);
    this.spawnFfmpeg(this.encoder, offline);
  }

  private spawnFfmpeg(encoder: HwEncoder | "software", offline: Set<number>) {
    if (this.stopped) return;
    this.encoder = encoder;
    this.receivedBytes = false;
    this.stderrTail = "";
    const caps = getCapabilities();
    const args = buildFfmpegArgs(this.spec, encoder, caps, offline, this.inputUrls, this.relayedSlots);

    console.log(`[mosaic:${this.mosaicId}] Starting "${this.spec.name}" (${this.spec.width}x${this.spec.height}@${this.spec.fps}fps, ${encoder}, ${this.spec.tiles.length} tiles${this.offlineSlots.length ? `, ${this.offlineSlots.length} offline` : ""})`);

    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    this.proc = proc;

    // Lower FFmpeg's CPU scheduling priority so it never starves m3u4me's web UI or playlists.
    if (proc.pid) {
      try { os.setPriority(proc.pid, 10); } catch { /* ignore if OS disallows renice */ }
    }

    // FFmpeg opens live inputs sequentially (~1-3 s each on DVB/Tvheadend muxes), so scale
    // the startup timeout with the number of live tiles instead of cutting off 8-9 tile grids.
    const liveCount = Math.max(1, this.spec.tiles.length - offline.size);
    const startupTimeoutMs = Math.max(STARTUP_TIMEOUT_MS, 12_000 + liveCount * 3_000);
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.startupTimer = setTimeout(() => {
      if (!this.receivedBytes && !this.stopped) {
        const detail = this.stderrTail.trim().split("\n").slice(-4).join(" | ");
        console.error(
          `[mosaic:${this.mosaicId}] Startup timeout after ${Math.round(startupTimeoutMs / 1000)}s (${encoder}).` +
          (detail ? ` Last FFmpeg output: ${detail}` : "")
        );
        // If a hardware encoder hung before producing any frames, kill it and try CPU once.
        if (encoder !== "software" && !this.triedSoftwareFallback) {
          this.triedSoftwareFallback = true;
          console.warn(`[mosaic:${this.mosaicId}] Hardware encoder (${encoder}) timed out — retrying with CPU (libx264).`);
          if (this.proc === proc) this.proc = null;
          try { proc.kill("SIGKILL"); } catch { /* ignore */ }
          this.spawnFfmpeg("software", offline);
          return;
        }
        this.lastError = detail || "Timed out waiting for video from the source streams.";
        this.stop("Startup timeout");
      }
    }, startupTimeoutMs);

    let logWindowStart = Date.now();
    let loggedInWindow = 0;
    let suppressedInWindow = 0;
    proc.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      this.stderrTail = (this.stderrTail + text).slice(-2000);
      // Surface live FFmpeg warnings (rate-limited) so upstream drops, queue stalls, or
      // reconnects show up in pm2/docker/journalctl logs without flooding disk.
      const now = Date.now();
      if (now - logWindowStart >= 10_000) {
        if (suppressedInWindow > 0) {
          console.warn(`[mosaic:${this.mosaicId}] (${suppressedInWindow} more FFmpeg warning lines suppressed in last 10s)`);
        }
        logWindowStart = now;
        loggedInWindow = 0;
        suppressedInWindow = 0;
      }
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (loggedInWindow < 8) {
          console.warn(`[mosaic:${this.mosaicId}:ffmpeg] ${line}`);
          loggedInWindow++;
        } else {
          suppressedInWindow++;
        }
      }
    });

    proc.stdout?.on("data", (chunk: Buffer) => {
      if (this.stopped) return;
      if (!this.receivedBytes) {
        this.receivedBytes = true;
        if (this.startupTimer) { clearTimeout(this.startupTimer); this.startupTimer = null; }
        if (this.state === "starting") this.state = this.viewers.size > 0 ? "running" : "draining";
      }
      this.pushRingAndFanOut(chunk);
    });

    proc.on("error", (err) => {
      console.error(`[mosaic:${this.mosaicId}] FFmpeg spawn error:`, err.message);
      this.lastError = err.message;
      this.stop("Spawn error");
    });

    proc.on("close", (code, signal) => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.startupTimer) { clearTimeout(this.startupTimer); this.startupTimer = null; }
      if (this.stopped) return;

      // If a single input failed to open (e.g. Tvheadend ran out of tuners with 503, or a
      // provider hit its concurrent connection limit), swap that tile to a dark placeholder
      // and retry with the remaining live tiles instead of killing the whole mosaic.
      if (!this.receivedBytes && Date.now() - this.startedAt < MAX_TOTAL_STARTUP_MS) {
        const failedSlot = findFailedInputSlot(this.stderrTail, this.spec.tiles, this.inputUrls, offline);
        if (failedSlot !== null && offline.size + 1 < this.spec.tiles.length) {
          const nextOffline = new Set(offline);
          nextOffline.add(failedSlot);
          this.offlineSlots = [...nextOffline].sort((a, b) => a - b);
          const relay = this.relays.get(failedSlot);
          if (relay) {
            relay.close();
            this.relays.delete(failedSlot);
            activeRelays.delete(`${this.relayToken}/${failedSlot}`);
            this.relayedSlots.delete(failedSlot);
          }
          const tileName = this.spec.tiles[failedSlot]?.name || `Tile ${failedSlot + 1}`;
          console.warn(
            `[mosaic:${this.mosaicId}] Tile ${failedSlot + 1} ("${tileName}") failed to open — substituting dark placeholder and retrying (${this.spec.tiles.length - nextOffline.size}/${this.spec.tiles.length} live).`
          );
          this.spawnFfmpeg(encoder, nextOffline);
          return;
        }
      }

      // If a hardware encoder failed before producing a single video frame, retry once with CPU.
      if (!this.receivedBytes && encoder !== "software" && !this.triedSoftwareFallback) {
        this.triedSoftwareFallback = true;
        console.warn(`[mosaic:${this.mosaicId}] Hardware encoder (${encoder}) failed before output (code=${code}); falling back to CPU (libx264).`);
        this.spawnFfmpeg("software", offline);
        return;
      }

      const detail = this.stderrTail.trim().split("\n").slice(-2).join(" | ");
      this.lastError = detail || `FFmpeg exited (code ${code ?? signal ?? "unknown"})`;
      console.error(`[mosaic:${this.mosaicId}] FFmpeg exited unexpectedly: ${this.lastError}`);
      this.stop("FFmpeg exited");
    });
  }

  private pushRingAndFanOut(raw: Buffer) {
    // Keep TS packets aligned on 188-byte boundaries with 0x47 sync byte.
    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, raw]) : raw;
    let offset = 0;
    while (offset < combined.length && combined[offset] !== TS_SYNC_BYTE) {
      offset++;
    }
    const usableLen = Math.floor((combined.length - offset) / TS_PACKET_SIZE) * TS_PACKET_SIZE;
    if (usableLen <= 0) {
      this.remainder = combined.subarray(offset);
      return;
    }
    const aligned = combined.subarray(offset, offset + usableLen);
    this.remainder = combined.subarray(offset + usableLen);

    this.ringChunks.push(aligned);
    this.ringBytes += aligned.length;
    while (this.ringBytes > MAX_RING_BUFFER_BYTES && this.ringChunks.length > 1) {
      const dropped = this.ringChunks.shift()!;
      this.ringBytes -= dropped.length;
    }

    for (const res of [...this.viewers]) {
      if (res.destroyed || res.writableEnded) {
        this.detachViewer(res);
        continue;
      }
      if (res.writableLength > MAX_CLIENT_BUFFER_BYTES) {
        console.warn(`[mosaic:${this.mosaicId}] Dropping slow viewer (buffer > 4 MB).`);
        this.detachViewer(res);
        res.destroy();
        continue;
      }
      res.write(aligned);
    }
  }

  attachViewer(req: http.IncomingMessage, res: http.ServerResponse) {
    if (this.stopped) {
      if (!res.headersSent) res.writeHead(503, { "Content-Type": "text/plain" });
      res.end("Mosaic stream stopped");
      return;
    }

    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.state === "draining") this.state = "running";

    res.writeHead(200, {
      "Content-Type": "video/mp2t",
      "Cache-Control": "no-store, no-cache",
      "Connection": "keep-alive",
      "X-Mosaic-Encoder": this.encoder,
    });

    // Send buffered aligned packets so a second viewer locks onto video right away.
    for (const chunk of this.ringChunks) {
      if (!res.destroyed) res.write(chunk);
    }

    this.viewers.add(res);
    const onDone = () => this.detachViewer(res);
    req.once("close", onDone);
    res.once("close", onDone);
    res.once("error", onDone);
  }

  private detachViewer(res: http.ServerResponse) {
    if (!this.viewers.delete(res)) return;
    if (this.stopped || this.viewers.size > 0) return;

    const graceMs = Math.max(3, Math.min(120, this.spec.idleTimeoutSeconds || 15)) * 1000;
    this.state = "draining";
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.viewers.size === 0 && !this.stopped) {
        console.log(`[mosaic:${this.mosaicId}] No viewers for ${graceMs / 1000}s — stopping FFmpeg.`);
        this.stop("Idle timeout");
      }
    }, graceMs);
  }

  stop(reason = "Stopped") {
    if (this.stopped) return;
    this.stopped = true;
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.startupTimer) { clearTimeout(this.startupTimer); this.startupTimer = null; }

    for (const res of [...this.viewers]) {
      try {
        if (!res.headersSent) res.writeHead(503, { "Content-Type": "text/plain" });
        res.end();
      } catch { /* ignore */ }
    }
    this.viewers.clear();
    this.ringChunks = [];
    this.ringBytes = 0;

    for (const [slotIdx, relay] of this.relays.entries()) {
      relay.close();
      activeRelays.delete(`${this.relayToken}/${slotIdx}`);
    }
    this.relays.clear();
    this.relayedSlots.clear();

    const proc = this.proc;
    this.proc = null;
    if (proc && !proc.killed) {
      console.log(`[mosaic:${this.mosaicId}] Stopping FFmpeg (${reason}).`);
      try { proc.kill("SIGTERM"); } catch { /* ignore */ }
      setTimeout(() => {
        try { if (proc.exitCode === null) proc.kill("SIGKILL"); } catch { /* ignore */ }
      }, 3000).unref();
    }

    this.onClosed(this.mosaicId);
  }
}

class MosaicStreamManager {
  private readonly sessions = new Map<string, MosaicStreamSession>();

  statusList(): ActiveStreamStatus[] {
    return [...this.sessions.values()].map(s => s.status());
  }

  async attachOrStart(mosaicId: string, spec: StreamRequestSpec, req: http.IncomingMessage, res: http.ServerResponse) {
    const existing = this.sessions.get(mosaicId);
    if (existing) {
      if (existing.spec.specHash === spec.specHash) {
        existing.attachViewer(req, res);
        return;
      }
      // Mosaic was edited since the last viewer connected — restart cleanly with the new layout.
      existing.stop("Configuration updated");
    }

    const maxConcurrent = Math.max(1, Math.min(8, spec.maxConcurrentStreams || 1));
    if (this.sessions.size >= maxConcurrent) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        error: `Already running ${this.sessions.size} mosaic stream${this.sessions.size === 1 ? "" : "s"} (the limit is ${maxConcurrent}). Stop another mosaic or raise the limit in Settings.`,
      }));
      return;
    }

    const session = new MosaicStreamSession(mosaicId, spec, (id) => {
      if (this.sessions.get(id) === session) this.sessions.delete(id);
    });
    this.sessions.set(mosaicId, session);
    session.attachViewer(req, res);

    try {
      await session.start();
    } catch (err) {
      session.stop((err as Error).message || "Failed to start");
    }
  }

  stop(mosaicId: string): boolean {
    const session = this.sessions.get(mosaicId);
    if (!session) return false;
    session.stop("Stopped by user");
    return true;
  }

  stopAll(reason = "Stop all") {
    for (const session of [...this.sessions.values()]) {
      session.stop(reason);
    }
  }
}

const manager = new MosaicStreamManager();

// ── HTTP helpers ─────────────────────────────────────────────────────────────

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
  res.end(payload);
}

function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function authorized(req: http.IncomingMessage): boolean {
  if (!SECRET) return true;
  const provided = String(req.headers["x-mosaic-secret"] || "");
  const a = Buffer.from(provided);
  const b = Buffer.from(SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── HTTP server ──────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  const pathname = url.pathname;

  // Internal loopback-only relay endpoint consumed solely by our own FFmpeg child processes.
  const relayMatch = pathname.match(/^\/_relay\/([a-f0-9]+\/\d+)$/);
  if (req.method === "GET" && relayMatch) {
    const remote = req.socket.remoteAddress || "";
    const isLocal = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1"
      || remote === BIND_HOST || remote === `::ffff:${BIND_HOST}`;
    const relay = isLocal ? activeRelays.get(relayMatch[1]) : undefined;
    if (!relay) return sendJson(res, 404, { error: "Not found" });
    relay.attach(req, res);
    return;
  }

  // /health is always open so m3u4me can identify the companion (and notice if a secret is required).
  if (req.method === "GET" && pathname === "/health") {
    return sendJson(res, 200, {
      ok: true,
      service: "m3u4me-mosaic",
      version: SERVICE_VERSION,
      authRequired: Boolean(SECRET),
    });
  }

  if (!authorized(req)) {
    return sendJson(res, 401, { error: "Invalid or missing companion secret." });
  }

  if (req.method === "GET" && pathname === "/capabilities") {
    const refresh = url.searchParams.get("refresh") === "1";
    const caps = getCapabilities(refresh);
    return sendJson(res, 200, {
      ...caps,
      service: "m3u4me-mosaic",
      version: SERVICE_VERSION,
      activeStreams: manager.statusList().length,
    });
  }

  if (req.method === "GET" && pathname === "/status") {
    return sendJson(res, 200, { streams: manager.statusList() });
  }

  if (req.method === "POST" && pathname === "/stop-all") {
    manager.stopAll("Stopped from m3u4me");
    return sendJson(res, 200, { ok: true });
  }

  const stopMatch = pathname.match(/^\/stop\/([^/]+)$/);
  if (req.method === "POST" && stopMatch) {
    const mosaicId = decodeURIComponent(stopMatch[1]);
    return sendJson(res, 200, { ok: true, stopped: manager.stop(mosaicId) });
  }

  const streamMatch = pathname.match(/^\/stream\/([^/]+)$/);
  if (req.method === "POST" && streamMatch) {
    const mosaicId = decodeURIComponent(streamMatch[1]);
    let spec: StreamRequestSpec;
    try {
      spec = await readJsonBody<StreamRequestSpec>(req);
    } catch (err) {
      return sendJson(res, 400, { error: (err as Error).message });
    }
    if (!spec || !Array.isArray(spec.tiles) || spec.tiles.length < 2) {
      return sendJson(res, 400, { error: "A mosaic needs at least 2 channels." });
    }
    await manager.attachOrStart(mosaicId, spec, req, res);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

// ── Endpoint discovery file & collision-safe port binding ────────────────────

let writtenEndpointFile: string | null = null;

function resolveEndpointFilePath(): string | null {
  if (DISABLE_ENDPOINT_FILE) return null;
  if (ENDPOINT_FILE_OVERRIDE) return ENDPOINT_FILE_OVERRIDE;
  // On local installs (PM2, install.sh, dev), m3u4me's data/ folder sits right in cwd.
  // In Docker, m3u4me-mosaic has no data/ mount, so nothing is written.
  const dataDir = path.join(process.cwd(), "data");
  if (!fs.existsSync(dataDir)) return null;
  return path.join(dataDir, "mosaic-endpoint.json");
}

function writeEndpointFile(port: number) {
  const filePath = resolveEndpointFilePath();
  if (!filePath) return;
  const connectHost = BIND_HOST === "0.0.0.0" || BIND_HOST === "::" ? "127.0.0.1" : BIND_HOST;
  const payload = {
    url: `http://${connectHost}:${port}`,
    port,
    host: connectHost,
    pid: process.pid,
    startedAt: Date.now(),
  };
  try {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { flush: true });
    fs.renameSync(tmp, filePath);
    writtenEndpointFile = filePath;
  } catch (err) {
    console.warn(`Could not write ${filePath}:`, (err as Error).message);
  }
}

function removeEndpointFile() {
  if (!writtenEndpointFile) return;
  try {
    // Only remove the file if it still belongs to this process (avoid deleting a restarted instance's file).
    const existing = JSON.parse(fs.readFileSync(writtenEndpointFile, "utf-8"));
    if (existing?.pid === process.pid) fs.rmSync(writtenEndpointFile, { force: true });
  } catch { /* ignore */ }
  writtenEndpointFile = null;
}

function tryListen(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, BIND_HOST);
  });
}

async function startCompanion() {
  let boundPort: number;

  if (EXPLICIT_PORT) {
    const requested = Number(EXPLICIT_PORT);
    if (!Number.isInteger(requested) || requested < 1 || requested > 65535) {
      console.error(`Invalid MOSAIC_PORT "${EXPLICIT_PORT}". Use a port number between 1 and 65535.`);
      process.exit(1);
    }
    try {
      boundPort = await tryListen(requested);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
        console.error(
          `Port ${requested} is already in use by another app. ` +
          `Pick a free port with MOSAIC_PORT (for example, MOSAIC_PORT=${requested + 1}) ` +
          `or unset MOSAIC_PORT to let m3u4me-mosaic pick a free port automatically.`
        );
        process.exit(1);
      }
      throw err;
    }
  } else {
    // Automatic port selection: try 8085..8099, then let the OS assign any free port (0).
    let port: number | null = null;
    for (let candidate = DEFAULT_PORT; candidate <= FALLBACK_PORT_END; candidate++) {
      try {
        port = await tryListen(candidate);
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
      }
    }
    if (port === null) {
      port = await tryListen(0);
    }
    boundPort = port;
  }

  activeBoundPort = boundPort;
  writeEndpointFile(boundPort);
  const caps = getCapabilities();
  const portNote = !EXPLICIT_PORT && boundPort !== DEFAULT_PORT ? ` (port ${DEFAULT_PORT} was already in use)` : "";
  console.log(`m3u4me-mosaic v${SERVICE_VERSION} listening on http://${BIND_HOST}:${boundPort}${portNote}`);
  console.log(
    caps.ffmpegAvailable
      ? `FFmpeg ${caps.ffmpegVersion} ready — encoder: ${caps.recommendedEncoder || "none"} (${caps.cpuCount} CPU cores)`
      : `FFmpeg not found on PATH — install ffmpeg to enable mosaic streams.`
  );
}

function shutdown(signal: string) {
  console.log(`m3u4me-mosaic received ${signal} — shutting down.`);
  manager.stopAll(`Process ${signal}`);
  removeEndpointFile();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 4000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

startCompanion().catch((err) => {
  console.error("Failed to start m3u4me-mosaic:", err);
  process.exit(1);
});
