# Scene game starter pack

A complete sample tavern scene with Chinese dialogue, 33 public characters, maps, character portraits, a messenger,
casting, saves and an optional protected start. It is intended as a starting point for replacing the artwork and
resources with your own. The contributor-generated AI artwork is distributed under MIT; see [NOTICE](NOTICE).

The images are not stored in the repository. `assets-manifest.json` lists each one with its size and SHA-256, and
a one-time download fetches them into the ignored `assets/` directory. After that, building uses Node.js and local
files only: no fleet, network, image converter, credentials or secret file. The generated scene contains its
scripts, styles and interface artwork inline; the larger scene images are delivered by the host from three asset
packs.

## Download the images

From the repository root, using a Node.js version supported by the repository:

```bash
node examples/scene-game/tools/fetch-assets.mjs
```

This needs no packages. It reads `assets-manifest.json`, skips images already present with the listed size and
SHA-256, and downloads the rest from the listed mirrors in order, keeping a file only when its size and SHA-256
match. It refuses to write through a symlinked folder inside `assets/`. It exits with an error naming any file that
no mirror could supply. Running it again downloads nothing. It also restores any listed image you have changed, so
do not run it after replacing images unless you want the originals back.

## Build

```bash
node examples/scene-game/build.mjs
```

The build stops with "Run `node tools/fetch-assets.mjs` first" when an image listed in `assets-manifest.json` is
missing. It never reads ignored `*.secret.json` files into the scene. Without `--output`, it writes new files into
`dist/`, replacing rather than following any symlink at an output filename, and refuses a symlinked `dist/`.

The ignored `examples/scene-game/dist/` directory contains:

| File | Purpose |
| --- | --- |
| `scene.html` | The scene to upload to Test Room |
| `scene.manifest.json` | Its scene declaration |
| `scene.settings.json` | The owner settings needed by this scene |
| `star-tavern-p1.skin.json` through `star-tavern-p3.skin.json` | Three host-compatible image packs |
| `star-tavern.suite.json` | Pack-set members and their exact version hashes |

Use `--output <directory>` to write elsewhere. `--public-only` omits the protected start's login metadata and story
payload from the scene; the image packs still include its encrypted image containers.

## Install on your own fleet

1. In **Fleet → Office → Edit offices**, upload each of the three `.skin.json` files as a skin pack. These are the
   image containers used by the scene; the example does not change your office selection.
2. In **Fleet → Test Room**, create a pack set using the three members listed in `star-tavern.suite.json`: choose
   `star-tavern-p1` as the shared pack and select `star-tavern-p2` and `star-tavern-p3` as its additional packs.
   Give the set any name and pin the versions you just uploaded.
3. Upload `scene.html` with `scene.manifest.json`, then select that pack set for the scene.
4. Apply `scene.settings.json` in the scene's owner settings: allow a 262144-byte private save and the listed
   compatibility switches. These include image bytes, multiple packs, startup saves, member and visibility updates,
   and the enhanced face-to-face and phone dialogue features. Enable **Agent signals**. The initial declaration
   supplies the scene's pat interaction; additional agent actions require extending its declaration and scene data.
5. Start the scene. Choose **開始** to play with the written character dialogue. Optional agent casting can be
   enabled from the scene's own menu; each participating agent also needs its host **Test Room** access enabled.

Open this through the installed Test Room scene. Double-clicking `scene.html` by itself cannot load its image packs,
saves or host bridge. To verify an existing protected-start account, open the scene's **設定**, choose the star-shaped
entry beside its heading, and enter the account and password yourself. They should open the protected start; an
incorrect pair keeps it closed. The owner performs this last check: the example's automated checks use synthetic
credentials and do not know the owner's password.

After rebuilding changed images, upload the changed packs and re-pin the pack set to the new versions before
re-uploading the scene. The scene checks its image inventory and version markers at startup.

## Replace art and resources

- `assets/` holds the editable PNG/WebP source images used by the build, downloaded as described above.
  `build.json` lists each pack's files.
  Replace a public image at the same path, keeping its format, dimensions and transparent padding so existing crop
  rectangles and positions still match. Metadata is removed when building.
- `content/artwork.json` contains portrait framing, map positions, aliases and avatar cells. Update it when an
  image's layout changes. `content/idleStage.json` contains room staging and sprite geometry.
- `content/characters/*.json` contains the public character writing. The remaining `content/*.json` files define
  maps, locations, interactions and the other public scene data. Keep character IDs, filenames and references in
  sync. Dialogue remains Chinese; you can replace it with your own writing.
- `style.css`, the other stylesheets, `shell.html` and `src/` are the editable interface and runtime source.
  Styles use `scene-asset:<path>` for their local images; the build embeds those images into the scene.
- To add images, list them in exactly one group in `build.json`, then reference them from the scene data. Each
  pack must remain within **220 files, 42 MiB, 64 Mi pixels and a 64 KiB manifest**; a file must be at most 4 MiB,
  5120 pixels per side and 16 Mi pixels. The build reserves one file per pack for its version marker and refuses an
  oversized pack. Move images to another group or optimize their dimensions before rebuilding.

### Optional protected start

`content/protected-start.json` holds only the existing public password-verification/wrapped-key metadata and
presealed story payload. The associated image containers in `assets/` contain ciphertext. The build copies these
bytes without opening or resealing them, so the existing account and password continue to work. The account and
password are supplied separately by the pack's owner; they are not part of this repository.

There is no secret-file build path, credential prompt or key-generation step in this example. You can replace all
public art and writing independently. To replace protected content, supply a new presealed payload and matching
encrypted image containers and metadata as a set, or build the public scene with `--public-only`. Keep private keys
and private plaintext out of source control.

## Checks

After installing the repository's development dependencies:

```bash
npx vitest run examples/scene-game
node examples/scene-game/test/scene.harness.mjs
```

The unit checks need neither the downloaded images nor internet access: they build the scene from 1x1 stand-ins for
every image listed in `assets-manifest.json`, without any secret file, and test the download script against a server
on the local loopback address only. They check that the manifest lists exactly the images the build reads, keep
ignored `*.secret.json` files out of both scene variants, never write through symlinks, validate all
three packs with the host's real upload checker, compare version hashes and limits, compile the inline JavaScript,
validate the scene declaration, check source-path isolation, and exercise the browser's crypto with synthetic test
credentials only. The browser harness uses the downloaded images, Chromium through `playwright-core` (or
`CHROME=<path>`) and a stand-in host; it starts no fleet or model.
