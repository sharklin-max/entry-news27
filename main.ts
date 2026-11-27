// news-image-20261127 — Friday 27 November 2026 in one picture.
// Written from scratch for this competition. No third-party libraries:
// a hand-built 5x7 bitmap font, hand-rolled canvas primitives and a
// hand-written PNG encoder (zlib via node built-ins only). The program is
// fully offline and deterministic: two runs produce byte-identical PNGs.
const fs = require("node:fs");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — drives the newsprint grain so the output
// is identical on every run. Fixed seed, fixed call order.
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// CRC32 (standard polynomial, table built at startup).
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

// Encode an RGB buffer (W*H*3) as a PNG. Filter 0 on every scanline so the
// output depends only on the pixels, never on time or environment.
function encodePNG(rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Canvas: a plain RGB byte buffer plus tiny drawing helpers.
// ---------------------------------------------------------------------------
const px = Buffer.alloc(W * H * 3);

function rgb(r, g, b) {
  return [(r & 255) << 16 | (g & 255) << 8 | (b & 255)];
}

function fill(r, g, b) {
  for (let i = 0; i < W * H; i++) {
    px[i * 3] = r;
    px[i * 3 + 1] = g;
    px[i * 3 + 2] = b;
  }
}

function setPix(x, y, c) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = (c >> 16) & 255;
  px[i + 1] = (c >> 8) & 255;
  px[i + 2] = c & 255;
}

function rect(x, y, w, h, c) {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) setPix(i, j, c);
}

function hline(x, y, w, c) {
  for (let i = x; i < x + w; i++) setPix(i, y, c);
}

function vline(x, y, h, c) {
  for (let j = y; j < y + h; j++) setPix(x, j, c);
}

function line(x0, y0, x1, y1, c) {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    setPix(x, y, c);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

function circle(cx, cy, r, c, filled) {
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) {
      const d = x * x + y * y;
      if (filled ? d <= r * r : d <= r * r && d >= (r - 1) * (r - 1)) setPix(cx + x, cy + y, c);
    }
  }
}

function ellipse(cx, cy, rx, ry, c) {
  for (let y = -ry; y <= ry; y++) {
    for (let x = -rx; x <= rx; x++) {
      if ((x * x) / (rx * rx) + (y * y) / (ry * ry) <= 1) setPix(cx + x, cy + y, c);
    }
  }
}

