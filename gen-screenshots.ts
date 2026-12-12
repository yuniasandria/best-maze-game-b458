// Emberdeep screenshot renderer.
// Draws four deterministic 1280x720 scenes with the game's own maze
// generator, palette and layout rules, using a small pure-TypeScript
// PNG encoder (node:zlib only). Run: node gen-screenshots.ts
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- seeded randomness + maze (same algorithm as game/index.html) ----------
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DIRS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function generateMaze(cols: number, rows: number, rng: () => number, braid: number): number[][] {
  const grid: number[][] = Array.from({ length: rows }, () => new Array(cols).fill(1));
  const stack: Array<[number, number]> = [[1, 1]];
  grid[1][1] = 0;
  while (stack.length) {
    const [cx, cy] = stack[stack.length - 1];
    const options: Array<[number, number, number, number]> = [];
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx * 2, ny = cy + dy * 2;
      if (nx > 0 && ny > 0 && nx < cols - 1 && ny < rows - 1 && grid[ny][nx] === 1) options.push([nx, ny, dx, dy]);
    }
    if (!options.length) { stack.pop(); continue; }
    const [nx, ny, dx, dy] = options[Math.floor(rng() * options.length)];
    grid[cy + dy][cx + dx] = 0; grid[ny][nx] = 0;
    stack.push([nx, ny]);
  }
  for (let y = 1; y < rows - 1; y++) for (let x = 1; x < cols - 1; x++) {
    if (grid[y][x] !== 0) continue;
    let walls = 0;
    for (const [dx, dy] of DIRS) if (grid[y + dy][x + dx] === 1) walls++;
    if (walls === 3 && rng() < braid) {
      const cands = DIRS.filter(([dx, dy]) => grid[y + dy][x + dx] === 1 &&
        x + dx * 2 > 0 && y + dy * 2 > 0 && x + dx * 2 < cols - 1 && y + dy * 2 < rows - 1 &&
        grid[y + dy * 2][x + dx * 2] === 0);
      if (cands.length) { const [dx, dy] = cands[Math.floor(rng() * cands.length)]; grid[y + dy][x + dx] = 0; }
    }
  }
  return grid;
}

function bfsDistances(grid: number[][], sx: number, sy: number): number[][] {
  const rows = grid.length, cols = grid[0].length;
  const dist = Array.from({ length: rows }, () => new Array(cols).fill(-1));
  const queue: Array<[number, number]> = [[sx, sy]];
  dist[sy][sx] = 0;
  for (let h = 0; h < queue.length; h++) {
    const [x, y] = queue[h];
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || grid[ny][nx] === 1 || dist[ny][nx] !== -1) continue;
      dist[ny][nx] = dist[y][x] + 1; queue.push([nx, ny]);
    }
  }
  return dist;
}

function bfsPath(grid: number[][], sx: number, sy: number, tx: number, ty: number): Array<[number, number]> {
  const cols = grid[0].length, rows = grid.length;
  const prev = new Map<number, number>();
  const seen = new Set([sy * cols + sx]);
  const queue: Array<[number, number]> = [[sx, sy]];
  for (let h = 0; h < queue.length; h++) {
    const [x, y] = queue[h];
    if (x === tx && y === ty) break;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || grid[ny][nx] === 1 || seen.has(ny * cols + nx)) continue;
      seen.add(ny * cols + nx); prev.set(ny * cols + nx, y * cols + x); queue.push([nx, ny]);
    }
  }
  const path: Array<[number, number]> = [];
  let cur = ty * cols + tx;
  while (cur !== sy * cols + sx) { path.push([cur % cols, Math.floor(cur / cols)]); cur = prev.get(cur)!; }
  path.push([sx, sy]);
  return path.reverse();
}

