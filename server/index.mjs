import { randomBytes } from 'node:crypto';
import {ApiError, fail, token, hash, cookieHeader, withTransaction, actionForTree, treeSchema, expandBranches} from './tree-core.mjs';
import { chmodSync, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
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

function checkRequest(req, site, hosted = false) {
  if (!hosted && !isLoopbackAddress(req.socket.remoteAddress)) fail(403, 'forbidden', 'This tree accepts local connections only.');
  const host = req.headers.host?.toLowerCase();
  if (site) {
    const source = req.headers['x-real-ip'];
    if (hosted && (req.headers['x-forwarded-host']?.toLowerCase() !== site.host ||
        (req.method === 'POST' && req.headers.origin !== site.origin))) {
      fail(403, 'forbidden', 'Open the original HTTPS invitation.');
    }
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
    assets: { count: 400, windowMs: 60_000 },
    photoUpload: { count: 16, windowMs: 60_000 },
    photoView: { count: 60, windowMs: 60_000 },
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

async function normalizePhoto(dataUrl, compact = false) {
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
    const sizes=compact ? [[1200,82],[800,76],[512,71],[320,65]] : [[2048,84]];
    for (const [size,quality] of sizes) {
      const output=await sharp(bytes, {failOn:'error',limitInputPixels:16_777_216,animated:false})
        .rotate().resize({width:size,height:size,fit:'inside',withoutEnlargement:true})
        .webp({quality,effort:4}).toBuffer();
      if(output.length && output.length<=(compact ? SELF_SERVICE_PHOTO_BYTES : MAX_PHOTO_BYTES)) return output;
    }
    fail(413,'too_large','Try a smaller photo or save the note without it.');
  } catch (error) {
    if (error instanceof ApiError) throw error;
    fail(400, 'invalid_image', 'The image could not be processed.');
  }
}

// A hosted volume is marked at initial provisioning. Refuse to adopt a
// browser-preview DB or silently replace a missing production database.
export const TREE_APPLICATION_ID = 0x584d4153;
export const HOSTED_TREE_LIMIT = 25;
const CREATION_WINDOW = 60 * 60 * 1000;
const CREATIONS_PER_HOUR = 10;
const SELF_SERVICE_PHOTO_BYTES = 96 * 1024;

// Version zero is the already deployed, single-tree database. Mark its
// identity exactly once. No existing tree, key, note or cookie is rewritten.
export function hostedVersion(db) {
  const invalid=()=>{ throw new Error('This is not the dedicated hosted tree database.'); };
  if(db.prepare('PRAGMA application_id').get().application_id!==TREE_APPLICATION_ID) invalid();
  const version=db.prepare('PRAGMA user_version').get().user_version;
  const count=db.prepare('SELECT count(*) AS n FROM trees').get().n;
  if(count<1 || count>HOSTED_TREE_LIMIT) invalid();
  if(version===0) {
    if(count!==1 || db.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('hosted_root','creations')").get()) invalid();
  } else if(version===1) {
    const root=db.prepare('SELECT tree_id FROM hosted_root WHERE singleton=1').get();
    if(!root || !db.prepare('SELECT 1 FROM trees WHERE id=?').get(root.tree_id) ||
       db.prepare('SELECT 1 FROM creations WHERE tree_id=?').get(root.tree_id) ||
       db.prepare('SELECT count(*) AS n FROM creations WHERE tree_id IS NOT NULL').get().n!==count-1) invalid();
  } else invalid();
  if(db.prepare('PRAGMA foreign_key_check').get()) invalid();
  return version;
}

function enableCreation(db) {
  if(hostedVersion(db)===1) return;
  db.exec(`
    CREATE TABLE hosted_root (
      singleton INTEGER PRIMARY KEY CHECK (singleton=1),
      tree_id TEXT NOT NULL UNIQUE REFERENCES trees(id) ON DELETE RESTRICT
    );
    INSERT INTO hosted_root SELECT 1, id FROM trees;
    CREATE TABLE creations (
      initial_digest TEXT PRIMARY KEY NOT NULL CHECK(length(initial_digest)=64),
      tree_id TEXT UNIQUE REFERENCES trees(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL
    );
    PRAGMA user_version = 1;
  `);
  hostedVersion(db);
}

function createHostedTree(db, body, now) {
  // An explicit, independent 256-bit owner key is generated in the browser.
  // The retry receipt is the digest only. No create response ever contains a
  // visit link, owner link, tree identifier, or other tree's contents.
  const digest=body.ownerDigest;
  if(Object.keys(body).length!==1 || typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest)) {
    fail(400,'invalid_request','Use Create My Own Tree to make a fresh private link.');
  }
  return withTransaction(db,()=>{
    const since=now-CREATION_WINDOW;
    db.prepare('DELETE FROM creations WHERE tree_id IS NULL AND created_at<=?').run(since);
    const prior=db.prepare('SELECT tree_id FROM creations WHERE initial_digest=?').get(digest);
    if(prior) {
      if(prior.tree_id && db.prepare('SELECT 1 FROM trees WHERE id=? AND manage_hash=?').get(prior.tree_id,digest)) return 200;
      fail(409,'retired_key','That private link has been replaced or retired. Start again.');
    }
    if(db.prepare('SELECT 1 FROM trees WHERE visit_hash=? OR manage_hash=?').get(digest,digest)) {
      fail(409,'invalid_key','Choose a new private link.');
    }
    if(db.prepare('SELECT count(*) AS n FROM trees').get().n>=HOSTED_TREE_LIMIT) {
      fail(409,'trees_full','All '+HOSTED_TREE_LIMIT+' trees are in use. Existing invitations still work.');
    }
    const recent=db.prepare('SELECT count(*) AS n, min(created_at) AS oldest FROM creations WHERE created_at>?').get(since);
    if(recent.n>=CREATIONS_PER_HOUR) {
      const retryAfter=Math.max(1,Math.ceil((recent.oldest-since)/1000));
      fail(429,'creation_paused','Several trees were just made. Try again in '+Math.ceil(retryAfter/60)+' min.',{retryAfter});
    }
    const id=randomBytes(16).toString('hex'),visit=token();
    db.prepare('INSERT INTO trees (id, visit_key, visit_hash, manage_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id,visit,hash(visit),digest,now);
    db.prepare('INSERT INTO creations (initial_digest,tree_id,created_at) VALUES (?,?,?)').run(digest,id,now);
    return 201;
  });
}

function openHostedDatabase(path, firstDigest, clock) {
  if (path === ':memory:') throw new Error('Hosted trees require persistent storage.');
  const fresh = !existsSync(path);
  if (fresh) {
    if (typeof firstDigest !== 'string' || !/^[0-9a-f]{64}$/.test(firstDigest)) {
      throw new Error('A new volume requires the initial owner digest. Check the mounted volume first.');
    }
  } else {
    if (!lstatSync(path).isFile()) throw new Error('Expected an existing regular tree database.');
    const check = new DatabaseSync(path,{readOnly:true});
    try {
      hostedVersion(check);
    } finally { check.close(); }
  }
  const db = createDatabase(path);
  try {
    const pageSize = db.prepare('PRAGMA page_size').get().page_size;
    db.exec('PRAGMA max_page_count = ' + Math.floor(96*1024*1024/pageSize) + ';' +
      'PRAGMA wal_autocheckpoint = 512; PRAGMA journal_size_limit = 8388608; PRAGMA synchronous = FULL;');
    withTransaction(db,()=>{
      if(fresh) {
        const visit=token();
        db.exec('PRAGMA application_id = '+TREE_APPLICATION_ID);
        db.prepare('INSERT INTO trees (id, visit_key, visit_hash, manage_hash, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(randomBytes(16).toString('hex'),visit,hash(visit),firstDigest,clock());
      }
      enableCreation(db);
    });
    return db;
  } catch (error) { db.close(); throw error; }
}

export function createServer(options = {}) {
  const dbPath = options.dbPath || resolve(process.cwd(), '.data', 'trees.sqlite');
  const site=configuredOrigin(options.origin);
  const pendingLinks=new Map();
  const publicDir = options.publicDir || resolve(import.meta.dirname, '..', 'public');
  const hosted = options.railway === true;
  if (hosted && (!site || !options.dbPath)) throw new Error('An exact HTTPS origin and mounted database are required.');
  const allowedFiles = publicAllowlist(publicDir);
  const clock = options.clock || Date.now;
  const db = hosted ? openHostedDatabase(dbPath,options.firstOwnerDigest,clock) : createDatabase(dbPath);
  let largeUpload = false;
  let outgoingPhotos = 0;
  const limit = makeRateLimiter({
    ...(hosted ? {create:{count:4,windowMs:10*60_000}} : {}),
    ...options.rateLimits
  }, clock);
  let closing = false;

  const server = createHttpServer((req, res) => {
    secureHeaders(res);
    if (hosted) res.setHeader('Strict-Transport-Security','max-age=31536000');
    void handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (hosted && error?.errcode===13) {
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

    if (hosted) {
      const health = req.method === 'GET' && req.url === '/healthz';
      if (!health || req.headers.host !== 'healthcheck.railway.app') checkRequest(req,site,true);
      if (health) {
        db.prepare('SELECT 1 FROM trees LIMIT 1').get();
        return sendJson(res,200,{ok:true});
      }
      // Several visitors may share a home's IP address. Loading artwork
      // must not consume their budget for notes or private photo access.
      if (!url.pathname.startsWith('/api/')) limit(req,'assets');
    }
    if (url.pathname.startsWith('/api/')) {
      if (!hosted) checkRequest(req,site);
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
        if(hosted) {
          const status=createHostedTree(db,body,clock());
          return sendJson(res,status,{created:true});
        }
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
      // A free container has 0.5 GB RAM. Accept a single large or chunked
      // body during image decoding. Keep ordinary note reads responsive.
      const large = hosted && (!req.headers['content-length'] || Number(req.headers['content-length'])>65536);
      if (large && largeUpload) fail(429,'busy','Another photo is saving. Please try again in a moment.',{retryAfter:2});
      if (large) largeUpload=true;
      const newCookies = [];
      let result;
      try {
        const body = await readJsonBody(req);
        const action = body.action;
        if (['save', 'hide', 'restore', 'remove', 'photos', 'rotateVisit', 'prepareManage', 'rotateManage', 'discardEmpty'].includes(action)) limit(req, 'mutationOnly');
        if(hosted && action==='save' && typeof body.photo==='string' && body.photo.startsWith('data:')) limit(req,'photoUpload');
        if (hosted && action==='photo') {
          limit(req,'photoView');
          if (outgoingPhotos>=6) fail(429,'busy','Please try the photo again in a moment.',{retryAfter:2});
          outgoingPhotos++;
          res.once('close',()=>{outgoingPhotos--;});
        }
        result = await actionForTree(db, req, body, newCookies, clock, Boolean(site), pendingLinks, hosted, normalizePhoto);
      } finally {
        if (large) largeUpload=false;
      }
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
    if (hosted && pathname === '/index.html') {
      bytes=Buffer.from(bytes.toString('utf8').replace('<html lang="en">','<html lang="en" data-hosted>'));
    }
    res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': bytes.length });
    if (req.method === 'HEAD') return res.end();
    return res.end(bytes);
  }

  if (hosted) {
    server.requestTimeout=45_000;
    server.headersTimeout=15_000;
    server.maxConnections=64;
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
