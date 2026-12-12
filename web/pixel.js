// Pixel artwork for the landing page: sprites as inline SVG, scenes painted on small canvases and scaled up.
// Everything is drawn from code with a fixed seed, so every load (and every screenshot) looks the same.

const sprites = {
  tag: { c: { a: '#7a5af8', w: '#fff' }, r: [
    '....aaaaaaaaa', '...aaaaaaaaaa', '..aaaaaaaaaaa', '.aa..aaaaaaaa', 'aaa..aawaawaa',
    'aaaaaaawaawaa', '.aaaaaaaaaaaa', '..aaaaaaaaaaa', '...aaaaaaaaaa', '....aaaaaaaaa'] },
  lens: { c: { a: '#356df5', b: '#1f47c4', w: '#fff' }, r: [
    '...aaaaa....', '..aaaaaaa...', '.aaaaaaaaa..', '.aawaaawaa..', '.aawaaawaa..', '.aaaaaaaaa..',
    '..aaaaaaa...', '...aaaaabb..', '.......bbb..', '........bbb.', '.........bb.'] },
  seal: { c: { a: '#ff7a1a', w: '#fff' }, r: [
    '..a.aaaa.a..', '.aaaaaaaaaa.', 'aaaaaaaaaaaa', '.aaaaaaaaaa.', 'aaawaaaawaaa',
    'aaawaaaawaaa', '.aaaaaaaaaa.', 'aaaaaaaaaaaa', '.aaaaaaaaaa.', '..a.aaaa.a..'] },
  candle: { c: { a: '#17b26a', w: '#fff' }, r: [
    '...a....', '...a....', '.aaaaaa.', '.aaaaaa.', '.awaawa.', '.awaawa.', '.aaaaaa.',
    '.aaaaaa.', '.aaaaaa.', '.aaaaaa.', '...a....', '...a....'] },
  coin: { c: { a: '#d98613', b: '#f7b52c', w: '#fff' }, r: [
    '...aaaa...', '.aabbbbaa.', '.abbbbbba.', 'abbwbbwbba', 'abbwbbwbba',
    'abbbbbbbba', 'abbbbbbbba', '.abbbbbba.', '.aabbbbaa.', '...aaaa...'] },
  stop: { c: { a: '#ff4f9a', w: '#fff' }, r: [
    '...aaaa...', '..aaaaaa..', '.aaaaaaaa.', 'aawaaaawaa', 'aawaaaawaa',
    'aaaaaaaaaa', 'aaawwwwaaa', '.aaaaaaaa.', '..aaaaaa..', '...aaaa...'] },
  receipt: { c: { k: '#e8b98f', p: '#fffaf0', l: '#9db3ff', s: '#ff8fb8', y: '#ffe48a' }, r: [
    'kkkkkkkkkkkk', 'kppppppppppk', 'kpllllllyypk', 'kppppppppppk', 'kplllllppppk', 'kppppppppppk',
    'kpllllppsspk', 'kppppppssssk', 'kpllllppsspk', 'kppppppppppk', 'kpkpkpkpkpkk', 'k.k.k.k.k.k.'] },
  chart: { c: { f: '#7dd3fc', s: '#eefbff', g: '#17b26a', r: '#ff5d8f', k: '#c4b5fd', y: '#ffe48a' }, r: [
    'ffffffffffffff', 'fssssssssssssf', 'fssssssssgsssf', 'fsssrssssgsssf', 'fsssrsssgggssf', 'fssrrrssgggssf',
    'fssrrrsssgsssf', 'fsssrssssssssf', 'fssssssssssssf', 'ffffffffffffff', '.....kkkk.....', '...yyyyyyyy...'] },
  plug: { c: { v: '#f7a8d4', d: '#e57fb8', w: '#fff5fb', k: '#3b2a4a', g: '#8ef05b', y: '#ffe066', c: '#b6f03c' }, r: [
    '.vvvvvvvvvvvvvvvvvv....', 'vvwwwwwwwwwwwwwwwwvv...', 'vwkkkkkkkkkkkkkkkkwv...', 'vwkggkkkkkkkkkkkkkwv...',
    'vwkkggkkkkkkkkkkkkwv...', 'vwkggkkyyyykkkkkkkwv...', 'vwkkkkkkkkkkkkkkkkwv...', 'vwkkkkkkkkkkkkkkkkwv...',
    'vvwwwwwwwwwwwwwwwwvv...', '.vvvvvvvvvvvvvvvvvvd...', '.......dddd.......cc...', '.....dddddddd....c.c...',
    '................c...c..', '.ccc............c...c..', 'c...c..........c.....c.', 'c....cccccccccc......c.',
    '.c...................c.', '..cc................cc.'] },
  pencil: { c: { y: '#ffd84a', p: '#ff9ac6', k: '#3b3b44', t: '#f3d3a8' }, r: [
    '.....pp', '....yyp', '...yyy.', '..yyy..', '.tyy...', 'kt.....'] },
  boat: { c: { s: '#fbf3dc', m: '#e6dcc3', h: '#ffc6dc', d: '#ff9ec4' }, r: [
    '.......m.......', '......sms......', '.....ssmss.....', '.....ssmss.....', '....sssmsss....', '....sssmsss....',
    '...ssssmssss...', '...ssssmssss...', '..sssssmsssss..', '..sssssmsssss..', '.......m.......', 'hhhhhhhhhhhhhhh', '.hhhhhhhhhhhhh.', '..ddddddddddd..'] },
};

