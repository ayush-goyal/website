export type Mode = "light" | "dark";

type RGB = [number, number, number];
type Sprite = { w: number; h: number; px: Uint32Array };
type Tree = { x: number; y: number; ax: number; base: number; frames: Sprite[] };
type Cloud = { sprite: Sprite; x0: number; y: number; speed: number };
type Star = { x: number; y: number; phase: number; speed: number; bright: boolean };
type Mote = { x: number; y: number; phase: number; col: number };
type Tuft = { x: number; y: number; h: number; col: number };
type Flock = { y: number; speed: number; offset: number; birds: [number, number][] };
type Prop = { base: number; tree?: Tree; cottage?: true };

export type Scene = {
  W: number;
  H: number;
  dark: boolean;
  sky: Uint32Array;
  terrain: Uint32Array;
  terrainStart: number;
  wind: { idx: Int32Array; phase: Float32Array; thr: Float32Array; col: Uint32Array };
  rays: { idx: Int32Array; ang: Float32Array; fall: Float32Array; col: Uint32Array };
  river: { idx: Int32Array; s: Float32Array; lat: Float32Array };
  mist: { y0: number; y1: number; far: Uint8Array };
  clouds: Cloud[];
  props: Prop[];
  cottage: { x: number; y: number; sprite: Sprite; windows: number[]; chimX: number; chimY: number };
  tufts: Tuft[];
  stars: Star[];
  fireflies: Mote[];
  butterflies: Mote[];
  flocks: Flock[];
  k: number;
  c: Record<
    | "glint"
    | "glintSoft"
    | "smoke"
    | "smokeHi"
    | "mist"
    | "bird"
    | "star"
    | "starDim"
    | "firefly"
    | "fireflyGlow"
    | "windowDay"
    | "windowLit"
    | "windowWarm",
    number
  >;
};

// ---------------------------------------------------------------------------
// Noise, colour and dithering helpers

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const bayer = (x: number, y: number) => BAYER[(y & 3) * 4 + (x & 3)];

const hash = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const hash2 = (x: number, y: number) => hash(x * 12.9898 + y * 78.233);
const smooth = (f: number) => f * f * (3 - 2 * f);
const noise1 = (x: number) => {
  const i = Math.floor(x);
  return hash(i) + (hash(i + 1) - hash(i)) * smooth(x - i);
};
const noise2 = (x: number, y: number) => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = smooth(x - xi);
  const v = smooth(y - yi);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a + (a - b - c + d) * u) * v;
};
const fbm = (x: number, octaves = 4) => {
  let sum = 0;
  let norm = 0;
  let amp = 0.5;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise1(x * 2 ** o + o * 17);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
};
const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const hex = (h: string): RGB => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const pack = ([r, g, b]: RGB) => ((255 << 24) | (byte(b) << 16) | (byte(g) << 8) | byte(r)) >>> 0;
const unpack = (c: number): RGB => [c & 255, (c >> 8) & 255, (c >> 16) & 255];
const tint = (c: number, k: number) => {
  const [r, g, b] = unpack(c);
  return pack([r * k, g * k, b * k]);
};
const mixC = (a: number, b: number, t: number) => {
  const [r1, g1, b1] = unpack(a);
  const [r2, g2, b2] = unpack(b);
  return pack([r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t]);
};
const night = ([r, g, b]: RGB): RGB => [r * 0.2 + 10, g * 0.24 + 14, b * 0.36 + 34];

/** Picks between neighbouring colours in a ramp using ordered dithering. */
const ramp = (cols: number[], v: number, x: number, y: number) => {
  const p = clamp01(v) * (cols.length - 1);
  const i = Math.floor(p);
  return cols[Math.min(i + (p - i > bayer(x, y) ? 1 : 0), cols.length - 1)];
};

const blit = (buf: Uint32Array, W: number, H: number, s: Sprite, ox: number, oy: number) => {
  for (let y = 0; y < s.h; y++) {
    const py = oy + y;
    if (py < 0 || py >= H) continue;
    const row = py * W;
    for (let x = 0; x < s.w; x++) {
      const px = ox + x;
      const c = s.px[y * s.w + x];
      if (c && px >= 0 && px < W) buf[row + px] = c;
    }
  }
};

/** Wind gusts sweep left to right; grass, foliage and tufts all read from this. */
const WIND_SPEED = 0.6;
const gust = (x: number, y: number, t: number) => Math.sin(x * 0.028 + y * 0.05 - t * WIND_SPEED);

// ---------------------------------------------------------------------------
// Sprites

/** Pre-renders bending frames by shifting the upper rows of a sprite to the right. */
function leanFrames(px: Uint32Array, w: number, h: number, top: number, mid: number): Sprite[] {
  return [0, 1, 2].map((f) => {
    const out = new Uint32Array(w * h);
    for (let y = 0; y < h; y++) {
      const shift = f === 0 ? 0 : y < top ? f : y < mid ? f - 1 : 0;
      for (let x = shift; x < w; x++) out[y * w + x] = px[y * w + x - shift];
    }
    return { w, h, px: out };
  });
}

function makeTree(r: number, seed: number, cols: number[], trunk: number[]) {
  const rng = mulberry32(seed);
  const w = Math.ceil(r * 2) + 8;
  const h = Math.ceil(r * 2.7) + 2;
  const cx = Math.round(r) + 3;
  const cy = Math.round(r) + 1;
  const px = new Uint32Array(w * h);
  const put = (x: number, y: number, c: number) => {
    if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = c;
  };

  const tw = r > 7 ? 2 : 1;
  for (let y = cy; y < h; y++) for (let i = 0; i < tw; i++) put(cx + i, y, trunk[i === 0 ? 1 : 0]);
  for (let i = 0; i < 2 && r > 5; i++) {
    const dir = i ? 1 : -1;
    for (let j = 0; j < r * 0.5; j++) put(cx + dir * j, Math.round(cy + r * 0.5 - j * 0.6), trunk[0]);
  }

  const blobs = [{ x: cx, y: cy, r: r * 0.7 }];
  for (let i = 0; i < 5 + Math.floor(r / 2); i++) {
    blobs.push({
      x: cx + (rng() - 0.5) * r * 1.15,
      y: cy + (rng() - 0.55) * r * 0.95,
      r: r * (0.36 + rng() * 0.22),
    });
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = -1;
      let lx = 0;
      let ly = 0;
      for (const b of blobs) {
        const dx = (x - b.x) / b.r;
        const dy = (y - b.y) / b.r;
        const cover = 1 - (dx * dx + dy * dy);
        if (cover > best) {
          best = cover;
          lx = dx;
          ly = dy;
        }
      }
      if (best < (hash2(x + seed, y) - 0.5) * 0.3) continue;
      let v = 0.5 + (-lx * 0.45 - ly * 0.75) * 0.45 - ((y - cy) / r) * 0.18;
      v += (hash2(x * 3 + seed, y * 7) - 0.5) * 0.3;
      if (best < 0.25 && ly > 0.2) v -= 0.3;
      put(x, y, ramp(cols, v, x, y));
    }
  }
  return { ax: cx, frames: leanFrames(px, w, h, Math.round(cy - r * 0.35), Math.round(cy + r * 0.25)) };
}

