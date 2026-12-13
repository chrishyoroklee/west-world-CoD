"""Dustfall asset build, v2 (realism pass). Everything is modelled procedurally in
Blender, textured with PBR maps generated here, and exported as one GLB.
Run: python3 blender/build_assets.py   (uses the `bpy` module, Blender 5.x)
Convention: Blender Z-up, fronts face -Y (becomes +Z in three.js).
"""
import bpy, bmesh, json, math, os, random
import numpy as np
from mathutils import Matrix, Vector, noise

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "build")
TEX = os.path.join(OUT, "tex")
os.makedirs(TEX, exist_ok=True)
random.seed(7)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
META = {"tint": {}}
rad = math.radians


# =====================================================================
# procedural PBR textures (tileable)
# =====================================================================
def fbm(n, beta=2.0, aniso=(1, 1), seed=0):
    rng = np.random.default_rng(seed)
    f = np.fft.fft2(rng.standard_normal((n, n)))
    ky = np.fft.fftfreq(n)[:, None] * aniso[0]
    kx = np.fft.fftfreq(n)[None, :] * aniso[1]
    k = np.sqrt(kx ** 2 + ky ** 2)
    k[0, 0] = 1
    f /= k ** (beta / 2)
    f[0, 0] = 0
    r = np.real(np.fft.ifft2(f))
    r -= r.min()
    return r / r.max()

