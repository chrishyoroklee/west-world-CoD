# Dustfall as an environment

Two ways for a program to play.

## 1. Screenshots and keys (computer-use agents)

Open the game with `#agent` or `?agent` on the end of its address. In that mode:

- **Time moves only when the agent acts.** Each key press or click runs the world for 0.4 s of game time and then it stands still, so an agent that takes seconds to decide is not shot while it thinks. `?agent&tick=0.25` changes the length.
- **Click a target to turn to it and fire.** Right-click turns without firing.
- Keys: `W A S D` move, `J L` turn, `I K` look up and down, `Q` raise or lower the sights, `R` reload, `1 2 3` guns, `Space` jump, `C` crouch, `.` wait one tick. Hold `Shift` with `W` to run.
- No mouse capture and no full screen are requested, and losing focus does not pause.
- Runs are never posted to a leaderboard.

Start a run by clicking "Pin on the badge"; after dying, "Ride again".

## 2. reset / step / observe (code)

The page exposes `window.dustfall`. `env.mjs` (Node) and `dustfall_env.py` (Python) wrap it in a headless browser with Playwright.

```sh
npm install && npm run build
npm i -D playwright && npx playwright install chromium     # or: pip install playwright && playwright install chromium
node agent/baseline.mjs --episodes 3                        # a scripted player, as a number to beat
```

```js
import { DustfallEnv } from './agent/env.mjs';
const env = await DustfallEnv.create();
let obs = await env.reset({ seed: 1 });
const { observation, reward, done, info } = await env.step({ move: [1, 0], look: [0.1, 0], fire: true }, 6);
const jpeg = await env.screenshot();
await env.close();
```

```python
from dustfall_env import DustfallEnv
env = DustfallEnv()
obs = env.reset(seed=1)
obs, reward, done, info = env.step({"move": [1, 0], "look": [0.1, 0], "fire": True}, ticks=6)
```

| Call | What it does |
| --- | --- |
| `await dustfall.ready` | Resolves when the town has loaded. Wait for it before anything else. |
| `reset({ seed, render })` | Starts an episode and returns the first observation. The same seed and the same actions give the same episode. `render: false` stops drawing between steps. |
| `step(action, ticks = 6)` | Holds one action for `ticks` sixtieths of a second (6 is ten decisions a second). Returns `{ observation, reward, done, info }`. |
| `observe()` | The current observation. |
| `map()` | What never changes: solid boxes `[minX, maxX, minZ, maxZ, height]`, each building's door and room, the start point. |
| `screenshot(type, quality)` | The player's view as a `data:` URL (the wrappers return image bytes). |

Once `reset` or `step` has been called the page no longer runs on its own clock: nothing happens between calls.

### Action

All fields are optional.

| Field | Meaning |
| --- | --- |
| `move: [forward, right]` | Each from -1 to 1. Movement is on or off past ±0.3, as with keys. |
| `look: [right, up]` | Radians to turn over this step, spread evenly across it. Capped at 12 rad/s. |
| `fire` | Pull the trigger whenever the gun is ready. |
| `aim` | Hold the sights up: slower to walk, far tighter shot. |
| `sprint`, `jump`, `crouch`, `reload` | Booleans. `crouch` sets the stance rather than toggling it. |
| `weapon` | 0 revolver, 1 rifle, 2 coach gun. |

### Observation

- `time`, `state` (`play` or `over`), `wave`, `score`, `kills`, `shots`, `hits`, `enemies_left`
- `player`: `pos`, `eye`, `vel` (metres, y up), `yaw`, `pitch` (radians; yaw 0 looks along -z), `hp`, `crouching`, `aiming`, `in_air`, `inside` (building name or null), `weapon`, `reloading`, `ready`, and `weapons` with `ammo`, `mag`, `reserve` (-1 is unlimited)
- `enemies`, nearest first: `id`, `type`, `hp`, `pos`, `head`, `dist`, `bearing`, `elevation`, `visible`, `mode`
- `pickups`, nearest first: `kind` (`tonic`, `ammo`, `cash`), `pos`, `dist`, `bearing`, `elevation`

`bearing` and `elevation` are what to put in `look` to face the thing: positive bearing is to the right. Enemies are listed whether or not they can be seen; `visible` says whether there is a clear line from your eye to their head. If your agent should only know what a player could see, drop the entries where it is false, or work from `screenshot()` alone.

### Reward

`reward = score gained / 100 - damage taken / 10`, and -10 once on death. `info` carries the parts (`score_delta`, `damage_taken`, `kills_delta`, `hits_delta`, `shots_delta`) so you can build your own.

### Speed

With `render: false` the game steps at roughly thirty times real time on one core. Screenshots are the slow part without a GPU: pass `gpu: true` (`gpu=True`) to the wrapper on a machine that has one.