// ---------- framebuffer ----------
type RGB = [number, number, number];
const W = 1280, H = 720;
class Canvas {
  px = new Uint8Array(W * H * 3);
  set(x: number, y: number, c: RGB, alpha = 1): void {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 3;
    this.px[i] = Math.round(this.px[i] * (1 - alpha) + c[0] * alpha);
    this.px[i + 1] = Math.round(this.px[i + 1] * (1 - alpha) + c[1] * alpha);
    this.px[i + 2] = Math.round(this.px[i + 2] * (1 - alpha) + c[2] * alpha);
  }
  rect(x: number, y: number, w: number, h: number, c: RGB, alpha = 1): void {
    for (let j = Math.round(y); j < y + h; j++) for (let i = Math.round(x); i < x + w; i++) this.set(i, j, c, alpha);
  }
  circle(cx: number, cy: number, r: number, c: RGB, alpha = 1): void {
    for (let j = Math.floor(cy - r); j <= cy + r; j++)
      for (let i = Math.floor(cx - r); i <= cx + r; i++)
        if ((i - cx) * (i - cx) + (j - cy) * (j - cy) <= r * r) this.set(i, j, c, alpha);
  }
  ring(cx: number, cy: number, r: number, thick: number, c: RGB, alpha = 1): void {
    for (let j = Math.floor(cy - r - thick); j <= cy + r + thick; j++)
      for (let i = Math.floor(cx - r - thick); i <= cx + r + thick; i++) {
        const d = Math.hypot(i - cx, j - cy);
        if (d >= r - thick / 2 && d <= r + thick / 2) this.set(i, j, c, alpha);
      }
  }
  line(x0: number, y0: number, x1: number, y1: number, thick: number, c: RGB, alpha = 1): void {
    const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
    for (let s = 0; s <= steps; s++)
      this.circle(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, thick / 2, c, alpha);
  }
  backdrop(): void {
    for (let y = 0; y < H; y++) {
      const t = y / H;
      const c: RGB = [Math.round(34 - 22 * t), Math.round(22 - 14 * t), Math.round(58 - 36 * t)];
      this.rect(0, y, W, 1, c);
    }
    const rng = makeRng(4242);
    for (let i = 0; i < 260; i++) this.set(rng() * W, rng() * H * 0.7, [255, 225, 170], 0.25 + rng() * 0.5);
  }
}

// ---------- 5x7 bitmap font ----------
const FONT: Record<string, string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '.#.#.', '..#..', '..#..', '..#..', '.#.#.', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#..##', '#.#.#', '##..#', '#...#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '#####'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '..#..', '..#..', '..#..'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  ':': ['.....', '..#..', '..#..', '.....', '..#..', '..#..', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  "'": ['..#..', '..#..', '.#...', '.....', '.....', '.....', '.....'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '>': ['#....', '.#...', '..#..', '...#.', '..#..', '.#...', '#....'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  '%': ['##..#', '##.#.', '....#', '...#.', '..#..', '.#...', '#..##'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '*': ['.....', '#.#.#', '.###.', '#####', '.###.', '#.#.#', '.....'],
  ',': ['.....', '.....', '.....', '.....', '.##..', '.##..', '.#...'],
  '?': ['.###.', '#...#', '....#', '..##.', '..#..', '.....', '..#..'],
};
function textWidth(s: string, scale: number): number { return s.length * 6 * scale - scale; }
function drawText(cv: Canvas, s: string, x: number, y: number, scale: number, c: RGB, align: 'left' | 'center' | 'right' = 'left'): void {
  const up = s.toUpperCase();
  let cx = align === 'center' ? x - textWidth(up, scale) / 2 : align === 'right' ? x - textWidth(up, scale) : x;
  for (const ch of up) {
    const glyph = FONT[ch] || FONT[' '];
    for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++)
      if (glyph[r][col] === '#') cv.rect(cx + col * scale, y + r * scale, scale, scale, c);
    cx += 6 * scale;
  }
}

