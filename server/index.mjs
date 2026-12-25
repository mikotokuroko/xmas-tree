import { randomBytes } from 'node:crypto';
import {ApiError, fail, token, hash, cookieHeader, actionForTree, treeSchema, expandBranches} from './tree-core.mjs';
import { chmodSync, createReadStream, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createServer as createHttpServer } from 'node:http';
import { isIP } from 'node:net';
import { extname, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

const MAX_BODY_BYTES = 7 * 1024 * 1024 + 24 * 1024;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const EXTENSION_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.webp', 'image/webp'], ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.svg', 'image/svg+xml'],
  ['.glb', 'model/gltf-binary'], ['.gltf', 'model/gltf+json'], ['.woff2', 'font/woff2'], ['.txt','text/plain; charset=utf-8'],
]);
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

function secureHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', CSP);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function isLoopbackHost(hostHeader) {
  if (typeof hostHeader !== 'string') return false;
  const host = hostHeader.toLowerCase();
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/.test(host);
}

function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  return address === '::1' || address === '127.0.0.1' || address.startsWith('127.') ||
    address === '::ffff:127.0.0.1' || address.startsWith('::ffff:127.');
}

// The CLI still binds only to loopback. An explicitly configured HTTPS
// origin permits an approved, same-host reverse proxy that overwrites Host,
// X-Forwarded-Proto and X-Real-IP. Local mode ignores forwarded headers.
function configuredOrigin(value) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value || url.hostname.includes('*')) {
    throw new Error('Use one exact HTTPS origin with no trailing slash or path.');
  }
  return url;
}

function checkRequest(req, site) {
  if (!isLoopbackAddress(req.socket.remoteAddress)) fail(403, 'forbidden', 'This tree accepts local connections only.');
  const host = req.headers.host?.toLowerCase();
  if (site) {
    const source = req.headers['x-real-ip'];
    if (host !== site.host || req.headers['x-forwarded-proto'] !== 'https' || !isIP(source || '')) {
      fail(403, 'forbidden', 'Use the configured HTTPS site.');
    }
    req.treeClientAddress = source;
  } else if (!isLoopbackHost(host)) {
    fail(403, 'forbidden', 'This local tree only accepts loopback requests.');
  }
  const expected = site ? site.origin : 'http://' + host;
  if (req.headers.origin !== undefined && req.headers.origin !== expected) {
    fail(403, 'forbidden', 'Cross-origin requests are not allowed.');
  }
}

function makeRateLimiter(limits, clock) {
  const buckets = new Map();
  const normalized = {
    request: { count: limits.request?.count ?? 240, windowMs: limits.request?.windowMs ?? 60_000 },
    create: { count: limits.create?.count ?? 12, windowMs: limits.create?.windowMs ?? 60_000 },
    mutation: { count: limits.mutation?.count ?? 60, windowMs: limits.mutation?.windowMs ?? 60_000 },
  };

  return (req, category) => {
    const address = req.treeClientAddress || req.socket.remoteAddress;
    const now = clock();
    for (const [key, bucket] of buckets) if (now - bucket.start >= 10 * 60_000) buckets.delete(key);
    const names = category === 'create' ? ['request','create'] : [category==='mutationOnly'?'mutation':category];
    for (const name of names) {
      const { count, windowMs } = normalized[name];
      const key = `${address}\0${name}`;
      let bucket = buckets.get(key);
      if (!bucket || now - bucket.start >= windowMs) {
        bucket = { start: now, count: 0 };
        buckets.set(key, bucket);
      }
      if (bucket.count >= count) {
        const retry = Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000));
        const message=name==='create'?'Too many tree requests from this network. Try again in '+Math.ceil(retry/60)+' min.':
          'Too many requests. Please wait a moment and try again.';
        fail(429, 'rate_limited', message, { retryAfter: retry });
      }
      bucket.count += 1;
    }
  };
}

function createDatabase(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') chmodSync(dbPath, 0o600);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  expandBranches(db);
  db.exec(treeSchema);
  return db;
}

function publicAllowlist(publicDir) {
  const root = realpathSync(publicDir);
  const files = new Map();
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const extension = extname(entry.name).toLowerCase();
        if (!EXTENSION_TYPES.has(extension)) continue;
        const realPath = realpathSync(fullPath);
        if (realPath !== root && !realPath.startsWith(root + sep)) continue;
        const relative = fullPath.slice(root.length + 1).split(sep).join('/');
        files.set(`/${relative}`, { path: realPath, type: EXTENSION_TYPES.get(extension) });
      }
    }
  };
  walk(root);
  return files;
}