export const spriteNames = Object.keys(sprites);

export function sprite(name, { mono = null, title = '' } = {}) {
  const def = sprites[name];
  if (!def) return '';
  const width = Math.max(...def.r.map(row => row.length)), height = def.r.length;
  const paths = new Map();
  def.r.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const key = row[x];
      if (key === '.' || !def.c[key]) { x++; continue; }
      let end = x;
      while (row[end + 1] === key) end++;
      const color = mono && key !== 'w' ? mono : def.c[key];
      paths.set(color, (paths.get(color) ?? '') + `M${x} ${y}h${end - x + 1}v1h-${end - x + 1}z`);
      x = end + 1;
    }
  });
  const label = title ? ` role="img" aria-label="${title}"` : ' aria-hidden="true"';
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" shape-rendering="crispEdges"${label}>${[...paths].map(([fill, d]) => `<path fill="${fill}" d="${d}"/>`).join('')}</svg>`;
}

export function paintSprites(root = document) {
  for (const node of root.querySelectorAll('[data-px]')) {
    if (node.dataset.painted === node.dataset.px + (node.dataset.mono ?? '')) continue;
    node.innerHTML = sprite(node.dataset.px, { mono: node.dataset.mono || null, title: node.dataset.title || '' });
    node.dataset.painted = node.dataset.px + (node.dataset.mono ?? '');
  }
}

// Scenes ------------------------------------------------------------------------------------------

const bayer = (x, y) => [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5][(y & 3) * 4 + (x & 3)] / 16;
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => { const p = hexRgb(a), q = hexRgb(b); return p.map((v, i) => Math.round(v + (q[i] - v) * t)); };

