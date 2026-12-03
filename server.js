const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const DIST_DIR = path.join(__dirname, 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024;
let cachedInvidiousInstances = { list: [], fetchedAt: 0 };

function isPrivateOrLocalHost(hostname) {
  if (!hostname) return true;
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31)
    ) {
      return true;
    }
  }
  if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) {
    return true;
  }
  return false;
}

async function getHealthyInvidiousInstances() {
  const defaults = [
    'https://yt.chocolatemoo53.com',
    'https://invidious.nerdvpn.de',
    'https://inv.nadeko.net',
    'https://invidious.tiekoetter.com',
  ];
  const now = Date.now();
  if (cachedInvidiousInstances.list.length > 0 && now - cachedInvidiousInstances.fetchedAt < 10 * 60 * 1000) {
    return cachedInvidiousInstances.list;
  }
  try {
    const res = await fetch('https://api.invidious.io/instances.json?sort_by=health', {
      signal: AbortSignal.timeout(4000),
      headers: { 'User-Agent': 'OfflineMusicApp/1.0' },
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        const dynamicList = data
          .filter(entry => Array.isArray(entry) && entry[1] && entry[1].type === 'https' && entry[1].uri)
          .filter(entry => !entry[1].monitor || !entry[1].monitor.down)
          .map(entry => String(entry[1].uri).replace(/\/$/, ''));
        const merged = Array.from(new Set([...dynamicList, ...defaults])).slice(0, 8);
        if (merged.length > 0) {
          cachedInvidiousInstances = { list: merged, fetchedAt: now };
          return merged;
        }
      }
    }
  } catch (_) {}
  return defaults;
}

function extractVideoId(urlStr) {
  if (!urlStr) return null;
  const shortMatch = urlStr.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
  if (shortMatch) return shortMatch[1];
  const watchMatch = urlStr.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  if (watchMatch) return watchMatch[1];
  const shortsMatch = urlStr.match(/shorts\/([a-zA-Z0-9_-]{11})/);
  if (shortsMatch) return shortsMatch[1];
  const embedMatch = urlStr.match(/embed\/([a-zA-Z0-9_-]{11})/);
  if (embedMatch) return embedMatch[1];
  const directMatch = urlStr.trim().match(/^([a-zA-Z0-9_-]{11})$/);
  if (directMatch) return directMatch[1];
  return null;
}

const { Readable } = require('stream');
const { spawn, spawnSync } = require('child_process');
const { ensureYtDlp } = require('./scripts/ensure-ytdlp');

let ffmpegBinary = null;
try {
  ffmpegBinary = require('ffmpeg-static');
  if (ffmpegBinary && process.platform !== 'win32') {
    try { fs.chmodSync(ffmpegBinary, 0o755); } catch (_) {}
  }
} catch (_) {}

const CACHE_DIR = path.join(__dirname, 'audio_cache');

if (!fs.existsSync(CACHE_DIR)) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  } catch (_) {}
}

function cleanupStaleTempFiles() {
  try {
    const now = Date.now();
    const files = fs.readdirSync(CACHE_DIR);
    for (const f of files) {
      if (f.startsWith('temp_') || f.endsWith('.part') || f.endsWith('.ytdl') || f.endsWith('.tmp')) {
        const full = path.join(CACHE_DIR, f);
        try {
          const st = fs.statSync(full);
          if (now - st.mtimeMs > 10 * 60 * 1000) {
            fs.unlinkSync(full);
          }
        } catch (_) {}
      }
    }
  } catch (_) {}
}
cleanupStaleTempFiles();

const activeDownloads = new Map();

