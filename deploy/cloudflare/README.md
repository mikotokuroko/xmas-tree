# Cloudflare setup

The Pages project serves the app. A same-account binding named `TREES` connects its gateway to a SQLite-backed Durable Object in a separate Worker. The default configuration disables the Worker's public development URL. No cloud account is needed to run the tests.

## Check it locally

Install the root dependencies with `npm ci`. Then run these commands from the repository root.

```sh
cd deploy/cloudflare
npm ci
npm test
npm run build
python3 pages/package.py
```

The test runner uses port 8978 on loopback, temporary storage and a random key scoped to the local migration test. It stops the emulator when the tests finish. With Playwright browsers installed, `npm run test:browser` exercises the app through a temporary local HTTPS server. Add `-- --webkit` for WebKit. The browser tests require OpenSSL.

The package step builds the Pages site in `pages/public/` and a direct-upload archive in `.cf-test/xmas-tree.zip`. The archive includes the app and gateway. Binding and origin settings belong in Pages configuration.

## Set up a separate installation

1. Choose a new Worker name in [wrangler.jsonc](wrangler.jsonc). Use the same name for `script_name` in [pages/wrangler.jsonc](pages/wrangler.jsonc). Keep the class name, migration and binding consistent.
2. Choose a Pages project name and set `SITE_ORIGIN` to its exact HTTPS origin with no trailing slash. The example address is deliberately unusable. The gateway rejects other origins.
3. After reviewing your Cloudflare account and limits, run `npm run build` and `npx wrangler deploy` from this folder to create the Worker. Create the Pages project in the same account. Run `python3 pages/package.py` and deploy from the `pages` folder with `npx wrangler pages deploy public`. Verify the Pages binding and origin before sharing the site.
4. Check `/healthz` on the Pages domain. Create a test tree, open the visit link in a fresh browser and verify that only the owner can manage it. Use a separate database and origin for previews.

The normal Pages deployment needs no transfer credentials. Leave the optional import settings unset. Keep the existing Durable Object namespace, object name and migration history when updating a populated installation. Changing those can disconnect the app from its saved trees.

## Links and storage

The same six-character code identifies a tree in both short links. Owner actions also require the HttpOnly session set by the private recovery link. Rotating the invitation retires the old visit code. Replacing the recovery key invalidates prior owner sessions.

A tree has 24 spots. The default service caps storage at 250 trees, with 25 positions reserved until a legacy import completes. It limits new trees to 10 per hour across the site and four attempts per 10 minutes per source address. The server decodes, resizes and re-encodes accepted photos to WebP with a 96 KiB limit per photo. Message permissions also govern photo access.

Keep owner URLs, databases, credentials, private exports and logs outside version control. A PNG preserves the appearance of the tree. It cannot restore its messages or access settings.