function makePine(height: number, seed: number, cols: number[], trunk: number[]) {
  const w = Math.round(height * 0.5) + 6;
  const h = height + 2;
  const cx = Math.floor(w / 2) - 1;
  const px = new Uint32Array(w * h);
  const tiers = 4 + (seed % 2);
  for (let y = 0; y < h; y++) {
    if (y >= height - 2) {
      px[y * w + cx] = trunk[1];
      continue;
    }
    const p = y / (height - 2);
    const tier = (p * tiers) % 1;
    const half = (0.12 + p * 0.88) * (w / 2 - 3) * (0.55 + 0.45 * tier);
    for (let x = Math.floor(cx - half); x <= cx + half; x++) {
      const lx = (x - cx) / Math.max(half, 1);
      const v = 0.55 - lx * 0.35 + (tier < 0.3 ? 0.2 : -0.08) + (hash2(x + seed, y * 3) - 0.5) * 0.3;
      px[y * w + x] = ramp(cols, v, x, y);
    }
  }
  return { ax: cx, frames: leanFrames(px, w, h, Math.round(height * 0.3), Math.round(height * 0.6)) };
}

function makeCottage(tc: (h: string) => number) {
  const w = 42;
  const h = 30;
  const px = new Uint32Array(w * h);
  const windows: number[] = [];
  const P = (x: number, y: number, c: number) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = c;
  };
  const C = {
    roof: ["#4e3b32", "#5e4a3c", "#6e5644", "#80664f", "#937a60"].map(tc),
    line: tc("#433229"),
    barge: tc("#35281f"),
    wall: tc("#f1e7cf"),
    wallShade: tc("#dacdb0"),
    gable: tc("#e2d4b6"),
    stone: [tc("#7c766c"), tc("#9c958a"), tc("#b8b1a4")],
    frame: tc("#5a4636"),
    door: tc("#6b4a33"),
    doorHi: tc("#86603f"),
    brick: tc("#8a5a44"),
    brickHi: tc("#a66d52"),
    flower: [tc("#d9645c"), tc("#f0b8b0"), tc("#f2d36b")],
    leaf: tc("#4f6f32"),
  };

  for (let y = 5; y <= 15; y++) {
    const left = Math.round(9 - (y - 5) * 0.75);
    for (let x = left; x <= 31; x++) {
      const row = y - 5;
      let c = ramp(C.roof, 0.95 - row * 0.07 + (hash2(x, y) - 0.5) * 0.15, x, y);
      if (row % 2 === 1) c = C.line;
      else if ((x + (row % 4 === 0 ? 0 : 2)) % 4 === 0) c = C.roof[1];
      if (x === left) c = C.barge;
      P(x, y, c);
    }
  }
  for (let x = 1; x <= 31; x++) P(x, 16, C.barge);

  for (let y = 4; y <= 16; y++) {
    const half = (y - 4) * 0.58;
    for (let x = Math.round(33 - half); x <= 33 + half; x++) P(x, y, C.gable);
    P(33 - half - 1, y, C.barge);
    P(33 - half - 2, y + 1, C.barge);
    P(33 + half + 1, y, C.barge);
    P(33 + half + 2, y + 1, C.barge);
  }
  P(33, 3, C.barge);

  for (let y = 17; y <= 27; y++) {
    for (let x = 3; x <= 26; x++) P(x, y, x >= 24 ? C.wallShade : C.wall);
    for (let x = 27; x <= 39; x++) P(x, y, C.gable);
  }
  for (let y = 27; y <= 29; y++) {
    for (let x = 2; x <= 40; x++) {
      const mortar = y === 28 || (x + (y === 27 ? 0 : 2)) % 4 === 0;
      P(x, y, mortar ? C.stone[0] : C.stone[hash2(x, y) > 0.5 ? 1 : 2]);
    }
  }

  const window = (x0: number, y0: number, size: number) => {
    for (let y = y0; y < y0 + size + 2; y++) {
      for (let x = x0; x < x0 + size + 2; x++) {
        const border = y === y0 || x === x0 || y === y0 + size + 1 || x === x0 + size + 1;
        const mullion = x === x0 + Math.ceil(size / 2) || y === y0 + Math.ceil(size / 2);
        if (border || (size > 2 && mullion)) P(x, y, C.frame);
        else windows.push(y * w + x);
      }
    }
  };
  window(6, 19, 3);
  window(18, 19, 3);
  window(30, 19, 3);
  window(32, 9, 1);
  for (let x = 6; x <= 10; x++) P(x, 24, C.flower[hash2(x, 1) > 0.5 ? 0 : 1]);
  for (let x = 18; x <= 22; x++) P(x, 24, C.flower[hash2(x, 2) > 0.5 ? 2 : 0]);
  P(5, 24, C.leaf);
  P(23, 24, C.leaf);

  for (let y = 20; y <= 27; y++) {
    for (let x = 12; x <= 15; x++) P(x, y, y === 20 || x === 12 ? C.frame : x === 13 ? C.doorHi : C.door);
  }
  P(15, 24, C.stone[2]);

  for (let y = 0; y <= 9; y++) {
    for (let x = 11; x <= 14; x++) {
      const c = y === 0 ? C.barge : (x + (y % 2) * 2) % 4 === 0 ? C.brick : x === 11 ? C.brickHi : C.brick;
      P(x, y, y % 3 === 0 && y > 0 ? C.line : c);
    }
  }

  return { sprite: { w, h, px }, windows, chimX: 12, chimY: -1 };
}

