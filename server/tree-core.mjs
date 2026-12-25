// Shared domain rules and table layout for Node SQLite and Cloudflare's
// SQLite-backed Durable Objects. Each runtime supplies its own image codec.
import {createHash,randomBytes} from 'node:crypto';
import {Buffer} from 'node:buffer';
export {ApiError,fail,token,hash,isTokenShape,parseCookieHeader,guestCookieName,cookieHeader,
  withTransaction,actionForTree,getTree,STYLES,validateSlot,cleanMessage,cleanSignature};
const PER_SIDE=12, SLOT_COUNT=PER_SIDE*2;
// Preserve the existing 0..11 branch numbers and every original row and ID.
// Only the uniqueness constraint changes. One sender still gets one note.
export function expandBranches(db){
  const columns=db.prepare('PRAGMA table_info(contributions)').all();
  if(!columns.length||columns.some(c=>c.name==='face'))return;
  withTransaction(db,()=>{
    db.prepare('ALTER TABLE contributions ADD COLUMN face INTEGER NOT NULL DEFAULT 0 CHECK(face IN (0,1))').run();
    db.prepare('CREATE UNIQUE INDEX one_active_branch_per_face ON contributions(tree_id,slot,face) WHERE removed=0').run();
    db.prepare('DROP INDEX IF EXISTS one_active_contribution_per_slot').run();
  });
}
export const treeSchema=`
    CREATE TABLE IF NOT EXISTS trees (
      id TEXT PRIMARY KEY,
      visit_key TEXT NOT NULL,
      visit_hash TEXT NOT NULL UNIQUE,
      manage_hash TEXT NOT NULL UNIQUE,
      photos_allowed INTEGER NOT NULL DEFAULT 1 CHECK (photos_allowed IN (0, 1)),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS contributions (
      id INTEGER PRIMARY KEY,
      tree_id TEXT NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
      slot INTEGER NOT NULL CHECK (slot >= 0 AND slot < ${PER_SIDE}),
      face INTEGER NOT NULL DEFAULT 0 CHECK(face IN (0,1)),
      style TEXT,
      message TEXT,
      signature TEXT,
      audience TEXT,
      sender_hash TEXT NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
      removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
      photo BLOB,
      updated_at INTEGER NOT NULL,
      UNIQUE (tree_id, sender_hash)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_branch_per_face
      ON contributions (tree_id, slot, face) WHERE removed = 0;
    CREATE INDEX IF NOT EXISTS contribution_tree_order ON contributions (tree_id, slot);
  `;
const STYLES = new Set(['letter', 'bauble', 'bell', 'drop', 'snowflake', 'horse', 'cottage', 'stocking']);

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
const COOKIE_PREFIX = 'xmas_guest_';

class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(status, code, message, details) {
  throw new ApiError(status, code, message, details);
}

function token() {
  return randomBytes(32).toString('base64url');
}

function hash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isTokenShape(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function parseCookieHeader(header = '') {
  const cookies = new Map();
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (!cookies.has(name)) cookies.set(name, part.slice(index + 1).trim());
  }
  return cookies;
}

function guestCookieName(treeId) {
  return `${COOKIE_PREFIX}${treeId}`;
}

function cookieHeader(treeId, secret, secure) {
  return `${guestCookieName(treeId)}=${secret}; HttpOnly; SameSite=Strict; Path=/api/tree; Max-Age=${COOKIE_MAX_AGE}${secure ? '; Secure' : ''}`;
}


function validateSlot(value) {
  if (!Number.isInteger(value) || value < 0 || value >= SLOT_COUNT) {
    fail(400, 'invalid_slot', `Choose a branch spot from 0 to ${SLOT_COUNT - 1}.`);
  }
  return value;
}

function cleanMessage(value) {
  if (typeof value !== 'string') fail(400, 'invalid_message', 'Write a message before hanging your decoration.');
  if (value.length > 4000) fail(400, 'invalid_message', 'Use 1 to 1,000 characters.');
  const message = value.replace(/\r\n?/g, '\n').trim();
  const length = Array.from(message).length;
  if (length < 1 || length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(message)) {
    fail(400, 'invalid_message', 'Messages must be 1 to 1,000 characters and cannot contain control characters.');
  }
  return message;
}

function cleanSignature(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') fail(400, 'invalid_signature', 'The signature is invalid.');
  if (value.length > 240) fail(400, 'invalid_signature', 'Use up to 60 characters.');
  const signature = value.trim();
  if (Array.from(signature).length > 60 || /[\u0000-\u001f\u007f]/u.test(signature)) {
    fail(400, 'invalid_signature', 'Signatures must be 60 characters or fewer.');
  }
  return signature;
}