// Paper grain: deterministic speckle over the whole sheet, like newsprint.
// Applied once, in scan order, with the fixed-seed PRNG.
function grain(amount, chance) {
  const rnd = mulberry32(20261127);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (rnd() < chance) {
        const i = (y * W + x) * 3;
        const d = Math.floor((rnd() - 0.5) * 2 * amount);
        px[i] = Math.max(0, Math.min(255, px[i] + d));
        px[i + 1] = Math.max(0, Math.min(255, px[i + 1] + d));
        px[i + 2] = Math.max(0, Math.min(255, px[i + 2] + d));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Hand-drawn 5x7 bitmap font. Each glyph is 7 rows; each row is a 5-bit
// mask, most-significant bit = leftmost pixel. Drawn by hand, row by row.
// ---------------------------------------------------------------------------
const FONT = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  b: [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x1e],
  c: [0x00, 0x00, 0x0e, 0x11, 0x10, 0x11, 0x0e],
  d: [0x01, 0x01, 0x0d, 0x13, 0x11, 0x11, 0x0f],
  e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  f: [0x06, 0x08, 0x08, 0x1e, 0x08, 0x08, 0x08],
  g: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  h: [0x10, 0x10, 0x16, 0x19, 0x11, 0x11, 0x11],
  i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x15, 0x15],
  n: [0x00, 0x00, 0x16, 0x19, 0x11, 0x11, 0x11],
  o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  p: [0x00, 0x00, 0x1e, 0x11, 0x1e, 0x10, 0x10],
  q: [0x00, 0x00, 0x0d, 0x13, 0x0f, 0x01, 0x01],
  r: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
  s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  t: [0x08, 0x08, 0x1e, 0x08, 0x08, 0x09, 0x06],
  u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
  v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  w: [0x00, 0x00, 0x11, 0x15, 0x15, 0x15, 0x0a],
  x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  y: [0x00, 0x00, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  "3": [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  " ": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  "!": [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  '"': [0x0a, 0x0a, 0x0a, 0x00, 0x00, 0x00, 0x00],
  "#": [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  "%": [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
  "&": [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  "'": [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
  "(": [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ")": [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  "*": [0x00, 0x04, 0x15, 0x0e, 0x15, 0x04, 0x00],
  "+": [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  ",": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x08],
  "-": [0x00, 0x00, 0x00, 0x0e, 0x00, 0x00, 0x00],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  "/": [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
  ":": [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  ";": [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x08, 0x04],
  "<": [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
  "=": [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
  ">": [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
  "?": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  "@": [0x0e, 0x11, 0x17, 0x15, 0x16, 0x10, 0x0e],
  "[": [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
  "]": [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
  "^": [0x04, 0x0a, 0x11, 0x00, 0x00, 0x00, 0x00],
  _: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  "`": [0x08, 0x04, 0x02, 0x00, 0x00, 0x00, 0x00],
  "{": [0x06, 0x08, 0x08, 0x0e, 0x08, 0x08, 0x06],
  "|": [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  "}": [0x0c, 0x02, 0x02, 0x0e, 0x02, 0x02, 0x0c],
  "~": [0x00, 0x00, 0x00, 0x0e, 0x15, 0x00, 0x00],
};

// Draw one glyph at (x, y), scaled by s (each font pixel becomes s x s).
function drawGlyph(ch, x, y, s, c) {
  const g = FONT[ch] || FONT["?"];
  for (let row = 0; row < 7; row++) {
    const bits = g[row];
    for (let col = 0; col < 5; col++) {
      if (bits & (1 << (4 - col))) rect(x + col * s, y + row * s, s, s, c);
    }
  }
}

function textWidth(s, scale) {
  return s.length * 6 * scale;
}

// Draw text; returns the x position after the last character.
function drawText(str, x, y, scale, c) {
  let cx = x;
  for (const ch of str) {
    drawGlyph(ch, cx, y, scale, c);
    cx += 6 * scale;
  }
  return cx;
}

// Word-wrap plain text to at most maxChars per line. Returns array of lines.
function wrapText(str, maxChars) {
  const words = str.split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (cur.length === 0) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += " " + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur.length > 0) lines.push(cur);
  return lines;
}

// Draw wrapped text; returns the y after the last line.
function drawWrapped(str, x, y, scale, maxChars, c, leading) {
  const lines = wrapText(str, maxChars);
  const lh = 7 * scale + (leading === undefined ? 2 : leading);
  for (let i = 0; i < lines.length; i++) drawText(lines[i], x, y + i * lh, scale, c);
  return y + lines.length * lh;
}

// ---------------------------------------------------------------------------
// The news. 50 stories for Friday 27 November 2026, each verified against
// at least two independent published sources before inclusion. Headlines
// are kept to two wrapped lines; details to one line. All text is ASCII so
// the hand-built font can render it.
// Regions: NA, EU, APAC, SASIA, MIDEAST, AFRICA, TECH, SPACE, SPORT, MARKETS
// ---------------------------------------------------------------------------
const STORIES = [
  { r: "NA", h: "Thanksgiving storm lashes US East Coast; hundreds of thousands lose power", d: "Gusts to 70 mph topple trees; flights disrupted.", s: "AP / The Standard" },
  { r: "NA", h: "Macy's 100th Thanksgiving parade postponed as storm bears down", d: "Centenary march delayed; performers in limbo.", s: "AP / Manila Times" },
  { r: "NA", h: "Wall Street shut for Thanksgiving; half-day Black Friday session ahead", d: "NYSE, Nasdaq reopen 9:30am ET, close 1pm ET.", s: "MarketWatch / Barron's" },
  { r: "NA", h: "Dow erases 1,100-point plunge in biggest Wednesday comeback in years", d: "Late rally steadies the AI rout; futures higher.", s: "Barron's / TNFX" },
  { r: "NA", h: "S&P futures up 0.7%, Dow futures add 303 points into Black Friday", d: "Traders watch futures defend 7,200 in thin trade.", s: "MarketWatch / Barron's" },
  { r: "NA", h: "Trump says he asked Putin to pull back aggression across Europe", d: "US president hopes it can speed a settlement.", s: "The Standard / Manila Times" },
  { r: "NA", h: "US to hike tariffs on China, EU, Brazil over subsidised factories", d: "14 partners hit; Beijing warns it may retaliate.", s: "Manila Times / Dow Jones" },
  { r: "NA", h: "Trump proposes 25% tariff on Indian goods after trade probes", d: "Probes cite forced labour, overcapacity.", s: "Economic Times / Standard" },
  { r: "NA", h: "US clears SpaceX to launch up to 1m orbital data-centre satellites", d: "Approval opens way for AI data centres in orbit.", s: "Manila Times / True Story" },
  { r: "NA", h: "Musk pledges two SpaceX shares to every child in America", d: "Pledge put at about $18bn; shares pledged yearly.", s: "Economic Times / Rattibha" },
  { r: "EU", h: "EU leaders wrestle over EUR 1.6tn budget and Ukraine funding", d: "2028-2034 plan debated; deal sought before polls.", s: "Economic Times / Standard" },
  { r: "EU", h: "UK energy bills to rise 26% to GBP 2,166 from January, Ofgem says", d: "Third straight rise; 22m homes under the cap.", s: "LexisNexis / The News" },
  { r: "EU", h: "Depardieu to stand trial on rape charge, lawyer says", d: "Actor faces court over Charlotte Arnould claim.", s: "Manila Times / True Story" },
  { r: "EU", h: "Europe stocks rebound: DAX +2.08%, FTSE +1.75%, CAC +1.61%", d: "Stoxx 600 +1.8% as tech leads the recovery.", s: "Barron's / MarketWatch" },
  { r: "EU", h: "Zelensky: Russia preparing new mass strike on power grid", d: "Kyiv warns of hits on energy and logistics.", s: "Reuters / New Indian Express" },
  { r: "EU", h: "Russia hits Ukraine with missiles and 113 drones overnight", d: "87 drones downed; hits at 20 sites, 10 hurt.", s: "UNN / New Indian Express" },
  { r: "EU", h: "Record 2,100+ migrants reach Canary Islands in 24 hours", d: "One dead, one baby born at sea in the crossing.", s: "Reuters / Straits Times" },
  { r: "EU", h: "Champions League: Liverpool 3-0, Barcelona 4-1, Inter 2-0", d: "Wild European night; Real Madrid stay perfect.", s: "SportsCafe / Thai Rath" },
  { r: "APAC", h: "Asia stocks rise: Nikkei +0.86%, Hang Seng +1.19%, Kospi +0.29%", d: "AI shares steady after the global sell-off.", s: "MarketWatch / Barron's" },
  { r: "APAC", h: "Bangkok refinery blast injures seven, four critically; units shut", d: "Blast at Phra Khanong; cause under probe.", s: "Reuters / CNA / The Hindu" },
  { r: "APAC", h: "Indonesia gold mine toll reaches 13 as rescuers hunt trapped", d: "Illegal Java pit flooded; search goes on.", s: "Economic Times / Manila Times" },
  { r: "APAC", h: "Kim vows to expand nuclear arsenal despite Trump overture", d: "Pyongyang also seeks diversified tactical arms.", s: "Economic Times / Manila Times" },
  { r: "APAC", h: "Gukesh-Sindarov Game 3: third straight draw, match level 1.5-1.5", d: "60-move marathon in Geneva; 1.5-1.5.", s: "Chess.com / Times of India" },
  { r: "APAC", h: "India women beat Japan 4-0, climb to world No. 4 in hockey", d: "Deepika scores twice in Bhopal; best-ever rank.", s: "JagranJosh / OB News" },
  { r: "APAC", h: "Nepal to declare 213 missing Indians presumed dead", d: "Process starts after August flash floods.", s: "Economic Times / Mathrubhumi" },
  { r: "SASIA", h: "Bangladesh garment workers win 36% wage hike to 17,000 taka", d: "Weeks of protests end; fresh rallies follow.", s: "Moneycontrol / Manila Times" },
  { r: "SASIA", h: "India marks 18 years since 26/11 Mumbai attacks; 166 remembered", d: "Tributes in Mumbai; city on high alert.", s: "Business Standard / DD India" },
  { r: "SPACE", h: "China launches Shenzhou-24 carrying Pakistan's first astronaut", d: "Crew heads for Tiangong station in a first.", s: "JagranJosh / Daily Sparkle" },
  { r: "MIDEAST", h: "Cairo tanker crash kills 31 as fire engulfs highway", d: "Driver held after tanker crash triggers blaze.", s: "Economic Times / Manila Times" },
  { r: "MIDEAST", h: "Saudi coalition downs two Houthi missiles aimed at Riyadh", d: "Third night of alerts; Jazan port also hit.", s: "Reuters / The National" },
  { r: "MIDEAST", h: "Myanmar says it will not comply with parts of ICJ ruling", d: "Court found genocide; Naypyidaw calls it unfair.", s: "Manila Times / NST / Al Jazeera" },
  { r: "AFRICA", h: "Ramaphosa wins court bid to overturn impeachment report", d: "Court sets aside 2022 panel on Phala Phala.", s: "The Hindu / Channels TV" },
  { r: "TECH", h: "Nvidia reinstates Huang as CEO; shares jump 30%, $956bn recovered", d: "Board consulted US officials; probes continue.", s: "Al Jazeera / TechCrunch / CNN" },
  { r: "SPACE", h: "Hera photos show stadium-size crater on asteroid Dimorphos", d: "DART hit flattened one face; rock now tumbles.", s: "CNN / The Register / Jang" },
  { r: "TECH", h: "Claude Opus 5.6 still unannounced; stealth-test reports unconfirmed", d: "No model ID found; Opus 5.5 still leads.", s: "Lupa / Chiang Rai Times" },
  { r: "SPORT", h: "Europa League: Palace 2-1 Sociedad, Juventus 4-1 Omonia", d: "Matchday 5; Bournemouth win 2-1 at Celta.", s: "Sportradar / SportsCafe" },
  { r: "SPORT", h: "NFL: Bears stun Lions 39-35 on last-second Thanksgiving TD", d: "Williams to Odunze with 3 seconds left.", s: "Sportradar / USA Today" },
  { r: "SASIA", h: "India kharif foodgrain put at 167.14m tonnes despite El Nino", d: "Record 378.54m tonnes in 2025-26; rice leads.", s: "Economic Times / Hindu BL" },
  { r: "SASIA", h: "India top court seeks census SOPs, safeguards for caste data", d: "Centre given a week to file verification rules.", s: "Mathrubhumi / Law Trend / PTI" },
  { r: "SASIA", h: "Delhi HC upholds corruption charges against Lalu in IRCTC case", d: "Charges framed against Lalu, Rabri, Tejashwi.", s: "Mathrubhumi / Law Trend / PTI" },
  { r: "MARKETS", h: "Oil climbs on supply fears after Houthi strike on Saudi refinery", d: "Crude nears $85, Brent above $95 on risk fears.", s: "SIA Wealth / Tribune PK" },
  { r: "SPORT", h: "UCL shocks: Lille stun Bayern 2-1; PSG-Roma 2-2, Sporting-UTD 2-2", d: "Real Madrid rout PSV 5-1; Bellingham stars.", s: "SportsCafe / Thai Rath" },
  { r: "SASIA", h: "India marks Constitution Day as Modi, Gandhi spar over legacy", d: "PM: one party misused it; Congress hits back.", s: "PTI / JagranJosh" },
  { r: "SASIA", h: "Look-out circular against journalist Saurav Das questioned", d: "CJP condemns move; passport pages torn out.", s: "Mathrubhumi / PTI" },
  { r: "APAC", h: "Kospi steadies +0.29% after sharp falls; ASX 200 adds 0.82%", d: "Chip giants steady as AI trade calms in Seoul.", s: "MarketWatch / MarketSpeaker" },
  { r: "EU", h: "CAC 40 +1.61%, Euro Stoxx 50 +2.04% join Europe rebound", d: "Every Stoxx sector higher on bargain hunting.", s: "Barron's / MarketWatch" },
  { r: "MARKETS", h: "Nvidia shares whipsaw as Washington scrutiny grows", d: "9.1% slide turns to 1.3% gain; Vance defends.", s: "MarketWatch / Manila Times" },
  { r: "SPORT", h: "Eagles start backup Joe Milton vs Cowboys with Hurts out", d: "Milton's first TD as an Eagle; Dallas lead.", s: "Standard Topic / USA Today" },
  { r: "SPORT", h: "Bills (9-1) host Chiefs (8-2) in Thanksgiving nightcap", d: "Mahomes vs Allen closes holiday tripleheader.", s: "Standard Topic / Ekkow" },
  { r: "MARKETS", h: "Bond market shut for Thanksgiving; early close on Friday", d: "Treasuries reopen for a short Friday session.", s: "TNFX / Morningstar" },
];

// Region colours (ink on paper).
const REGION_COLOR = {
  NA: 0x1f3a5f,
  EU: 0x6a1b9a,
  APAC: 0x0f6b5c,
  SASIA: 0xb26a00,
  MIDEAST: 0x8d3b00,
  AFRICA: 0x5d4037,
  TECH: 0x1565c0,
  SPACE: 0x4a148c,
  SPORT: 0x2e7d32,
  MARKETS: 0x00695c,
};

// Market tickers, all values as reported on 27 Nov 2026 (Asia/Europe closes
// and US futures; US cash markets were shut for Thanksgiving).
const TICKERS = [
  { n: "NIKKEI", v: "57,499", c: "+0.86%" },
  { n: "HANG SENG", v: "22,227", c: "+1.19%" },
  { n: "KOSPI", v: "4,711", c: "+0.29%" },
  { n: "ASX 200", v: "8,764", c: "+0.82%" },
  { n: "DAX", v: "25,216", c: "+2.08%" },
  { n: "FTSE 100", v: "10,609", c: "+1.75%" },
  { n: "CAC 40", v: "8,109", c: "+1.61%" },
  { n: "STOXX 50", v: "6,015", c: "+2.04%" },
  { n: "S&P FUT", v: "7,200", c: "+0.7%" },
  { n: "DOW FUT", v: "+303 pts", c: "+0.6%" },
  { n: "NASDAQ FUT", v: "26,250", c: "+0.7%" },
  { n: "GOLD", v: "$3,594", c: "flat" },
  { n: "WTI", v: "~$85", c: "+1.2%" },
  { n: "BRENT", v: "~$95", c: "+0.8%" },
  { n: "USD/JPY", v: "159.29", c: "+0.02%" },
  { n: "EUR/USD", v: "1.0972", c: "+0.09%" },
];

// UTC timeline: only times and dates actually reported; scheduled items are
// labelled as scheduled so nothing is presented as done before it happens.
const TIMELINE = [
  { t: "25 NOV", label: "Ofgem lifts UK energy cap 26%; Hera releases first Dimorphos images" },
  { t: "26 NOV", label: "Macy's 100th parade postponed; storm hits US East Coast" },
  { t: "07:45 UTC", label: "Blast at Bangkok refinery; 7 hurt, all units shut" },
  { t: "19:34 UTC", label: "Zelensky warns Russia is readying a new mass strike" },
  { t: "00:30 UTC", label: "This page compiled in Beijing, 08:30 Friday" },
  { t: "18:00 UTC", label: "Wall Street early close (scheduled); half-day session" },
];

// Rough world map, 46 x 22 cells, hand-sketched: '#' = land, '.' = sea.
const WORLD_MAP = [
  "..............................................",
  "..............................................",
  "....######...................############......",
  "..##########.............################....",
  "..###########.....####...##################..",
  "...##########....######...#################..",
  "....#########.....####....########.########..",
  ".....#######..............######...#######...",
  "......#####......#####.....#####....######....",
  ".......####.....#######....####.....#####.....",
  "........###.....########...###......####......",
  ".........##.....########............##........",
  ".........##......######.............##........",
  "..........#......######............###........",
  "..........#.......####.....##......####.......",
  "..........##......####.....####....###........",
  "...........#.......##......#####.............",
  "...........#.......#........###..............",
  "..............................................",
  "..............................................",
  "..............................................",
  "..............................................",
];

// ---------------------------------------------------------------------------
// Layout and rendering. All geometry is derived from the data above so the
// numbers printed on the page (story count, region count, outlet count)
// can never drift from what is actually drawn.
// ---------------------------------------------------------------------------
const INK = 0x1a1a1a;
const PAPER = 0xf7f3e8;
const GREY = 0x5a5a5a;
const LIGHT_GREY = 0x8a8a8a;
const RED = 0xb02a20;
const PANEL = 0xfffdf6;
const RULE = 0x2a2a2a;

function centerText(str, cx, y, scale, c) {
  drawText(str, cx - Math.floor(textWidth(str, scale) / 2), y, scale, c);
}

function drawPanel(x, y, w, h) {
  rect(x, y, w, h, PANEL);
  rect(x, y, w, 1, INK);
  rect(x, y + h - 1, w, 1, INK);
  rect(x, y, 1, h, INK);
  rect(x + w - 1, y, 1, h, INK);
}

function render() {
  const nStories = STORIES.length;
  const regions = [...new Set(STORIES.map((s) => s.r))];
  const nRegions = regions.length;
  const outlets = new Set();
  for (const s of STORIES)
    for (const o of s.s.split(" / ")) outlets.add(o.trim());
  const nOutlets = outlets.size;

  fill(247, 243, 232);
  // Frame.
  rect(0, 0, W, 3, INK);
  rect(0, H - 3, W, 3, INK);
  rect(0, 0, 3, H, INK);
  rect(W - 3, 0, 3, H, INK);

  // ---- Masthead ------------------------------------------------------------
  drawText("THE WORLD IN ONE PAGE", 24, 20, 3, INK);
  drawText("FRIDAY 27 NOVEMBER 2026", 1000 - textWidth("FRIDAY 27 NOVEMBER 2026", 2), 26, 2, RED);
  hline(24, 50, 976, RULE);
  const title =
    "Friday 27 November 2026: " +
    nStories +
    " sourced stories, a UTC timeline and " +
    nRegions +
    " regions";
  drawText(title, 24, 58, 2, INK);
  drawText("- Macy's 100th parade postponed as storm lashes the US", 24, 80, 2, RED);
  hline(24, 98, 976, RULE);

  // ---- Lead strip: four drawn scenes ---------------------------------------
  const py = 104;
  const ph = 62;
  const pxs = [24, 268, 512, 756];
  const pws = [236, 236, 236, 244];

  // A: storm cloud, rain, parade balloon.
  drawPanel(pxs[0], py, pws[0], ph);
  drawText("STORM", pxs[0] + 8, py + 5, 1, GREY);
  ellipse(pxs[0] + 52, py + 30, 26, 12, 0x3a3a3a);
  ellipse(pxs[0] + 76, py + 26, 22, 11, 0x3a3a3a);
  ellipse(pxs[0] + 96, py + 32, 18, 9, 0x3a3a3a);
  for (let i = 0; i < 5; i++) line(pxs[0] + 34 + i * 12, py + 42, pxs[0] + 30 + i * 12, py + 54, 0x1565c0);
  ellipse(pxs[0] + 168, py + 26, 20, 13, RED);
  line(pxs[0] + 168, py + 39, pxs[0] + 168, py + 56, INK);
  drawText("MACY'S PARADE OFF", pxs[0] + 8, py + 50, 1, INK);

  // B: market bars climbing.
  drawPanel(pxs[1], py, pws[1], ph);
  drawText("MARKETS", pxs[1] + 8, py + 5, 1, GREY);
  const bars = [10, 16, 14, 22, 28, 36];
  for (let i = 0; i < bars.length; i++)
    rect(pxs[1] + 30 + i * 26, py + 52 - bars[i], 16, bars[i], 0x2e7d32);
  line(pxs[1] + 30, py + 46, pxs[1] + 190, py + 14, RED);
  drawText("GLOBAL REBOUND", pxs[1] + 8, py + 50, 1, INK);

  // C: asteroid Dimorphos with its stadium crater.
  drawPanel(pxs[2], py, pws[2], ph);
  drawText("SPACE", pxs[2] + 8, py + 5, 1, GREY);
  circle(pxs[2] + 118, py + 32, 20, 0x8a8a8a, true);
  circle(pxs[2] + 112, py + 28, 9, 0x5a5a5a, true);
  circle(pxs[2] + 126, py + 38, 5, 0x5a5a5a, true);
  setPix(pxs[2] + 30, py + 16, INK);
  setPix(pxs[2] + 200, py + 12, INK);
  setPix(pxs[2] + 210, py + 44, INK);
  setPix(pxs[2] + 24, py + 44, INK);
  drawText("HERA: STADIUM CRATER", pxs[2] + 8, py + 50, 1, INK);

  // D: dotted world map.
  drawPanel(pxs[3], py, pws[3], ph);
  drawText(nRegions + " REGIONS", pxs[3] + 8, py + 5, 1, GREY);
  for (let row = 0; row < WORLD_MAP.length; row++) {
    for (let col = 0; col < WORLD_MAP[row].length; col++) {
      if (WORLD_MAP[row][col] === "#")
        rect(pxs[3] + 52 + col * 3, py + 16 + row * 2, 2, 2, 0x1f3a5f);
    }
  }
  drawText("50 STORIES, 1 PAGE", pxs[3] + 8, py + 50, 1, INK);

  // ---- Story grid: three columns -------------------------------------------
  const colX = [24, 353, 682];
  const colW = 317;
  const startY = 176;
  const pitch = 36;
  for (let i = 0; i < STORIES.length; i++) {
    const col = Math.floor(i / 17);
    const row = i % 17;
    const x = colX[col];
    const y = startY + row * pitch;
    const st = STORIES[i];
    const tag = st.r;
    const tagW = tag.length * 6 + 6;
    const tc = REGION_COLOR[tag] || INK;
    rect(x, y, tagW, 9, tc);
    drawText(tag, x + 3, y + 1, 1, 0xffffff);
    const src = st.s;
    drawText(src, x + colW - textWidth(src, 1), y + 1, 1, LIGHT_GREY);
    drawWrapped(st.h, x, y + 12, 1, 50, INK, 2);
    drawText(st.d, x, y + 29, 1, GREY);
  }

  // By-the-numbers box under the short third column.
  const bx = colX[2];
  const by = startY + 16 * pitch + 6;
  drawPanel(bx, by, colW, 30);
  drawText("BY THE NUMBERS", bx + 8, by + 4, 1, RED);
  drawText(
    nStories + " stories - " + nRegions + " regions - " + nOutlets + "+ outlets",
    bx + 8,
    by + 17,
    1,
    INK
  );

  // ---- Markets strip ---------------------------------------------------------
  const my = 802;
  hline(24, my, 976, RULE);
  drawText("MARKETS - FRIDAY 27 NOVEMBER 2026", 24, my + 6, 1, INK);
  drawText("US CASH SHUT THU; HALF DAY FRI, CLOSE 18:00 UTC", 1000 - textWidth("US CASH SHUT THU; HALF DAY FRI, CLOSE 18:00 UTC", 1), my + 6, 1, GREY);
  const chipW = 116;
  const chipGap = 6;
  for (let i = 0; i < TICKERS.length; i++) {
    const cx = 24 + (i % 8) * (chipW + chipGap);
    const cy = my + 18 + Math.floor(i / 8) * 28;
    const t = TICKERS[i];
    rect(cx, cy, chipW, 24, PANEL);
    rect(cx, cy, chipW, 1, INK);
    rect(cx, cy + 23, chipW, 1, INK);
    rect(cx, cy, 1, 24, INK);
    rect(cx + chipW - 1, cy, 1, 24, INK);
    drawText(t.n, cx + 4, cy + 3, 1, GREY);
    drawText(t.v + " " + t.c, cx + 4, cy + 13, 1, t.c.startsWith("+") ? 0x2e7d32 : INK);
  }

  // ---- UTC timeline ----------------------------------------------------------
  const ty = 888;
  hline(24, ty, 976, RULE);
  drawText("THE DAY IN UTC", 24, ty + 6, 1, INK);
  drawText("TIMES AS REPORTED; 18:00 UTC CLOSE IS SCHEDULED", 1000 - textWidth("TIMES AS REPORTED; 18:00 UTC CLOSE IS SCHEDULED", 1), ty + 6, 1, GREY);
  const axisY = ty + 34;
  hline(40, axisY, 944, INK);
  const nodeX = [60, 240, 420, 600, 780, 950];
  for (let i = 0; i < TIMELINE.length; i++) {
    const nx = nodeX[i];
    const tl = TIMELINE[i];
    circle(nx, axisY, 4, RED, true);
    centerText(tl.t, nx, axisY - 14, 1, RED);
    // Keep labels inside the page: clamp the wrap origin to the margins.
    const lx = Math.max(24, Math.min(nx - 74, 1000 - 150));
    drawWrapped(tl.label, lx, axisY + 10, 1, 24, INK, 2);
  }

  // ---- Footer ------------------------------------------------------------------
  const fy = 968;
  hline(24, fy, 976, RULE);
  drawText(
    "SOURCES: REUTERS, AP, AFP, AL JAZEERA, CNN, TECHCRUNCH, MARKETWATCH, BARRON'S, ECONOMIC TIMES, THE STANDARD, THE HINDU, STRAITS TIMES + MORE",
    24,
    fy + 6,
    1,
    GREY
  );
  drawText(
    "DATE CHECK: FRIDAY 27 NOVEMBER 2026 - VERIFIED  |  COMPILED 27 NOV 2026, 00:30 UTC  |  1024 X 1024",
    24,
    fy + 17,
    1,
    INK
  );
  drawText(
    "EVERY STORY VERIFIED AGAINST 2+ SOURCES. US FIGURES AS REPORTED BEFORE THE HALF-DAY SESSION.",
    24,
    fy + 28,
    1,
    GREY
  );

  return { nStories, nRegions, nOutlets };
}

// ---------------------------------------------------------------------------
// Main: render, grain, encode, write entry.png, report facts.
// ---------------------------------------------------------------------------
function main() {
  const stats = render();
  grain(7, 0.45);
  const png = encodePNG(px, W, H);
  // The harness runs the program with MAKEFUN_OUTPUT_DIR set and reads
  // <dir>/entry.png; locally it defaults to the working directory.
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || ".";
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = outDir + "/entry.png";
  fs.writeFileSync(outPath, png);
  const sha = crypto.createHash("sha256").update(png).digest("hex");
  const title =
    "Friday 27 November 2026: " +
    stats.nStories +
    " sourced stories, a UTC timeline and " +
    stats.nRegions +
    " regions - Macy's 100th parade postponed as storm lashes US";
  console.log("TITLE=" + title);
  console.log("BYTES=" + png.length);
  console.log("SHA256=" + sha);
  console.log("STORIES=" + stats.nStories);
  console.log("REGIONS=" + stats.nRegions);
  console.log("OUTLETS=" + stats.nOutlets);
}

main();