function runProcess(bin, args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill('SIGKILL'); } catch (_) {}
      reject(new Error(`Process timed out after ${timeoutMs / 1000}s. Out: ${stdout.slice(-150)} | Err: ${stderr.slice(-150)}`));
    }, timeoutMs);

    proc.stdout.on('data', chunk => {
      stdout = (stdout + chunk.toString()).slice(-20000);
    });
    proc.stderr.on('data', chunk => {
      stderr = (stderr + chunk.toString()).slice(-20000);
    });
    proc.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return;
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`Exit code ${code}: ${(stderr || stdout).slice(-400)}`));
    });
    proc.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function serveAudioFile(filePath, req, res) {
  try {
    const ext = path.extname(filePath).toLowerCase();
    const mimeType =
      ext === '.mp3' ? 'audio/mpeg' :
      ext === '.m4a' ? 'audio/mp4' :
      ext === '.mp4' ? 'audio/mp4' :
      ext === '.webm' ? 'audio/webm' :
      ext === '.ogg' || ext === '.opus' ? 'audio/ogg' :
      ext === '.wav' ? 'audio/wav' : 'audio/mpeg';

    const stats = fs.statSync(filePath);
    const fileSize = stats.size;
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

      if (isNaN(start) || start >= fileSize || (parts[1] && end >= fileSize) || start > end) {
        res.writeHead(416, {
          'Content-Range': `bytes */${fileSize}`,
          'Access-Control-Allow-Origin': '*',
        });
        return res.end();
      }

      const chunksize = (end - start) + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': mimeType,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Range, Content-Type',
        'Cache-Control': 'public, max-age=604800, immutable',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': mimeType,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Range, Content-Type',
        'Cache-Control': 'public, max-age=604800, immutable',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    }
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Error serving audio: ' + err.message);
    }
  }
}