class Art {
  constructor(width, height, seed) {
    this.w = width; this.h = height; this.random = rng(seed);
    this.data = new Uint8ClampedArray(width * height * 4);
  }
  set(x, y, rgb, alpha = 255) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4, grain = (this.random() - .5) * 7;
    this.data[i] = rgb[0] + grain; this.data[i + 1] = rgb[1] + grain; this.data[i + 2] = rgb[2] + grain; this.data[i + 3] = alpha;
  }
  rect(x, y, w, h, color) { const rgb = typeof color === 'string' ? hexRgb(color) : color; for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, rgb); }
  // Vertical gradient quantised into steps and mixed with an ordered dither, like a limited palette.
  gradient(y0, y1, top, bottom, steps = 6) {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, y1); y++) {
      const t = (y - y0) / Math.max(1, y1 - y0) * (steps - 1), base = Math.floor(t), frac = t - base;
      for (let x = 0; x < this.w; x++) {
        const step = frac > bayer(x, y) ? base + 1 : base;
        this.set(x, y, mix(top, bottom, Math.min(1, step / (steps - 1))));
      }
    }
  }
  streaks(y0, y1, color, count) {
    const rgb = hexRgb(color);
    for (let n = 0; n < count; n++) {
      const y = y0 + Math.floor(this.random() * (y1 - y0)), x = Math.floor(this.random() * this.w), len = 2 + Math.floor(this.random() * 9);
      for (let i = 0; i < len; i++) this.set(x + i, y, rgb);
    }
  }
  // A skyline whose height changes in flat blocks, filled down to the bottom of the art.
  ridge(base, amp, color, { block = 4, seed = 1, to = this.h, top = null } = {}) {
    const r = rng(seed), rgb = hexRgb(color), cap = top && hexRgb(top);
    let height = base, x = 0;
    while (x < this.w) {
      const width = block + Math.floor(r() * block * 2);
      height = Math.max(base - amp, Math.min(base + amp, height + Math.round((r() - .5) * amp)));
      for (let i = x; i < Math.min(this.w, x + width); i++) for (let y = Math.floor(height); y < to; y++) this.set(i, y, cap && y === Math.floor(height) ? cap : rgb);
      x += width;
    }
  }
  cloud(cx, cy, size, { under = '#ffc9df', body = '#ffffff' } = {}) {
    const rows = [.42, .7, .92, 1, .96, .72];
    rows.forEach((w, j) => {
      const half = Math.round(size * w / 2);
      for (let i = -half; i <= half; i++) this.set(cx + i, cy + j - 3, hexRgb(j >= rows.length - 2 ? under : body));
    });
  }
  sun(cx, cy, r) {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
      const d = Math.hypot(x, y) / r;
      if (d > 1) continue;
      this.set(cx + x, cy + y, hexRgb(d < .55 ? '#fff6b0' : d > .86 && bayer(x, y) > .5 ? '#ffe36b' : '#ffec7a'));
    }
  }
  flowers(y0, y1, count, colors = ['#ffffff', '#ffe24d', '#ff9ec7', '#ffffff']) {
    for (let n = 0; n < count; n++) {
      const x = Math.floor(this.random() * this.w), y = y0 + Math.floor(this.random() * (y1 - y0));
      const rgb = hexRgb(colors[n % colors.length]);
      this.set(x, y, rgb); this.set(x - 1, y, rgb); this.set(x + 1, y, rgb); this.set(x, y - 1, rgb); this.set(x, y + 1, hexRgb('#ffe24d'));
    }
  }
  waves(y0, y1, count) {
    for (let n = 0; n < count; n++) {
      const y = y0 + Math.floor(this.random() * (y1 - y0)), x = Math.floor(this.random() * this.w), len = 3 + Math.floor(this.random() * 6);
      for (let i = 0; i < len; i++) this.set(x + i, y, hexRgb('#eefaff'));
    }
  }
  boat(cx, baseY, scale = 1, hull = '#ffc6dc') {
    const def = sprites.boat;
    def.r.forEach((row, j) => [...row].forEach((key, i) => {
      if (key === '.') return;
      const color = key === 'h' ? hull : key === 'd' ? mix(hull, '#000000', .1).map(v => v) : def.c[key];
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++)
        this.set(cx + (i - 7) * scale + sx, baseY + (j - def.r.length) * scale + sy, typeof color === 'string' ? hexRgb(color) : color);
    }));
  }
  // Ragged, dithered edge that dissolves one colour into another over `depth` rows.
  edge(y0, depth, from, to, seed = 7) {
    const r = rng(seed);
    const offsets = Array.from({ length: Math.ceil(this.w / 3) }, () => r());
    for (let y = 0; y < depth; y++) for (let x = 0; x < this.w; x++) {
      const t = y / depth + (offsets[Math.floor(x / 3)] - .5) * .55;
      this.set(x, y0 + y, hexRgb(t > bayer(x, y) * .9 + .05 ? to : from));
    }
  }
  terraces(steps) {
    // Ascending steps from bottom-left to top-right, each with a cream lip and its own colour.
    steps.forEach(({ top, startX, color, lip = '#fff3de' }) => {
      for (let y = top; y < this.h; y++) {
        const run = Math.max(0, Math.floor((y - top) / 2));
        for (let x = Math.max(0, startX - run * 3); x < this.w; x++) this.set(x, y, hexRgb(y === top || (x === Math.max(0, startX - run * 3) && run % 1 === 0) ? lip : color));
      }
    });
  }
  put(ctx) { ctx.putImageData(new ImageData(this.data, this.w, this.h), 0, 0); }
}

