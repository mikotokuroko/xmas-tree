# Hang a Wish

A Christmas tree for friends to decorate together. Open the curtains with the star, pick a branch and hang a little painted ornament. Tap it again to read the wish inside.

<p align="center">
  <img src="docs/previews/all-24-ornaments.png" width="760" alt="Both sides of a tree with 24 painted ornaments in a softly lit room">
</p>

[Watch the tree turn](docs/previews/turning-tree.mp4) · [See all eight designs](docs/previews/ornament-storyboard.png) · [Preview the export card](docs/previews/tree-card.png)

## Try it

**Offline** — Download the repository and open [Christmas-Tree.html](Christmas-Tree.html) in a browser. The artwork, typeface and 3D model are bundled in the file. Your note stays in that browser.

**Shared on this computer** — Use Node.js 24 or newer and npm.

```sh
npm ci
npm start
```

Open [127.0.0.1:4317](http://127.0.0.1:4317/), create a tree and open its visit link in a second browser profile to try the guest experience. Local data lives in `.data/`. On macOS, [Shared-Tree.command](Shared-Tree.command) starts the same server after installation.

For a tree that friends can reach from other devices, see the [Cloudflare setup](deploy/cloudflare/README.md). The Cloudflare version adds short paired links and optional tree names.

> [!IMPORTANT]
> Share the **visit link**. Keep the **owner recovery link** private. Anyone with the recovery link can read private messages and photos and manage the tree. Save it before closing your first session. There is no account or password reset.

## Decorate together

- Choose from eight ornaments, write a note and optionally add a signature or a photo. Each guest browser can hang one decoration per tree and edit it later.
- Swipe sideways, tap the turn button or use the arrow keys. Twelve branches face the room on each side.
- Choose who can read your message. A private wish leaves a visible ornament that only its sender and the owner can open. Owners can hide, restore or remove decorations and turn off new photos.
- Open the picture card to save a PNG, share a visit link or start another tree. An export with decorations on both sides shows both views together. It leaves out messages, photos and links.
- The interface follows the browser language and supports English and Simplified Chinese. Use the globe to switch. Keyboard controls, reduced motion and a painted fallback work without a touch screen.

## Work on the project

| Directory | Contents |
| --- | --- |
| [public](public) | Browser app, illustrated room, Three.js scene, ornaments and translations |
| [art](art) | [Editable 3D fir](art/ChristmasFir360.blend), original room, Blender scripts and asset tools |
| [server](server) | Node.js service, SQLite storage, permissions, photos and moderation |
| [deploy/cloudflare](deploy/cloudflare) | Pages gateway and SQLite-backed Durable Object |
| [deploy/railway](deploy/railway) | Optional Node service packaging for a persistent volume |
| [tests](tests) | Isolated service, recovery and browser tests with synthetic data |

Run `npm test` for the service tests. For the browser tests, install Chromium and WebKit with `npx playwright install chromium webkit`, then run `npm run test:browser` and `npm run test:webkit`. Run `npm run package` with Python 3 installed to refresh the standalone HTML after changing browser files.

The ready-to-use scene is [room.glb](public/assets/room.glb). To rebuild the model from the painting, run both scripts in order with Blender 5.2 on your path.

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python art/build_scene.py --python art/build_round_tree.py
npm run art:pack
npm run package
```

The first script generates the painted room. The second builds the round fir, its lights and 24 attachment points. The ornament packer uses the two transparent sheets in [generated_images](generated_images).

[Third-party notices](THIRD_PARTY_NOTICES.md) · [LXGW WenKai web font terms](public/assets/WenKai-OFL.txt)