async function downloadAudioToCache(videoId) {
  for (const ext of ['.mp3', '.m4a', '.mp4', '.webm', '.opus', '.ogg', '.wav']) {
    const p = path.join(CACHE_DIR, `${videoId}${ext}`);
    if (fs.existsSync(p) && fs.statSync(p).size > 10000) {
      return p;
    }
  }

  if (activeDownloads.has(videoId)) {
    return activeDownloads.get(videoId);
  }

  const downloadPromise = (async () => {
    const bin = await getYtDlp();
    if (!bin) {
      throw new Error('Audio processor binary (yt-dlp) is not available.');
    }

    const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const targetMp3 = path.join(CACHE_DIR, `${videoId}.mp3`);
    const tempPrefix = path.join(CACHE_DIR, `temp_${videoId}_${Date.now()}`);

    const cookiesFile = path.join(__dirname, 'cookies.txt');
    const envCookies = (process.env.YOUTUBE_COOKIES || '').trim();
    if (envCookies.length > 20) {
      try { fs.writeFileSync(cookiesFile, envCookies, 'utf8'); } catch (_) {}
    }

    const cleanArgs = [
      '--no-check-certificates',
      '--remote-components', 'ejs:github',
      '--js-runtimes', `node:${process.execPath}`,
      '-4',
      '--no-playlist',
      '--no-warnings',
      '--socket-timeout', '20',
    ];

    const hasCookies = Boolean(
      (envCookies.length > 20 || !process.env.RENDER) &&
      fs.existsSync(cookiesFile) &&
      fs.statSync(cookiesFile).size > 20
    );
    const baseArgs = hasCookies ? [...cleanArgs, '--cookies', cookiesFile] : cleanArgs;

    const cleanupPrefix = (prefix) => {
      try {
        const prefixName = path.basename(prefix);
        for (const f of fs.readdirSync(CACHE_DIR)) {
          if (f.startsWith(prefixName)) {
            try { fs.unlinkSync(path.join(CACHE_DIR, f)); } catch (_) {}
          }
        }
      } catch (_) {}
    };

    const finalizeDownloadedFile = async (prefix) => {
      const validExt = new Set(['.mp3', '.m4a', '.mp4', '.webm', '.opus', '.ogg', '.wav', '.aac', '.raw']);
      const prefixName = path.basename(prefix);
      const files = fs.readdirSync(CACHE_DIR).filter(f => {
        if (!f.startsWith(prefixName)) return false;
        const lower = f.toLowerCase();
        if (lower.endsWith('.part') || lower.endsWith('.ytdl') || lower.endsWith('.tmp')) return false;
        const ext = path.extname(lower);
        if (!validExt.has(ext) && !lower.endsWith('.raw')) return false;
        try {
          return fs.statSync(path.join(CACHE_DIR, f)).size > 10000;
        } catch (_) {
          return false;
        }
      });

      if (files.length > 0) {
        const generated = path.join(CACHE_DIR, files[0]);
        const ext = path.extname(generated).toLowerCase();

        // Convert to clean standard MP3 if ffmpeg is available
        if (ext !== '.mp3' && ffmpegBinary) {
          try {
            await runProcess(ffmpegBinary, [
              '-y',
              '-i', generated,
              '-vn',
              '-acodec', 'libmp3lame',
              '-q:a', '2',
              targetMp3
            ], 30000);
            try { fs.unlinkSync(generated); } catch (_) {}
            if (fs.existsSync(targetMp3) && fs.statSync(targetMp3).size > 10000) {
              cleanupPrefix(prefix);
              console.log(`[AudioCache] Cached MP3 for ${videoId}`);
              return targetMp3;
            }
          } catch (convErr) {
            console.warn('[AudioCache] Background MP3 conversion failed, serving original format:', convErr.message);
          }
        }

        const safeExt = ext === '.raw' ? '.m4a' : ext;
        const targetFile = path.join(CACHE_DIR, `${videoId}${safeExt}`);
        if (fs.existsSync(targetFile)) {
          try { fs.unlinkSync(targetFile); } catch (_) {}
        }
        fs.renameSync(generated, targetFile);
        cleanupPrefix(prefix);
        return targetFile;
      }
      return null;
    };

    try {
      // Strategy 1: Direct stream resolution with remote EJS solver + fast CDN fetch
      console.log(`[AudioCache] Resolving direct audio stream for ${videoId}...`);
      let directStreamUrl = null;
      let isBotChallenged = false;
      try {
        const getUrlProc = await runProcess(bin, [
          ...baseArgs,
          '-f', 'ba/140/251/18/b',
          '-g',
          ytUrl
        ], 18000);

        const candidate = (getUrlProc.stdout || '')
          .split(/\r?\n/)
          .map(l => l.trim())
          .find(l => l.startsWith('http://') || l.startsWith('https://'));

        if (candidate) {
          directStreamUrl = candidate;
          console.log(`[AudioCache] Direct CDN stream resolved for ${videoId}!`);
        }
      } catch (e) {
        console.warn(`[AudioCache] Direct stream resolution attempt error: ${e.message}`);
        if (e.message && (e.message.includes('not a bot') || e.message.includes('Sign in') || e.message.includes('429'))) {
          isBotChallenged = true;
        }
      }

      if (directStreamUrl) {
        try {
          console.log(`[AudioCache] Fetching direct stream bytes for ${videoId}...`);
          const streamRes = await fetch(directStreamUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            },
            signal: AbortSignal.timeout(60000),
          });

          if (streamRes.ok) {
            const contentType = streamRes.headers.get('content-type') || '';
            if (!contentType.includes('text/html')) {
              const tempFile = `${tempPrefix}.raw`;
              const arrayBuf = await streamRes.arrayBuffer();
              if (arrayBuf && arrayBuf.byteLength > 10000) {
                fs.writeFileSync(tempFile, Buffer.from(arrayBuf));

                if (ffmpegBinary) {
                  try {
                    await runProcess(ffmpegBinary, [
                      '-y',
                      '-i', tempFile,
                      '-vn',
                      '-acodec', 'libmp3lame',
                      '-q:a', '2',
                      targetMp3
                    ], 30000);
                    try { fs.unlinkSync(tempFile); } catch (_) {}
                    if (fs.existsSync(targetMp3) && fs.statSync(targetMp3).size > 10000) {
                      console.log(`[AudioCache] Cached MP3 for ${videoId} (${(fs.statSync(targetMp3).size / 1024 / 1024).toFixed(2)} MB)`);
                      return targetMp3;
                    }
                  } catch (convErr) {
                    console.warn('[AudioCache] ffmpeg conversion warning, saving raw audio:', convErr.message);
                  }
                }

                const m4aTarget = path.join(CACHE_DIR, `${videoId}.m4a`);
                fs.renameSync(tempFile, m4aTarget);
                return m4aTarget;
              }
            }
          }
        } catch (streamErr) {
          console.warn(`[AudioCache] Direct stream download failed: ${streamErr.message}`);
        }
      }

      if (!isBotChallenged) {
        // Strategy 2: yt-dlp file download with EJS challenge solver
        console.log(`[AudioCache] Running yt-dlp file downloader for ${videoId}...`);
        try {
          await runProcess(bin, [
            ...baseArgs,
            '-f', 'ba/140/251/18/b',
            '-o', `${tempPrefix}.%(ext)s`,
            ytUrl
          ], 35000);
        } catch (procErr) {
          console.warn(`[AudioCache] Primary yt-dlp download error: ${procErr.message}`);
          if (procErr.message && (procErr.message.includes('not a bot') || procErr.message.includes('Sign in'))) {
            isBotChallenged = true;
          }
        }

        let result = await finalizeDownloadedFile(tempPrefix);
        if (result) return result;
      }

      // Strategy 3: Cookie-less alternative player clients (always omit stale cookies so mobile clients aren't skipped!)
      if (!isBotChallenged || hasCookies) {
        console.log(`[AudioCache] Running yt-dlp cookie-less mobile client fallback for ${videoId}...`);
        try {
          await runProcess(bin, [
            ...cleanArgs,
            '--extractor-args', 'youtube:player_client=android,tv,android_vr',
            '-f', 'ba/140/251/18/b',
            '-o', `${tempPrefix}.%(ext)s`,
            ytUrl
          ], 25000);
        } catch (fallbackErr) {
          console.warn(`[AudioCache] Fallback yt-dlp mobile download error: ${fallbackErr.message}`);
          if (fallbackErr.message && (fallbackErr.message.includes('not a bot') || fallbackErr.message.includes('Sign in'))) {
            isBotChallenged = true;
          }
        }

        const mobileResult = await finalizeDownloadedFile(tempPrefix);
        if (mobileResult) return mobileResult;
      }

      // Strategy 4: Fast Parallel Invidious Proxy Stream Fallback (Dynamic healthy instance failover)
      console.log(`[AudioCache] Running fast parallel Invidious proxy fallback for ${videoId}...`);
      const invidiousInstances = await getHealthyInvidiousInstances();

      try {
        const fetchFromInstance = async (inst) => {
          const invUrl = `${inst}/latest_version?id=${videoId}&itag=140&local=true`;
          const invRes = await fetch(invUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            },
            signal: AbortSignal.timeout(10000),
          });

          if (!invRes.ok) throw new Error(`${inst} returned HTTP ${invRes.status}`);
          const contentType = invRes.headers.get('content-type') || '';
          if (contentType.includes('text/html')) throw new Error(`${inst} returned HTML`);
          const arrayBuf = await invRes.arrayBuffer();
          if (!arrayBuf || arrayBuf.byteLength < 10000) throw new Error(`${inst} returned too few bytes`);
          return { buffer: Buffer.from(arrayBuf), instance: inst };
        };

        const winner = await Promise.any(invidiousInstances.map(inst => fetchFromInstance(inst)));
        if (winner && winner.buffer) {
          console.log(`[AudioCache] Invidious fallback succeeded from ${winner.instance} (${(winner.buffer.byteLength / 1024 / 1024).toFixed(2)} MB)`);
          const tempFile = `${tempPrefix}.invidious.m4a`;
          fs.writeFileSync(tempFile, winner.buffer);

          if (ffmpegBinary) {
            try {
              await runProcess(ffmpegBinary, [
                '-y',
                '-i', tempFile,
                '-vn',
                '-acodec', 'libmp3lame',
                '-q:a', '2',
                targetMp3
              ], 30000);
              try { fs.unlinkSync(tempFile); } catch (_) {}
              if (fs.existsSync(targetMp3) && fs.statSync(targetMp3).size > 10000) {
                console.log(`[AudioCache] Invidious fallback cached MP3 for ${videoId}`);
                return targetMp3;
              }
            } catch (_) {}
          }

          const m4aTarget = path.join(CACHE_DIR, `${videoId}.m4a`);
          fs.renameSync(tempFile, m4aTarget);
          console.log(`[AudioCache] Invidious fallback saved m4a for ${videoId}`);
          return m4aTarget;
        }
      } catch (invErr) {
        console.warn(`[AudioCache] All Invidious fallbacks failed:`, invErr.message);
      }

      const finalCheck = await finalizeDownloadedFile(tempPrefix);
      if (finalCheck) return finalCheck;

      if (isBotChallenged) {
        throw new Error('YouTube cloud verification: The cloud server (Render) IP is restricted by YouTube for this track. Run locally (npm start) for unrestricted downloads, or import MP3s directly.');
      }

      throw new Error('Unable to extract audio from this video. Please verify the YouTube link.');
    } finally {
      cleanupPrefix(tempPrefix);
    }
  })();

  activeDownloads.set(videoId, downloadPromise);
  try {
    const resultPath = await downloadPromise;
    return resultPath;
  } finally {
    activeDownloads.delete(videoId);
  }
}