const painters = {
  meadow(a, { tall = false } = {}) {
    const h = a.h, horizon = h * (tall ? .5 : .62);
    a.gradient(0, horizon + 6, '#05bdf9', '#63d0fb', 7);
    a.streaks(0, horizon, '#7fd9ff', Math.round(a.w * a.h / 260));
    a.cloud(Math.round(a.w * .18), Math.round(h * .12), Math.max(14, a.w * .07));
    a.cloud(Math.round(a.w * .78), Math.round(h * .08), Math.max(12, a.w * .05), { under: '#fff0a6' });
    a.ridge(Math.round(horizon), 4, '#bcbcf4', { block: 5, seed: 3 });
    a.ridge(Math.round(horizon + h * .06), 4, '#22c65d', { block: 4, seed: 5, top: '#4fd97f' });
    a.ridge(Math.round(horizon + h * .12), 2, '#c6ec50', { block: 6, seed: 9 });
    a.gradient(horizon + h * .2, h, '#c6ec50', '#a6d44b', 4);
    a.flowers(Math.round(horizon + h * .15), h, Math.round(a.w * a.h / 340));
  },
  sea(a) {
    // Anchored to the bottom edge: the card above covers the top of this scene.
    const h = a.h, horizon = Math.max(Math.round(h * .45), h - 45), shore = Math.max(Math.round(h * .62), h - 16);
    a.gradient(0, horizon, '#0fb5fb', '#7fd8fa', 7);
    a.streaks(0, horizon, '#71d4ff', Math.round(a.w * a.h / 200));
    a.cloud(Math.round(a.w * .03), Math.round(h * .12), Math.max(18, a.w * .08));
    a.cloud(Math.round(a.w * .1), Math.round(h * .26), Math.max(12, a.w * .05));
    a.sun(a.w - 6, Math.round(h * .14), Math.max(14, Math.round(a.w * .06)));
    a.gradient(horizon, shore, '#61c3fc', '#79d0fd', 4);
    a.rect(0, horizon, a.w, 1, '#a9e6ff');
    a.waves(horizon + 2, shore - 4, Math.round(a.w / 4));
    a.ridge(shore, 2, '#fbeea0', { block: 3, seed: 11 });
    a.gradient(shore + 3, h, '#fbeea0', '#fae58d', 3);
    a.boat(Math.round(a.w * .06), horizon + 12, 2, '#ffd84a');
    a.boat(Math.round(a.w * .5), horizon + 18, 3, '#ffc6dc');
    a.boat(Math.round(a.w * .95), horizon + 9, 2, '#ffc6dc');
  },
  end(a) {
    const h = a.h, top = Math.round(h * .06), horizon = Math.round(h * .74), shore = Math.round(h * .92);
    a.rect(0, 0, a.w, top, '#ffffff');
    a.gradient(top, horizon, '#2f8ff3', '#06c6fd', 8);
    a.edge(0, top + 6, '#ffffff', '#2f8ff3', 13);
    a.ridge(horizon, 2, '#84eaf7', { block: 3, seed: 21, to: horizon + Math.round(h * .07) });
    a.gradient(horizon + Math.round(h * .07), shore, '#6bcdfc', '#5fc0fb', 4);
    a.waves(horizon + 6, shore - 2, Math.round(a.w / 3));
    a.boat(Math.round(a.w * .07), horizon + Math.round(h * .1), 3, '#ffe04a');
    a.boat(Math.round(a.w * .66), horizon + Math.round(h * .12), 4, '#ffc6dc');
    a.boat(Math.round(a.w * .94), horizon + Math.round(h * .09), 2, '#ffc6dc');
    a.ridge(shore, 2, '#fcf097', { block: 3, seed: 23 });
    a.edge(shore + 4, h - shore - 4, '#fcf097', '#ffffff', 29);
  },
  terrace(a) {
    const h = a.h;
    a.gradient(0, h, '#9fdefd', '#b6e8ff', 3);
    a.terraces([
      { top: Math.round(h * .24), startX: Math.round(a.w * .62), color: '#14c94f' },
      { top: Math.round(h * .36), startX: Math.round(a.w * .42), color: '#7fe13a' },
      { top: Math.round(h * .5), startX: Math.round(a.w * .27), color: '#bdf01e' },
      { top: Math.round(h * .66), startX: Math.round(a.w * .14), color: '#19c94c' },
      { top: Math.round(h * .82), startX: Math.round(a.w * .02), color: '#5fdc3a' },
    ]);
    a.edge(0, Math.round(h * .16), '#ffffff', '#9fdefd', 31);
    a.edge(Math.round(h * .9), Math.round(h * .1), '#5fdc3a', '#ffffff', 37);
  },
  card(a, { variant = 0 } = {}) {
    const h = a.h;
    if (variant === 0) {
      a.gradient(0, h, '#0aa8fb', '#46c3fc', 5);
      a.streaks(0, h, '#5bcbff', Math.round(a.w * a.h / 120));
      a.cloud(Math.round(a.w * .66), Math.round(h * .32), Math.round(a.w * .36));
      a.cloud(Math.round(a.w * .17), Math.round(h * .45), Math.round(a.w * .14), { under: '#fff0a6' });
      a.waves(Math.round(h * .7), h, Math.round(a.w / 3));
    } else if (variant === 1) {
      a.gradient(0, h * .5, '#7ad3fb', '#a8e3fc', 4);
      a.ridge(Math.round(h * .38), 4, '#c3b8f6', { block: 4, seed: 41 });
      a.ridge(Math.round(h * .56), 3, '#1fc95d', { block: 2, seed: 43, top: '#5ae08a' });
      a.ridge(Math.round(h * .72), 2, '#d0f25a', { block: 5, seed: 47 });
      a.flowers(Math.round(h * .76), h, Math.round(a.w / 3));
    } else {
      a.gradient(0, h, '#b5e3ff', '#dcd6ff', 4);
      a.sun(Math.round(a.w * .85), Math.round(h * .14), 3);
      const peaks = [[.18, .28], [.5, .14], [.84, .3]];
      for (let x = 0; x < a.w; x++) {
        const top = Math.min(...peaks.map(([px, py]) => py * h + Math.abs(x / a.w - px) * h * 1.6));
        for (let y = Math.max(0, Math.floor(top)); y < h; y++) a.set(x, y, hexRgb(y < top + h * .1 ? '#ffffff' : '#c8bdf5'));
      }
      a.ridge(Math.round(h * .8), 2, '#1fc95d', { block: 2, seed: 53, top: '#5ae08a' });
    }
  },
  where(a, { variant = 0 } = {}) {
    const h = a.h;
    a.gradient(0, h, '#08b6fb', '#56cbfc', 6);
    a.streaks(0, h, '#68d2ff', Math.round(a.w * a.h / 90));
    a.cloud(Math.round(a.w * .72), Math.round(h * .1), Math.round(a.w * .32), { under: ['#ffc9df', '#fff0a6', '#ffc9df'][variant] });
    const left = Math.round(a.w * .13);
    for (let y = Math.round(h * .45); y < h; y++) for (let x = 0; x < left; x++) {
      const t = (y - h * .45) / (h * .55);
      const color = variant === 2 ? (t < .4 ? '#9fe9ff' : t < .7 ? '#c8f7ff' : '#9cf0d8')
        : t < .25 ? '#c3b8f6' : t < .78 ? (x % 7 === 3 && variant === 0 ? '#fff6dc' : '#26c75f') : '#d4f73d';
      a.set(x, y, hexRgb(color));
    }
  },
  word(a, { letters, block }) {
    const h = a.h;
    a.gradient(0, h * .58, '#0dbffc', '#16c2fd', 3);
    a.streaks(0, h * .58, '#58d3ff', Math.round(a.w * a.h / 300));
    a.ridge(Math.round(h * .58), 2, '#c9c2f7', { block: 3, seed: 61, to: Math.round(h * .66) });
    a.ridge(Math.round(h * .64), 2, '#21d168', { block: 2, seed: 67, to: Math.round(h * .72), top: '#5ae08a' });
    a.gradient(h * .7, h, '#d6f34c', '#c8ec45', 3);
    a.flowers(Math.round(h * .72), h, Math.round(a.w / 5));
    // Keep only the pixels inside the letter blocks.
    const keep = new Uint8Array(a.w * a.h);
    letters.forEach(({ rows, x0, y0 }) => rows.forEach((row, j) => [...row].forEach((cell, i) => {
      if (cell !== 'X') return;
      for (let y = 0; y < block; y++) for (let x = 0; x < block; x++) keep[(y0 + j * block + y) * a.w + x0 + i * block + x] = 1;
    })));
    for (let i = 0; i < keep.length; i++) if (!keep[i]) a.data[i * 4 + 3] = 0;
  },
};

