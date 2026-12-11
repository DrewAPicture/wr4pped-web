// Social preview images for /w/<id> pages: a branded 1200x630 PNG built from the wrap's
// data (login, year, headline stats and a contribution heatmap), the same whichever theme
// a visitor gets. satori lays out the card as SVG and resvg rasterizes it.
//
// Rendering takes a moment, so each image is made on its first request and cached on
// disk, keyed by the wrap's ID and a hash of its data: a republish changes the hash, so
// the next request makes a fresh image and the stale one is deleted. Local disk may not
// survive a deploy, which only means images get made again.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIDTH = 1200;
const HEIGHT = 630;
const CACHE_DIR = process.env.OG_CACHE_DIR || path.join(os.tmpdir(), 'wr4pped-og');
const ASSETS = path.join(__dirname, '..', 'assets');
const PUBLIC = path.join(__dirname, '..', 'public');

const C = {
  bg: '#05070D',
  panel: '#0B1020',
  border: '#1A2340',
  cyan: '#00E5FF',
  magenta: '#FF2BD6',
  orange: '#FF9F1C',
  ink: '#E6FDFF',
  dim: '#7A8BA8',
};

// Loaded on first use, so a missing asset or a renderer that can't load on this host
// (resvg is a native binding) only breaks /w/<id>/og.png, never the app's startup.
let assets;
function loadAssets() {
  if (!assets) {
    assets = {
      satori: require('satori').default,
      renderSvg: require('@resvg/resvg-js').renderAsync,
      fonts: [
        { name: 'JetBrains Mono', data: fs.readFileSync(path.join(ASSETS, 'fonts', 'JetBrainsMono-Regular.ttf')), weight: 400, style: 'normal' },
        { name: 'JetBrains Mono', data: fs.readFileSync(path.join(ASSETS, 'fonts', 'JetBrainsMono-Bold.ttf')), weight: 700, style: 'normal' },
      ],
      mark: `data:image/svg+xml;base64,${fs.readFileSync(path.join(PUBLIC, 'brand', 'wr4pped-mark.svg')).toString('base64')}`,
    };
  }
  return assets;
}

// A minimal stand-in for React.createElement, which is all satori needs.
function h(type, style, ...children) {
  const kids = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  return { type, props: { style: { display: 'flex', ...style }, children: kids.length === 1 ? kids[0] : kids } };
}

function img(src, width, height) {
  return { type: 'img', props: { src, width, height, style: { width, height } } };
}

// JetBrains Mono glyphs are 0.6em wide, so shrink text that wouldn't fit in `width` px.
function fitFont(text, max, width) {
  return Math.max(12, Math.min(max, Math.floor(width / (String(text).length * 0.6))));
}

const fmt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '0');

function stat(value, label, color) {
  return h(
    'div',
    { flexDirection: 'column', padding: '16px 22px', background: C.panel, border: `2px solid ${C.border}`, borderRadius: 14, flexGrow: 1, flexBasis: 0, minWidth: 0 },
    h('div', { fontSize: fitFont(value, 40, 205), fontWeight: 700, color }, value),
    h('div', { fontSize: 20, color: C.dim, marginTop: 4 }, label)
  );
}

// Calendar as GitHub-style week columns, padded so Jan 1 sits on its real weekday.
function heatmap(calendar, year) {
  const days = Array.isArray(calendar) ? calendar : [];
  const offset = new Date(Date.UTC(year, 0, 1)).getUTCDay();
  const max = Math.max(1, ...days);
  const cells = [...Array(offset).fill(null), ...days];
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const levels = [C.border, '#004A55', '#007F8F', '#00B4C9', C.cyan];
  const size = 14;
  const gap = 4;
  return h(
    'div',
    { gap },
    weeks.map((week) =>
      h(
        'div',
        { flexDirection: 'column', gap },
        week.map((count) => {
          if (count === null) return h('div', { width: size, height: size });
          const level = count > 0 ? Math.min(4, 1 + Math.floor((count / max) * 3.999)) : 0;
          return h('div', { width: size, height: size, borderRadius: 3, background: levels[level] });
        })
      )
    )
  );
}

