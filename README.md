# Dustfall

A sci-fi western first-person shooter that runs in the browser. Mercy Flats is a frontier town that runs on a script, and this evening the townsfolk stopped reading their lines. You are the marshal. Hold the street.

![The main street of Mercy Flats, seen over a lever-action rifle](docs/screenshot.png)

Dustfall is an original game. It is not affiliated with any film, television series or other game.

## Play

You need Node 18 or newer, a desktop browser with WebGL 2, and a keyboard and mouse.

```sh
npm install
npm run dev      # builds, then serves http://localhost:8080 and rebuilds on reload
```

`npm run build` writes the minified bundle to `dist/game.js`; the `dist/` folder is then a static site you can host anywhere.

| Key | Action |
| --- | --- |
| W A S D, Shift | Walk, run |
| Space | Jump (you can get up on barrels and crates) |
| C | Crouch |
| Left mouse or F | Fire |
| Right mouse or Q | Aim down the sights |
| 1 2 3 or mouse wheel | Revolver, lever rifle, coach gun |
| R | Reload, one round at a time |
| P / Esc | Pause |

## How the gunfights work

- Every round, yours and theirs, is a simulated projectile: it has a muzzle velocity, takes time to arrive, drops under gravity and hits whatever is actually in its way.
- Enemies are hit on capsules strung between their skeleton's joints. A head or chest hit drops them, an arm hit spoils their aim, a leg hit staggers them and leaves them limping.
- A rifle round goes through crates and barrels and carries on with less energy. Pistol rounds and buckshot do not.
- Enemies do not roll dice to hit you. They track where they last saw you with a lag, lead a moving target imperfectly, and their aim opens up when they are rushed, wounded or have rounds passing close by. They count their rounds, reload, duck when suppressed, and keep firing at your last position for a couple of seconds after losing sight of you.
- Three guns: a six-shot single-action revolver (unlimited spare rounds, slow to reload), an eight-shot lever-action rifle (flat, hard-hitting, scarce ammunition) and a double-barrelled coach gun (nine pellets a barrel, useless past about thirty metres).

## How it is built

| Path | What it is |
| --- | --- |
| `src/game.js` | The whole game: rendering (three.js, GTAO, bloom, colour grade), collision, ballistics, player, enemy AI, waves, HUD |
| `src/sounds.js` | Every sound, synthesised at start-up into Web Audio buffers. There are no audio files |
| `blender/build_assets.py` | Models the town, props, guns and wardrobe procedurally with Blender's Python API, generates the PBR textures, and exports `build/town.glb` |
| `build/town.glb`, `build/meta.json` | Output of that script, committed so you can build without Blender |
| `scripts/fetch-rig.mjs` | Downloads the character rig (see Credits) |
| `dist/index.html` | Page, menus and HUD |

To regenerate the models you need Python 3.13 with Blender's `bpy` module (5.x) and NumPy:

```sh
pip install bpy numpy
npm run assets
```

The GLB files are embedded in the bundle, so `dist/index.html` and `dist/game.js` are the whole game.

## Credits and licences

The code, the Blender script and the assets it generates are released under the [MIT licence](LICENSE).

Third-party material, under its own terms:

- [three.js](https://threejs.org) (MIT), bundled into the build.
- The townsfolk use the "Xbot" character rig and its animations from the three.js examples, which originate from Adobe Mixamo. The file is **not** part of this repository and is **not** covered by its licence: `scripts/fetch-rig.mjs` downloads it from the three.js repository at build time. If you distribute a build, check that your use fits Adobe's terms for Mixamo assets.