def normal_map(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    n = np.stack([-dx, -dy, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5

def save(name, rgb, noncolor=False):
    hh, ww = rgb.shape[:2]
    img = bpy.data.images.new(name, ww, hh, alpha=False)
    px = np.ones((hh, ww, 4), np.float32)
    px[..., :3] = np.clip(rgb, 0, 1)
    img.pixels.foreach_set(px.ravel())
    path = os.path.join(TEX, name + ".jpg")
    img.filepath_raw = path
    img.file_format = "JPEG"
    try:
        img.save(quality=82)
    except TypeError:
        img.save()
    bpy.data.images.remove(img)
    img = bpy.data.images.load(path)
    if noncolor:
        img.colorspace_settings.name = "Non-Color"
    return img

def col(c):
    return np.array(c, np.float32)[None, None, :]

def tex_planks(n=1024, planks=8):
    v, u = np.mgrid[0:n, 0:n] / n
    grain = fbm(n, 2.4, (14, 1), 1)
    fine = fbm(n, 1.0, (40, 1), 2)
    stain = fbm(n, 2.6, (1, 1), 3)
    pi = np.floor(u * planks).astype(int)
    rng = np.random.default_rng(5)
    shift = rng.integers(0, n, planks)
    bright = rng.uniform(0.82, 1.08, planks)
    g = np.zeros_like(grain)
    f2 = np.zeros_like(grain)
    for i in range(planks):
        m = pi == i
        g[m] = np.roll(grain, shift[i], 0)[m]
        f2[m] = np.roll(fine, shift[i], 0)[m]
    fr = u * planks - pi
    gap = np.clip((np.abs(fr - 0.5) - 0.455) / 0.045, 0, 1)
    hgt = 0.55 * g + 0.45 * f2 - gap * 1.5
    tone = (0.62 + 0.5 * g + 0.18 * f2) * bright[pi]
    base = col((0.66, 0.56, 0.46)) * tone[..., None]
    grey = col((0.55, 0.54, 0.52)) * tone[..., None]
    w = np.clip((stain - 0.45) * 3, 0, 1)[..., None]
    alb = base * (1 - w * 0.7) + grey * w * 0.7
    alb *= (1 - 0.8 * gap)[..., None]
    return save("planks_a", alb), save("planks_n", normal_map(hgt, 9), True)

def tex_shingles(n=512, rows=8, per=6):
    v, u = np.mgrid[0:n, 0:n] / n
    r = np.floor(v * rows)
    uu = u * per + (r % 2) * 0.5
    si = np.floor(uu)
    fr_u = uu - si
    fr_v = v * rows - r
    rnd = np.sin(si * 12.9898 + r * 78.233) * 43758.5453
    rnd = rnd - np.floor(rnd)
    g = fbm(n, 2.0, (1, 10), 4)
    gap = np.clip((np.abs(fr_u - 0.5) - 0.45) / 0.05, 0, 1)
    hgt = (1 - fr_v) * 1.2 + 0.3 * g - gap + rnd * 0.25
    tone = 0.55 + 0.35 * g + 0.25 * rnd - 0.25 * (fr_v > 0.9)
    alb = col((0.50, 0.44, 0.38)) * tone[..., None] * (1 - 0.7 * gap)[..., None]
    return save("shingle_a", alb), save("shingle_n", normal_map(hgt, 5), True)

def tex_sand(n=1024):
    a, b_, c = fbm(n, 2.6, seed=6), fbm(n, 1.3, seed=7), fbm(n, 0.4, seed=8)
    peb = np.clip((c - 0.78) * 9, 0, 1)
    hgt = 0.6 * a + 0.3 * b_ + 0.5 * peb
    tone = 0.80 + 0.25 * a + 0.12 * b_
    alb = col((0.80, 0.63, 0.45)) * tone[..., None]
    alb = alb * (1 - peb[..., None] * 0.45) + col((0.45, 0.38, 0.33)) * peb[..., None] * 0.45
    return save("sand_a", alb), save("sand_n", normal_map(hgt, 7), True)

def tex_rock(n=512):
    a, b_ = fbm(n, 2.4, seed=9), fbm(n, 1.2, seed=10)
    strata = fbm(n, 2.0, (1, 60), 11)
    hgt = 0.5 * a + 0.3 * b_ + 0.6 * strata
    t = strata[..., None]
    alb = (col((0.62, 0.36, 0.24)) * (1 - t) + col((0.80, 0.58, 0.40)) * t) * (0.7 + 0.5 * a)[..., None]
    return save("rock_a", alb), save("rock_n", normal_map(hgt, 8), True)

def tex_serape(n=256):
    v, u = np.mgrid[0:n, 0:n] / n
    pal = np.array([(0.55, 0.12, 0.10), (0.85, 0.78, 0.62), (0.16, 0.22, 0.30), (0.72, 0.45, 0.16),
                    (0.55, 0.12, 0.10), (0.20, 0.18, 0.16), (0.85, 0.78, 0.62), (0.30, 0.38, 0.30)], np.float32)
    widths = np.array([5, 1, 2, 1, 3, 1, 1, 2]); edges = np.cumsum(widths) / widths.sum()
    idx = np.searchsorted(edges, v % 1.0)
    weave = 0.5 + 0.5 * np.sin(u * n * 1.6) * np.sin(v * n * 1.6)
    alb = pal[np.clip(idx, 0, 7)] * (0.8 + 0.25 * weave + 0.2 * fbm(n, 1.5, seed=12))[..., None]
    return save("serape_a", alb), save("serape_n", normal_map(weave, 1.2), True)

def tex_tin(n=512):
    v, u = np.mgrid[0:n, 0:n] / n
    hgt = 0.5 + 0.5 * np.sin(u * math.pi * 2 * 14)
    rust = np.clip((fbm(n, 2.2, (3, 1), 13) - 0.5) * 4, 0, 1)[..., None]
    alb = col((0.60, 0.62, 0.63)) * (0.7 + 0.3 * hgt)[..., None] * (1 - rust) + col((0.45, 0.24, 0.14)) * rust
    return save("tin_a", alb), save("tin_n", normal_map(hgt, 3), True)

def tex_cactus(n=256):
    v, u = np.mgrid[0:n, 0:n] / n
    rib = np.abs(np.sin(u * math.pi * 8))
    g = fbm(n, 1.5, seed=14)
    alb = col((0.36, 0.50, 0.30)) * (0.6 + 0.5 * rib + 0.2 * g)[..., None]
    return save("cactus_a", alb), save("cactus_n", normal_map(rib, 3), True)


# =====================================================================
# materials
# =====================================================================
MATS = {}
UVS = {}  # material name -> (tiles per metre, swap u/v)

def hexc(h):
    h = h.lstrip("#")
    return tuple((int(h[i:i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4))

def _new(name):
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    return m, next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")

def mat(name, color, metallic=0.0, rough=0.8, emit=None, strength=1.0):
    m, b = _new(name)
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Metallic"].default_value = metallic
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = strength
    MATS[name] = m
    return m

def tmat(name, maps, tint=(1, 1, 1), rough=0.85, metallic=0.0, uv=0.5, swap=False):
    m, b = _new(name)
    nt = m.node_tree
    t = nt.nodes.new("ShaderNodeTexImage"); t.image = maps[0]
    nt.links.new(t.outputs["Color"], b.inputs["Base Color"])
    tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = maps[1]
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metallic
    META["tint"][name] = list(tint)   # applied as the colour factor at load time
    UVS[name] = (uv, swap)
    MATS[name] = m
    return m

PL, SH, SA, RK, SE, TI, CA = tex_planks(), tex_shingles(), tex_sand(), tex_rock(), tex_serape(), tex_tin(), tex_cactus()

# walls: horizontal clapboard (swap) in several weathered paints
W_BROWN = tmat("clap_brown", PL, hexc("a8845f"), swap=True)
W_RED = tmat("clap_red", PL, hexc("8e4a3a"), swap=True)
W_CREAM = tmat("clap_cream", PL, hexc("d6c7a4"), swap=True)
W_GREY = tmat("clap_grey", PL, hexc("9a968c"), swap=True)
W_GREEN = tmat("clap_green", PL, hexc("77836a"), swap=True)
W_WHITE = tmat("clap_white", PL, hexc("e6e0d2"), swap=True)
W_BARN = tmat("board_barn", PL, hexc("7d3b2e"))
TRIM_D = tmat("trim_dark", PL, hexc("5a4332"), uv=1.0)
TRIM_L = tmat("trim_light", PL, hexc("cdbf9f"), uv=1.0)
DECK = tmat("deck", PL, hexc("9c8468"))
WOOD = tmat("wood", PL, hexc("8a6a4a"), uv=1.0)
WOOD_D = tmat("wood_dark", PL, hexc("4c3828"), uv=1.0)
SHINGLE = tmat("shingle", SH, hexc("8a7f72"), uv=0.4, swap=True)
TIN = tmat("tin", TI, (1, 1, 1), rough=0.55, metallic=0.6, uv=0.5)
SAND = tmat("sand", SA, (1, 1, 1), rough=1.0, uv=0.25)
ROCK = tmat("rock", RK, (1, 1, 1), rough=0.95, uv=0.25)
MESA = tmat("mesa", RK, (1, 1, 1), rough=1.0, uv=0.6)
SERAPE = tmat("serape", SE, (1, 1, 1), rough=0.95, uv=2.2)
CACTUS = tmat("cactus", CA, (1, 1, 1), rough=0.8, uv=1.0)
STONE = tmat("stone", RK, hexc("8f8a84"), uv=0.5)
CANVAS = mat("canvas", hexc("cbbd9d"), rough=1.0)
GLASS = mat("glass", (0.02, 0.025, 0.03), metallic=0.9, rough=0.06)
PAINT = mat("paint_dark", hexc("2a211b"), rough=0.7)
STEEL = mat("steel", hexc("7d8086"), metallic=1.0, rough=0.32)
BLUED = mat("blued", hexc("2b2c30"), metallic=0.85, rough=0.38)
IRON = mat("iron", hexc("2e2c2b"), metallic=0.8, rough=0.6)
BRASS = mat("brass", hexc("b8914a"), metallic=1.0, rough=0.3)
CASEH = mat("casehard", hexc("4c4a48"), metallic=0.9, rough=0.5)
WALNUT = mat("walnut", hexc("4a2c1c"), rough=0.45)
LEATHER = mat("leather", hexc("4a3020"), rough=0.6)
GLOVE = mat("glove", hexc("4a3626"), rough=0.75)
SLEEVE = mat("sleeve", hexc("3b3a40"), rough=0.95)
FELT = mat("felt", hexc("3a2e26"), rough=0.95)
BANDANA = mat("bandana", hexc("8a1f1a"), rough=0.9)
LAMP = mat("lamp", hexc("3a2a10"), emit=hexc("ffb060"), strength=2.5)
WATER = mat("water", (0.03, 0.05, 0.05), metallic=0.6, rough=0.05)
HAY = mat("hay", hexc("b79a52"), rough=1.0)
CONCRETE = mat("concrete", hexc("d9d9d6"), rough=0.6)
BLACK = mat("black", hexc("0c0c0e"), rough=0.35, metallic=0.3)
LED_W = mat("led_white", hexc("202024"), emit=hexc("e8f4ff"), strength=4)
LED_R = mat("led_red", hexc("200808"), emit=hexc("ff2a20"), strength=4)
SKIN = mat("skin", hexc("c49a7a"), rough=0.62)
HAIR = mat("hair", hexc("2a1f18"), rough=0.85)
EYE = mat("eye", hexc("0c0a09"), rough=0.3)
VEST = mat("vest", hexc("2e2620"), rough=0.85)
VGAP = mat("vestgap", hexc("8a8a80"), rough=0.9)
COATM = mat("coat", hexc("6e6352"), rough=0.95)
APRON = mat("apron", hexc("3a2a1e"), rough=0.7)
MASK = mat("mask", hexc("5a1a16"), rough=0.92)
DAY = mat("daylight", hexc("d8cdb4"), rough=1.0, emit=hexc("ffe9c4"), strength=2.2)   # a window seen from indoors
FELT_G = mat("felt_green", hexc("2f5a3a"), rough=1.0)
BOTTLE_G = mat("bottle_green", hexc("2c4a2a"), metallic=0.3, rough=0.12)
BOTTLE_B = mat("bottle_brown", hexc("5a3414"), metallic=0.3, rough=0.12)
BOTTLE_C = mat("bottle_clear", hexc("9aa8a4"), metallic=0.4, rough=0.08)
PAPER = mat("paper", hexc("d9cba6"), rough=0.95)
GOODS = [mat("goods_red", hexc("8a2f22"), rough=0.7), mat("goods_blue", hexc("31506b"), rough=0.7), mat("goods_tin", hexc("9a9a94"), metallic=0.8, rough=0.4),
         mat("goods_ochre", hexc("b08a3c"), rough=0.75), mat("goods_cream", hexc("cfc3a2"), rough=0.85), mat("goods_green", hexc("4d6a45"), rough=0.75)]
IN_SALOON = tmat("board_in_saloon", PL, hexc("7a4a36"))
IN_STORE = tmat("board_in_store", PL, hexc("b9a47c"))
IN_MARSHAL = tmat("board_in_marshal", PL, hexc("8c8474"))
IN_BANK = tmat("board_in_bank", PL, hexc("5f7460"))
IN_GUNSMITH = tmat("board_in_gunsmith", PL, hexc("8a6a4a"))
IN_HOTEL = tmat("board_in_hotel", PL, hexc("a8745c"))


# =====================================================================
# geometry builder
# =====================================================================
class B:
    def __init__(self):
        self.bm = bmesh.new()
        self.mats = []
        self.M = Matrix()

    def _mi(self, m):
        if m not in self.mats:
            self.mats.append(m)
        return self.mats.index(m)

    def _paint(self, verts, m, smooth=False):
        mi = self._mi(m)
        for f in {f for v in verts for f in v.link_faces}:
            f.material_index = mi
            if smooth and len(f.verts) <= 4:
                f.smooth = True

    def box(self, size, at, m, rot=None):
        M = self.M @ Matrix.Translation(at) @ (rot or Matrix()) @ Matrix.Diagonal((*size, 1))
        self._paint(bmesh.ops.create_cube(self.bm, size=1, matrix=M)["verts"], m)
        return self

    def cyl(self, r1, r2, depth, at, m, segs=14, rot=None, smooth=True, scale=(1, 1, 1)):
        M = self.M @ Matrix.Translation(at) @ (rot or Matrix()) @ Matrix.Diagonal((*scale, 1))
        r = bmesh.ops.create_cone(self.bm, cap_ends=True, segments=segs, radius1=r1,
                                  radius2=max(r2, 1e-4), depth=depth, matrix=M)
        self._paint(r["verts"], m, smooth)
        return self

    def ball(self, radius, at, m, sub=2, scale=(1, 1, 1), rot=None):
        M = self.M @ Matrix.Translation(at) @ (rot or Matrix()) @ Matrix.Diagonal((*scale, 1))
        r = bmesh.ops.create_icosphere(self.bm, subdivisions=sub, radius=radius, matrix=M)
        self._paint(r["verts"], m, True)
        return r["verts"]

    def prism(self, w, d, rise, at, m):
        """Triangular attic: base w along X, ridge along Y."""
        vs = [self.bm.verts.new(self.M @ (Vector(at) + Vector(p))) for p in
              [(-w / 2, -d / 2, 0), (w / 2, -d / 2, 0), (0, -d / 2, rise),
               (-w / 2, d / 2, 0), (w / 2, d / 2, 0), (0, d / 2, rise)]]
        for idx in [(0, 1, 2), (5, 4, 3), (0, 2, 5, 3), (2, 1, 4, 5)]:
            self.bm.faces.new([vs[i] for i in idx])
        self._paint(vs, m)
        return self

    def text(self, body, size, at, m, depth=0.015):
        try:
            cu = bpy.data.curves.new("t", "FONT")
            cu.body, cu.size, cu.extrude = body, size, depth
            cu.align_x = cu.align_y = "CENTER"
            ob = bpy.data.objects.new("t", cu)
            scene.collection.objects.link(ob)
            me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
            me.transform(self.M @ Matrix.Translation(at) @ Matrix.Rotation(math.pi / 2, 4, "X"))
            n0 = len(self.bm.faces)
            self.bm.from_mesh(me)
            self.bm.faces.ensure_lookup_table()
            mi = self._mi(m)
            for f in self.bm.faces[n0:]:
                f.material_index = mi
            bpy.data.objects.remove(ob)
            bpy.data.meshes.remove(me)
        except Exception as e:
            print("text failed:", e)
        return self

    def obj(self, name, loc=(0, 0, 0), parent=None):
        bm = self.bm
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.normal_update()
        uvl = bm.loops.layers.uv.new("UVMap")
        for f in bm.faces:
            sc, swap = UVS.get(self.mats[f.material_index].name, (0.5, False))
            n = f.normal
            ax = max(range(3), key=lambda i: abs(n[i]))
            for l in f.loops:
                c = l.vert.co
                uv = (c.x, c.y) if ax == 2 else ((c.y, c.z) if ax == 0 else (c.x, c.z))
                l[uvl].uv = (uv[1] * sc, uv[0] * sc) if swap else (uv[0] * sc, uv[1] * sc)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        for m in self.mats:
            me.materials.append(m)
        ob = bpy.data.objects.new(name, me)
        ob.location = loc
        scene.collection.objects.link(ob)
        if parent:
            ob.parent = parent
        return ob


RX = Matrix.Rotation(math.pi / 2, 4, "X")
RY = Matrix.Rotation(math.pi / 2, 4, "Y")
def rotx(a): return Matrix.Rotation(rad(a), 4, "X")
def roty(a): return Matrix.Rotation(rad(a), 4, "Y")
def rotz(a): return Matrix.Rotation(rad(a), 4, "Z")
def along(vec):  # rotation taking +Z onto vec
    return Vector(vec).to_track_quat("Z", "Y").to_matrix().to_4x4()

def empty(name):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    return e


# =====================================================================
# buildings
# =====================================================================
def window(b, x, y, z, ww, wh, trim, yaw=0, pane=None):
    """Sash window facing -Y in its own frame, placed at (x, y, z) and yawed."""
    keep = b.M
    b.M = keep @ Matrix.Translation((x, y, z)) @ rotz(yaw)
    b.box((ww, 0.04, wh), (0, -0.02, 0), pane or GLASS)
    b.box((ww + 0.24, 0.1, 0.12), (0, -0.05, wh / 2 + 0.06), trim)
    b.box((ww + 0.3, 0.16, 0.08), (0, -0.08, -wh / 2 - 0.04), trim)
    for sx in (-1, 1):
        b.box((0.12, 0.1, wh), (sx * (ww / 2 + 0.06), -0.05, 0), trim)
    b.box((ww, 0.06, 0.05), (0, -0.04, 0), trim)
    b.box((0.04, 0.06, wh), (0, -0.04, 0), trim)
    b.M = keep

DW, DH, WT, CEIL, FLOOR = 1.7, 2.35, 0.2, 3.5, 0.02   # doorway, wall thickness, ceiling and floor heights


class Room:
    """Furnishes a building's ground floor and records what can be bumped into, picked up and lit.
    Coordinates are the building's own: x across, y deep, the street door at -y."""

    def __init__(self, b, name, w, d):
        self.b, self.hw, self.hd = b, w / 2 - WT, d / 2 - WT
        self.col, self.loot, self.lamps = [], [], []
        self.rnd = random.Random(name)

    def solid(self, x, y, sx, sy, h):
        self.col.append([round(v, 3) for v in (x, y, sx, sy, h)])

    def wall(self, side, u, width, depth, h=0.0):
        """Frame for something standing against a wall: local x runs along it, the room is at -y."""
        hw, hd = self.hw, self.hd
        pos, yaw = {"back": ((u, hd, 0), 0), "front": ((u, -hd, 0), 180), "left": ((-hw, u, 0), 90), "right": ((hw, u, 0), -90)}[side]
        if h:
            cx, cy = {"back": (u, hd - depth / 2), "front": (u, -hd + depth / 2), "left": (-hw + depth / 2, u), "right": (hw - depth / 2, u)}[side]
            sx, sy = (width, depth) if side in ("back", "front") else (depth, width)
            self.solid(cx, cy, sx, sy, h)
        return Matrix.Translation(pos) @ rotz(yaw)

    # ---- pieces
    def lamp(self, x, y):
        b = self.b
        b.cyl(0.008, 0.008, CEIL - 2.82, (x, y, (CEIL + 2.82) / 2), IRON, 6)
        b.cyl(0.16, 0.03, 0.07, (x, y, 2.8), IRON, 10)
        b.cyl(0.05, 0.065, 0.14, (x, y, 2.68), LAMP, 8)
        b.cyl(0.07, 0.07, 0.03, (x, y, 2.6), BRASS, 8)
        self.lamps.append([x, y, 2.6])

    def rug(self, x, y, sx, sy):
        self.b.box((sx, sy, 0.012), (x, y, FLOOR + 0.008), SERAPE)

    def table(self, x, y, chairs=3, r=0.55, felt=False):
        b = self.b
        b.cyl(r, r, 0.05, (x, y, 0.745), WALNUT, 16)
        if felt:
            b.cyl(r - 0.07, r - 0.07, 0.006, (x, y, 0.773), FELT_G, 16)
        b.cyl(0.06, 0.06, 0.7, (x, y, 0.37), WOOD_D, 8)
        b.cyl(0.28, 0.24, 0.04, (x, y, 0.04), WOOD_D, 10)
        a0 = self.rnd.uniform(0, 360)
        for i in range(chairs):
            a = rad(a0 + i * 360 / chairs + self.rnd.uniform(-12, 12))
            self.chair(x + math.sin(a) * (r + 0.32), y - math.cos(a) * (r + 0.32), math.degrees(a) + self.rnd.uniform(-15, 15))
        self.solid(x, y, 2 * r + 0.85, 2 * r + 0.85, 0.77)

    def chair(self, x, y, yaw):
        b, keep = self.b, self.b.M
        b.M = keep @ Matrix.Translation((x, y, 0)) @ rotz(yaw)   # the sitter faces +y
        b.box((0.4, 0.4, 0.04), (0, 0, 0.45), WOOD)
        for sx in (-1, 1):
            b.box((0.04, 0.04, 0.45), (sx * 0.17, 0.17, 0.225), WOOD_D)
            b.box((0.04, 0.04, 0.95), (sx * 0.17, -0.18, 0.475), WOOD_D)
        for z in (0.68, 0.88):
            b.box((0.38, 0.03, 0.09), (0, -0.18, z), WOOD)
        b.M = keep

    def counter(self, x0, y0, x1, y1, h=1.06, depth=0.62, top=None):
        """A straight run of counter between two points on one axis."""
        b, top = self.b, top or WALNUT
        along_x = abs(x1 - x0) > abs(y1 - y0)
        length = abs(x1 - x0) if along_x else abs(y1 - y0)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        size = (length, depth) if along_x else (depth, length)
        b.box((size[0], size[1], h - 0.06), (cx, cy, (h - 0.06) / 2), WOOD_D)
        b.box((size[0] + 0.1, size[1] + 0.1, 0.06), (cx, cy, h - 0.03), top)
        b.box((size[0] + 0.04, size[1] + 0.04, 0.1), (cx, cy, 0.05), TRIM_D)
        n = max(1, math.ceil(length / 2.8))
        for i in range(n):
            t = (i + 0.5) / n
            px, py = (x0 + (x1 - x0) * t, cy) if along_x else (cx, y0 + (y1 - y0) * t)
            self.solid(px, py, (length / n, depth)[not along_x], (depth, length / n)[not along_x], h)

    def bottle(self, x, y, z, m=None):
        b, m = self.b, m or self.rnd.choice((BOTTLE_G, BOTTLE_B, BOTTLE_B, BOTTLE_C))
        b.cyl(0.036, 0.036, 0.17, (x, y, z + 0.085), m, 8)
        b.cyl(0.036, 0.014, 0.05, (x, y, z + 0.195), m, 8)
        b.cyl(0.014, 0.014, 0.06, (x, y, z + 0.25), m, 8)

    def shelves(self, side, u, width, goods="bottles", h=2.2, rows=4, depth=0.32):
        b, keep = self.b, self.b.M
        b.M = keep @ self.wall(side, u, width, depth, h)
        b.box((width, 0.03, h), (0, -0.015, h / 2), WOOD_D)
        for sx in (-1, 1):
            b.box((0.04, depth, h), (sx * width / 2, -depth / 2, h / 2), WOOD_D)
        for i in range(rows + 1):
            z = 0.35 + i * (h - 0.4) / rows
            b.box((width, depth, 0.03), (0, -depth / 2, z), WOOD)
            if i == rows:
                break
            x = -width / 2 + 0.12
            while x < width / 2 - 0.12:
                if goods == "bottles":
                    self.bottle(x, -depth / 2 + self.rnd.uniform(-0.05, 0.05), z + 0.015)
                    x += self.rnd.choice((0.1, 0.11, 0.13, 0.3))
                else:
                    sw, sh = self.rnd.uniform(0.12, 0.3), self.rnd.uniform(0.1, 0.3)
                    m = self.rnd.choice(GOODS)
                    if self.rnd.random() < 0.3:
                        b.cyl(sw * 0.4, sw * 0.4, sh, (x + sw / 2, -depth / 2, z + 0.015 + sh / 2), m, 10)
                    else:
                        b.box((sw, depth * 0.6, sh), (x + sw / 2, -depth / 2, z + 0.015 + sh / 2), m)
                    x += sw + self.rnd.choice((0.02, 0.04, 0.2))
        b.M = keep

    def keg(self, x, y, z=0.0, s=1.0, solid=True):
        b = self.b
        for i, (r1, r2) in enumerate(((0.27, 0.33), (0.33, 0.33), (0.33, 0.27))):
            b.cyl(r1 * s, r2 * s, 0.3 * s, (x, y, z + (0.15 + 0.3 * i) * s), WOOD, 12)
        for zz, r in ((0.08, 0.292), (0.3, 0.335), (0.6, 0.335), (0.82, 0.292)):
            b.cyl(r * s, r * s, 0.04 * s, (x, y, z + zz * s), IRON, 12)
        if solid:
            self.solid(x, y, 0.66 * s, 0.66 * s, 0.9 * s)

    def box_crate(self, x, y, s=0.7, z=0.0, m=None, solid=True, yaw=0):
        b = self.b
        b.box((s, s, s), (x, y, z + s / 2), m or WOOD, rotz(yaw))
        for sx in (-1, 1):
            for sy in (-1, 1):
                b.box((0.06, 0.06, s + 0.03), (x, y, z + s / 2), WOOD_D, rotz(yaw) @ Matrix.Translation((sx * s / 2, sy * s / 2, 0)))
        if solid:
            self.solid(x, y, s + 0.05, s + 0.05, z + s)

    def sacks(self, x, y, n=3):
        for i in range(n):
            a = self.rnd.uniform(0, 6.28)
            self.b.ball(0.3, (x + math.cos(a) * 0.22 * (i > 0), y + math.sin(a) * 0.22 * (i > 0), 0.17 + 0.3 * (i == n - 1 and n > 2)), CANVAS, 2,
                        (1.25, 0.85, 0.6), rotz(self.rnd.uniform(0, 180)))
        self.solid(x, y, 0.95, 0.95, 0.55)

    def stove(self, x, y):
        b = self.b
        for sx in (-1, 1):
            for sy in (-1, 1):
                b.cyl(0.02, 0.03, 0.2, (x + sx * 0.17, y + sy * 0.17, 0.1), IRON, 6)
        b.cyl(0.24, 0.28, 0.5, (x, y, 0.45), IRON, 12)
        b.cyl(0.28, 0.2, 0.16, (x, y, 0.78), IRON, 12)
        b.box((0.16, 0.03, 0.16), (x, y - 0.27, 0.42), LAMP)                      # the fire through the door
        b.cyl(0.07, 0.07, CEIL - 0.86, (x, y, (CEIL + 0.86) / 2), IRON, 8)
        self.solid(x, y, 0.6, 0.6, 1.0)

    def desk(self, x, y, yaw=0, w=1.5, d=0.75):
        b, keep = self.b, self.b.M
        b.M = keep @ Matrix.Translation((x, y, 0)) @ rotz(yaw)
        b.box((w, d, 0.05), (0, 0, 0.765), WALNUT)
        for sx in (-1, 1):
            b.box((0.4, d - 0.08, 0.72), (sx * (w / 2 - 0.22), 0, 0.37), WOOD_D)
            for z in (0.25, 0.5):
                b.ball(0.02, (sx * (w / 2 - 0.22), -d / 2 + 0.03, z), BRASS, 1)
        b.box((0.3, 0.22, 0.012), (0.15, 0.05, 0.797), PAPER, rotz(12))           # papers, an ink well
        b.cyl(0.03, 0.035, 0.05, (-0.3, 0.2, 0.815), IRON, 8)
        b.M = keep
        r = abs(math.sin(rad(yaw)))
        self.solid(x, y, w * (1 - r) + d * r, d * (1 - r) + w * r, 0.79)

    def bars(self, x0, y0, x1, y1, h=2.5):
        b = self.b
        n = max(2, int(math.hypot(x1 - x0, y1 - y0) / 0.13))
        for i in range(n + 1):
            t = i / n
            b.cyl(0.014, 0.014, h, (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, h / 2), IRON, 6)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        sx, sy = abs(x1 - x0) + 0.05, abs(y1 - y0) + 0.05
        for z in (0.06, h / 2, h - 0.03):
            b.box((max(sx, 0.05), max(sy, 0.05), 0.05), (cx, cy, z), IRON)
        self.solid(cx, cy, max(sx, 0.1), max(sy, 0.1), h)

    def cot(self, x, y, along_x=True):
        size = (1.85, 0.75) if along_x else (0.75, 1.85)
        self.b.box((*size, 0.06), (x, y, 0.4), WOOD_D)
        self.b.box((size[0] - 0.06, size[1] - 0.06, 0.1), (x, y, 0.48), CANVAS)
        for sx in (-1, 1):
            for sy in (-1, 1):
                self.b.box((0.05, 0.05, 0.4), (x + sx * (size[0] / 2 - 0.05), y + sy * (size[1] / 2 - 0.05), 0.2), WOOD_D)

    def poster(self, side, u, z=1.7, s=1.0):
        b, keep = self.b, self.b.M
        b.M = keep @ self.wall(side, u, 0, 0)
        b.box((0.34 * s, 0.008, 0.46 * s), (0, -0.006, z), PAPER, Matrix.Rotation(rad(self.rnd.uniform(-4, 4)), 4, "Y"))
        b.box((0.2 * s, 0.01, 0.2 * s), (0, -0.008, z + 0.02 * s), PAINT)
        b.M = keep

    def rifles(self, side, u, n=4, z=1.15):
        b, keep = self.b, self.b.M
        width = 1.5
        b.M = keep @ self.wall(side, u, width, 0.12)
        b.box((width, 0.03, n * 0.3 + 0.2), (0, -0.015, z + n * 0.15), WOOD_D)
        for i in range(n):
            zz = z + 0.2 + i * 0.3
            b.box((0.42, 0.035, 0.1), (-0.42, -0.06, zz - 0.02), WALNUT, Matrix.Rotation(rad(-7), 4, "Y"))
            b.box((0.2, 0.04, 0.06), (-0.12, -0.06, zz), CASEH)
            b.cyl(0.012, 0.012, 0.66, (0.31, -0.06, zz + 0.012), BLUED, 8, RY)
            b.box((0.3, 0.035, 0.04), (0.14, -0.06, zz - 0.022), WALNUT)
            for sx in (-0.5, 0.45):
                b.box((0.03, 0.1, 0.03), (sx, -0.05, zz - 0.06), IRON)
        b.M = keep

    def clock(self, side, u, z=2.3):
        b, keep = self.b, self.b.M
        b.M = keep @ self.wall(side, u, 0, 0)
        b.cyl(0.22, 0.22, 0.06, (0, -0.03, z), WALNUT, 16, RX)
        b.cyl(0.18, 0.18, 0.01, (0, -0.062, z), PAPER, 16, RX)
        b.box((0.012, 0.008, 0.13), (0.0, -0.07, z + 0.06), PAINT)
        b.box((0.09, 0.008, 0.012), (0.04, -0.07, z), PAINT)
        b.box((0.2, 0.08, 0.4), (0, -0.04, z - 0.4), WALNUT)
        b.M = keep


def fit_saloon(r):
    b, hw, hd = r.b, r.hw, r.hd
    r.counter(-4.3, 2.55, 1.2, 2.55, 1.1, 0.66)                                   # the bar, a brass rail at its foot
    b.cyl(0.02, 0.02, 5.5, (-1.55, 2.12, 0.18), BRASS, 8, RY)
    r.shelves("back", -2.6, 3.0, "bottles", 2.3)
    r.shelves("back", 0.35, 1.6, "bottles", 2.3)
    keep = b.M
    b.M = keep @ r.wall("back", -0.75, 0, 0)                                      # mirror between the shelves
    b.box((0.62, 0.03, 1.2), (0, -0.02, 1.7), GLASS)
    b.box((0.74, 0.04, 1.32), (0, -0.01, 1.7), BRASS)
    b.M = keep
    for x in (-3.6, -2.2, -0.6):
        b.cyl(0.17, 0.17, 0.04, (x, 1.75, 0.72), WALNUT, 10)                      # bar stools
        b.cyl(0.03, 0.03, 0.7, (x, 1.75, 0.36), IRON, 6)
        b.cyl(0.15, 0.15, 0.02, (x, 1.75, 0.02), IRON, 8)
    for x in (-3.9, -1.4):
        r.bottle(x, 2.5, 1.1)
    b.cyl(0.04, 0.035, 0.09, (-1.2, 2.45, 1.145), GLASS, 8)
    b.cyl(0.04, 0.035, 0.09, (0.4, 2.6, 1.145), GLASS, 8)
    r.keg(2.3, 3.75); r.keg(3.0, 3.8); r.keg(2.65, 3.78, 0.9, 0.8, False)
    for x, y, f in ((-3.3, -1.9, True), (3.2, -2.1, False), (3.3, 0.6, True), (-3.5, 0.2, False)):
        r.table(x, y, 3, 0.55, f)
    # upright piano against the right wall
    b.M = keep @ r.wall("right", 2.9, 1.5, 0.62, 1.3)
    b.box((1.5, 0.6, 1.3), (0, -0.3, 0.65), WALNUT)
    b.box((1.5, 0.28, 0.06), (0, -0.72, 0.74), WALNUT)
    b.box((1.34, 0.2, 0.02), (0, -0.74, 0.78), PAPER)
    for i in range(18):
        b.box((0.03, 0.12, 0.012), (-0.6 + i * 0.07, -0.7, 0.795), PAINT)
    b.box((0.5, 0.02, 0.3), (0, -0.62, 1.1), PAPER, rotx(-15))                    # sheet music
    b.box((0.5, 0.3, 0.05), (0, -1.1, 0.45), LEATHER)                             # stool
    b.cyl(0.03, 0.03, 0.45, (0, -1.1, 0.225), IRON, 6)
    b.M = keep
    for u in (-3.2, -2.2):
        r.poster("left", u, 1.75)
    r.lamp(-2.4, -0.4); r.lamp(2.4, -0.4); r.lamp(-1.5, 3.2)
    r.loot += [[-3.2, 2.5, 1.1, "tonic"], [0.6, 2.5, 1.1, "tonic"], [-2.0, 3.6, FLOOR, "tonic"]]


def fit_store(r):
    b, hw, hd = r.b, r.hw, r.hd
    r.counter(-2.5, -0.9, -2.5, 3.0, 1.02, 0.62)
    r.shelves("left", 1.0, 3.6, "goods", 2.3)
    r.shelves("right", 1.6, 3.4, "goods", 2.3)
    r.shelves("back", 1.6, 2.6, "goods", 2.3)
    b.box((1.7, 0.9, 0.06), (2.2, -1.0, 0.86), WOOD); b.box((1.5, 0.7, 0.8), (2.2, -1.0, 0.42), WOOD_D)   # display table
    for i in range(5):
        m = GOODS[i % len(GOODS)]
        b.box((0.24, 0.3, 0.18), (1.55 + i * 0.32, -1.0 + (i % 2) * 0.12, 0.98), m)
    r.solid(2.2, -1.0, 1.7, 0.9, 0.9)
    r.keg(3.6, -3.1); r.keg(2.85, -3.25); r.sacks(-3.6, -3.0); r.sacks(-0.4, 3.2, 2)
    r.stove(0.9, 2.9)
    b.box((0.36, 0.3, 0.3), (-2.5, 0.0, 1.17), BRASS)                              # till
    b.box((0.3, 0.2, 0.1), (-2.5, 0.0, 1.37), BRASS)
    b.cyl(0.14, 0.14, 0.3, (-2.5, 2.4, 1.17), GLASS, 10)                           # jar of sweets
    r.poster("front", -2.9, 1.8); r.poster("front", 2.9, 1.8)
    r.lamp(0.2, -0.4); r.lamp(0.0, 2.0)
    r.loot += [[-2.5, 0.9, 1.02, "tonic"], [-2.5, 1.7, 1.02, "ammo"], [2.9, -0.95, 0.89, "ammo"]]


def fit_marshal(r):
    b, hw, hd = r.b, r.hw, r.hd
    r.desk(-2.1, 0.4, 0)
    r.chair(-2.1, 1.15, 180)
    r.bars(0.3, 1.2, hw, 1.2); r.bars(0.3, 1.2, 0.3, hd); r.bars(2.05, 1.25, 2.05, hd)   # two cells along the back
    r.cot(1.2, 2.75, False); r.cot(2.95, 2.75, False)
    r.rifles("left", -1.6, 3)
    for u in (-3.0, -2.45, -1.9):
        r.poster("back", u, 1.8)
    r.poster("back", -1.3, 1.6, 0.8)
    r.stove(-3.1, 2.7)
    r.box_crate(-3.2, -2.5, 0.55); r.box_crate(3.2, -2.6, 0.7); r.keg(2.4, -2.75)
    b.box((1.0, 0.36, 0.05), (2.9, 0.4, 0.45), WOOD); b.box((0.9, 0.3, 0.42), (2.9, 0.4, 0.21), WOOD_D)      # bench
    r.rug(-0.6, -0.9, 1.8, 2.6)
    r.clock("right", -1.2)
    r.lamp(-1.2, -0.3); r.lamp(1.6, 2.4)
    r.loot += [[-2.4, 0.35, 0.79, "ammo"], [-1.65, 0.5, 0.79, "tonic"], [-3.2, -2.5, 0.56, "ammo"]]


def fit_bank(r):
    b, hw, hd = r.b, r.hw, r.hd
    r.counter(-hw, 0.9, 1.5, 0.9, 1.1, 0.6)
    for i in range(int((1.5 + hw) / 0.16) + 1):                                    # the teller's cage, two wickets in it
        x = -hw + 0.05 + i * 0.16
        if abs(x + 2.9) < 0.3 or abs(x + 0.6) < 0.3:
            continue
        b.cyl(0.011, 0.011, 1.1, (x, 0.75, 1.65), BRASS, 6)
    b.box((1.5 + hw, 0.05, 0.05), ((1.5 - hw) / 2, 0.75, 2.2), BRASS)
    for x in (-2.9, -0.6):
        b.box((0.62, 0.05, 0.05), (x, 0.75, 1.62), BRASS)
    keep = b.M
    b.M = keep @ r.wall("back", -1.9, 2.3, 0.3, 2.6)                               # the vault
    b.box((2.3, 0.3, 2.6), (0, -0.15, 1.3), CASEH)
    b.cyl(0.95, 0.95, 0.14, (0, -0.36, 1.3), STEEL, 24, RX)
    b.cyl(0.8, 0.8, 0.05, (0, -0.45, 1.3), CASEH, 24, RX)
    for a in range(0, 180, 45):
        b.box((0.62, 0.03, 0.035), (0, -0.5, 1.3), BRASS, Matrix.Rotation(rad(a), 4, "Y"))
    b.cyl(0.09, 0.09, 0.08, (0, -0.5, 1.3), BRASS, 10, RX)
    for z in (0.7, 1.9):
        b.box((0.12, 0.1, 0.3), (1.02, -0.36, z), STEEL)
    b.M = keep
    r.desk(2.4, 2.7, 180); r.chair(2.4, 1.95, 0)
    r.box_crate(0.3, 3.3, 0.6, 0, CASEH)                                           # strongbox
    b.box((2.2, 0.4, 0.05), (-2.6, -hd + 0.25, 0.45), WOOD); b.box((2.1, 0.32, 0.42), (-2.6, -hd + 0.25, 0.21), WOOD_D)   # customers' bench
    r.solid(-2.6, -hd + 0.25, 2.2, 0.45, 0.5)
    r.desk(3.2, -1.4, -90, 1.2, 0.6)                                               # writing desk
    r.rug(0, -1.6, 2.2, 3.2)
    r.clock("right", 0.6); r.poster("left", -2.0, 1.8)
    r.lamp(0.0, -1.2); r.lamp(-1.6, 2.2); r.lamp(2.4, 2.2)
    r.loot += [[-0.2, 2.9, FLOOR, "cash"], [-3.4, 2.4, FLOOR, "cash"], [2.4, 2.75, 0.79, "cash"], [0.3, 3.3, 0.62, "cash"]]


def fit_gunsmith(r):
    b, hw, hd = r.b, r.hw, r.hd
    r.counter(-hw, 1.0, 0.9, 1.0, 1.04, 0.62)
    r.rifles("back", -3.4, 4); r.rifles("back", -1.6, 4)
    r.shelves("back", 0.4, 1.6, "goods", 2.2)
    keep = b.M
    b.M = keep @ r.wall("right", 1.4, 2.6, 0.8, 0.92)                              # workbench, a vice and tools on it
    b.box((2.6, 0.8, 0.07), (0, -0.4, 0.885), WOOD)
    for sx in (-1, 1):
        for sy in (-0.1, -0.7):
            b.box((0.09, 0.09, 0.85), (sx * 1.2, sy, 0.425), WOOD_D)
    b.box((2.4, 0.03, 0.9), (0, -0.015, 1.75), WOOD_D)
    for i in range(7):
        b.box((0.035, 0.02, r.rnd.uniform(0.25, 0.5)), (-1.0 + i * 0.33, -0.04, 1.75), IRON, Matrix.Rotation(rad(r.rnd.uniform(-8, 8)), 4, "Y"))
    b.box((0.16, 0.2, 0.14), (-0.8, -0.62, 0.99), IRON); b.box((0.08, 0.3, 0.06), (-0.8, -0.66, 1.08), STEEL)
    b.cyl(0.014, 0.014, 0.7, (0.3, -0.4, 0.94), BLUED, 8, RY); b.box((0.3, 0.05, 0.08), (-0.2, -0.4, 0.95), WALNUT)   # a rifle in pieces
    b.M = keep
    b.cyl(0.2, 0.24, 0.5, (2.3, -0.2, 0.25), WOOD, 10)                             # anvil on its stump
    b.box((0.22, 0.5, 0.16), (2.3, -0.2, 0.62), IRON); b.box((0.14, 0.26, 0.1), (2.3, -0.2, 0.52), IRON)
    r.solid(2.3, -0.2, 0.55, 0.6, 0.7)
    r.box_crate(3.9, -3.0, 0.75); r.box_crate(3.1, -3.15, 0.6, 0, None, True, 12); r.box_crate(3.85, -3.0, 0.5, 0.75, None, False, 20)
    r.box_crate(-4.0, -2.9, 0.7); r.keg(-3.2, -3.2)
    for i, x in enumerate((-3.8, -3.3, -1.0, -0.4)):
        b.box((0.17, 0.11, 0.09), (x, 1.05, 1.085), GOODS[0] if i % 2 else GOODS[3])   # cartridge boxes
    b.box((0.5, 0.22, 0.02), (-2.2, 1.0, 1.05), FELT_G)                            # a revolver laid out on baize
    b.box((0.2, 0.03, 0.1), (-2.2, 1.0, 1.075), CASEH); b.cyl(0.012, 0.012, 0.18, (-2.03, 1.0, 1.09), BLUED, 6, RY)
    r.poster("left", -1.0, 1.8); r.poster("left", 2.2, 1.7)
    r.lamp(-1.8, -0.6); r.lamp(2.2, 1.0); r.lamp(-2.0, 2.4)
    r.loot += [[-2.9, 1.0, 1.04, "ammo"], [-0.1, 1.0, 1.04, "ammo"], [4.1, 0.9, 0.93, "ammo"], [3.9, -3.0, 0.76, "ammo"]]


def fit_hotel(r):
    b, hw, hd = r.b, r.hw, r.hd
    r.counter(-hw, 1.7, -1.5, 1.7, 1.08, 0.6)                                      # front desk
    keep = b.M
    b.M = keep @ r.wall("back", -3.2, 1.6, 0.06)                                   # key rack and pigeon holes
    b.box((1.6, 0.05, 1.0), (0, -0.025, 1.8), WOOD_D)
    for i in range(4):
        for j in range(3):
            b.box((0.3, 0.07, 0.24), (-0.54 + i * 0.36, -0.05, 1.5 + j * 0.3), PAINT)
            b.ball(0.022, (-0.54 + i * 0.36, -0.1, 1.42 + j * 0.3), BRASS, 1)
    b.M = keep
    b.cyl(0.07, 0.02, 0.05, (-2.0, 1.6, 1.105), BRASS, 10)                         # the bell
    b.box((0.42, 0.3, 0.03), (-3.3, 1.7, 1.095), LEATHER)                          # the register
    b.box((0.9, 2.0, 0.42), (hw - 0.5, -1.2, 0.21), LEATHER)                       # settee
    b.box((0.22, 2.0, 0.5), (hw - 0.14, -1.2, 0.66), LEATHER)
    for sy in (-1, 1):
        b.box((0.9, 0.16, 0.24), (hw - 0.5, -1.2 + sy * 1.0, 0.53), LEATHER)
    r.solid(hw - 0.5, -1.2, 0.95, 2.2, 0.8)
    b.box((0.85, 0.85, 0.42), (2.1, -3.1, 0.21), LEATHER); b.box((0.85, 0.2, 0.5), (2.1, -3.45, 0.66), LEATHER)   # armchair
    r.solid(2.1, -3.15, 0.9, 0.95, 0.8)
    b.box((1.0, 0.6, 0.04), (2.5, -1.2, 0.42), WALNUT)                             # low table
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.box((0.05, 0.05, 0.4), (2.5 + sx * 0.42, -1.2 + sy * 0.22, 0.2), WOOD_D)
    r.solid(2.5, -1.2, 1.0, 0.6, 0.44)
    r.rug(2.6, -1.4, 2.6, 3.4)
    r.table(-3.3, -2.0, 2, 0.5)
    b.cyl(0.2, 0.26, 0.4, (hw - 0.4, 3.6, 0.2), IRON, 10)                          # a potted palm
    for i in range(7):
        a = i * 0.9
        b.box((0.07, 0.9, 0.012), (hw - 0.4 + math.cos(a) * 0.3, 3.6 + math.sin(a) * 0.3, 1.0), CACTUS,
              rotz(math.degrees(a) - 90) @ rotx(55))
    b.cyl(0.03, 0.02, 0.7, (hw - 0.4, 3.6, 0.7), WOOD_D, 6)
    r.solid(hw - 0.4, 3.6, 0.6, 0.6, 1.2)
    r.stove(0.6, 3.5)
    b.box((1.2, 0.04, 0.8), (2.4, hd - 0.02, 1.9), WALNUT); b.box((1.04, 0.05, 0.64), (2.4, hd - 0.03, 1.9), SERAPE)   # a picture
    r.clock("left", -0.5)
    r.lamp(0.0, -1.0); r.lamp(-3.0, 2.9); r.lamp(2.6, 1.6)
    r.loot += [[-4.2, 1.7, 1.08, "tonic"], [-2.6, 1.7, 1.08, "tonic"], [2.5, -1.2, 0.45, "ammo"]]


FITTERS = {"Saloon": fit_saloon, "Store": fit_store, "Marshal": fit_marshal, "Bank": fit_bank, "Gunsmith": fit_gunsmith, "Hotel": fit_hotel}


def building(name, w, d, h, wall, trim, label, storeys=1, door="plain", proof=None, stepped=False, inside=None):
    """A false-fronted frontier building you can walk into: four walls, a doorway, one furnished room."""
    a = rad(24)
    rise = (w / 2) * math.tan(a)
    fh = h + rise + 0.7
    proof = proof or TIN
    inside = inside or W_CREAM
    b = B()
    fy = -d / 2
    pd = 2.5
    room = Room(b, name, w, d)
    b.box((w + 0.3, d + 0.3, 0.1), (0, 0, 0.0), STONE)                             # footing
    b.box((w - 0.1, d - 0.1, 0.06), (0, 0, FLOOR - 0.03), DECK)                    # floor
    # shell: back and side walls, then the front with its doorway
    b.box((w, WT, h), (0, d / 2 - WT / 2, h / 2), wall)
    for sx in (-1, 1):
        b.box((WT, d, h), (sx * (w / 2 - WT / 2), 0, h / 2), wall)
        fw = w / 2 - DW / 2
        b.box((fw, WT, h), (sx * (DW / 2 + fw / 2), fy + WT / 2, h / 2), wall)
    b.box((DW, WT, h - DH), (0, fy + WT / 2, (h + DH) / 2), wall)
    b.prism(w, d - 0.02, rise, (0, 0, h), wall)
    # lining, ceiling and beams
    hw, hd = room.hw, room.hd
    b.box((2 * hw, 0.03, CEIL), (0, hd - 0.015, CEIL / 2), inside)
    for sx in (-1, 1):
        b.box((0.03, 2 * hd, CEIL), (sx * (hw - 0.015), 0, CEIL / 2), inside)
        fw = hw - DW / 2
        b.box((fw, 0.03, CEIL), (sx * (DW / 2 + fw / 2), -hd + 0.015, CEIL / 2), inside)
    b.box((DW, 0.03, CEIL - DH), (0, -hd + 0.015, (CEIL + DH) / 2), inside)
    b.box((2 * hw, 2 * hd, 0.1), (0, 0, CEIL + 0.05), WOOD_D)
    for i in range(int(2 * hd / 1.6) + 1):
        b.box((2 * hw, 0.14, 0.18), (0, -hd + 0.5 + i * 1.6, CEIL - 0.09), WOOD_D)
    for s, x0, x1 in (("back", -hw, hw),):                                         # skirting and dado
        b.box((x1 - x0, 0.03, 0.14), (0, hd - 0.03, 0.09), TRIM_D)
    for sx in (-1, 1):
        b.box((0.03, 2 * hd, 0.14), (sx * (hw - 0.03), 0, 0.09), TRIM_D)
    sl = (w / 2) / math.cos(a) + 0.4
    for s in (-1, 1):
        b.box((sl, d + 0.5, 0.09), (s * (w / 4 + 0.14), 0.12, h + rise / 2 - 0.03), SHINGLE, roty(s * 24))
    b.box((0.14, d + 0.5, 0.14), (0, 0.12, h + rise + 0.05), trim)
    for sx in (-1, 1):
        b.box((0.15, 0.15, h), (sx * w / 2, d / 2, h / 2), trim)
    # false front, split round the doorway
    fw = (w + 0.3) / 2 - DW / 2
    for sx in (-1, 1):
        b.box((fw, 0.18, fh), (sx * (DW / 2 + fw / 2), fy - 0.09, fh / 2), wall)
    b.box((DW, 0.18, fh - DH), (0, fy - 0.09, (fh + DH) / 2), wall)
    b.box((w + 0.7, 0.34, 0.2), (0, fy - 0.12, fh + 0.1), trim)
    b.box((w + 0.5, 0.26, 0.1), (0, fy - 0.12, fh - 0.12), trim)
    if stepped:
        b.box((w * 0.5, 0.18, 0.8), (0, fy - 0.09, fh + 0.6), wall)
        b.box((w * 0.5 + 0.4, 0.34, 0.18), (0, fy - 0.12, fh + 1.09), trim)
    for sx in (-1, 1):
        b.box((0.18, 0.24, fh), (sx * (w / 2 + 0.07), fy - 0.1, fh / 2), trim)
    # boardwalk at street level, so there is no step at the door
    b.box((w + 0.7, pd, 0.06), (0, fy - pd / 2 - 0.18, FLOOR - 0.03), DECK)
    b.box((w + 0.7, 0.07, 0.1), (0, fy - pd - 0.15, 0.02), trim)
    b.box((w + 1.0, pd + 0.55, 0.05), (0, fy - pd / 2 - 0.2, 3.12), proof, rotx(7))
    b.box((w + 1.0, 0.06, 0.2), (0, fy - pd - 0.42, 2.9), trim)
    n = max(2, round(w / 2.8))
    xs = [-w / 2 - 0.15 + i * (w + 0.3) / n for i in range(n + 1)]
    for i, x in enumerate(xs):
        b.box((0.13, 0.13, 2.95), (x, fy - pd - 0.05, 1.5), trim)
        b.box((0.2, 0.2, 0.2), (x, fy - pd - 0.05, 0.12), trim)
        for s in (-1, 1):
            b.box((0.07, 0.07, 0.6), (x + s * 0.2, fy - pd - 0.05, 2.72), trim, roty(s * 45))
    mid = n / 2 - 0.5
    for i in range(n):
        if abs(i - mid) < 0.75:
            continue  # leave the entrance open
        x0, x1 = xs[i], xs[i + 1]
        for z in (0.95, 0.3):
            b.box((x1 - x0, 0.06, 0.08), ((x0 + x1) / 2, fy - pd - 0.05, z), trim)
        k = int((x1 - x0) / 0.22)
        for j in range(1, k):
            b.box((0.04, 0.04, 0.62), (x0 + j * (x1 - x0) / k, fy - pd - 0.05, 0.63), trim)
    b.cyl(0.07, 0.05, 0.2, (xs[0] + 0.35, fy - pd + 0.1, 2.55), IRON, 8)       # lantern
    b.box((0.09, 0.09, 0.13), (xs[0] + 0.35, fy - pd + 0.1, 2.4), LAMP)
    # door frame; the leaves are separate objects so they can swing
    yd = fy - 0.18
    b.box((DW + 0.28, 0.5, 0.14), (0, fy - 0.02, DH + 0.07), trim)
    for sx in (-1, 1):
        b.box((0.14, 0.5, DH), (sx * (DW / 2 + 0.07), fy - 0.02, DH / 2), trim)
    b.box((DW, 0.42, 0.03), (0, fy, FLOOR + 0.005), TRIM_D)                         # threshold
    # windows: sashes outside, daylight panes inside
    wx = w / 2 - 1.7
    for sx in (-1, 1):
        window(b, sx * wx, yd, 1.55, 1.5, 1.5, trim)
        window(b, sx * wx, -hd + 0.03, 1.55, 1.5, 1.5, trim, 180, DAY)
        if storeys == 2:
            window(b, sx * wx, yd, 4.95, 1.1, 1.5, trim)
        for sy in (-0.22, 0.22):
            window(b, sx * w / 2, sy * d, 1.7, 1.0, 1.4, trim, yaw=sx * 90)
            window(b, sx * (hw - 0.03), sy * d, 1.7, 1.0, 1.4, trim, -sx * 90, DAY)
    if storeys == 2:
        window(b, 0, yd, 4.95, 1.1, 1.5, trim)
        b.box((w + 0.7, 1.3, 0.1), (0, fy - 0.83, 3.36), DECK)                  # balcony
        k = int(w / 0.25)
        for j in range(k + 1):
            b.box((0.045, 0.045, 0.8), (-w / 2 - 0.3 + j * (w + 0.6) / k, fy - 1.42, 3.8), trim)
        b.box((w + 0.7, 0.07, 0.08), (0, fy - 1.42, 4.22), trim)
    # painted sign
    sz = fh - 1.15
    sw = min(w - 0.6, 0.55 * len(label) + 1.4)
    b.box((sw, 0.06, 1.0), (0, yd - 0.03, sz), TRIM_L if trim is not TRIM_L else W_CREAM)
    for dz in (-0.5, 0.5):
        b.box((sw + 0.1, 0.08, 0.08), (0, yd - 0.04, sz + dz), trim)
    b.text(label, 0.6, (0, yd - 0.062, sz), PAINT)
    # chimney, stove pipe
    b.box((0.7, 0.7, rise + 1.3), (w * 0.28, d * 0.2, h + (rise + 1.3) / 2), STONE)
    b.cyl(0.09, 0.09, 1.2, (-w * 0.3, d * 0.3, h + rise * 0.4 + 0.6), IRON, 8)
    b.cyl(0.14, 0.02, 0.12, (-w * 0.3, d * 0.3, h + rise * 0.4 + 1.25), IRON, 8)
    FITTERS[name](room)
    ob = b.obj(name)
    # door leaves, hinged at the jambs: batwings swing both ways, plain doors stand open into the room
    for sx, tag in ((-1, "L"), (1, "R")):
        lb = B()
        if door == "batwing":
            lb.box((DW / 2 - 0.06, 0.035, 0.95), (-sx * (DW / 4 - 0.01), 0, 1.25), WOOD_D)
            for z in (0.86, 1.25, 1.64):
                lb.box((DW / 2 - 0.1, 0.045, 0.05), (-sx * (DW / 4 - 0.01), 0, z), trim)
        else:
            lb.box((DW / 2 - 0.02, 0.05, DH - 0.06), (-sx * (DW / 4), 0, DH / 2 + 0.01), WOOD_D)
            for z in (0.7, 1.7):
                lb.box((DW / 2 - 0.3, 0.07, 0.7), (-sx * (DW / 4), 0, z), trim)
            lb.ball(0.035, (-sx * (DW / 2 - 0.12), -0.05, 1.1), BRASS, 1)
        lb.obj(name + "Door" + tag, (sx * DW / 2, fy + 0.02, 0), ob)
    # what the game needs to know: solid things, things to pick up, where the light is
    H = round(fh, 3)
    fw = w / 2 - DW / 2
    walls = [[0, d / 2 - 0.1, w + 0.4, 0.4, H], [-(w / 2 - 0.05), 0, 0.4, d + 0.4, H], [w / 2 - 0.05, 0, 0.4, d + 0.4, H],
             [-(DW / 2 + fw / 2) - 0.1, fy, fw + 0.2, 0.45, H], [DW / 2 + fw / 2 + 0.1, fy, fw + 0.2, 0.45, H]]
    META[name] = {"w": w, "d": d, "h": fh, "ceil": CEIL, "door": DW, "batwing": door == "batwing",
                  "walls": [[round(v, 3) for v in c] for c in walls], "solids": room.col, "loot": room.loot, "lamps": room.lamps}


def church():
    b = B()
    w, d, h = 8, 14, 5.5
    rise = (w / 2) * math.tan(rad(40))
    b.box((w + 0.3, d + 0.3, 0.4), (0, 0, 0.2), STONE)
    b.box((w, d, h), (0, 0, h / 2), W_WHITE)
    b.prism(w, d, rise, (0, 0, h), W_WHITE)
    sl = (w / 2) / math.cos(rad(40)) + 0.4
    for s in (-1, 1):
        b.box((sl, d + 0.6, 0.1), (s * (w / 4 + 0.12), 0, h + rise / 2 - 0.02), SHINGLE, roty(s * 40))
    fy = -d / 2
    b.box((3.2, 3.2, 11), (0, fy - 0.6, 5.5), W_WHITE)                           # tower
    b.box((3.6, 3.6, 0.2), (0, fy - 0.6, 8.0), TRIM_L)
    b.box((3.6, 3.6, 0.25), (0, fy - 0.6, 11.1), TRIM_L)
    for yaw in (0, 90, 180, 270):
        keep = b.M
        b.M = Matrix.Translation((0, fy - 0.6, 9.5)) @ rotz(yaw)
        b.box((1.1, 0.06, 1.7), (0, -1.61, 0), PAINT)                            # belfry louvres
        for i in range(5):
            b.box((1.1, 0.12, 0.05), (0, -1.64, -0.7 + i * 0.35), TRIM_L, rotx(-30))
        b.M = keep
    b.cyl(2.5, 0.05, 5.0, (0, fy - 0.6, 13.7), SHINGLE, 4, rotz(45), smooth=False)
    b.box((0.1, 0.1, 1.5), (0, fy - 0.6, 16.8), TRIM_L).box((0.8, 0.1, 0.1), (0, fy - 0.6, 17.1), TRIM_L)
    b.box((1.7, 0.08, 2.7), (0, fy - 2.22, 1.75), WOOD_D)
    b.cyl(0.85, 0.85, 0.08, (0, fy - 2.22, 3.1), WOOD_D, 16, RX)
    b.box((3.0, 1.2, 0.3), (0, fy - 2.8, 0.15), STONE)
    for sx in (-1, 1):
        for sy in (-0.3, 0.0, 0.3):
            window(b, sx * w / 2, sy * d, 2.9, 0.9, 2.6, TRIM_L, yaw=sx * 90)
    b.obj("Church")

def barn():
    b = B()
    w, d, h = 12, 14, 5
    rise = (w / 2) * math.tan(rad(32))
    b.box((w, d, h), (0, 0, h / 2), W_BARN)
    b.prism(w, d, rise, (0, 0, h), W_BARN)
    sl = (w / 2) / math.cos(rad(32)) + 0.5
    for s in (-1, 1):
        b.box((sl, d + 0.8, 0.08), (s * (w / 4 + 0.16), 0, h + rise / 2 - 0.02), TIN, roty(s * 32))
    fy = -d / 2
    b.box((4.2, 0.1, 4.0), (0, fy - 0.02, 2.0), PAINT)                           # open doorway
    for sx in (-1, 1):
        b.box((2.1, 0.1, 4.0), (sx * 3.3, fy - 0.12, 2.0), WOOD)
        b.box((2.1, 0.06, 0.16), (sx * 3.3, fy - 0.2, 2.0), TRIM_L, roty(sx * 62))
        b.box((0.16, 0.12, 4.2), (sx * 2.15, fy - 0.1, 2.1), TRIM_L)
    b.box((4.6, 0.12, 0.2), (0, fy - 0.1, 4.1), TRIM_L)
    b.box((1.4, 0.1, 1.5), (0, fy - 0.06, h + 1.2), PAINT)                       # hay loft
    b.box((0.2, 1.4, 0.2), (0, fy - 0.6, h + rise - 0.2), WOOD_D)
    for i in range(3):
        b.box((1.1, 0.8, 0.6), (-4.5 + i * 0.3, fy - 1.0 - (i % 2) * 0.9, 0.3), HAY, rotz(i * 20))
    b.obj("Barn")


# =====================================================================
# props
# =====================================================================
def wheel(b, at, r=0.6, axis=RY):
    keep = b.M
    b.M = keep @ Matrix.Translation(at) @ axis
    for i in range(16):
        an = i * math.tau / 16
        b.box((0.25 * r * 1.62, 0.07, 0.06), (math.cos(an) * r, math.sin(an) * r, 0), WOOD_D, Matrix.Rotation(an + math.pi / 2, 4, "Z"))
        b.box((0.25 * r * 1.62, 0.02, 0.07), (math.cos(an) * (r + 0.04), math.sin(an) * (r + 0.04), 0), IRON, Matrix.Rotation(an + math.pi / 2, 4, "Z"))
    for i in range(10):
        an = i * math.tau / 10
        b.box((r, 0.04, 0.04), (math.cos(an) * r / 2, math.sin(an) * r / 2, 0), WOOD, Matrix.Rotation(an, 4, "Z"))
    b.cyl(0.1, 0.1, 0.2, (0, 0, 0), WOOD_D, 10)
    b.M = keep

def wagon():
    META["Wagon"] = {"w": 2.4, "d": 4.6, "h": 2.8}
    b = B()
    b.box((1.5, 3.6, 0.1), (0, 0, 1.0), WOOD)
    for sx in (-1, 1):
        b.box((0.06, 3.6, 0.6), (sx * 0.75, 0, 1.33), WOOD)
        wheel(b, (sx * 0.92, 1.2, 0.72), 0.72)
        wheel(b, (sx * 0.92, -1.3, 0.58), 0.58)
    for sy in (-1, 1):
        b.box((1.5, 0.06, 0.6), (0, sy * 1.8, 1.33), WOOD)
    b.box((1.9, 0.1, 0.1), (0, 1.2, 0.72), IRON).box((1.9, 0.1, 0.1), (0, -1.3, 0.58), IRON)
    b.box((0.1, 2.6, 0.1), (0, -3.0, 0.62), WOOD_D, rotx(-6))
    b.box((1.4, 0.4, 0.08), (0, -1.55, 1.85), WOOD)
    b.cyl(0.95, 0.95, 3.3, (0, 0.1, 1.7), CANVAS, 14, RX, scale=(0.85, 1, 1.15))
    b.obj("Wagon")

def barrel():
    b = B()
    b.cyl(0.27, 0.33, 0.3, (0, 0, 0.15), WOOD, 14)
    b.cyl(0.33, 0.33, 0.3, (0, 0, 0.45), WOOD, 14)
    b.cyl(0.33, 0.27, 0.3, (0, 0, 0.75), WOOD, 14)
    for z, r in ((0.08, 0.292), (0.3, 0.335), (0.6, 0.335), (0.82, 0.292)):
        b.cyl(r, r, 0.04, (0, 0, z), IRON, 14)
    b.obj("Barrel")

def crate():
    b = B()
    b.box((0.84, 0.84, 0.84), (0, 0, 0.43), WOOD)
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.box((0.09, 0.09, 0.9), (sx * 0.42, sy * 0.42, 0.45), WOOD_D)
        for z in (0.04, 0.86):
            b.box((0.09, 0.9, 0.09), (sx * 0.42, 0, z), WOOD_D).box((0.9, 0.09, 0.09), (0, sx * 0.42, z), WOOD_D)
    b.obj("Crate")

def trough():
    b = B()
    b.box((2.2, 0.7, 0.06), (0, 0, 0.3), WOOD)
    for sy in (-1, 1):
        b.box((2.2, 0.06, 0.45), (0, sy * 0.35, 0.5), WOOD)
    for sx in (-1, 1):
        b.box((0.06, 0.76, 0.45), (sx * 1.1, 0, 0.5), WOOD)
        b.box((0.1, 0.8, 0.3), (sx * 0.8, 0, 0.15), WOOD_D)
    b.box((2.1, 0.64, 0.02), (0, 0, 0.64), WATER)
    b.obj("Trough")

def hitch():
    b = B()
    for sx in (-1, 1):
        b.cyl(0.07, 0.07, 1.15, (sx * 1.2, 0, 0.57), WOOD_D, 8)
    b.cyl(0.055, 0.055, 2.8, (0, 0, 1.05), WOOD, 8, RY)
    b.obj("Hitch")

def fence():
    b = B()
    for sx in (-1, 1):
        b.box((0.12, 0.12, 1.3), (sx * 1.5, 0, 0.65), WOOD_D, rotz(8 * sx))
    b.box((3.1, 0.05, 0.12), (0, 0.06, 1.05), WOOD, roty(1.5))
    b.box((3.1, 0.05, 0.12), (0, 0.06, 0.6), WOOD, roty(-2))
    b.obj("Fence")

def telegraph():
    b = B()
    b.cyl(0.13, 0.09, 8.0, (0, 0, 4.0), WOOD_D, 8)
    b.box((1.8, 0.1, 0.12), (0, 0, 7.3), WOOD_D)
    for x in (-0.75, -0.3, 0.3, 0.75):
        b.cyl(0.035, 0.03, 0.12, (x, 0, 7.42), GLASS, 8)
    b.obj("Telegraph")

def windmill():
    root = empty("Windmill")
    b = B()
    for sx in (-1, 1):
        for sy in (-1, 1):
            top, bot = Vector((sx * 0.25, sy * 0.25, 9.0)), Vector((sx * 1.3, sy * 1.3, 0))
            b.box((0.1, 0.1, (top - bot).length), (top + bot) / 2, WOOD_D, along(top - bot))
    for z in (1.5, 3.5, 5.5, 7.5):
        s = 1.3 - (1.05 * z / 9.0)
        for sgn in (-1, 1):
            b.box((2 * s, 0.06, 0.08), (0, sgn * s, z), WOOD).box((0.06, 2 * s, 0.08), (sgn * s, 0, z), WOOD)
    b.box((0.9, 0.9, 0.08), (0, 0, 9.0), WOOD)
    b.box((0.12, 2.0, 0.12), (0, 0.8, 9.3), IRON)
    b.box((0.03, 1.1, 0.8), (0, 2.0, 9.4), TIN)                                  # tail vane
    b.cyl(1.4, 1.4, 0.7, (2.6, 0, 0.35), TIN, 18)                                # stock tank
    b.cyl(1.32, 1.32, 0.02, (2.6, 0, 0.66), WATER, 18)
    b.cyl(0.04, 0.04, 9.0, (0, 0, 4.5), IRON, 6)
    b.obj("WindmillTower", parent=root)
    b = B()
    b.cyl(0.14, 0.14, 0.3, (0, 0, 0), IRON, 10, RX)
    for i in range(16):
        keep = b.M
        b.M = Matrix.Rotation(i * math.tau / 16, 4, "Y")
        b.box((0.32, 0.02, 1.0), (0, 0, 0.85), TIN, rotz(28))
        b.M = keep
    for r in (0.45, 1.3):
        for i in range(16):
            an = i * math.tau / 16
            b.box((r * 0.4, 0.03, 0.03), (math.cos(an) * r, 0.0, math.sin(an) * r), IRON, Matrix.Rotation(-an + math.pi / 2, 4, "Y"))
    b.obj("WindmillRotor", (0, -0.35, 9.3), root)

def cactus(name, arms):
    b = B()
    b.cyl(0.24, 0.2, 3.0, (0, 0, 1.5), CACTUS, 12)
    b.ball(0.2, (0, 0, 3.0), CACTUS)
    for (ang, z, out, up) in arms:
        R = Matrix.Rotation(ang, 4, "Z")
        b.cyl(0.13, 0.13, out, R @ Vector((0.18 + out / 2, 0, z)), CACTUS, 10, R @ RY)
        b.ball(0.13, R @ Vector((0.18 + out, 0, z)), CACTUS)
        b.cyl(0.14, 0.11, up, R @ Vector((0.18 + out, 0, z + up / 2)), CACTUS, 10)
        b.ball(0.11, R @ Vector((0.18 + out, 0, z + up)), CACTUS)
    b.obj(name)

def rock(name, seed, squash):
    b = B()
    vs = b.ball(1.0, (0, 0, 0), ROCK, 3)
    for v in vs:
        n = noise.fractal(v.co * 1.2 + Vector((seed, seed * 2, 0)), 1.0, 2.0, 3)
        v.co *= 1 + 0.38 * n
        v.co.z = max(v.co.z * squash, -0.1)
    b.obj(name)

def mesa(name, seed):
    b = B()
    random.seed(seed)
    z, r = 0.0, 1.0
    b.cyl(1.7, 1.0, 0.22, (0, 0, 0.11), MESA, 24)                                # talus skirt
    for i in range(4):
        hgt = random.uniform(0.2, 0.36)
        r2 = r * random.uniform(0.9, 0.98)
        b.cyl(r, r2, hgt, (random.uniform(-.05, .05), random.uniform(-.05, .05), z + hgt / 2 + 0.1), MESA, 24)
        z += hgt
        r = r2 * random.uniform(0.75, 0.93)
    for v in b.bm.verts:
        n = noise.fractal(Vector((v.co.x, v.co.y, 0)) * 2.5 + Vector((seed, 0, 0)), 1.0, 2.0, 3)
        v.co.x *= 1 + 0.22 * n
        v.co.y *= 1 + 0.22 * n
    b.obj(name)

def facility():
    """What the frontier is hiding: a staff access kiosk and perimeter markers."""
    META["Hatch"] = {"w": 3.2, "d": 3.2, "h": 2.7}
    b = B()
    b.box((3.2, 3.2, 2.7), (0, 0, 1.35), CONCRETE)
    b.box((3.5, 3.5, 0.12), (0, 0, 2.76), BLACK)
    b.box((1.5, 0.06, 2.2), (0, -1.61, 1.1), BLACK)
    b.box((1.3, 0.04, 2.0), (0, -1.64, 1.1), GLASS)
    b.box((1.7, 0.05, 0.04), (0, -1.63, 2.3), LED_W)
    b.box((0.05, 0.05, 0.3), (1.0, -1.63, 1.3), LED_R)
    b.obj("Hatch")
    b = B()
    b.cyl(0.07, 0.05, 2.0, (0, 0, 1.0), BLACK, 10)
    b.cyl(0.055, 0.055, 0.05, (0, 0, 1.85), LED_R, 10)
    b.obj("Marker")
    b = B()
    b.box((1, 1, 0.02), (0, 0, 0), SAND)                                         # carries the ground maps
    b.obj("SandSwatch")


# =====================================================================
# first-person revolver (barrel along +Y) with gloved hand
# =====================================================================
def revolver():
    root = empty("Revolver")
    b = B()
    b.cyl(0.0095, 0.0095, 0.19, (0, 0.14, 0.03), BLUED, 16, RX)                  # 7.5 in barrel
    b.cyl(0.006, 0.006, 0.12, (0.008, 0.105, 0.014), BLUED, 10, RX)              # ejector housing
    b.box((0.003, 0.016, 0.018), (0, 0.226, 0.047), BLUED)                       # front sight, level with the rear notch
    b.box((0.02, 0.012, 0.052), (0, 0.042, 0.022), BLUED)                        # frame front
    b.box((0.018, 0.07, 0.007), (0, 0.012, 0.047), BLUED)                        # top strap
    b.box((0.018, 0.07, 0.01), (0, 0.012, -0.004), BLUED)
    b.ball(0.026, (0, -0.03, 0.02), BLUED, 2, (0.92, 0.5, 1.12))                 # recoil shield
    for sx in (-1, 1):
        b.box((0.003, 0.006, 0.005), (sx * 0.0042, -0.02, 0.0535), BLUED)        # rear sight notch
    for p, r in (((0, 0.01, -0.018), 0), ((0, 0.03, -0.03), 75), ((0, -0.01, -0.03), -75)):
        b.box((0.008, 0.045, 0.004), p, BRASS, rotx(r))                          # trigger guard
    b.box((0.004, 0.006, 0.02), (0, 0.006, -0.02), STEEL, rotx(-15))             # trigger
    g = rotx(-24)
    b.cyl(0.021, 0.014, 0.105, (0, -0.066, -0.048), WALNUT, 14, g, scale=(0.7, 1.3, 1))   # plow-handle grip
    b.ball(0.021, (0, -0.088, -0.096), WALNUT, 2, (0.7, 1.3, 0.5), g)
    # gloved right hand: heel on the backstrap, fingers round the front, thumb along the left of the frame
    b.ball(0.04, (0.021, -0.078, -0.052), GLOVE, 3, (0.42, 0.85, 1.15), g)       # back of the hand
    b.ball(0.03, (0.004, -0.098, -0.062), GLOVE, 2, (0.78, 0.6, 1.25), g)        # heel and web
    for i in range(3):
        y, z = -0.04 - i * 0.0085, -0.042 - i * 0.0205
        b.cyl(0.0098, 0.0098, 0.046, (0.001, y, z), GLOVE, 10, roty(90))          # fingers round the front strap
        b.ball(0.0098, (-0.0165, y - 0.006, z), GLOVE, 2, (0.55, 1.5, 1.0))       # fingertips showing on the left
        b.ball(0.011, (0.027, y - 0.012, z + 0.002), GLOVE, 2, (0.75, 1.5, 1.0))  # knuckles
    b.cyl(0.0085, 0.0075, 0.05, (0.0165, -0.014, -0.012), GLOVE, 8, RX)          # trigger finger along the frame
    b.cyl(0.0098, 0.0085, 0.05, (-0.0185, -0.052, -0.004), GLOVE, 10, RX)        # thumb
    b.ball(0.0092, (-0.0185, -0.026, -0.004), GLOVE, 2)
    b.ball(0.013, (-0.016, -0.08, -0.012), GLOVE, 2, (1.0, 1.5, 1.1))            # thumb base
    arm = Vector((0.15, -0.4, -0.17))
    wrist = Vector((0.008, -0.108, -0.082))
    ua = arm.normalized()
    b.cyl(0.03, 0.028, 0.06, wrist + ua * 0.02, GLOVE, 14, along(-arm))
    b.cyl(0.037, 0.034, 0.022, wrist + ua * 0.055, LEATHER, 14, along(-arm))     # cuff
    b.cyl(0.05, 0.035, arm.length, wrist + arm * 0.5 + ua * 0.065, SLEEVE, 14, along(-arm))
    b.obj("RevBody", parent=root)
    b = B()
    b.cyl(0.0205, 0.0205, 0.044, (0, 0, 0), BLUED, 18, RX)
    for i in range(6):
        an = i * math.tau / 6
        b.cyl(0.0052, 0.0052, 0.046, (math.cos(an) * 0.0125, 0, math.sin(an) * 0.0125), BRASS, 8, RX)
        an += math.tau / 12
        b.cyl(0.006, 0.006, 0.03, (math.cos(an) * 0.022, 0.008, math.sin(an) * 0.022), IRON, 8, RX)
    b.obj("RevCylinder", (0, 0.012, 0.022), root)
    b = B()
    b.box((0.006, 0.012, 0.026), (0, -0.005, 0.011), BLUED, rotx(-28))           # hammer, pivots at its base
    b.box((0.009, 0.015, 0.004), (0, -0.017, 0.024), BLUED, rotx(-18))           # spur
    b.obj("RevHammer", (0, -0.04, 0.038), root)


# =====================================================================
# android wardrobe and weapons (attached to the rig's bones at load time;
# built upright, weapons point along +Z = the bone axis)
# =====================================================================
def wardrobe():
    b = B()
    b.cyl(0.185, 0.225, 0.035, (0, 0, 0.008), FELT, 24, scale=(1, 1.12, 1))               # dished brim
    b.cyl(0.098, 0.088, 0.11, (0, 0, 0.06), FELT, 20, scale=(1, 1.15, 1))
    b.ball(0.088, (0, 0, 0.112), FELT, 2, (1, 1.15, 0.28))
    b.cyl(0.1, 0.099, 0.022, (0, 0, 0.02), LEATHER, 20, scale=(1, 1.15, 1))
    b.obj("Hat")
    b = B()
    b.cyl(0.07, 0.085, 0.05, (0, 0, 0), BANDANA, 14)
    b.cyl(0.085, 0.01, 0.13, (0, -0.045, -0.085), BANDANA, 4, rotx(14), smooth=False, scale=(1, 0.35, 1))
    b.obj("Bandana")
    b = B()
    b.cyl(0.34, 0.1, 0.36, (0, 0, -0.14), SERAPE, 18, scale=(1, 0.62, 1))
    b.cyl(0.36, 0.34, 0.1, (0, 0, -0.37), SERAPE, 18, scale=(1, 0.62, 1))
    b.obj("Poncho")
    b = B()
    b.cyl(0.165, 0.17, 0.055, (0, 0, 0), LEATHER, 18, scale=(1, 0.72, 1))
    b.box((0.05, 0.02, 0.045), (0, -0.125, 0), BRASS)
    b.box((0.05, 0.09, 0.2), (-0.18, 0, -0.12), LEATHER, roty(-6))
    for i in range(7):
        an = rad(120 + i * 12)
        b.cyl(0.006, 0.006, 0.04, (math.cos(an) * 0.172, math.sin(an) * 0.125, 0), BRASS, 6)
    b.obj("Gunbelt")
    b = B()
    b.box((0.022, 0.03, 0.09), (0, 0.0, 0.0), WALNUT)                            # grip in the fist
    b.box((0.024, 0.05, 0.05), (0, -0.03, 0.06), BLUED)
    b.cyl(0.019, 0.019, 0.042, (0, -0.03, 0.09), BLUED, 12)
    b.cyl(0.009, 0.009, 0.17, (0, -0.042, 0.19), BLUED, 10)
    b.obj("Sixgun")
    b = B()
    b.box((0.035, 0.11, 0.3), (0, 0.02, -0.12), WALNUT, rotx(-8))                # stock
    b.box((0.034, 0.06, 0.2), (0, -0.01, 0.1), BLUED)                            # receiver
    b.box((0.03, 0.035, 0.24), (0, 0.0, 0.3), WALNUT)                            # fore-end
    b.cyl(0.011, 0.011, 0.6, (0, -0.02, 0.48), BLUED, 10)
    b.cyl(0.009, 0.009, 0.5, (0, 0.004, 0.44), BLUED, 8)
    b.cyl(0.016, 0.016, 0.28, (0, -0.055, 0.14), BRASS, 10)                      # scope
    b.cyl(0.02, 0.02, 0.01, (0, -0.055, 0.285), GLASS, 10)
    b.obj("Rifle")
    b = B()
    b.cyl(0.02, 0.018, 0.9, (0, 0, 0.35), WOOD, 8)
    b.box((0.09, 0.2, 0.09), (0, 0, 0.78), IRON)
    b.obj("Sledge")


def people():
    """Human features and clothing, each built around the origin of the bone it rides on."""
    # ---- head (origin: head bone; face plate is at y = -0.137)
    b = B()
    for sx in (-1, 1):
        b.ball(0.012, (sx * 0.033, -0.135, 0.098), EYE, 2, (1.5, 0.5, 0.75))
        b.box((0.038, 0.012, 0.008), (sx * 0.034, -0.139, 0.119), HAIR, roty(sx * -9))       # eyebrow
        b.ball(0.03, (sx * 0.089, -0.004, 0.085), SKIN, 2, (0.3, 0.75, 1.15))               # ear
        b.ball(0.022, (sx * 0.045, -0.125, 0.06), SKIN, 2, (1.0, 0.6, 1.0))                 # cheekbone
    b.ball(0.03, (0, -0.119, 0.121), SKIN, 2, (2.5, 0.75, 0.4))                              # brow ridge
    b.ball(0.016, (0, -0.142, 0.08), SKIN, 2, (0.7, 1.0, 1.7))                               # nose bridge
    b.ball(0.014, (0, -0.151, 0.064), SKIN, 2, (1.15, 0.9, 0.8))                             # nose tip
    b.box((0.046, 0.006, 0.005), (0, -0.136, 0.03), EYE)                                     # mouth line
    b.ball(0.03, (0, -0.112, -0.02), SKIN, 2, (1.5, 0.8, 0.9))                               # chin
    b.obj("Face")
    b = B()
    b.ball(0.106, (0, 0.034, 0.122), HAIR, 2, (0.98, 1.0, 1.0))
    b.cyl(0.1, 0.092, 0.07, (0, 0.03, 0.182), HAIR, 16, scale=(0.96, 1.1, 1))             # squares the crown off like the skull under it
    for sx in (-1, 1):
        b.box((0.012, 0.035, 0.07), (sx * 0.086, -0.04, 0.07), HAIR)                         # sideburn
    b.obj("Hair")
    b = B()
    for sx in (-1, 1):
        b.ball(0.013, (sx * 0.02, -0.142, 0.044), HAIR, 2, (2.0, 0.7, 0.6), roty(sx * 14))
    b.obj("Mustache")
    b = B()
    b.ball(0.07, (0, -0.07, -0.012), HAIR, 2, (1.17, 1.06, 0.78))
    for sx in (-1, 1):
        b.ball(0.013, (sx * 0.02, -0.143, 0.044), HAIR, 2, (2.1, 0.7, 0.7), roty(sx * 14))
    b.obj("Beard")
    b = B()
    b.cyl(0.092, 0.097, 0.112, (0, -0.005, 0.02), MASK, 18, scale=(1.0, 1.47, 1))            # bandana over nose and mouth
    b.cyl(0.085, 0.01, 0.14, (0, -0.1, -0.1), MASK, 4, rotx(10), smooth=False, scale=(1, 0.3, 1))
    b.ball(0.022, (0.02, 0.135, 0.03), MASK, 1, (1.2, 0.7, 1.0))                             # knot
    b.box((0.02, 0.01, 0.08), (0.03, 0.14, -0.02), MASK, roty(12))
    b.obj("Mask")
    # ---- torso (origin: Spine1)
    b = B()
    b.cyl(0.176, 0.16, 0.36, (0, 0.005, 0.05), VEST, 20, scale=(1, 0.9, 1))
    b.box((0.05, 0.014, 0.352), (0, -0.152, 0.05), VGAP)
    for i in range(4):
        b.ball(0.007, (0.034, -0.158, -0.08 + i * 0.075), BRASS, 1)
    b.obj("Vest")
    b = B()
    b.cyl(0.178, 0.163, 0.5, (0, 0.005, -0.02), COATM, 20, scale=(1, 0.88, 1))
    b.box((0.045, 0.014, 0.49), (0, -0.152, -0.02), VGAP)
    b.cyl(0.085, 0.115, 0.06, (0, 0.035, 0.245), COATM, 14, scale=(1, 0.95, 1))               # collar
    b.obj("Duster")
    b = B()
    b.box((0.25, 0.014, 0.33), (0, -0.162, 0.05), APRON)
    for sx in (-1, 1):
        b.box((0.03, 0.012, 0.2), (sx * 0.09, -0.15, 0.27), APRON, rotx(-18))
    b.obj("ApronBib")
    # ---- hips (origin: Hips)
    b = B()
    b.cyl(0.25, 0.2, 0.6, (0, 0.012, -0.22), COATM, 20, scale=(1, 0.86, 1))               # long skirt of the coat
    b.box((0.05, 0.012, 0.6), (0, -0.2, -0.22), VGAP, rotx(4))
    b.obj("DusterTail")
    b = B()
    b.box((0.27, 0.012, 0.5), (0, -0.15, -0.19), APRON, rotx(3))
    for sx in (-1, 1):
        b.box((0.07, 0.012, 0.5), (sx * 0.155, -0.125, -0.19), APRON, Matrix.Rotation(sx * rad(-32), 4, "Z") @ rotx(3))
    b.obj("ApronSkirt")


building("Saloon", 11, 9, 6.6, W_RED, TRIM_L, "SALOON", 2, "batwing", stepped=True, inside=IN_SALOON)
building("Store", 9, 8, 4.2, W_CREAM, TRIM_D, "GENERAL STORE", proof=SHINGLE, inside=IN_STORE)
building("Marshal", 8, 7, 4.2, W_GREY, TRIM_D, "MARSHAL", inside=IN_MARSHAL)
building("Bank", 9, 8, 6.2, W_GREEN, TRIM_L, "BANK", 2, stepped=True, inside=IN_BANK)
building("Gunsmith", 10, 8, 4.4, W_BROWN, TRIM_D, "GUNSMITH", proof=SHINGLE, inside=IN_GUNSMITH)
building("Hotel", 10, 9, 6.6, W_CREAM, TRIM_D, "HOTEL", 2, inside=IN_HOTEL)
church()
barn()
wagon()
barrel()
crate()
trough()
hitch()
fence()
telegraph()
windmill()
cactus("CactusA", [(0.3, 1.2, 0.45, 1.0), (3.3, 1.7, 0.4, 0.8)])
cactus("CactusB", [(1.6, 1.5, 0.45, 1.2)])
rock("RockA", 1.0, 0.7)
rock("RockB", 5.0, 0.5)
mesa("MesaA", 3)
mesa("MesaB", 11)
facility()
# =====================================================================
# long guns for the marshal (first-person view models: bore along +Y at z = 0,
# origin at the receiver; moving parts are separate objects)
# =====================================================================
def forearm(b, wrist, arm, r=0.03):
    wrist, arm = Vector(wrist), Vector(arm)
    ua = arm.normalized()
    b.cyl(r, r - 0.002, 0.06, wrist + ua * 0.02, GLOVE, 14, along(-arm))
    b.cyl(r + 0.007, r + 0.004, 0.022, wrist + ua * 0.055, LEATHER, 14, along(-arm))
    b.cyl(r + 0.02, r + 0.005, arm.length, wrist + arm * 0.5 + ua * 0.065, SLEEVE, 14, along(-arm))


def support_hand(b, y, z, half):
    """Left hand cupped under a fore-end whose underside is at height z and half-width `half`."""
    b.ball(0.036, (0.002, y, z - 0.014), GLOVE, 3, (1.0, 1.45, 0.5))                 # palm
    for i in range(4):
        b.cyl(0.0092, 0.0085, 0.042, (half + 0.004, y - 0.03 + i * 0.02, z + 0.012), GLOVE, 8)   # fingers up the right side
        b.ball(0.0088, (half + 0.002, y - 0.03 + i * 0.02, z + 0.034), GLOVE, 2)
    b.cyl(0.0105, 0.0095, 0.05, (-half - 0.005, y + 0.012, z + 0.014), GLOVE, 8, RX)    # thumb along the left
    forearm(b, (-0.012, y - 0.05, z - 0.03), (-0.2, -0.34, -0.2))


def grip_hand(b, y, z):
    """Right hand round the wrist of a stock at (y, z)."""
    b.ball(0.034, (0.014, y, z - 0.012), GLOVE, 3, (0.6, 1.15, 1.2))                  # back of the hand
    for i in range(3):
        b.cyl(0.0095, 0.0095, 0.05, (0.0, y + 0.012 - i * 0.004, z - 0.03 - i * 0.018), GLOVE, 8, roty(90))
    b.cyl(0.0098, 0.0088, 0.05, (-0.014, y + 0.02, z + 0.016), GLOVE, 8, RX)           # thumb over the top
    forearm(b, (0.018, y - 0.045, z - 0.03), (0.17, -0.33, -0.17))


def long_guns():
    # ---- lever-action rifle, brass receiver
    root = empty("PRifle")
    b = B()
    b.cyl(0.0086, 0.0086, 0.56, (0, 0.38, 0), BLUED, 8, RX, smooth=False)            # octagon barrel
    b.cyl(0.0066, 0.0066, 0.5, (0, 0.35, -0.0185), BLUED, 10, RX)                    # magazine tube
    for y in (0.3, 0.59):
        b.cyl(0.0125, 0.0125, 0.012, (0, y, -0.008), BRASS, 12, RX, scale=(0.85, 1, 1.25))   # bands
    b.box((0.03, 0.17, 0.05), (0, 0.015, -0.01), CASEH)                              # receiver
    b.box((0.031, 0.05, 0.03), (0, 0.02, -0.004), IRON)                              # loading gate / side plate
    b.box((0.012, 0.06, 0.006), (0, -0.02, 0.0165), BLUED)                           # bolt top
    b.box((0.007, 0.012, 0.016), (0, -0.074, 0.013), BLUED, rotx(-30))               # hammer, kept under the sight line
    b.box((0.034, 0.2, 0.034), (0, 0.2, -0.012), WALNUT)                             # fore-end
    b.box((0.029, 0.11, 0.04), (0, -0.115, -0.022), WALNUT, rotx(-12))               # wrist
    b.box((0.032, 0.3, 0.095), (0, -0.31, -0.062), WALNUT, rotx(-9))                 # butt
    b.box((0.034, 0.012, 0.105), (0, -0.458, -0.086), BRASS, rotx(-9))               # butt plate
    b.box((0.016, 0.02, 0.006), (0, 0.15, 0.011), BLUED)                             # rear sight base
    for sx in (-1, 1):
        b.box((0.0045, 0.006, 0.01), (sx * 0.0052, 0.15, 0.0185), BLUED)             # rear notch
    b.box((0.0024, 0.014, 0.015), (0, 0.645, 0.016), BLUED)                          # front blade
    support_hand(b, 0.2, -0.029, 0.017)
    b.obj("PRifleBody", parent=root)
    b = B()                                                                          # lever and the hand in it, about the pivot
    b.box((0.006, 0.07, 0.006), (0, -0.01, -0.006), BLUED)
    b.box((0.006, 0.006, 0.03), (0, 0.022, -0.016), BLUED)                           # trigger guard front
    for at, size in (((0, -0.1, -0.012), (0.006, 0.12, 0.006)), ((0, -0.1, -0.05), (0.006, 0.1, 0.006)),
                     ((0, -0.05, -0.031), (0.006, 0.006, 0.044)), ((0, -0.155, -0.031), (0.006, 0.006, 0.044))):
        b.box(size, at, BLUED, rotx(-12))                                            # finger loop
    b.M = Matrix.Translation((0, 0, 0.035))
    grip_hand(b, -0.115, -0.06)
    b.M = Matrix()
    b.obj("PRifleLever", (0, 0.0, -0.035), root)

    # ---- double-barrelled coach gun
    root = empty("PShotgun")
    b = B()
    b.box((0.046, 0.085, 0.05), (0, -0.045, -0.006), CASEH)                          # action
    for sx in (-1, 1):
        b.box((0.006, 0.011, 0.017), (sx * 0.015, -0.08, 0.022), BLUED, rotx(-32))   # hammers
        b.box((0.004, 0.006, 0.016), (sx * 0.004 + 0.0, -0.045 - sx * 0.012, -0.04), STEEL, rotx(-15))   # two triggers
    b.box((0.006, 0.075, 0.005), (0, -0.05, -0.052), BRASS)                          # guard
    b.box((0.03, 0.11, 0.042), (0, -0.14, -0.024), WALNUT, rotx(-12))                # wrist
    b.box((0.034, 0.29, 0.1), (0, -0.33, -0.066), WALNUT, rotx(-9))                  # butt
    b.box((0.036, 0.012, 0.11), (0, -0.473, -0.09), IRON, rotx(-9))
    b.M = Matrix.Translation((0, -0.025, 0))
    grip_hand(b, -0.115, -0.024)
    b.M = Matrix()
    b.obj("PShotgunBody", parent=root)
    b = B()                                                                          # barrels hinge down to load
    for sx in (-1, 1):
        b.cyl(0.0108, 0.0108, 0.5, (sx * 0.0108, 0.25, 0.025), BLUED, 14, RX)
        b.cyl(0.0085, 0.0085, 0.004, (sx * 0.0108, 0.5005, 0.025), mat("bore", (0.005, 0.005, 0.005), rough=1.0), 12, RX)
    b.box((0.007, 0.5, 0.005), (0, 0.25, 0.0355), BLUED)                             # rib
    b.ball(0.0032, (0, 0.492, 0.0405), BRASS, 1)                                     # bead
    b.box((0.046, 0.2, 0.03), (0, 0.15, 0.006), WALNUT)                              # fore-end
    support_hand(b, 0.16, -0.009, 0.023)
    b.obj("PShotgunBarrels", (0, 0, -0.025), root)

    # ---- what the townsfolk carry: built along +Z like their other weapons
    b = B()
    b.box((0.035, 0.11, 0.3), (0, 0.02, -0.12), WALNUT, rotx(-8))
    b.box((0.04, 0.06, 0.12), (0, -0.01, 0.08), CASEH)
    b.box((0.04, 0.04, 0.2), (0, 0.0, 0.25), WALNUT)
    for sx in (-1, 1):
        b.cyl(0.011, 0.011, 0.46, (sx * 0.011, -0.022, 0.36), BLUED, 10)
    b.obj("Scatter")


revolver()
wardrobe()
people()
long_guns()

path = os.path.join(OUT, "town.glb")
bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_apply=True, export_yup=True,
                          export_image_format="JPEG", export_image_quality=82)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "town.blend"))
with open(os.path.join(OUT, "meta.json"), "w") as f:
    json.dump(META, f)
print("exported", path, os.path.getsize(path), "bytes")