function card(data) {
  const { mark } = loadAssets();
  const totals = data.totals || {};
  const streak = (data.streaks && data.streaks.longest && data.streaks.longest.days) || 0;
  return h(
    'div',
    { width: WIDTH, height: HEIGHT, flexDirection: 'column', background: C.bg, color: C.ink, fontFamily: 'JetBrains Mono', padding: '40px 56px', boxSizing: 'border-box' },
    // Brand bar
    h(
      'div',
      { alignItems: 'center', justifyContent: 'space-between' },
      h(
        'div',
        { alignItems: 'center' },
        img(mark, 72, 72),
        h('div', { fontSize: 34, fontWeight: 700, marginLeft: 8 }, 'wr', h('span', { color: C.cyan }, '4'), 'pped')
      ),
      h('div', { fontSize: 24, color: C.dim }, 'wr4pped.dev')
    ),
    // Headline
    h(
      'div',
      { flexDirection: 'column', marginTop: 18 },
      h('div', { fontSize: fitFont(`@${data.login}`, 60, 1088), fontWeight: 700, color: C.ink }, `@${data.login}`),
      h('div', { fontSize: 32, color: C.magenta, marginTop: 4 }, `${data.year} in code`)
    ),
    // Stats
    h(
      'div',
      { gap: 18, marginTop: 24 },
      stat(fmt(totals.contributions), 'contributions', C.cyan),
      stat(fmt(totals.commits), 'commits', C.magenta),
      stat(fmt(totals.activeDays), 'active days', C.orange),
      stat(`${fmt(streak)}d`, 'longest streak', C.ink)
    ),
    // Heatmap
    h('div', { marginTop: 'auto', justifyContent: 'center' }, heatmap(data.calendar, data.year))
  );
}

async function renderPng(data) {
  const { satori, renderSvg, fonts } = loadAssets();
  const svg = await satori(card(data), { width: WIDTH, height: HEIGHT, fonts });
  // renderAsync rasterizes off the main thread, so a first render doesn't stall requests.
  return (await renderSvg(svg, { fitTo: { mode: 'width', value: WIDTH } })).asPng();
}

// Hash of the stored data: part of the cache key and of the og:image URL, so social sites
// that cache by URL also pick up a republished wrap's new image.
function dataVersion(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16);
}

const inFlight = new Map();

// Deletes a wrap's cached images, except `keep` (a file name) when given.
async function removeCachedImages(slug, keep) {
  let files;
  try {
    files = await fs.promises.readdir(CACHE_DIR);
  } catch (err) {
    if (err.code === 'ENOENT') return; // Nothing cached yet.
    throw err;
  }
  const stale = files.filter((f) => f.startsWith(`${slug}-`) && f.endsWith('.png') && f !== keep);
  await Promise.all(stale.map((f) => fs.promises.unlink(path.join(CACHE_DIR, f)).catch(() => {})));
}

// Deletes every cached image of a wrap, for when it's unpublished. `slug` must be a valid
// wrap ID.
function purgeOgImages(slug) {
  return removeCachedImages(slug);
}

// Returns the PNG for a wrap, from the disk cache or freshly rendered. `slug` must already
// be a valid wrap ID (it becomes part of a file name), and `data` a validated blob.
async function ogImage(slug, data) {
  const version = dataVersion(data);
  const file = path.join(CACHE_DIR, `${slug}-${version}.png`);
  try {
    return await fs.promises.readFile(file);
  } catch {
    // Not cached yet.
  }

  // Concurrent first requests for the same image share one render.
  if (inFlight.has(file)) return inFlight.get(file);
  const job = (async () => {
    const png = await renderPng(data);
    try {
      await fs.promises.mkdir(CACHE_DIR, { recursive: true });
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      await fs.promises.writeFile(tmp, png);
      await fs.promises.rename(tmp, file);
      // Drop images of this wrap's earlier data.
      await removeCachedImages(slug, path.basename(file));
    } catch (err) {
      // An unwritable cache only costs a re-render next time.
      console.error('Caching a social preview image failed:', err.message);
    }
    return png;
  })();
  inFlight.set(file, job);
  try {
    return await job;
  } finally {
    inFlight.delete(file);
  }
}

module.exports = { ogImage, purgeOgImages, dataVersion, renderPng, OG_WIDTH: WIDTH, OG_HEIGHT: HEIGHT };