function getTree(db, body) {
  let visitTree = null;
  let manageTree = null;
  if (body.visit !== undefined) {
    if (!isTokenShape(body.visit)) fail(404, 'not_found', 'That tree link is no longer available.');
    visitTree = db.prepare('SELECT * FROM trees WHERE visit_hash = ?').get(hash(body.visit)) || null;
    if (!visitTree) fail(404, 'not_found', 'That tree link is no longer available.');
  }
  if (body.manage !== undefined) {
    if (!isTokenShape(body.manage)) fail(404, 'not_found', 'That tree link is no longer available.');
    manageTree = db.prepare('SELECT * FROM trees WHERE manage_hash = ?').get(hash(body.manage)) || null;
    if (!manageTree) fail(404, 'not_found', 'That tree link is no longer available.');
  }
  if (visitTree && manageTree && visitTree.id !== manageTree.id) {
    fail(403, 'link_mismatch', 'Those links belong to different trees.');
  }
  const tree = manageTree || visitTree;
  if (!tree) fail(404, 'not_found', 'A visit or manage link is required.');
  return { tree, owner: Boolean(manageTree) };
}

function getGuestIdentity(req, treeId, newCookies, secure) {
  const name = guestCookieName(treeId);
  const existing = parseCookieHeader(req.headers.cookie).get(name);
  if (typeof existing === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(existing)) return { secret: existing, created: false };
  const secret = token();
  newCookies.push(cookieHeader(treeId, secret, secure));
  return { secret, created: true };
}

function snapshot(db, tree, owner, senderHash) {
  const rows = db.prepare(`
    SELECT id, slot + face * ${PER_SIDE} AS slot, style, message, signature, audience, sender_hash, hidden, removed,
      (photo IS NOT NULL) AS has_photo
    FROM contributions WHERE tree_id = ? ORDER BY slot
  `).all(tree.id);
  let mine = null;
  const decorations = [];
  for (const row of rows) {
    const isMine = row.sender_hash === senderHash;
    if (row.removed) {
      if (isMine) mine = 'removed';
      continue;
    }
    if (isMine) mine = row.slot;
    const visible = owner || isMine || (!row.hidden && row.audience === 'everyone');
    const decoration = { slot: row.slot };
    if (owner) decoration.entry = row.id;
    if (row.hidden) decoration.hidden = true;
    if (!row.hidden || owner || isMine) decoration.style = row.style;
    if (isMine) decoration.mine = true;
    if (visible) {
      decoration.message = row.message;
      decoration.signature = row.signature || '';
      decoration.audience = row.audience;
      decoration.photo = Boolean(row.has_photo);
    }
    decorations.push(decoration);
  }
  return {
    visit: tree.visit_key,
    photosAllowed: Boolean(tree.photos_allowed),
    owner,
    mine,
    decorations,
  };
}

function requireOwner(owner) {
  if (!owner) fail(403, 'owner_required', 'The private manage link is required for this action.');
}

function withTransaction(db, work) {
  if (typeof db.transactionSync==='function') return db.transactionSync(work);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction already ended */ }
    throw error;
  }
}