function makeCumulus(rng: () => number, len: number, thick: number, cols: number[]): Sprite {
  const w = Math.round(len) + 10;
  const h = Math.round(thick * 2.2) + 4;
  const base = h - 2;
  const n = Math.max(3, Math.round(len / 7));
  const lobes = Array.from({ length: n }, (_, i) => {
    const centre = Math.abs((i + 0.5) / n - 0.5) * 2;
    const ry = thick * (0.5 + rng() * 0.6) * (1 - centre * 0.45);
    return { x: 5 + ((i + 0.5) / n) * len + (rng() - 0.5) * 4, rx: ry * (1.1 + rng() * 0.7), ry };
  });
  lobes.push({ x: 5 + len / 2, rx: len * 0.55, ry: 2 });
  const px = new Uint32Array(w * h);
  for (let y = 0; y <= base; y++) {
    for (let x = 0; x < w; x++) {
      let best = -1;
      let nx = 0;
      let ny = 0;
      for (const l of lobes) {
        const dx = (x - l.x) / l.rx;
        const dy = (y - base) / l.ry;
        const cover = 1 - dx * dx - dy * dy;
        if (cover > best) {
          best = cover;
          nx = dx;
          ny = dy;
        }
      }
      if (best < (hash2(x * 1.7, y * 3.1 + len) - 0.5) * 0.18) continue;
      let v = 0.3 - ny * 0.6 + nx * 0.1 + (hash2(x * 5, y * 9) - 0.5) * 0.2;
      if (base - y < 1.5) v -= 0.2;
      px[y * w + x] = ramp(cols, v, x, y);
    }
  }
  return { w, h, px };
}

function makeWisp(rng: () => number, len: number, cols: number[]): Sprite {
  const w = Math.round(len);
  const h = 4;
  const px = new Uint32Array(w * h);
  const seed = rng() * 100;
  for (let x = 0; x < w; x++) {
    const t = Math.sin((Math.PI * x) / w);
    const n = noise1(x * 0.12 + seed);
    if (t > 0.15 && n > 0.25) px[2 * w + x] = ramp(cols, n * t, x, 2);
    if (t > 0.5 && n > 0.45) px[1 * w + x] = ramp(cols, n * t + 0.3, x, 1);
    if (t > 0.35 && noise1(x * 0.2 + seed + 9) > 0.6) px[3 * w + x] = cols[0];
  }
  return { w, h, px };
}

// ---------------------------------------------------------------------------
// Scene construction