async function readJsonBody(req, maximum=MAX_BODY_BYTES) {
  const contentType = (req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') fail(415, 'json_required', 'Send this request as JSON.');
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maximum) {
    req.resume();
    fail(413, 'too_large', 'The request is too large.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maximum) {
      req.resume();
      fail(413, 'too_large', 'The request is too large.');
    }
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'invalid_json', 'The request body is not valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(400, 'invalid_request', 'The request body must be a JSON object.');
  }
  return value;
}

// Only pass supported raster signatures to the decoder. libvips can also
// load other formats, so a MIME string alone is never an acceptance check.
function singleFrame(bytes, type) {
  if (type === 'jpeg') return bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if (type === 'webp') {
    return bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP' &&
      !(bytes.toString('ascii',12,16)==='VP8X' && (bytes[20] & 2));
  }
  if (type !== 'png' || bytes.toString('hex',0,8)!=='89504e470d0a1a0a') return false;
  for (let offset=8; offset+12<=bytes.length;) {
    const length=bytes.readUInt32BE(offset);
    const name=bytes.toString('ascii',offset+4,offset+8);
    if (name==='acTL' || offset+12+length>bytes.length) return false;
    if (name==='IEND') return true;
    offset+=12+length;
  }
  return false;
}

async function normalizePhoto(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_PHOTO_BYTES * 4 / 3) + 100) {
    fail(413, 'too_large', 'Photos must be 5 MB or smaller.');
  }
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(dataUrl);
  if (!match) fail(415, 'unsupported_image', 'Use a JPEG, PNG, or WebP image.');
  const [, declaredType, base64] = match;
  const bytes = Buffer.from(base64, 'base64');
  const unpadded = base64.replace(/=+$/u, '');
  if (!bytes.length || bytes.length > MAX_PHOTO_BYTES || bytes.toString('base64').replace(/=+$/u, '') !== unpadded) {
    fail(bytes.length > MAX_PHOTO_BYTES ? 413 : 400, bytes.length > MAX_PHOTO_BYTES ? 'too_large' : 'invalid_image', 'The uploaded image is invalid or too large.');
  }
  if (!singleFrame(bytes, declaredType)) fail(415, 'unsupported_image', 'Choose a single-frame JPG, PNG or WebP image.');
  let metadata;
  try {
    metadata = await sharp(bytes, { failOn: 'error', limitInputPixels: 16_777_216, animated: false }).metadata();
  } catch {
    fail(400, 'invalid_image', 'The image could not be decoded.');
  }
  const allowed = new Set(['jpeg', 'png', 'webp']);
  const declaredFormat = declaredType;
  if (!allowed.has(metadata.format) || metadata.format !== declaredFormat || (metadata.pages || 1) !== 1) {
    fail(415, 'unsupported_image', 'Use a single-frame JPEG, PNG, or WebP image.');
  }
  try {
    // Preserve the original tree's full photo budget. Each additional tree
    // reserves 12 × 96 KiB, even if a guest uploads an incompressible image.
    // 12 × 5 MiB + 24 × 12 × 96 KiB = 87 MiB inside a 96 MiB database.
    const sizes=[[2048,84]];
    for (const [size,quality] of sizes) {
      const output=await sharp(bytes, {failOn:'error',limitInputPixels:16_777_216,animated:false})
        .rotate().resize({width:size,height:size,fit:'inside',withoutEnlargement:true})
        .webp({quality,effort:4}).toBuffer();
      if(output.length && output.length<=MAX_PHOTO_BYTES) return output;
    }
    fail(413,'too_large','Try a smaller photo or save the note without it.');
  } catch (error) {
    if (error instanceof ApiError) throw error;
    fail(400, 'invalid_image', 'The image could not be processed.');
  }
}