const glyphs = {
  p: { top: 2, rows: ['XXXX.', 'X...X', 'X...X', 'X...X', 'XXXX.', 'X....', 'X....'] },
  r: { top: 2, rows: ['X.XXX', 'XX...', 'X....', 'X....', 'X....'] },
  o: { top: 2, rows: ['.XXX.', 'X...X', 'X...X', 'X...X', '.XXX.'] },
  f: { top: 0, rows: ['..XXX', '.X...', 'XXXX.', '.X...', '.X...', '.X...', '.X...'] },
};
export function wordLayout(word, block) {
  let x = 0;
  const letters = [...word].map(ch => {
    const glyph = glyphs[ch];
    const item = { rows: glyph.rows, x0: x * block, y0: glyph.top * block };
    x += 6;
    return item;
  });
  return { letters, width: (x - 1) * block, height: 9 * block };
}

const seeds = { meadow: 101, sea: 202, end: 303, terrace: 404, card: 505, where: 606, word: 707 };
export function paintScene(canvas) {
  const kind = canvas.dataset.scene, painter = painters[kind];
  if (!painter) return;
  const box = canvas.parentElement.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const variant = Number(canvas.dataset.variant ?? 0);
  if (kind === 'word') {
    const block = 6, layout = wordLayout(canvas.dataset.word, block);
    const art = new Art(layout.width, layout.height, seeds.word);
    painter(art, { letters: layout.letters, block });
    canvas.width = art.w; canvas.height = art.h;
    art.put(canvas.getContext('2d'));
    return;
  }
  const px = Number(canvas.dataset.px ?? (box.width < 560 ? 4 : 5));
  const w = Math.ceil(box.width / px), h = Math.ceil(box.height / px);
  const key = `${w}x${h}`;
  if (canvas.dataset.size === key) return;
  canvas.dataset.size = key;
  const art = new Art(w, h, seeds[kind] + variant);
  painter(art, { variant, tall: canvas.dataset.tall === 'true' });
  canvas.width = w; canvas.height = h;
  canvas.style.width = `${w * px}px`; canvas.style.height = `${h * px}px`;
  art.put(canvas.getContext('2d'));
}

export function paintScenes(root = document) {
  const canvases = [...root.querySelectorAll('canvas[data-scene]')];
  canvases.forEach(paintScene);
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) entry.target.querySelectorAll(':scope > canvas[data-scene]').forEach(paintScene);
  });
  new Set(canvases.map(canvas => canvas.parentElement)).forEach(parent => observer.observe(parent));
}