export function buildScene(W: number, H: number, mode: Mode): Scene {
  const dark = mode === "dark";
  const tc = (h: string) => pack(dark ? night(hex(h)) : hex(h));
  const raw = (h: string) => pack(hex(h));
  const rng = mulberry32(W * 7 + H * 3 + 13);
  const k = H / 260;
  const h0 = Math.round(H * 0.56);
  const fieldTop = h0 + 3;
  const N = W * H;

  const sky = new Uint32Array(N);
  const terrain = new Uint32Array(N);
  const windC = new Uint32Array(N);
  const far = new Uint8Array(N);
  const riverS = new Float32Array(N).fill(-1);
  const riverL = new Float32Array(N);
  const set = (x: number, y: number, c: number, wind = 0, isFar = 0) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = y * W + x;
    terrain[i] = c;
    windC[i] = wind;
    far[i] = isFar;
    riverS[i] = -1;
  };
  const crown = (cx: number, cy: number, r: number, cols: number[], windy = true, isFar = 0) => {
    const R = Math.ceil(r);
    for (let y = -R; y <= R; y++) {
      for (let x = -R; x <= R; x++) {
        const d = Math.hypot(x, y * 1.1) / r;
        const px = Math.round(cx + x);
        const py = Math.round(cy + y);
        if (d > 1 + (hash2(px, py) - 0.5) * 0.35) continue;
        let v = 0.55 + ((-x * 0.45 - y * 0.85) / r) * 0.45 + (hash2(px * 3, py * 5) - 0.5) * 0.35;
        if (d > 0.75 && y > 0) v -= 0.3;
        const c = ramp(cols, v, px, py);
        set(px, py, c, windy ? tint(c, 1.16) : 0, isFar);
      }
    }
  };

  // --- Sky -----------------------------------------------------------------
  const skyCols = (
    dark
      ? ["#0d1124", "#10172e", "#141c37", "#192341", "#1f2a4b", "#273356", "#313d60"]
      : ["#f8f0d8", "#f7e6bd", "#f6dba6", "#f5cf96", "#f3c28b", "#f1b583", "#efab80"]
  ).map(raw);
  const orb = dark ? { x: W * 0.18, y: H * 0.3, r: 7 * k } : { x: W * 0.62, y: h0 - H * 0.06, r: 8 * k };
  const rayIdx: number[] = [];
  const rayAng: number[] = [];
  const rayFall: number[] = [];
  const rayCol: number[] = [];
  const rayWhite = raw("#fff7df");
  for (let y = 0; y < H; y++) {
    const fade = clamp01((y - H * 0.04) / (H * 0.36)) ** 1.1;
    for (let x = 0; x < W; x++) {
      if (fade <= bayer(x, y)) continue;
      const i = y * W + x;
      const d = Math.hypot(x - orb.x, (y - orb.y) * 1.5);
      const glow = Math.max(0, 1 - d / (dark ? W * 0.15 : W * 0.38));
      sky[i] = ramp(skyCols, y / h0 + (dark ? glow * glow * 0.5 : -glow * glow * 1.2), x, y);
      const reach = W * 0.5;
      if (!dark && y < h0 + 2 && d < reach) {
        rayIdx.push(i);
        rayAng.push(Math.atan2(y - orb.y, x - orb.x) * 11);
        rayFall.push((1 - d / reach) ** 1.5);
        rayCol.push(mixC(sky[i], rayWhite, 0.5));
      }
    }
  }
  const orbBox = Math.ceil(orb.r + 6);
  for (let y = Math.floor(orb.y - orbBox); y <= orb.y + orbBox; y++) {
    for (let x = Math.floor(orb.x - orbBox); x <= orb.x + orbBox; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = y * W + x;
      const dx = x - orb.x;
      const dy = y - orb.y;
      const d = Math.hypot(dx, dy);
      if (dark) {
        if (d < orb.r) {
          const crater = [
            [-0.3, -0.25, 0.22],
            [0.25, 0.1, 0.28],
            [-0.1, 0.4, 0.18],
            [0.35, -0.4, 0.15],
          ].some(([cx, cy, cr]) => Math.hypot(dx / orb.r - cx, dy / orb.r - cy) < cr);
          const shadow = (dx * 0.6 + dy * 0.4) / orb.r > 0.35 + (bayer(x, y) - 0.5) * 0.3;
          sky[i] = raw(shadow ? "#bdb7a4" : crater ? "#d8d1bb" : "#f0ead6");
        } else if (d < orb.r + 2 && bayer(x, y) > 0.4) sky[i] = raw("#4a5580");
        else if (d < orb.r + 5 && bayer(x, y) > 0.75) sky[i] = raw("#36416a");
      } else if (d < orb.r) sky[i] = raw("#fffaf0");
      else if (d < orb.r + 2 && bayer(x, y) > 0.3) sky[i] = raw("#fdf0c6");
      else if (d < orb.r + 5 && bayer(x, y) > 0.7) sky[i] = raw("#fbe6b3");
    }
  }

  // --- Mountains ------------------------------------------------------------
  const ranges = [
    { base: h0 + 2, amp: H * 0.27, freq: 2.5, seed: 3, cols: ["#a8928f", "#c0a99d", "#dcc3ad"], haze: "#ecd8bb" },
    { base: h0 + 3, amp: H * 0.18, freq: 3.5, seed: 11, cols: ["#887d74", "#a39682", "#c4b496"], haze: "#d6c8a8" },
    { base: h0 + 4, amp: H * 0.1, freq: 5, seed: 23, cols: ["#6d7756", "#858e65", "#a3a97b"], haze: "#b8b98f" },
    { base: h0 + 5, amp: H * 0.055, freq: 8, seed: 31, cols: ["#5a6b42", "#70824f", "#8e9d62"], haze: "#a3ad78" },
  ];
  ranges.forEach((r, li) => {
    const cols = r.cols.map(tc);
    const haze = tc(r.haze);
    const ridge = new Float32Array(W);
    for (let x = 0; x < W; x++) {
      ridge[x] = r.base - r.amp * clamp01(fbm((x / W) * r.freq + r.seed, 6) * 2 - 0.55) ** 1.2;
    }
    for (let x = 0; x < W; x++) {
      const top = Math.round(ridge[x]);
      const slope = ridge[Math.min(x + 2, W - 1)] - ridge[Math.max(x - 2, 0)];
      const light = Math.max(-1, Math.min(1, slope * Math.sign(orb.x - x) * 0.35));
      for (let y = Math.max(top, 0); y < H; y++) {
        const depth = clamp01((y - top) / Math.max(1, r.base - top));
        let v = 0.5 + light * 0.4;
        v += (noise2(x * 0.3 + y * 0.12 * Math.sign(orb.x - x) + li * 50, y * 0.18) - 0.5) * 0.45;
        v += (noise2(x * 0.08, y * 0.1 + li * 9) - 0.5) * 0.35;
        v += (noise2(x * 0.9, y * 0.9 + li * 9) - 0.5) * 0.15;
        if (y === top) v += 0.35;
        const hazy = clamp01(depth * 0.75 + (3 - li) * 0.06 - 0.3) > bayer(x, y);
        set(x, y, hazy ? haze : ramp(cols, v, x, y), 0, 1);
      }
    }
  });

  // --- Fields ---------------------------------------------------------------
  const fieldHex = ["#a9c164", "#96b257", "#b8ca75", "#89a54d", "#c1cc7d", "#9fb35a", "#d0c983"];
  const fieldCols = fieldHex.map(tc);
  const hazeC = tc("#d4d2a3");
  const hedge = tc("#5a7b37");
  const dotCols = ["#2f4a25", "#3f5d2c", "#557634", "#6c8c3e"].map(tc);
  const bandAt = (x: number, y: number) =>
    (Math.max(y - fieldTop, 0) + 1) ** 0.82 / 2.4 + noise1((x / W) * 7 + 3) * 1.5 + Math.sin((x / W) * 6) * 0.7;
  const segAt = (x: number, band: number) =>
    Math.floor((x + hash(band) * 120) / (W * (0.06 + hash(band + 7) * 0.14)));
  for (let y = fieldTop; y < H; y++) {
    const depth = (y - fieldTop) / (H - fieldTop);
    for (let x = 0; x < W; x++) {
      const v = bandAt(x, y);
      const band = Math.floor(v);
      const seg = segAt(x, band);
      const id = band * 31 + seg * 7;
      const type = hash(id + 3);
      let c = fieldCols[Math.floor(hash(id) * fieldCols.length)];
      if (type < 0.4) {
        if (Math.floor(v * 5) % 2) c = tint(c, 0.92);
      } else if (type < 0.7) {
        if ((x + Math.floor(v * 7)) % 3 === 0) c = tint(c, 0.93);
      } else if (type > 0.88 && x % 4 === 0 && Math.floor(v * 6) % 2 === 0) {
        c = dotCols[2];
      }
      if (hash2(x, y) < 0.07) c = tint(c, 1.06);
      const edge =
        (y > fieldTop + 1 && Math.floor(bandAt(x, y - 1)) !== band) ||
        (depth > 0.04 && segAt(x - 1, band) !== seg);
      if (edge) c = hedge;
      if ((1 - depth / 0.22) * 0.85 > bayer(x, y)) c = mixC(c, hazeC, 0.5);
      set(x, y, c, tint(c, 1.1), depth < 0.12 ? 1 : 0);
    }
  }
  for (let y = fieldTop + 2; y < H * 0.9; y++) {
    const depth = (y - fieldTop) / (H - fieldTop);
    for (let x = 0; x < W; x++) {
      const onHedge = terrain[y * W + x] === hedge;
      if (hash2(x * 1.3, y * 2.1) < (onHedge ? 0.12 : 0.004)) {
        crown(x, y - 1, Math.max(0.8, depth * 3.5 * k * (0.6 + hash(x + y) * 0.6)), dotCols, true, depth < 0.12 ? 1 : 0);
      }
    }
  }

  // --- Forested hills ------------------------------------------------------
  const forest = ["#2c4520", "#3a5828", "#4a6a31", "#5d7e39", "#779848"].map(tc);
  const forestHill = (ridge: (x: number) => number, x0: number, x1: number, bottom: (x: number) => number) => {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, x1); x++) {
      for (let y = Math.max(0, Math.round(ridge(x))); y < bottom(x); y++) set(x, y, forest[0]);
    }
    let gy = h0 - H * 0.12;
    while (gy < H) {
      const depth = clamp01((gy - h0 + H * 0.12) / (H * 0.5));
      const r = (1.5 + depth * 4) * k;
      for (let gx = x0; gx < x1; gx += r * 1.1) {
        const x = gx + (rng() - 0.5) * r;
        const y = gy + (rng() - 0.5) * r;
        if (y < ridge(x) + r * 0.3 || y > bottom(x)) continue;
        crown(x, y, r * (0.75 + rng() * 0.5), forest);
      }
      gy += Math.max(1.5, r * 0.85);
    }
  };
  forestHill(
    (x) => h0 - H * 0.09 + (x / (W * 0.5)) ** 1.4 * H * 0.2 + (fbm((x / W) * 12 + 5) - 0.5) * 6 * k,
    0,
    W * 0.52,
    () => H
  );
  forestHill(
    (x) => {
      const u = Math.max(0, (x - W * 0.6) / (W * 0.4));
      return h0 + H * 0.15 - Math.min(1, u * 2.5) ** 0.7 * H * 0.1 - u * H * 0.05 + (fbm((x / W) * 10 + 9) - 0.5) * 5 * k;
    },
    W * 0.6,
    W,
    (x) => h0 + H * 0.16 + noise1(x * 0.1) * 4 * k
  );

  // --- River -----------------------------------------------------------------
  const yEnd = H * 0.92;
  const riverAt = (s: number) => ({
    x: W * (0.47 + 0.11 * Math.sin(s * 9) * Math.sqrt(s) + 0.5 * s ** 2.3),
    y: fieldTop + 1 + s ** 1.8 * (yEnd - fieldTop - 1),
    hw: 0.7 + s ** 1.4 * W * 0.06,
    hh: 0.5 + s * 2.2 * k,
  });
  for (let i = 0; i <= 2400; i++) {
    const s = i / 2400;
    const p = riverAt(s);
    for (let y = Math.floor(p.y - p.hh); y <= p.y + p.hh; y++) {
      for (let x = Math.floor(p.x - p.hw); x <= p.x + p.hw; x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const j = y * W + x;
        if (riverS[j] < 0 && ((x - p.x) / p.hw) ** 2 + ((y - p.y) / p.hh) ** 2 <= 1) {
          riverS[j] = s;
          riverL[j] = (x - p.x) / p.hw;
        }
      }
    }
  }
  const water = (dark ? ["#222b48", "#313d64", "#3b4873", "#4a5886"] : ["#a9b290", "#d9d3b6", "#e8e2c7", "#f4efda"]).map(raw);
  const sand = [tc("#bfae80"), tc("#d6c89b")];
  const edges: number[] = [];
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (riverS[i] < 0) {
        const near = riverS[i - 1] > 0.2 || riverS[i + 1] > 0.2 || riverS[i + W] > 0.2;
        if (near && hash2(x, y) < 0.7) {
          terrain[i] = sand[hash2(y, x) > 0.5 ? 1 : 0];
          windC[i] = 0;
        }
        continue;
      }
      if (riverS[i - 1] < 0 || riverS[i + 1] < 0 || riverS[i - W] < 0 || riverS[i + W] < 0) edges.push(i);
      const v = 1 - Math.abs(riverL[i]) * 0.8 + (noise1(y * 0.7 + x * 0.05) - 0.5) * 0.4;
      terrain[i] = ramp(water, v, x, y);
      windC[i] = 0;
      far[i] = riverS[i] < 0.1 ? 1 : 0;
    }
  }
  for (const i of edges) {
    terrain[i] = water[0];
    riverS[i] = -1;
  }
  for (let i = 0; i < 70; i++) {
    const s = 0.12 + rng() * 0.55;
    const p = riverAt(s);
    const side = rng() < 0.5 ? -1 : 1;
    crown(p.x + side * (p.hw + 2 + rng() * 3 * k), p.y - 1, (1 + s * 3) * k, dotCols);
  }

  // --- Foreground hill -------------------------------------------------------
  const grass = ["#9db655", "#88a448", "#76953f", "#638236", "#526f2d", "#425a25"].map(tc);
  const fgTop = new Int16Array(W);
  for (let x = 0; x < W; x++) {
    const push = Math.max(0, (x - W * 0.58) / (W * 0.2)) ** 2 * H * 0.25;
    const ridge = Math.round(
      H * 0.82 - H * 0.17 * Math.exp(-(((x - W * 0.3) / (W * 0.32)) ** 2)) + (fbm((x / W) * 10 + 40) - 0.5) * 5 * k + push
    );
    const right = x > W * 0.72 ? Math.round(H * 0.965 - ((x - W * 0.72) / (W * 0.28)) * H * 0.05) : H;
    fgTop[x] = Math.min(ridge, right);
  }
  const shade = Math.round(22 * k);
  for (let x = 0; x < W; x++) {
    const top = fgTop[x];
    for (let y = Math.max(top, 0); y < H; y++) {
      const d = (y - top) / (H - top + 1);
      let v = 0.08 + d * 0.9 + (noise2(x * 0.9, y * 0.22) - 0.5) * 0.4 + (noise2(x * 0.08, y * 0.08) - 0.5) * 0.3;
      if (y === top) v = 0;
      const c = ramp(grass, v, x, y);
      set(x, y, c, tint(c, 1.13));
    }
  }

  const { sprite: cottageSprite, windows, chimX, chimY } = makeCottage(tc);
  const cottageX = Math.round(W * 0.26);
  let cottageBase = 0;
  for (let x = cottageX; x < cottageX + cottageSprite.w; x++) cottageBase = Math.max(cottageBase, fgTop[Math.min(x, W - 1)]);
  const cottageY = cottageBase + 2 - cottageSprite.h;

  const dirt = ["#e0d0a4", "#cdb98a", "#b19c70", "#937f58"].map(tc);
  const startX = cottageX + 14;
  const startY = cottageBase + 2;
  const fence = { post: tc("#5b4632"), rail: tc("#8f7150") };
  let prevPost: [number, number] | null = null;
  for (let i = 0; i <= 500; i++) {
    const s = i / 500;
    const px = startX - s * W * 0.07 + Math.sin(s * 4) * W * 0.035;
    const py = startY + s * (H - startY + 4);
    const hw = 1 + s * 6 * k;
    for (let x = Math.floor(px - hw - 1); x <= px + hw + 1; x++) {
      const e = Math.abs(x - px) / hw;
      if (e > 1 + (hash2(x, Math.round(py)) - 0.5) * 0.6) continue;
      set(x, py, ramp(dirt, e * 0.6 + (hash2(x * 3, py) - 0.3) * 0.5, x, Math.round(py)));
    }
    if (s > 0.06 && s < 0.75 && i % Math.round(500 * 0.06) === 0) {
      const fx = Math.round(px + hw + 4 * k);
      const fy = Math.round(py);
      for (let j = 0; j < Math.round(6 * k); j++) set(fx, fy - j, fence.post);
      if (prevPost) {
        const [ax, ay] = prevPost;
        for (let st = 0; st <= 20; st++) {
          const lx = ax + ((fx - ax) * st) / 20;
          const ly = ay + ((fy - ay) * st) / 20;
          set(lx, ly - Math.round(2 * k), fence.rail);
          set(lx, ly - Math.round(4.5 * k), fence.rail);
        }
      }
      prevPost = [fx, fy];
    }
  }

  const flowers = ["#f6f1e2", "#f2d36b", "#e9a3a0", "#c9b6e4"].map(tc);
  for (let x = 0; x < W; x++) {
    for (let y = fgTop[x] + 2; y < H - shade; y++) {
      const i = y * W + x;
      if (windC[i] && hash2(x * 0.7, y * 1.9) < 0.012) {
        terrain[i] = flowers[Math.floor(hash2(y, x) * flowers.length)];
        windC[i] = 0;
      }
    }
  }
  const rock = ["#8c8576", "#b5ae9e", "#d9d4c6"].map(tc);
  const bush = ["#2a4420", "#3b5c29", "#527532", "#6c8f3f"].map(tc);
  for (let i = 0; i < 6; i++) {
    const x = Math.round(rng() * W * 0.7);
    const y = Math.round(fgTop[x] + 6 * k + rng() * (H - fgTop[x] - shade - 8 * k));
    const rw = (2 + rng() * 2.5) * k;
    for (let dy = -rw * 0.7; dy <= 0; dy++) {
      for (let dx = -rw; dx <= rw; dx++) {
        if ((dx / rw) ** 2 + (dy / (rw * 0.7)) ** 2 > 1) continue;
        set(x + dx, y + dy, ramp(rock, 0.6 - (dx / rw) * 0.3 - (dy / rw) * 0.5, x + dx, y + dy));
      }
    }
  }
  for (let i = 0; i < 16; i++) {
    const x = Math.round(rng() * W);
    if (fgTop[x] >= H - shade) continue;
    crown(x, fgTop[x] + rng() * 4 * k, (2 + rng() * 2.5) * k, bush);
  }

  for (let y = H - shade; y < H; y++) {
    const a = ((y - (H - shade)) / shade) * 0.9;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      riverS[i] = -1;
      if (terrain[i] && a > bayer(x, y)) {
        terrain[i] = tint(terrain[i], 0.55);
        if (windC[i]) windC[i] = tint(windC[i], 0.55);
      }
    }
  }

  // --- Collect animated layers ----------------------------------------------
  const windIdx: number[] = [];
  const riverIdx: number[] = [];
  let terrainStart = H;
  for (let i = 0; i < N; i++) {
    if (terrain[i] && terrainStart === H) terrainStart = Math.floor(i / W);
    if (windC[i]) windIdx.push(i);
    if (riverS[i] >= 0) riverIdx.push(i);
  }
  const wind = {
    idx: Int32Array.from(windIdx),
    phase: new Float32Array(windIdx.length),
    thr: new Float32Array(windIdx.length),
    col: new Uint32Array(windIdx.length),
  };
  windIdx.forEach((i, j) => {
    const x = i % W;
    const y = Math.floor(i / W);
    wind.phase[j] = x * 0.028 + y * 0.05 + (noise2(x * 0.05, y * 0.05) - 0.5) * 1.2;
    wind.thr[j] = 0.72 + bayer(x, y) / 4;
    wind.col[j] = windC[i];
  });

  // --- Props -----------------------------------------------------------------
  const treeCols = ["#26401c", "#365726", "#4b6e30", "#628a3b", "#80a54b"].map(tc);
  const pineCols = ["#1f3520", "#2c4a2a", "#3d6034", "#547a40"].map(tc);
  const trunk = [tc("#3e3025"), tc("#5a4535")];
  const trees: Tree[] = [
    { x: cottageX + 54, r: 13 },
    { x: cottageX - 10, r: 8 },
    { x: cottageX + 74, pine: 30 },
    { x: W * 0.04, r: 11 },
    { x: W * 0.1, r: 7 },
    { x: W * 0.15, pine: 26 },
    { x: W * 0.5, r: 9 },
    { x: W * 0.55, r: 6 },
    { x: W * 0.9, r: 7 },
  ].map((spec, i) => {
    const t = spec.pine
      ? makePine(Math.round(spec.pine * k), i * 31 + 3, pineCols, trunk)
      : makeTree((spec.r ?? 6) * k, i * 97 + 5, treeCols, trunk);
    const tx = Math.min(Math.max(Math.round(spec.x), 0), W - 1);
    const base = fgTop[tx] + Math.round(2 * k);
    return { x: tx - t.ax, y: base - t.frames[0].h, ax: tx, base, frames: t.frames };
  }).filter((t) => t.base < H - shade);
  const props: Prop[] = [
    ...trees.map((tree) => ({ base: tree.base, tree })),
    { base: cottageBase + 2, cottage: true as const },
  ].sort((a, b) => a.base - b.base);

  const tuftCols = ["#a9c160", "#b8cd6c", "#93ad4f"].map(tc);
  const tufts: Tuft[] = [];
  for (let x = 0; x < W; x += 1 + Math.floor(rng() * 3)) {
    if (fgTop[x] < H - shade) {
      tufts.push({ x, y: fgTop[x], h: Math.round((2 + rng() * 3) * k), col: tuftCols[Math.floor(rng() * 3)] });
    }
  }
  for (let i = 0; i < W * 0.4; i++) {
    const x = Math.floor(rng() * W);
    const y = Math.round(fgTop[x] + 4 + rng() * (H - shade - fgTop[x] - 4));
    if (y < H - shade && windC[y * W + x]) {
      tufts.push({ x, y, h: Math.round((2 + rng() * 2) * k), col: tuftCols[Math.floor(rng() * 3)] });
    }
  }

  const cloudCols = (
    dark ? ["#141a31", "#19213c", "#202a48", "#283456", "#344166"] : ["#d98779", "#e69c84", "#efb18f", "#f5c79f", "#fadbb5"]
  ).map(raw);
  const wispCols = (dark ? ["#1c2442", "#253050", "#2f3b5e"] : ["#eda98c", "#f4c3a2", "#f9dcbc"]).map(raw);
  const clouds: Cloud[] = [];
  for (let i = 0; i < Math.round(W / 80) + 2; i++) {
    const sprite = makeWisp(rng, W * (0.08 + rng() * 0.18), wispCols);
    clouds.push({ sprite, x0: rng() * (W + sprite.w), y: Math.round(H * 0.18 + rng() * H * 0.22), speed: 1.2 + rng() * 1.2 });
  }
  for (let i = 0; i < Math.round(W / 100) + 3; i++) {
    const sprite = makeCumulus(rng, W * (0.07 + rng() * 0.14), (5 + rng() * 9) * k, cloudCols);
    clouds.push({
      sprite,
      x0: rng() * (W + sprite.w),
      y: Math.round(H * 0.3 + rng() * (h0 - 4 - H * 0.3)) - sprite.h,
      speed: 0.6 + rng() * 0.9,
    });
  }

  const stars: Star[] = dark
    ? Array.from({ length: Math.round(W * 0.35) }, () => ({
        x: Math.floor(rng() * W),
        y: Math.floor(H * 0.04 + rng() * (h0 - H * 0.04 - 2)),
        phase: rng() * 10,
        speed: 0.3 + rng() * 0.9,
        bright: rng() < 0.12,
      })).filter((s) => Math.hypot(s.x - orb.x, s.y - orb.y) > orb.r + 6)
    : [];

  const fireflies: Mote[] = dark
    ? Array.from({ length: Math.round(W / 45) + 6 }, () => ({
        x: rng() * W,
        y: H * 0.62 + rng() * H * 0.3,
        phase: rng() * 20,
        col: raw("#f8f1a4"),
      }))
    : [];
  const butterflies: Mote[] = dark
    ? []
    : Array.from({ length: 2 }, () => {
        const x = rng() * W * 0.7;
        return { x, y: fgTop[Math.floor(x)] + 6 * k + rng() * 18 * k, phase: rng() * 20, col: raw(rng() < 0.5 ? "#fbf7ee" : "#f3d36a") };
      });
  const flocks: Flock[] = dark
    ? []
    : [
        { y: H * 0.34, speed: 6, offset: W * 0.4, birds: [[0, 0], [6, 2], [11, -1]] },
      ];

  return {
    W,
    H,
    dark,
    sky,
    terrain,
    terrainStart,
    wind,
    rays: {
      idx: Int32Array.from(rayIdx),
      ang: Float32Array.from(rayAng),
      fall: Float32Array.from(rayFall),
      col: Uint32Array.from(rayCol),
    },
    river: {
      idx: Int32Array.from(riverIdx),
      s: Float32Array.from(riverIdx.map((i) => riverS[i])),
      lat: Float32Array.from(riverIdx.map((i) => riverL[i])),
    },
    mist: { y0: Math.round(h0 - H * 0.06), y1: Math.round(fieldTop + H * 0.09), far },
    clouds,
    props,
    cottage: { x: cottageX, y: cottageY, sprite: cottageSprite, windows, chimX: cottageX + chimX + 1, chimY: cottageY + chimY },
    tufts,
    stars,
    fireflies,
    butterflies,
    flocks,
    k,
    c: {
      glint: raw(dark ? "#d3dcf4" : "#fffcef"),
      glintSoft: raw(dark ? "#7f8cba" : "#f8f3df"),
      smoke: raw(dark ? "#56607f" : "#ebe3d6"),
      smokeHi: raw(dark ? "#6f7998" : "#faf6ee"),
      mist: raw(dark ? "#3a4568" : "#f4e6c9"),
      bird: raw("#4f3f39"),
      star: raw("#f4efdc"),
      starDim: raw("#7d86a6"),
      firefly: raw("#f8f1a4"),
      fireflyGlow: raw("#5c6b3f"),
      windowDay: tc("#4b5563"),
      windowLit: raw("#ffcf6a"),
      windowWarm: raw("#f2b552"),
    },
  };
}