export function createServer(options = {}) {
  const dbPath = options.dbPath || resolve(process.cwd(), '.data', 'trees.sqlite');
  const site=configuredOrigin(options.origin);
  const pendingLinks=new Map();
  const publicDir = options.publicDir || resolve(import.meta.dirname, '..', 'public');
  const allowedFiles = publicAllowlist(publicDir);
  const clock = options.clock || Date.now;
  const db = createDatabase(dbPath);
  const limit = makeRateLimiter({
    ...options.rateLimits
  }, clock);
  let closing = false;

  const server = createHttpServer((req, res) => {
    secureHeaders(res);
    void handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error?.errcode===13) {
        req.resume();
        return sendJson(res,507,{error:{code:'storage_limit',message:'Tree storage is full. Try saving without a photo.'}});
      }
      const status = error instanceof ApiError ? error.status : 500;
      const code = error instanceof ApiError ? error.code : 'internal_error';
      const message = error instanceof ApiError ? error.message : 'The request could not be completed.';
      if (!res.headersSent) req.resume();
      const retryAfter = error instanceof ApiError ? error.retryAfter : undefined;
      const extra = retryAfter ? { 'Retry-After': String(retryAfter) } : {};
      sendJson(res, status, { error: { code, message } }, extra);
    });
  });

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`); }
    catch { return sendJson(res, 400, { error: { code: 'invalid_path', message: 'The request path is invalid.' } }); }

    if (url.pathname.startsWith('/api/')) {
      checkRequest(req,site);
      if (url.search || url.hash) fail(400, 'invalid_path', 'Use a JSON request body.');
      if (url.pathname !== '/api/trees' && url.pathname !== '/api/tree') {
        req.resume();
        return sendJson(res, 404, { error: { code: 'not_found', message: 'The requested endpoint does not exist.' } });
      }
      if (req.method !== 'POST') {
        req.resume();
        res.setHeader('Allow', 'POST');
        return sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Use POST for tree requests.' } });
      }
      if (url.pathname === '/api/trees') {
        limit(req, 'create');
        const body = await readJsonBody(req,512);
        if (Object.keys(body).length !== 0) fail(400, 'invalid_request', 'Creating a tree does not take options.');
        const treeId = randomBytes(16).toString('hex');
        const visit = token();
        const manage = token();
        const guest = token();
        db.prepare('INSERT INTO trees (id, visit_key, visit_hash, manage_hash, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(treeId, visit, hash(visit), hash(manage), clock());
        return sendJson(res, 201, { visit, manage }, { 'Set-Cookie': cookieHeader(treeId, guest, Boolean(site)) });
      }
      limit(req, 'request');
      const newCookies = [];
      const body = await readJsonBody(req);
      const action = body.action;
      if (['save', 'hide', 'restore', 'remove', 'photos', 'rotateVisit', 'prepareManage', 'rotateManage', 'discardEmpty'].includes(action)) limit(req, 'mutationOnly');
      const result = await actionForTree(db, req, body, newCookies, clock, Boolean(site), pendingLinks, false, normalizePhoto);
      const headers = newCookies.length ? { 'Set-Cookie': newCookies } : {};
      if (result && typeof result === 'object' && Buffer.isBuffer(result.binary)) {
        res.writeHead(200, { ...headers, 'Content-Type': result.type, 'Content-Length': result.binary.length, 'X-Content-Type-Options': 'nosniff' });
        return res.end(result.binary);
      }
      return sendJson(res, 200, result, headers);
    }

    if (url.search || url.hash) return sendJson(res, 400, { error: { code: 'invalid_path', message: 'Static asset links cannot include query strings or fragments.' } });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      req.resume();
      res.setHeader('Allow', 'GET, HEAD');
      return sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'Static files are read-only.' } });
    }
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { return sendJson(res, 404, { error: { code: 'not_found', message: 'That file is not available.' } }); }
    if (pathname === '/') pathname = '/index.html';
    if (pathname.includes('\\') || pathname.split('/').some((part) => part === '.' || part === '..' || part.startsWith('.'))) {
      return sendJson(res, 404, { error: { code: 'not_found', message: 'That file is not available.' } });
    }
    const asset = allowedFiles.get(pathname);
    if (!asset) return sendJson(res, 404, { error: { code: 'not_found', message: 'That file is not available.' } });
    let bytes = await new Promise((resolveBytes, rejectBytes) => {
      const chunks = [];
      const stream = createReadStream(asset.path);
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => resolveBytes(Buffer.concat(chunks)));
      stream.on('error', rejectBytes);
    });
    res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': bytes.length });
    if (req.method === 'HEAD') return res.end();
    return res.end(bytes);
  }

  server.on('close', () => {
    if (!closing) {
      closing = true;
      db.close();
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 4317);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write('PORT must be an integer from 0 to 65535.\n');
    process.exitCode = 1;
  } else {
    const dataDir = resolve(process.env.XMAS_TREE_DATA_DIR || join(process.cwd(), '.data'));
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (!process.env.XMAS_TREE_DATA_DIR) chmodSync(dataDir, 0o700);
    const server = createServer({ dbPath: join(dataDir, 'trees.sqlite'), origin:process.env.XMAS_TREE_HTTPS_ORIGIN });
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      process.stdout.write(`Christmas tree server listening at http://127.0.0.1:${address.port}\n`);
    });
  }
}