// ---------- PNG encoder ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(cv: Canvas): Buffer {
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0;
    Buffer.from(cv.px.buffer, y * W * 3, W * 3).copy(raw, y * (1 + W * 3) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit truecolor
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- scene drawing (mirrors the game's renderer) ----------
interface SceneSpec {
  cols: number; rows: number; seed: number; keys: number;
  exploredFrac: number; playerAt: number; // fraction along solution path
  keysTaken: number; sentries: Array<[number, number]>;
}
interface Scene {
  grid: number[][]; explored: boolean[][]; gate: [number, number];
  keyTiles: Array<[number, number]>; starTiles: Array<[number, number]>;
  flaskTiles: Array<[number, number]>; player: [number, number];
  path: Array<[number, number]>; spec: SceneSpec;
}
function buildScene(spec: SceneSpec): Scene {
  const rng = makeRng(spec.seed);
  const grid = generateMaze(spec.cols, spec.rows, rng, 0.32);
  const dist = bfsDistances(grid, 1, 1);
  let gate: [number, number] = [spec.cols - 2, spec.rows - 2], best = -1;
  for (let y = 1; y < spec.rows - 1; y++) for (let x = 1; x < spec.cols - 1; x++)
    if (grid[y][x] === 0 && dist[y][x] > best) { best = dist[y][x]; gate = [x, y]; }
  const far = (count: number, gap: number): Array<[number, number]> => {
    const tiles: Array<[number, number, number]> = [];
    for (let y = 1; y < spec.rows - 1; y++) for (let x = 1; x < spec.cols - 1; x++)
      if (grid[y][x] === 0 && dist[y][x] > 6) tiles.push([x, y, dist[y][x]]);
    tiles.sort((a, b) => b[2] - a[2]);
    const picked: Array<[number, number]> = [];
    for (const t of tiles) {
      if (picked.length >= count) break;
      if (picked.every(p => Math.abs(p[0] - t[0]) + Math.abs(p[1] - t[1]) >= gap)) picked.push([t[0], t[1]]);
    }
    return picked;
  };
  const path = bfsPath(grid, 1, 1, gate[0], gate[1]);
  const player = path[Math.min(path.length - 1, Math.floor(path.length * spec.playerAt))];
  const explored = Array.from({ length: spec.rows }, () => new Array(spec.cols).fill(false));
  const reveal = (cx: number, cy: number, r: number) => {
    for (let y = Math.max(0, cy - r); y <= Math.min(spec.rows - 1, cy + r); y++)
      for (let x = Math.max(0, cx - r); x <= Math.min(spec.cols - 1, cx + r); x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r + 2) explored[y][x] = true;
  };
  const upto = Math.floor(path.length * spec.exploredFrac);
  for (let i = 0; i < upto; i += 2) reveal(path[i][0], path[i][1], 4);
  reveal(player[0], player[1], 5);
  reveal(gate[0], gate[1], 3);
  for (const [x, y] of far(spec.keys, 7)) reveal(x, y, 2);
  return {
    grid, explored, gate, path, player, spec,
    keyTiles: far(spec.keys, 7).filter(t => !(t[0] === gate[0] && t[1] === gate[1])),
    starTiles: far(9, 4).slice(0, 7),
    flaskTiles: far(3, 9),
  };
}

const GOLD: RGB = [255, 217, 138], CREAM: RGB = [243, 233, 210], ORANGE: RGB = [255, 154, 60];
const GREEN: RGB = [140, 255, 190], PURPLE: RGB = [180, 140, 232], PANEL: RGB = [38, 26, 64];

function drawMazeArea(cv: Canvas, sc: Scene, ox: number, oy: number, areaW: number, areaH: number): number {
  const ts = Math.min(areaW / sc.spec.cols, areaH / sc.spec.rows);
  const mx = ox + (areaW - ts * sc.spec.cols) / 2, my = oy + (areaH - ts * sc.spec.rows) / 2;
  cv.rect(mx - 8, my - 8, ts * sc.spec.cols + 16, ts * sc.spec.rows + 16, [74, 47, 94]);
  cv.rect(mx - 4, my - 4, ts * sc.spec.cols + 8, ts * sc.spec.rows + 8, [18, 11, 36]);
  const [px, py] = sc.player;
  for (let y = 0; y < sc.spec.rows; y++) for (let x = 0; x < sc.spec.cols; x++) {
    if (!sc.explored[y][x]) continue;
    const d = Math.hypot(x - px, y - py);
    const lit = Math.max(0.52, 1 - d / 14);
    if (sc.grid[y][x] === 1) {
      const base = 58 + ((x * 7 + y * 13) % 5) * 7;
      cv.rect(mx + x * ts, my + y * ts, ts + 0.6, ts + 0.6,
        [Math.round(base * lit + 26), Math.round(base * 0.72 * lit + 14), Math.round(base * 1.5 * lit + 44)]);
      cv.rect(mx + x * ts, my + y * ts, ts, Math.max(2, ts * 0.16), [255, 205, 140], 0.34 * lit);
    } else {
      const warm = 44 + ((x + y) % 2) * 10;
      cv.rect(mx + x * ts, my + y * ts, ts + 0.6, ts + 0.6,
        [Math.round((warm + 78) * lit + 16), Math.round((warm + 38) * lit + 10), Math.round((warm + 52) * lit + 22)]);
    }
  }
  const center = (x: number, y: number): [number, number] => [mx + (x + 0.5) * ts, my + (y + 0.5) * ts];
  // solution-path dots ahead of the keeper (click-to-walk preview)
  const idx = sc.path.findIndex(([x, y]) => x === px && y === py);
  for (let i = idx + 1; i < Math.min(sc.path.length, idx + 9); i++) {
    const [cx, cy] = center(sc.path[i][0], sc.path[i][1]);
    cv.circle(cx, cy, ts * 0.1, GOLD, 0.55);
  }
  // gate with EXIT label
  const [gx, gy] = center(sc.gate[0], sc.gate[1]);
  const open = sc.spec.keysTaken >= sc.spec.keys;
  for (let r = ts * 1.8; r > 4; r -= 4) cv.circle(gx, gy, r, open ? GREEN : ORANGE, 0.05);
  cv.rect(gx - ts * 0.46, gy - ts * 0.52, ts * 0.92, ts * 1.04, open ? [29, 92, 58] : [92, 58, 29]);
  cv.rect(gx - ts * 0.46, gy - ts * 0.52, ts * 0.92, 4, open ? GREEN : [255, 184, 77]);
  cv.rect(gx - ts * 0.46, gy + ts * 0.48, ts * 0.92, 4, open ? GREEN : [255, 184, 77]);
  cv.rect(gx - ts * 0.46, gy - ts * 0.52, 4, ts * 1.04, open ? GREEN : [255, 184, 77]);
  cv.rect(gx + ts * 0.46 - 4, gy - ts * 0.52, 4, ts * 1.04, open ? GREEN : [255, 184, 77]);
  cv.line(gx, gy - ts * 0.52, gx, gy + ts * 0.52, 3, open ? GREEN : [255, 184, 77], 0.7);
  drawText(cv, 'EXIT', gx, gy - ts * 0.52 - 26, 3, open ? GREEN : [255, 184, 77], 'center');
  drawText(cv, open ? '>' : '?', gx, gy - 10, 3, open ? [201, 255, 224] : GOLD, 'center');
  // keys, stars, flasks
  sc.keyTiles.forEach(([x, y], i) => {
    if (i < sc.spec.keysTaken || !sc.explored[y][x]) return;
    const [cx, cy] = center(x, y);
    for (let r = ts * 1.1; r > 3; r -= 3) cv.circle(cx, cy, r, [255, 170, 60], 0.09);
    cv.ring(cx - ts * 0.22, cy, ts * 0.26, Math.max(3.5, ts * 0.15), [255, 205, 110]);
    cv.line(cx - ts * 0.02, cy, cx + ts * 0.48, cy, Math.max(3.5, ts * 0.15), [255, 205, 110]);
    cv.line(cx + ts * 0.34, cy, cx + ts * 0.34, cy + ts * 0.26, Math.max(3.5, ts * 0.14), [255, 205, 110]);
    cv.line(cx + ts * 0.48, cy, cx + ts * 0.48, cy + ts * 0.32, Math.max(3.5, ts * 0.14), [255, 205, 110]);
  });
  for (const [x, y] of sc.starTiles) {
    if (!sc.explored[y][x]) continue;
    const [cx, cy] = center(x, y);
    cv.circle(cx, cy, ts * 0.3, [255, 230, 130], 0.25);
    drawText(cv, '*', cx, cy - 10, 3, [255, 233, 138], 'center');
  }
  for (const [x, y] of sc.flaskTiles) {
    if (!sc.explored[y][x]) continue;
    const [cx, cy] = center(x, y);
    cv.circle(cx, cy + ts * 0.08, ts * 0.24, [255, 138, 42]);
    cv.rect(cx - ts * 0.1, cy - ts * 0.38, ts * 0.2, ts * 0.16, [255, 224, 138]);
  }
  for (const [x, y] of sc.spec.sentries) {
    const [cx, cy] = center(x, y);
    for (let r = ts * 0.9; r > 3; r -= 3) cv.circle(cx, cy, r, [150, 100, 255], 0.06);
    cv.circle(cx, cy - ts * 0.08, ts * 0.34, [90, 60, 160]);
    cv.rect(cx - ts * 0.34, cy - ts * 0.08, ts * 0.68, ts * 0.46, [90, 60, 160]);
    cv.circle(cx - ts * 0.12, cy - ts * 0.14, ts * 0.06, [230, 212, 255]);
    cv.circle(cx + ts * 0.12, cy - ts * 0.14, ts * 0.06, [230, 212, 255]);
  }
  // keeper with lantern
  const [kx, ky] = center(px, py);
  for (let r = ts * 3.4; r > 6; r -= 6) cv.circle(kx, ky, r, [255, 180, 90], 0.045);
  cv.circle(kx, ky + ts * 0.12, ts * 0.36, [184, 67, 47]);
  cv.rect(kx - ts * 0.36, ky + ts * 0.1, ts * 0.72, ts * 0.34, [184, 67, 47]);
  cv.circle(kx, ky - ts * 0.3, ts * 0.26, [217, 84, 54]);
  cv.circle(kx + ts * 0.05, ky - ts * 0.27, ts * 0.16, [255, 217, 176]);
  const lx = kx + ts * 0.46, ly = ky + ts * 0.08;
  cv.line(kx + ts * 0.2, ky - ts * 0.02, lx, ly - ts * 0.2, 2.5, [107, 74, 30]);
  for (let r = ts * 0.42; r > 2; r -= 3) cv.circle(lx, ly, r, [255, 190, 90], 0.16);
  cv.rect(lx - ts * 0.11, ly - ts * 0.16, ts * 0.22, 3, [138, 90, 30]);
  cv.rect(lx - ts * 0.11, ly + ts * 0.14, ts * 0.22, 3, [138, 90, 30]);
  return ts;
}

function drawMinimap(cv: Canvas, sc: Scene, ox: number, oy: number, w: number, h: number): number {
  const ts = Math.min(w / sc.spec.cols, h / sc.spec.rows);
  const mx = ox + (w - ts * sc.spec.cols) / 2, my = oy + (h - ts * sc.spec.rows) / 2;
  cv.rect(ox - 4, oy - 4, w + 8, h + 8, [74, 47, 94]);
  cv.rect(ox, oy, w, h, [13, 8, 32]);
  let seen = 0;
  for (let y = 0; y < sc.spec.rows; y++) for (let x = 0; x < sc.spec.cols; x++) {
    if (!sc.explored[y][x]) continue;
    seen++;
    cv.rect(mx + x * ts, my + y * ts, ts + 0.5, ts + 0.5, sc.grid[y][x] === 1 ? [74, 53, 104] : [201, 168, 106]);
  }
  const dot = (x: number, y: number, c: RGB, r: number) =>
    cv.circle(mx + (x + 0.5) * ts, my + (y + 0.5) * ts, r, c);
  sc.keyTiles.forEach(([x, y], i) => { if (i >= sc.spec.keysTaken && sc.explored[y][x]) dot(x, y, [255, 184, 77], Math.max(3, ts * 0.45)); });
  dot(sc.gate[0], sc.gate[1], sc.spec.keysTaken >= sc.spec.keys ? GREEN : ORANGE, Math.max(3.5, ts * 0.55));
  dot(sc.player[0], sc.player[1], [255, 255, 255], Math.max(3, ts * 0.48));
  cv.ring(mx + (sc.player[0] + 0.5) * ts, my + (sc.player[1] + 0.5) * ts, Math.max(5, ts * 0.8), 2, GOLD);
  return Math.round((seen / (sc.spec.cols * sc.spec.rows)) * 100);
}

interface Ledger { depth: string; time: string; moves: string; keys: string; stars: string; score: string; oilFrac: number; }
function drawLedger(cv: Canvas, sc: Scene, x: number, y: number, w: number, led: Ledger): void {
  cv.rect(x, y, w, 600, PANEL, 0.96);
  cv.rect(x, y, w, 3, [74, 47, 94]); cv.rect(x, y + 597, w, 3, [74, 47, 94]);
  cv.rect(x, y, 3, 600, [74, 47, 94]); cv.rect(x + w - 3, y, 3, 600, [74, 47, 94]);
  drawText(cv, 'LANTERN LEDGER', x + w / 2, y + 18, 3, GOLD, 'center');
  const rows: Array<[string, string]> = [
    ['DEPTH', led.depth], ['TIME', led.time], ['MOVES', led.moves],
    ['EMBER KEYS', led.keys], ['STAR SHARDS', led.stars], ['SCORE', led.score],
  ];
  let ry = y + 66;
  for (const [label, value] of rows) {
    drawText(cv, label, x + 22, ry, 2, [201, 180, 138]);
    drawText(cv, value, x + w - 22, ry, 2, [255, 233, 184], 'right');
    ry += 34;
    cv.rect(x + 22, ry - 8, w - 44, 1, [255, 217, 138], 0.25);
  }
  drawText(cv, 'LANTERN OIL', x + 22, ry + 2, 2, [201, 180, 138]);
  cv.rect(x + 22, ry + 26, w - 44, 16, [18, 10, 32]);
  cv.rect(x + 24, ry + 28, (w - 48) * led.oilFrac, 12, led.oilFrac < 0.3 ? [255, 90, 60] : [255, 160, 60]);
  const pct = drawMinimap(cv, sc, x + 22, ry + 64, w - 44, 190);
  drawText(cv, 'MAP EXPLORED ' + pct + '%', x + w / 2, ry + 268, 2, [201, 180, 138], 'center');
  drawText(cv, 'MAP FILLS AS YOU GO', x + w / 2, ry + 292, 2, [169, 143, 196], 'center');
}

function hudStrip(cv: Canvas, left: string, right: string): void {
  cv.rect(0, 0, W, 46, [12, 7, 26], 0.88);
  drawText(cv, left, 20, 12, 3, GOLD);
  drawText(cv, right, W - 20, 12, 3, [255, 233, 184], 'right');
}

// ---------- the four scenes ----------
function sceneCover(): Canvas {
  const cv = new Canvas(); cv.backdrop();
  const sc = buildScene({ cols: 25, rows: 19, seed: 12071 + 7919, keys: 2, exploredFrac: 0.72, playerAt: 0.58, keysTaken: 1, sentries: [[19, 5]] });
  drawMazeArea(cv, sc, 24, 66, 880, 624);
  drawLedger(cv, sc, 936, 66, 320, { depth: '1 OF 3', time: '1:47.3', moves: '86', keys: '1 / 2', stars: '4', score: '1150', oilFrac: 0.62 });
  hudStrip(cv, 'DEPTH I - THE SUNKEN STEPS', 'TIME 1:47.3  MOVES 86  KEYS 1/2');
  return cv;
}
function sceneMenu(): Canvas {
  const cv = new Canvas(); cv.backdrop();
  const sc = buildScene({ cols: 25, rows: 19, seed: 12071 + 7919, keys: 2, exploredFrac: 1, playerAt: 0.4, keysTaken: 0, sentries: [[19, 5]] });
  drawMazeArea(cv, sc, 90, 60, 1100, 600);
  cv.rect(0, 0, W, H, [10, 6, 22], 0.62);
  drawText(cv, 'EMBERDEEP', W / 2, 150, 11, GOLD, 'center');
  drawText(cv, 'CARRY THE LANTERN DOWN THREE DEPTHS', W / 2, 252, 3, CREAM, 'center');
  drawText(cv, 'GATHER THE EMBER KEYS. FIND THE WAY OUT', W / 2, 292, 3, CREAM, 'center');
  drawText(cv, 'BEFORE THE OIL DIES.', W / 2, 332, 3, CREAM, 'center');
  cv.rect(W / 2 - 330, 392, 660, 64, [240, 169, 78]);
  cv.rect(W / 2 - 330, 392, 660, 4, [255, 217, 138]);
  drawText(cv, 'LIGHT THE LANTERN', W / 2, 410, 4, [42, 22, 8], 'center');
  drawText(cv, 'TIMED + COUNTED - KEYS OPEN THE EXIT - MAP FILLS AS YOU GO', W / 2, 492, 2, [255, 233, 184], 'center');
  drawText(cv, 'ARROWS OR WASD TO WALK - CLICK A CORRIDOR TO PATHFIND', W / 2, 530, 2, [201, 180, 138], 'center');
  drawText(cv, 'P PAUSE - R RESTART - M MUTE', W / 2, 562, 2, [201, 180, 138], 'center');
  return cv;
}
function sceneDepth3(): Canvas {
  const cv = new Canvas(); cv.backdrop();
  const sc = buildScene({ cols: 37, rows: 27, seed: 90210 + 7919, keys: 3, exploredFrac: 0.8, playerAt: 0.66, keysTaken: 2, sentries: [[27, 7], [9, 19], [31, 21]] });
  drawMazeArea(cv, sc, 24, 66, 880, 624);
  drawLedger(cv, sc, 936, 66, 320, { depth: '3 OF 3', time: '6:12.8', moves: '341', keys: '2 / 3', stars: '17', score: '4925', oilFrac: 0.24 });
  hudStrip(cv, 'DEPTH III - THE EMBER HEART', 'TIME 6:12.8  MOVES 341  KEYS 2/3');
  cv.rect(240, 632, 560, 52, [12, 7, 26], 0.9);
  drawText(cv, 'OIL LOW - A SENTRY HUNTS NEARBY!', 520, 648, 3, [255, 200, 140], 'center');
  return cv;
}
function sceneVictory(): Canvas {
  const cv = new Canvas(); cv.backdrop();
  const sc = buildScene({ cols: 31, rows: 23, seed: 40713 + 7919, keys: 3, exploredFrac: 1, playerAt: 0.97, keysTaken: 3, sentries: [] });
  drawMazeArea(cv, sc, 24, 66, 880, 624);
  drawLedger(cv, sc, 936, 66, 320, { depth: '3 OF 3', time: '8:04.6', moves: '428', keys: '3 / 3', stars: '21', score: '7640', oilFrac: 0.41 });
  hudStrip(cv, 'THE GATE IS OPEN', 'TIME 8:04.6  MOVES 428  KEYS 3/3');
  cv.rect(150, 240, 620, 250, [12, 7, 26], 0.92);
  cv.rect(150, 240, 620, 3, GOLD); cv.rect(150, 487, 620, 3, GOLD);
  drawText(cv, 'YOU FOUND THE WAY OUT', 460, 272, 4, GOLD, 'center');
  drawText(cv, 'TOTAL TIME 8:04.6 - MOVES 428', 460, 340, 3, CREAM, 'center');
  drawText(cv, 'STAR SHARDS 21 - SCORE 7640', 460, 382, 3, CREAM, 'center');
  drawText(cv, '* * * LANTERN SAINT', 460, 424, 3, [255, 233, 138], 'center');
  return cv;
}

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'screenshots');
mkdirSync(outDir, { recursive: true });
const shots: Array<[string, Canvas]> = [
  ['01-emberdeep-depth1.png', sceneCover()],
  ['02-emberdeep-menu.png', sceneMenu()],
  ['03-emberdeep-depth3.png', sceneDepth3()],
  ['04-emberdeep-victory.png', sceneVictory()],
];
for (const [name, cv] of shots) {
  const png = encodePng(cv);
  writeFileSync(join(outDir, name), png);
  console.log(name, png.length, 'bytes', W + 'x' + H);
}
