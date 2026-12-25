import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { createServer } from '../server/index.mjs';

async function startService(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'xmas-tree-service-'));
  const server = createServer({ dbPath: join(directory, 'trees.sqlite'), publicDir: resolve('public'), ...options });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  t.after(async () => {
    await new Promise((resolveClose) => server.close(resolveClose));
    await rm(directory, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function client(base, initialCookie = '') {
  let cookie = initialCookie;
  return {
    get cookie() { return cookie; },
    async post(path, body) {
      const headers = { 'content-type': 'application/json' };
      if (cookie) headers.cookie = cookie;
      const response = await fetch(`${base}${path}`, {
        method: 'POST', headers, body: JSON.stringify(body),
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';', 1)[0];
      const type = response.headers.get('content-type') || '';
      const data = type.startsWith('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
      return { response, data };
    },
  };
}

async function createTree(base) {
  const response = await fetch(`${base}/api/trees`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  const links = await response.json();
  assert.equal(response.status, 201);
  return { links, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] || '' };
}

async function read(base, who, links, extras = {}) {
  const result = await who.post('/api/tree', { ...links, action: 'read', ...extras });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return result.data;
}

async function save(base, who, links, values = {}) {
  return who.post('/api/tree', {
    ...links, action: 'save', slot: 0, style: 'letter', message: 'A little winter wish',
    signature: '', audience: 'everyone', photo: null, ...values,
  });
}

function assertApiError(result, status, code) {
  assert.equal(result.response.status, status, JSON.stringify(result.data));
  assert.equal(result.data?.error?.code, code, JSON.stringify(result.data));
}

async function tinyPng() {
  return sharp({ create: { width: 3, height: 2, channels: 3, background: '#bd9875' } }).png().toBuffer();
}

test('serves only public assets with the expected browser security headers', async (t) => {
  const base = await startService(t);
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/u);
  assert.match(page.headers.get('content-security-policy'), /style-src 'self' 'unsafe-inline'/u);
  assert.match(page.headers.get('content-security-policy'), /img-src 'self' data: blob:/u);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/u);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  const script = await fetch(`${base}/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/u);
  const privateSource = await fetch(`${base}/server/index.mjs`);
  assert.equal(privateSource.status, 404);
  const databasePath = await fetch(`${base}/.data/trees.sqlite`);
  assert.equal(databasePath.status, 404);
  const traversal = await fetch(`${base}/%2e%2e/PLAN.md`);
  assert.equal(traversal.status, 404);
});

test('creates independent high-entropy links and scopes owner authority to the manage token', async (t) => {
  const base = await startService(t);
  const first = await createTree(base);
  const second = await createTree(base);
  assert.match(first.links.visit, /^[A-Za-z0-9_-]{43}$/u);
  assert.match(first.links.manage, /^[A-Za-z0-9_-]{43}$/u);
  assert.notEqual(first.links.visit, first.links.manage);
  assert.notEqual(first.links.visit, second.links.visit);
  const initialOwnerCookie = (await fetch(`${base}/api/trees`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })).headers.get('set-cookie');
  assert.match(initialOwnerCookie, /HttpOnly/u);
  assert.match(initialOwnerCookie, /SameSite=Strict/u);
  assert.match(initialOwnerCookie, /Path=\//u);

  const owner = client(base, first.cookie);
  const publicVisitor = client(base);
  const guestSnapshot = await read(base, publicVisitor, { visit: first.links.visit });
  assert.equal(guestSnapshot.owner, false);
  assert.equal(guestSnapshot.visit, first.links.visit);
  assert.equal(guestSnapshot.mine, null);
  assert.deepEqual(guestSnapshot.decorations, []);
  assert.ok(publicVisitor.cookie);
  const ownerSnapshot = await read(base, owner, { manage: first.links.manage });
  assert.equal(ownerSnapshot.owner, true);
  assert.equal(ownerSnapshot.visit, first.links.visit);

  const mismatch = await owner.post('/api/tree', { visit: first.links.visit, manage: second.links.manage, action: 'read' });
  assertApiError(mismatch, 403, 'link_mismatch');
  const invalidExtraKey = await owner.post('/api/tree', { visit: first.links.visit, manage: `${second.links.manage}x`, action: 'read' });
  assertApiError(invalidExtraKey, 404, 'not_found');
  const ownerActionWithCookieOnly = await owner.post('/api/tree', { visit: first.links.visit, action: 'photos', allowed: false });
  assertApiError(ownerActionWithCookieOnly, 403, 'owner_required');
});

test('keeps owner-only and hidden notes private, lets senders edit, and frees removed spots', async (t) => {
  const base = await startService(t);
  const { links } = await createTree(base);
  const owner = client(base);
  const sender = client(base);
  const stranger = client(base);
  await read(base, owner, { manage: links.manage });
  await read(base, sender, { visit: links.visit });
  await read(base, stranger, { visit: links.visit });

  const dataUrl = `data:image/png;base64,${(await tinyPng()).toString('base64')}`;
  const created = await save(base, sender, { visit: links.visit }, {
    style: 'cottage', message: 'A private note', signature: '', audience: 'owner', photo: dataUrl,
  });
  assert.equal(created.response.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.mine, 0);
  assert.equal(created.data.decorations[0].photo, true);
  assert.equal(created.data.decorations[0].style, 'cottage');
  assert.equal(created.data.decorations[0].audience, 'owner');

  const publicPrivateNote = await read(base, stranger, { visit: links.visit });
  assert.deepEqual(publicPrivateNote.decorations, [{ slot: 0, style: 'cottage' }]);
  const ownerView = await read(base, owner, { manage: links.manage });
  assert.equal(ownerView.decorations[0].message, 'A private note');
  assert.equal(ownerView.decorations[0].photo, true);

  const strangerPhoto = await stranger.post('/api/tree', { visit: links.visit, action: 'photo', slot: 0 });
  assertApiError(strangerPhoto, 404, 'photo_not_found');
  const senderPhoto = await sender.post('/api/tree', { visit: links.visit, action: 'photo', slot: 0 });
  assert.equal(senderPhoto.response.status, 200);
  assert.equal(senderPhoto.response.headers.get('content-type'), 'image/webp');
  assert.ok(senderPhoto.data.length > 0);
  const ownerPhoto = await owner.post('/api/tree', { manage: links.manage, action: 'photo', slot: 0 });
  assert.equal(ownerPhoto.response.status, 200);

  const {entry}=ownerView.decorations[0];
  const hidden = await owner.post('/api/tree', { manage: links.manage, action: 'hide', slot: 0, entry });
  assert.equal(hidden.response.status, 200);
  const hiddenForStranger = await read(base, stranger, { visit: links.visit });
  assert.deepEqual(hiddenForStranger.decorations, [{ slot: 0, hidden: true }]);
  const hiddenForSender = await read(base, sender, { visit: links.visit });
  assert.equal(hiddenForSender.decorations[0].hidden, true);
  assert.equal(hiddenForSender.decorations[0].message, 'A private note');
  const hiddenPhoto = await stranger.post('/api/tree', { visit: links.visit, action: 'photo', slot: 0 });
  assertApiError(hiddenPhoto, 404, 'photo_not_found');

  const editHidden = await save(base, sender, { visit: links.visit }, {
    style: 'snowflake', message: 'Edited while hidden', signature: 'M', audience: 'everyone', photo: 'keep',
  });
  assert.equal(editHidden.response.status, 200);
  assert.equal(editHidden.data.decorations[0].hidden, true);
  assert.equal(editHidden.data.decorations[0].photo, true);
  const restored = await owner.post('/api/tree', { manage: links.manage, action: 'restore', slot: 0, entry });
  assert.equal(restored.response.status, 200);
  const publicRestored = await read(base, stranger, { visit: links.visit });
  assert.equal(publicRestored.decorations[0].message, 'Edited while hidden');
  assert.equal(publicRestored.decorations[0].signature, 'M');
  assert.equal(publicRestored.decorations[0].style, 'snowflake');

  const photosOff = await owner.post('/api/tree', { manage: links.manage, action: 'photos', allowed: false });
  assert.equal(photosOff.response.status, 200);
  assert.equal(photosOff.data.photosAllowed, false);
  const attemptedReplacement = await save(base, sender, { visit: links.visit }, { message: 'Still here', photo: dataUrl });
  assertApiError(attemptedReplacement, 403, 'photos_disabled');
  const keepExisting = await save(base, sender, { visit: links.visit }, { message: 'Still here', photo: null });
  assert.equal(keepExisting.response.status, 200);
  assert.equal(keepExisting.data.decorations[0].photo, true);
  const existingPhotoStillReadable = await stranger.post('/api/tree', { visit: links.visit, action: 'photo', slot: 0 });
  assert.equal(existingPhotoStillReadable.response.status, 200);

  const removed = await owner.post('/api/tree', { manage: links.manage, action: 'remove', slot: 0, entry });
  assert.equal(removed.response.status, 200);
  assert.deepEqual(removed.data.decorations, []);
  const removedSender = await read(base, sender, { visit: links.visit });
  assert.equal(removedSender.mine, 'removed');
  const removedSenderSave = await save(base, sender, { visit: links.visit }, { slot: 1 });
  assertApiError(removedSenderSave, 409, 'contribution_removed');
  const removedRestore = await owner.post('/api/tree', { manage: links.manage, action: 'restore', slot: 0 });
  assertApiError(removedRestore, 404, 'decoration_not_found');
  const newGuest = client(base);
  await read(base, newGuest, { visit: links.visit });
  const reoccupied = await save(base, newGuest, { visit: links.visit }, { slot: 0, message: 'A new guest' });
  assert.equal(reoccupied.response.status, 200);
  assert.equal(reoccupied.data.mine, 0);
});

test('serializes concurrent spot claims and enforces one contribution per browser and tree', async (t) => {
  const base = await startService(t);
  const { links } = await createTree(base);
  const a = client(base);
  const b = client(base);
  await read(base, a, { visit: links.visit });
  await read(base, b, { visit: links.visit });
  const results = await Promise.all([
    save(base, a, { visit: links.visit }, { message: 'A' }),
    save(base, b, { visit: links.visit }, { message: 'B' }),
  ]);
  assert.equal(results.filter((item) => item.response.status === 200).length, 1);
  assert.equal(results.filter((item) => item.response.status === 409 && item.data.error.code === 'slot_taken').length, 1);

  const winner = results.find((item) => item.response.status === 200);
  const winnerClient = results[0] === winner ? a : b;
  const secondSpot = await save(base, winnerClient, { visit: links.visit }, { slot: 1, message: 'A second note' });
  assertApiError(secondSpot, 409, 'contribution_exists');
  const idempotentEdit = await save(base, winnerClient, { visit: links.visit }, { slot: 0, message: 'Updated retry' });
  assert.equal(idempotentEdit.response.status, 200);
  assert.equal(idempotentEdit.data.decorations.find((item) => item.mine)?.message, 'Updated retry');
  for (const style of ['bauble', 'bell', 'drop', 'stocking']) {
    const styled = await save(base, winnerClient, { visit: links.visit }, { slot: 0, style, message: `Style ${style}` });
    assert.equal(styled.response.status, 200, JSON.stringify(styled.data));
    assert.equal(styled.data.decorations.find((item) => item.mine)?.style, style);
  }
});

test('rotates visit and manage links independently and preserves owner access through manage alone', async (t) => {
  const base = await startService(t);
  const { links } = await createTree(base);
  const owner = client(base);
  await read(base, owner, { manage: links.manage });
  const rotatedVisit = await owner.post('/api/tree', { manage: links.manage, action: 'rotateVisit' });
  assert.equal(rotatedVisit.response.status, 200);
  assert.match(rotatedVisit.data.rotated.visit, /^[A-Za-z0-9_-]{43}$/u);
  assert.equal(rotatedVisit.data.visit, rotatedVisit.data.rotated.visit);
  assert.equal(rotatedVisit.data.owner, true);
  const staleVisit = await owner.post('/api/tree', { visit: links.visit, action: 'read' });
  assertApiError(staleVisit, 404, 'not_found');
  const ownerAfterVisitRotation = await read(base, owner, { manage: links.manage });
  assert.equal(ownerAfterVisitRotation.owner, true);
  assert.equal(ownerAfterVisitRotation.visit, rotatedVisit.data.rotated.visit);

  const rotatedManage = await owner.post('/api/tree', { manage: links.manage, action: 'rotateManage' });
  assert.equal(rotatedManage.response.status, 200);
  assert.match(rotatedManage.data.rotated.manage, /^[A-Za-z0-9_-]{43}$/u);
  const staleManage = await owner.post('/api/tree', { manage: links.manage, action: 'read' });
  assertApiError(staleManage, 404, 'not_found');
  const currentOwner = await read(base, owner, { manage: rotatedManage.data.rotated.manage });
  assert.equal(currentOwner.owner, true);
  assert.equal(currentOwner.visit, rotatedVisit.data.rotated.visit);
  const stillPublicVisit = await read(base, client(base), { visit: rotatedVisit.data.rotated.visit });
  assert.equal(stillPublicVisit.owner, false);
});

test('normalizes allowed images and rejects unsupported or oversized uploads', async (t) => {
  const base = await startService(t);
  const { links } = await createTree(base);
  const sender = client(base);
  await read(base, sender, { visit: links.visit });
  const png = await tinyPng();
  const jpeg = await sharp(png).jpeg().toBuffer();
  const webp = await sharp(png).webp().toBuffer();
  for (const [mime, bytes] of [['image/png', png], ['image/jpeg', jpeg], ['image/webp', webp]]) {
    const result = await save(base, sender, { visit: links.visit }, {
      slot: 2, style: 'horse', message: `Upload ${mime}`, photo: `data:${mime};base64,${bytes.toString('base64')}`,
    });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.decorations.find((item) => item.mine)?.photo, true);
  }
  const unsupported = await save(base, sender, { visit: links.visit }, {
    slot: 2, message: 'Unsupported', photo: `data:image/gif;base64,${png.toString('base64')}`,
  });
  assertApiError(unsupported, 415, 'unsupported_image');
  const malformed = await save(base, sender, { visit: links.visit }, {
    slot: 2, message: 'Malformed', photo: 'data:image/png;base64,not-base64!',
  });
  assertApiError(malformed, 415, 'unsupported_image');
  const tooLarge = Buffer.alloc(5 * 1024 * 1024 + 1, 7);
  const oversized = await save(base, sender, { visit: links.visit }, {
    slot: 2, message: 'Too big', photo: `data:image/png;base64,${tooLarge.toString('base64')}`,
  });
  assertApiError(oversized, 413, 'too_large');
});

test('requires the first read to establish guest identity, applies rate limits, and rejects foreign origins', async (t) => {
  const base = await startService(t, {
    rateLimits: { request: { count: 4 }, create: { count: 3 }, mutation: { count: 2 } },
  });
  const { links } = await createTree(base);
  const noCookie = client(base);
  const firstSave = await save(base, noCookie, { visit: links.visit });
  assertApiError(firstSave, 428, 'identity_required');
  await read(base, noCookie, { visit: links.visit });
  const firstMutation = await save(base, noCookie, { visit: links.visit });
  assert.equal(firstMutation.response.status, 200);
  const secondMutation = await save(base, noCookie, { visit: links.visit }, { message: 'Retry' });
  assertApiError(secondMutation, 429, 'rate_limited');
  assert.ok(Number(secondMutation.response.headers.get('retry-after')) >= 1);

  const foreignOrigin = await fetch(`${base}/api/tree`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.invalid' },
    body: JSON.stringify({ visit: links.visit, action: 'read' }),
  });
  assert.equal(foreignOrigin.status, 403);
  assert.equal((await foreignOrigin.json()).error.code, 'forbidden');
});