let ytDlpBinary = null;
async function getYtDlp() {
  if (ytDlpBinary) return ytDlpBinary;
  try {
    ytDlpBinary = await ensureYtDlp(__dirname);
    return ytDlpBinary;
  } catch (err) {
    console.error('[yt-dlp] Error ensuring binary:', err.message);
    return null;
  }
}

// Preload yt-dlp binary asynchronously on boot
getYtDlp().catch(() => {});

async function resolveYouTubeAudio(videoUrl) {
  const videoId = extractVideoId(videoUrl);
  if (!videoId) throw new Error('Invalid YouTube track URL or ID');

  let title = `YouTube Track - ${videoId}`;

  // 1. Instant title fetch via official YouTube oEmbed API (< 400ms)
  try {
    const oembedRes = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`, {
      headers: { 'User-Agent': 'OfflineMusicApp/1.0' }
    });
    if (oembedRes.ok) {
      const data = await oembedRes.json();
      if (data.title) {
        title = data.title;
      }
    }
  } catch (_) {}

  // 2. Fallback to yt-dlp title if oEmbed didn't provide one
  if (title.startsWith('YouTube Track -')) {
    const bin = await getYtDlp();
    if (bin) {
      try {
        const titleProc = await runProcess(bin, [
          '--no-check-certificates',
          '--js-runtimes', `node:${process.execPath}`,
          '-4',
          '--no-playlist',
          '--no-warnings',
          '--extractor-args', 'youtube:player_client=android',
          '--print', '%(title)s',
          `https://www.youtube.com/watch?v=${videoId}`
        ], 12000);
        if (titleProc.stdout && titleProc.stdout.trim()) {
          title = titleProc.stdout.trim();
        }
      } catch (_) {}
    }
  }

  const cleanTitle = title.replace(/[\\/:*?"<>|]/g, '_').trim();
  const proxyUrl = `/api/proxy-audio?id=${videoId}`;

  return {
    title: cleanTitle,
    streamUrl: proxyUrl,
    directUrl: proxyUrl,
    videoId,
  };
}

function readServerSettings() {
  const SETTINGS_FILE = path.join(__dirname, '.app_settings.json');
  let settings = {};
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        settings = parsed;
      }
    }
  } catch (_) {}

  // Fallback seed from AD_CONFIG_JSON env var if .app_settings.json is absent or lacks wheelAdConfig
  if (!settings.wheelAdConfig && process.env.AD_CONFIG_JSON) {
    try {
      const envCfg = JSON.parse(process.env.AD_CONFIG_JSON);
      if (envCfg && typeof envCfg === 'object') {
        settings.wheelAdConfig = envCfg;
      }
    } catch (_) {}
  }
  return settings;
}