const decoding = new WeakSet();
async function actionForTree(db, req, body, newCookies, clock, secure, pendingLinks, hosted, normalizePhoto) {
  const { tree, owner } = getTree(db, body);
  const action = body.action;
  if (typeof action !== 'string') fail(400, 'invalid_action', 'Choose a tree action.');
  const cookieName = guestCookieName(tree.id);
  const cookieValue = parseCookieHeader(req.headers.cookie).get(cookieName);
  const hasGuestCookie = typeof cookieValue === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(cookieValue);
  if (action === 'save' && !hasGuestCookie) {
    fail(428, 'identity_required', 'Reload the tree and allow this site to save its private browser cookie before hanging a decoration.');
  }
  const identity = hasGuestCookie ? { secret: cookieValue, created: false } : getGuestIdentity(req, tree.id, newCookies, secure);
  const senderHash = hash(identity.secret);

  if (action === 'read') {
    const result=snapshot(db,tree,owner,senderHash);
    if(hosted && owner && !result.decorations.length && selfService(db,tree.id) &&
        !db.prepare('SELECT 1 FROM contributions WHERE tree_id=?').get(tree.id)) result.canDiscard=true;
    return result;
  }

  // Only the holder of a new tree's manage link may undo empty creation.
  // A single contribution, even a removed one, permanently closes this path.
  // The original launch tree is also protected by a restrictive foreign key.
  if(hosted && action==='discardEmpty') {
    requireOwner(owner);
    if(body.confirm!==true || !selfService(db,tree.id)) fail(403,'protected_tree','This tree must be kept.');
    withTransaction(db,()=>{
      const removed=db.prepare(`DELETE FROM trees WHERE id=? AND manage_hash=?
        AND EXISTS (SELECT 1 FROM creations WHERE tree_id=trees.id)
        AND NOT EXISTS (SELECT 1 FROM contributions WHERE tree_id=trees.id)`).run(tree.id,hash(body.manage));
      if(removed.changes!==1) fail(409,'tree_in_use','Someone has used this tree. It has been kept.');
    });
    pendingLinks.delete(tree.id);
    newCookies.length=0;
    newCookies.push(cookieHeader(tree.id,'',secure).replace('Max-Age='+COOKIE_MAX_AGE,'Max-Age=0'));
    return {discarded:true};
  }

  if (action === 'photo') {
    const slot = validateSlot(body.slot);
    const row = db.prepare(`
      SELECT photo FROM contributions
      WHERE tree_id = ? AND slot = ? AND face = ? AND removed = 0 AND photo IS NOT NULL
        AND (? = 1 OR sender_hash = ? OR (hidden = 0 AND audience = 'everyone'))
    `).get(tree.id, slot%PER_SIDE, Math.floor(slot/PER_SIDE), owner ? 1 : 0, senderHash);
    if (!row) fail(404, 'photo_not_found', 'That photo is not available.');
    return { binary: Buffer.from(row.photo), type: 'image/webp' };
  }

  if (action === 'save') {
    const slot = validateSlot(body.slot);
    if (typeof body.style !== 'string' || !STYLES.has(body.style)) fail(400, 'invalid_style', 'Choose one of the available decoration styles.');
    const message = cleanMessage(body.message);
    const signature = cleanSignature(body.signature);
    if (body.audience !== 'owner' && body.audience !== 'everyone') fail(400, 'invalid_audience', 'Choose who can read your note.');
    let photo = undefined;
    if (body.photo === null) photo = null;
    else if (body.photo === 'keep' || body.photo === undefined) photo = undefined;
    else if (typeof body.photo === 'string' && body.photo.startsWith('data:')) {
      if (!tree.photos_allowed) fail(403, 'photos_disabled', 'The tree owner has turned off new photo uploads.');
      // A highly compressed, small upload can still expand to 16 MP.
      if (hosted && decoding.has(db)) fail(429,'busy','Another photo is saving. Please try again in a moment.',{retryAfter:2});
      if (hosted) decoding.add(db);
      try { photo = await normalizePhoto(body.photo, hosted && selfService(db,tree.id)); }
      finally { if (hosted) decoding.delete(db); }
    } else {
      fail(400, 'invalid_photo', 'Choose an image or keep the current photo.');
    }

    const result = withTransaction(db, () => {
      const currentAccess = getTree(db, body);
      if (currentAccess.tree.id !== tree.id) fail(403, 'link_mismatch', 'Those links belong to different trees.');
      const latestTree = db.prepare('SELECT * FROM trees WHERE id = ?').get(tree.id);
      if (Buffer.isBuffer(photo) && !latestTree.photos_allowed) {
        fail(403, 'photos_disabled', 'The tree owner has turned off new photo uploads.');
      }
      const existing = db.prepare('SELECT * FROM contributions WHERE tree_id = ? AND sender_hash = ?').get(tree.id, senderHash);
      if (existing?.removed) fail(409, 'contribution_removed', 'This contribution was removed and cannot be replaced.');
      if (existing && existing.slot+existing.face*PER_SIDE !== slot) fail(409, 'contribution_exists', 'You already have a decoration on this tree. Edit it from its current branch.');
      const occupied = db.prepare('SELECT sender_hash FROM contributions WHERE tree_id = ? AND slot = ? AND face = ? AND removed = 0').get(tree.id, slot%PER_SIDE, Math.floor(slot/PER_SIDE));
      if (occupied && occupied.sender_hash !== senderHash) fail(409, 'slot_taken', 'That branch spot was just taken. Choose another spot.');
      if(hosted && !existing && db.prepare('SELECT count(*) AS n FROM contributions WHERE tree_id=?').get(tree.id).n>=256) {
        fail(409,'history_full','This tree has reached its contribution limit. Existing notes are still available.');
      }
      const nextPhoto = photo === undefined ? (existing ? existing.photo : null) : (photo === null && !latestTree.photos_allowed && existing?.photo ? existing.photo : photo);
      if (existing) {
        db.prepare(`
          UPDATE contributions SET style = ?, message = ?, signature = ?, audience = ?, photo = ?, updated_at = ?
          WHERE tree_id = ? AND sender_hash = ? AND removed = 0
        `).run(body.style, message, signature, body.audience, nextPhoto, clock(), tree.id, senderHash);
      } else {
        try {
          db.prepare(`
            INSERT INTO contributions (tree_id, slot, face, style, message, signature, audience, sender_hash, updated_at, photo)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(tree.id, slot%PER_SIDE, Math.floor(slot/PER_SIDE), body.style, message, signature, body.audience, senderHash, clock(), nextPhoto);
        } catch (error) {
          if (/unique constraint failed: contributions\.tree_id, contributions\.slot/iu.test(error.message)) {
            fail(409, 'slot_taken', 'That branch spot was just taken. Choose another spot.');
          }
          throw error;
        }
      }
      return snapshot(db, latestTree, owner, senderHash);
    });
    return result;
  }

  if (action === 'hide' || action === 'restore' || action === 'remove') {
    requireOwner(owner);
    const slot = validateSlot(body.slot);
    const row = db.prepare('SELECT id FROM contributions WHERE tree_id = ? AND slot = ? AND face = ? AND removed = 0').get(tree.id, slot%PER_SIDE, Math.floor(slot/PER_SIDE));
    if (!row) fail(404, 'decoration_not_found', 'That decoration is not available.');
    // Slot numbers are reused. A moderation request must identify the
    // actual contribution the owner opened, even across simultaneous tabs.
    if (body.entry !== row.id) {
      fail(409, 'decoration_changed', 'A different guest has this branch now. Reopen the ornament to continue.');
    }
    if (action === 'hide') db.prepare('UPDATE contributions SET hidden = 1 WHERE id = ? AND removed = 0').run(row.id);
    if (action === 'restore') db.prepare('UPDATE contributions SET hidden = 0 WHERE id = ? AND removed = 0').run(row.id);
    if (action === 'remove') db.prepare(`
      UPDATE contributions SET removed = 1, style = NULL, message = NULL, signature = NULL, audience = NULL, photo = NULL, hidden = 0
      WHERE id = ? AND removed = 0
    `).run(row.id);
    const currentTree = db.prepare('SELECT * FROM trees WHERE id = ?').get(tree.id);
    return snapshot(db, currentTree, owner, senderHash);
  }

  if (action === 'photos') {
    requireOwner(owner);
    if (typeof body.allowed !== 'boolean') fail(400, 'invalid_photos_setting', 'Choose whether photos are allowed.');
    db.prepare('UPDATE trees SET photos_allowed = ? WHERE id = ?').run(body.allowed ? 1 : 0, tree.id);
    const currentTree = db.prepare('SELECT * FROM trees WHERE id = ?').get(tree.id);
    return snapshot(db, currentTree, owner, senderHash);
  }

  if (action === 'rotateVisit') {
    requireOwner(owner);
    const nextVisit = token();
    db.prepare('UPDATE trees SET visit_key = ?, visit_hash = ? WHERE id = ?').run(nextVisit, hash(nextVisit), tree.id);
    const currentTree = db.prepare('SELECT * FROM trees WHERE id = ?').get(tree.id);
    return { ...snapshot(db, currentTree, owner, senderHash), rotated: { visit: nextVisit } };
  }

  // Hand the browser a candidate before revocation. If the final response
  // is interrupted, it can verify the candidate instead of losing control.
  if (action === 'prepareManage') {
    requireOwner(owner);
    const now=clock();
    for (const [id, link] of pendingLinks) if (link.expires <= now) pendingLinks.delete(id);
    const candidate=token();
    pendingLinks.set(tree.id,{digest:hash(candidate),expires:now+300000});
    return {candidate};
  }
  if (action === 'rotateManage') {
    requireOwner(owner);
    let nextManage;
    if (body.candidate !== undefined) {
      const pending=pendingLinks.get(tree.id);
      if (!pending || pending.expires<=clock() || !isTokenShape(body.candidate) || hash(body.candidate)!==pending.digest) {
        fail(409, 'link_expired', 'The replacement expired. Try replacing the link again.');
      }
      nextManage=body.candidate;
    } else nextManage=token();
    pendingLinks.delete(tree.id);
    db.prepare('UPDATE trees SET manage_hash = ? WHERE id = ?').run(hash(nextManage), tree.id);
    const currentTree = db.prepare('SELECT * FROM trees WHERE id = ?').get(tree.id);
    return { ...snapshot(db, currentTree, owner, senderHash), rotated: { manage: nextManage } };
  }

  fail(400, 'invalid_action', 'That tree action is not supported.');
}


function selfService(db, id) {
  return Boolean(db.prepare('SELECT 1 FROM creations WHERE tree_id=?').get(id));
}
