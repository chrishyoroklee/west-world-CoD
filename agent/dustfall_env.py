"""Dustfall as an environment, from Python.

    from dustfall_env import DustfallEnv
    env = DustfallEnv()
    obs = env.reset(seed=1)
    obs, reward, done, info = env.step({"move": [1, 0], "look": [0.1, 0], "fire": True})
    env.close()

Needs the built game (npm run build) and Playwright:  pip install playwright && playwright install chromium
The interface is the one in agent/README.md; observations and actions are plain dicts.
"""
import base64
import functools
import http.server
import pathlib
import threading

DIST = pathlib.Path(__file__).resolve().parent.parent / "dist"
SOFTWARE_GL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class DustfallEnv:
    def __init__(self, url=None, headless=True, width=640, height=360, gpu=False, executable_path=None):
        from playwright.sync_api import sync_playwright

        self._server = None
        if url is None:
            if not (DIST / "game.js").exists():
                raise FileNotFoundError(f'{DIST / "game.js"} is missing. Run "npm run build" first.')
            self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(_Quiet, directory=str(DIST)))
            threading.Thread(target=self._server.serve_forever, daemon=True).start()
            url = f"http://127.0.0.1:{self._server.server_address[1]}/"
        self._pw = sync_playwright().start()
        self._browser = self._pw.chromium.launch(headless=headless, executable_path=executable_path, args=[] if gpu else SOFTWARE_GL)
        self.page = self._browser.new_page(viewport={"width": width, "height": height})
        self.page.goto(url + "?agent")
        self.page.evaluate("window.dustfall.ready")

    def reset(self, seed=None, render=False):
        """Start an episode and return the first observation. A seed makes the episode repeatable."""
        options = {"render": render}
        if seed is not None:
            options["seed"] = seed
        return self.page.evaluate("o => window.dustfall.reset(o)", options)

    def step(self, action=None, ticks=6):
        """Hold one action for `ticks` sixtieths of a second. Returns (observation, reward, done, info)."""
        r = self.page.evaluate("([a, n]) => window.dustfall.step(a, n)", [action or {}, ticks])
        return r["observation"], r["reward"], r["done"], r["info"]

    def observe(self):
        return self.page.evaluate("() => window.dustfall.observe()")

    def map(self):
        return self.page.evaluate("() => window.dustfall.map()")

    def screenshot(self, mime="image/jpeg", quality=0.8):
        """The player's view, as image bytes."""
        data = self.page.evaluate("([t, q]) => window.dustfall.screenshot(t, q)", [mime, quality])
        return base64.b64decode(data.split(",", 1)[1])

    def close(self):
        self._browser.close()
        self._pw.stop()
        if self._server:
            self._server.shutdown()