function writeServerSettings(settings) {
  const SETTINGS_FILE = path.join(__dirname, '.app_settings.json');
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
}

function extractImageUrlFromHtml(html, baseUrl) {
  if (!html || typeof html !== 'string') return null;
  const patterns = [
    /<meta[^>]+property=["']og:image:secure_url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image:secure_url["']/i,
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
    /<meta[^>]+(?:name|property)=["']twitter:image["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']twitter:image["']/i,
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) {
      const decoded = m[1].replace(/&amp;/g, '&').trim();
      try {
        return new URL(decoded, baseUrl).toString();
      } catch (_) {}
    }
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  // HTTPS enforcement on reverse-proxy environments (Render)
  if (req.headers['x-forwarded-proto'] === 'http') {
    res.writeHead(301, { Location: `https://${req.headers.host}${req.url}` });
    return res.end();
  }

  const reqPathname = (req.url || '/').split('?')[0];

  // Built-in Healthcheck endpoint for keep-alive pings
  if (reqPathname === '/health' || reqPathname === '/ping') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    return res.end('OK');
  }

  // API: Universal Settings Sync & Persistence
  if (reqPathname === '/api/settings') {
    if (req.method === 'GET') {
      const current = readServerSettings();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      });
      return res.end(JSON.stringify(current));
    }
    if (req.method === 'POST') {
      const chunks = [];
      let totalBytes = 0;
      let aborted = false;

      req.on('data', chunk => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_JSON_BODY_BYTES) {
          aborted = true;
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Payload too large (max 5MB). Please use a smaller image or compress it.' }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        if (aborted) return;
        try {
          const bodyStr = Buffer.concat(chunks).toString('utf8');
          const parsed = JSON.parse(bodyStr || '{}');
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({ error: 'Invalid settings JSON object' }));
          }

          const existing = readServerSettings();
          const merged = { ...existing, ...parsed };
          if (parsed.wheelAdConfig && typeof parsed.wheelAdConfig === 'object') {
            merged.wheelAdConfig = {
              ...(existing.wheelAdConfig || {}),
              ...parsed.wheelAdConfig,
            };
          }
          if (parsed.keepAliveConfig && typeof parsed.keepAliveConfig === 'object') {
            merged.keepAliveConfig = {
              ...(existing.keepAliveConfig || {}),
              ...parsed.keepAliveConfig,
            };
          }
          merged.serverSavedAt = Date.now();
          writeServerSettings(merged);

          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify({ success: true, settings: merged }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }
  }

  // API: Image Proxy + OpenGraph Meta Resolver for Ad Wheel Compatibility
  if (reqPathname === '/api/proxy-image') {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const rawTarget = (reqUrl.searchParams.get('url') || '').trim();
    if (!rawTarget || (!rawTarget.startsWith('http://') && !rawTarget.startsWith('https://'))) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Invalid or missing image url');
    }

    let parsedTarget;
    try {
      parsedTarget = new URL(rawTarget);
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Malformed URL');
    }

    if (isPrivateOrLocalHost(parsedTarget.hostname)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Access to private or local hosts is not allowed');
    }

    const fetchImageBuffer = async (target, refererUrl) => {
      const upstream = await fetch(target, {
        redirect: 'follow',
        signal: AbortSignal.timeout(10000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'image/avif,image/webp,image/apng,image/*,text/html;q=0.9,*/*;q=0.8',
          ...(refererUrl ? { Referer: refererUrl } : {}),
        },
      });
      if (upstream.url) {
        try {
          const finalHost = new URL(upstream.url).hostname;
          if (isPrivateOrLocalHost(finalHost)) {
            throw new Error('Redirect to private host blocked');
          }
        } catch (hostErr) {
          if (hostErr.message === 'Redirect to private host blocked') throw hostErr;
        }
      }
      return upstream;
    };

    try {
      let upstream = await fetchImageBuffer(parsedTarget.toString());
      if (!upstream.ok) {
        res.writeHead(upstream.status, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(`Upstream image error: HTTP ${upstream.status}`);
      }

      let contentType = (upstream.headers.get('content-type') || '').toLowerCase();

      // If caller pasted an HTML viewer/page link (e.g. ibb.co, promo page), extract og:image
      if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
        const html = (await upstream.text()).slice(0, 1500000);
        const extractedUrl = extractImageUrlFromHtml(html, upstream.url || parsedTarget.toString());
        if (!extractedUrl) {
          res.writeHead(415, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('URL points to a webpage with no preview image metadata');
        }
        const extractedParsed = new URL(extractedUrl);
        if (isPrivateOrLocalHost(extractedParsed.hostname)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Extracted image host is restricted');
        }
        upstream = await fetchImageBuffer(extractedParsed.toString(), parsedTarget.toString());
        if (!upstream.ok) {
          res.writeHead(upstream.status, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end(`Extracted image HTTP ${upstream.status}`);
        }
        contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      }

      if (!contentType.startsWith('image/') && !contentType.includes('octet-stream')) {
        res.writeHead(415, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(`Unsupported upstream content-type: ${contentType || 'unknown'}`);
      }

      const arrayBuf = await upstream.arrayBuffer();
      if (!arrayBuf || arrayBuf.byteLength === 0) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Empty image response');
      }
      if (arrayBuf.byteLength > 8 * 1024 * 1024) {
        res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Upstream image exceeds 8MB limit');
      }

      const outType = contentType.startsWith('image/') ? contentType.split(';')[0] : 'image/png';
      const headers = {
        'Content-Type': outType,
        'Content-Length': arrayBuf.byteLength,
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=3600',
      };
      if (outType.includes('svg')) {
        headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
      }
      res.writeHead(200, headers);
      return res.end(Buffer.from(arrayBuf));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Image proxy failed: ${err.message}`);
      }
      return;
    }
  }

  // API: Diagnostics for stream resolution on Cloud Host
  if (reqPathname === '/api/diag') {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const videoId = reqUrl.searchParams.get('id') || 'dQw4w9WgXcQ';
    const client = reqUrl.searchParams.get('client') || 'android';
    const mode = reqUrl.searchParams.get('mode');

    if (mode === 'invidious') {
      const invidiousInstances = await getHealthyInvidiousInstances();
      const results = [];
      for (const inst of invidiousInstances) {
        try {
          const invUrl = `${inst}/latest_version?id=${videoId}&itag=140&local=true`;
          const t0 = Date.now();
          const r = await fetch(invUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
            signal: AbortSignal.timeout(6000),
          });
          results.push({
            inst,
            status: r.status,
            contentType: r.headers.get('content-type'),
            contentLength: r.headers.get('content-length'),
            ms: Date.now() - t0,
          });
        } catch (err) {
          results.push({ inst, error: err.message });
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ videoId, results }, null, 2));
    }

    try {
      const bin = await getYtDlp();
      const testArgs = [
        '--no-check-certificates',
        '--remote-components', 'ejs:github',
        '--js-runtimes', `node:${process.execPath}`,
        '-4',
        '--socket-timeout', '15',
        '--no-playlist',
        '--no-warnings',
        '-f', 'ba/140/251/18/b',
        '--get-url',
        `https://www.youtube.com/watch?v=${videoId}`,
      ];

      const resOutput = await runProcess(bin, testArgs, 20000);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: true,
        binaryPath: bin,
        client,
        url: resOutput.stdout.trim().slice(0, 100),
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: false,
        error: err.message,
      }));
    }
  }

  // API: YouTube Resolver (Node backend, zero CORS issues!)
  if (reqPathname === '/api/youtube') {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const targetUrl = reqUrl.searchParams.get('url');

    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Missing url parameter' }));
    }

    try {
      const result = await resolveYouTubeAudio(targetUrl);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: true,
        title: result.title,
        streamUrl: result.streamUrl,
        directUrl: result.directUrl,
        videoId: result.videoId,
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message || 'Resolution failed' }));
    }
  }

  // API: Audio Stream Proxy (serves cached, accurate MP3 audio with full Range support!)
  if (reqPathname === '/api/proxy-audio') {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const videoId = reqUrl.searchParams.get('id') || extractVideoId(reqUrl.searchParams.get('url'));
    const genericStreamUrl = reqUrl.searchParams.get('url');

    if (videoId) {
      for (const ext of ['.mp3', '.m4a', '.mp4', '.webm', '.opus', '.ogg', '.wav']) {
        const cachedFilePath = path.join(CACHE_DIR, `${videoId}${ext}`);
        if (fs.existsSync(cachedFilePath) && fs.statSync(cachedFilePath).size > 5000) {
          return serveAudioFile(cachedFilePath, req, res);
        }
      }

      try {
        const filePath = await downloadAudioToCache(videoId);
        return serveAudioFile(filePath, req, res);
      } catch (err) {
        const rawErr = err.message || '';
        const cleanMsg = `Download failed: ${rawErr}`;

        console.error(`[AudioProxy] Failed to fetch/convert audio for ${videoId}:`, cleanMsg);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(cleanMsg);
        }
        return;
      }
    }

    if (!genericStreamUrl) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('Missing id or url parameter');
    }

    // Generic URL proxy fallback
    try {
      const parsedAudioUrl = new URL(genericStreamUrl);
      if (isPrivateOrLocalHost(parsedAudioUrl.hostname)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('Access to private or local hosts is not allowed');
      }
      const response = await fetch(genericStreamUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          ...(req.headers.range ? { Range: req.headers.range } : {}),
        },
      });

      if (!response.ok && response.status >= 400) {
        res.writeHead(response.status, { 'Content-Type': 'text/plain' });
        return res.end(`Upstream audio request failed: ${response.status}`);
      }

      res.writeHead(response.status, {
        'Content-Type': response.headers.get('content-type') || 'audio/mp4',
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': 'bytes',
        ...(response.headers.get('content-length') ? { 'Content-Length': response.headers.get('content-length') } : {}),
      });

      if (response.body) {
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const ok = res.write(value);
            if (!ok) {
              await new Promise(r => res.once('drain', r));
            }
          }
        } finally {
          reader.cancel().catch(() => {});
        }
        res.end();
      } else {
        res.end();
      }
      return;
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      return res.end('Proxy streaming error: ' + err.message);
    }
  }

  // Static File Server with SPA routing fallback
  const distRoot = path.resolve(DIST_DIR);
  const relUrl = reqPathname === '/' ? 'index.html' : reqPathname.replace(/^\/+/, '');
  let targetPath = path.resolve(distRoot, relUrl);
  if (!targetPath.startsWith(distRoot)) {
    targetPath = path.join(distRoot, 'index.html');
  }

  fs.stat(targetPath, (err, stats) => {
    if (err || !stats.isFile()) {
      targetPath = path.join(DIST_DIR, 'index.html');
    }

    const ext = path.extname(targetPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    fs.readFile(targetPath, (readErr, content) => {
      if (readErr) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!DOCTYPE html>
          <html>
            <head><title>Offline Music App</title></head>
            <body style="font-family:sans-serif;text-align:center;padding:50px;background:#1A1A2E;color:#fff;">
              <h1>Offline Music App Server is Live! 🎵</h1>
              <p>Web build is ready. Health check is active at <code>/health</code>.</p>
            </body>
          </html>
        `);
      } else {
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
        });
        res.end(content);
      }
    });
  });
});

// Automatic Server-Side Keep-Alive Heartbeat
// Pings external URL every 4 minutes to ensure Render free tier never spins down
const SERVER_PING_URL = (process.env.RENDER_EXTERNAL_URL || process.env.SERVER_URL || 'https://music-hlq1.onrender.com').replace(/\/$/, '') + '/ping';

function startServerKeepAlive() {
  console.log(`[KeepAlive] Automatic server heartbeat active for: ${SERVER_PING_URL}`);
  
  // Initial ping 15s after startup
  setTimeout(() => {
    pingSelf();
  }, 15000);

  // Periodic heartbeat every 4 minutes (Render free tier timeout is 15 minutes)
  setInterval(() => {
    pingSelf();
  }, 4 * 60 * 1000);
}

async function pingSelf() {
  try {
    const res = await fetch(SERVER_PING_URL, {
      headers: { 'User-Agent': 'OfflineMusicApp-ServerSelfPing/1.0' }
    });
    console.log(`[KeepAlive] Heartbeat ping sent to ${SERVER_PING_URL} (Status: ${res.status})`);
  } catch (err) {
    console.warn(`[KeepAlive] Heartbeat ping warning: ${err.message}`);
  }
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Web server listening on port ${PORT}`);
  startServerKeepAlive();
});