// ---------------------------------------------------------------------------
// Per-frame rendering

const BIRD_FRAMES: [number, number][][] = [
  [[0, 0], [4, 0], [1, 1], [3, 1], [2, 2]],
  [[0, 1], [1, 1], [2, 2], [3, 1], [4, 1]],
  [[1, 1], [2, 1], [3, 1], [0, 2], [4, 2]],
  [[0, 1], [1, 1], [2, 2], [3, 1], [4, 1]],
];

export function renderFrame(s: Scene, buf: Uint32Array, t: number) {
  const { W, H, c, k } = s;
  const put = (x: number, y: number, col: number) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x >= 0 && y >= 0 && x < W && y < H) buf[y * W + x] = col;
  };

  buf.set(s.sky);

  const pulse = 0.8 + 0.2 * Math.sin(t * 0.3);
  const sway = Math.sin(t * 0.15) * 0.4;
  for (let j = 0; j < s.rays.idx.length; j++) {
    const v = (Math.sin(s.rays.ang[j] + sway) * 0.5 + 0.5) ** 3 * s.rays.fall[j] * pulse;
    const i = s.rays.idx[j];
    if (v > BAYER[((Math.floor(i / W) & 3) << 2) | (i % W & 3)]) buf[i] = s.rays.col[j];
  }

  for (const st of s.stars) {
    const tw = Math.sin(t * st.speed + st.phase);
    if (tw < -0.3) continue;
    put(st.x, st.y, tw > 0.4 || st.bright ? c.star : c.starDim);
    if (st.bright && tw > 0.7) {
      put(st.x - 1, st.y, c.starDim);
      put(st.x + 1, st.y, c.starDim);
      put(st.x, st.y - 1, c.starDim);
      put(st.x, st.y + 1, c.starDim);
    }
  }
  if (s.dark) {
    const cycle = Math.floor(t / 15);
    const local = t - cycle * 15;
    if (local < 0.9 && hash(cycle) > 0.25) {
      const sx = W * (0.25 + hash(cycle + 1) * 0.7) - local * 90;
      const sy = H * (0.06 + hash(cycle + 2) * 0.2) + local * 40;
      for (let j = 0; j < 14; j++) {
        if ((1 - j / 14) > bayer(j, cycle)) put(sx + j * 2.2, sy - j, j < 3 ? c.star : c.starDim);
      }
    }
  }

  for (const cl of s.clouds) {
    const span = W + cl.sprite.w;
    blit(buf, W, H, cl.sprite, Math.round(((cl.x0 + t * cl.speed) % span) - cl.sprite.w), cl.y);
  }

  const terrain = s.terrain;
  for (let i = s.terrainStart * W; i < terrain.length; i++) if (terrain[i]) buf[i] = terrain[i];

  const { wind } = s;
  for (let j = 0; j < wind.idx.length; j++) {
    if (Math.sin(wind.phase[j] - t * WIND_SPEED) > wind.thr[j]) buf[wind.idx[j]] = wind.col[j];
  }

  const { mist } = s;
  for (let x = 0; x < W; x++) {
    const n = noise1((x + t * 2.5) * 0.02) * 0.6 + noise1((x - t * 1.2) * 0.05 + 50) * 0.4;
    for (let y = mist.y0; y < mist.y1; y++) {
      const i = y * W + x;
      if (!mist.far[i]) continue;
      const p = 1 - Math.abs((y - mist.y0) / (mist.y1 - mist.y0) - 0.55) * 2;
      if (n * p > 0.3 + bayer(x, y) * 0.45) buf[i] = c.mist;
    }
  }

  const { river } = s;
  for (let j = 0; j < river.idx.length; j++) {
    const g = Math.sin(river.s[j] * 190 - t * 1.6 + noise1(river.lat[j] * 3 + river.s[j] * 25) * 5);
    if (g > 0.96) buf[river.idx[j]] = c.glint;
    else if (g > 0.86) buf[river.idx[j]] = c.glintSoft;
  }

  for (const tf of s.tufts) {
    const g = gust(tf.x, tf.y, t);
    const lean = g > 0.85 ? 1 : 0;
    for (let j = 0; j < tf.h; j++) {
      put(tf.x + Math.round(lean * (j / Math.max(tf.h - 1, 1)) ** 1.5), tf.y - 1 - j, tf.col);
    }
  }

  const { cottage } = s;
  for (const p of s.props) {
    if (p.tree) {
      const tr = p.tree;
      const g = gust(tr.ax, tr.base, t);
      blit(buf, W, H, tr.frames[g > 0.8 ? 1 : 0], tr.x, tr.y);
    } else {
      blit(buf, W, H, cottage.sprite, cottage.x, cottage.y);
      const lit = s.dark ? (hash(Math.floor(t * 1.5)) > 0.06 ? c.windowLit : c.windowWarm) : c.windowDay;
      for (const i of cottage.windows) {
        put(cottage.x + (i % cottage.sprite.w), cottage.y + Math.floor(i / cottage.sprite.w), lit);
      }
    }
  }

  const puffs = 10;
  for (let i = 0; i < puffs; i++) {
    const age = (t * 0.07 + i / puffs) % 1;
    const cx = cottage.chimX + age * 22 * k + Math.sin(age * 5 + i) * 2;
    const cy = cottage.chimY - age * 48 * k;
    const r = 0.8 + age * 3 * k;
    const alpha = (1 - age) ** 0.8;
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        if (Math.hypot(x - cx, y - cy) > r || alpha <= bayer(x, y)) continue;
        put(x, y, x < cx && y < cy ? c.smokeHi : c.smoke);
      }
    }
  }

  for (const f of s.flocks) {
    const span = W + 240;
    const fx = ((t * f.speed + f.offset) % span) - 120;
    const fy = f.y + Math.sin(t * 0.3 + f.offset) * 2;
    f.birds.forEach(([ox, oy], i) => {
      const frame = BIRD_FRAMES[Math.floor(t * 3 + i * 1.3) % 4];
      for (const [dx, dy] of frame) put(fx - ox + dx, fy + oy + dy, c.bird);
    });
  }

  for (const b of s.butterflies) {
    const x = b.x + Math.sin(t * 0.25 + b.phase) * 10;
    const y = b.y + Math.sin(t * 0.45 + b.phase) * 4 + Math.sin(t * 2.5 + b.phase) * 0.6;
    put(x, y, b.col);
    if (Math.sin(t * 6 + b.phase) > 0) {
      put(x - 1, y - 1, b.col);
      put(x + 1, y - 1, b.col);
    } else put(x, y - 1, b.col);
  }

  for (const f of s.fireflies) {
    const glow = Math.sin(t * 0.8 + f.phase * 5);
    if (glow < 0) continue;
    const x = f.x + Math.sin(t * 0.2 + f.phase) * 5;
    const y = f.y + Math.cos(t * 0.15 + f.phase * 1.3) * 3;
    if (glow > 0.6) {
      put(x - 1, y, c.fireflyGlow);
      put(x + 1, y, c.fireflyGlow);
      put(x, y - 1, c.fireflyGlow);
      put(x, y + 1, c.fireflyGlow);
    }
    put(x, y, f.col);
  }
}
