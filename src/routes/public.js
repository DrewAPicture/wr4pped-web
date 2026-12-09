const express = require('express');
const { pool } = require('../db');
const asyncHandler = require('../async-handler');
const { renderWrapPage, validStoredData } = require('../render-page');
const { pickTheme } = require('../templates');
const { ogImage, dataVersion, OG_WIDTH, OG_HEIGHT } = require('../og-image');
const { WRAP_ID_RE } = require('../wrap-id');

const router = express.Router();

// /w/<id> serves both kinds of published wrap: skill-published ones (wrap_profiles) and
// dashboard-pasted ones (wrapped_pages). New IDs are checked against both tables
// (src/wrap-id.js), so a lookup in one then the other finds the right wrap.
// Returns { kind, data } with data validated, { invalid: true } when the stored data no
// longer passes the schema, or null when there's no such wrap.
async function findWrap(slug) {
  if (!WRAP_ID_RE.test(slug)) return null;

  // Only kind 'github' has a payload table (github_wrap_data) so far.
  let [[row]] = await pool.query(
    `SELECT wp.kind, d.data
     FROM wrap_profiles wp
     JOIN github_wrap_data d ON d.wrap_profile_id = wp.id
     WHERE wp.slug = ? AND wp.kind = 'github'`,
    [slug]
  );
  if (!row) [[row]] = await pool.query('SELECT kind, data FROM wrapped_pages WHERE slug = ?', [slug]);
  if (!row) return null;

  const data = validStoredData(row.kind, row.data);
  return data ? { kind: row.kind, data } : { invalid: true };
}

// Absolute base URL for social tags, which crawlers need absolute.
function baseUrl(req) {
  const configured = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  return configured || `${req.protocol}://${req.get('host')}`;
}

const INVALID = 'This page needs to be republished from a valid wr4pped gist.';

// The theme is picked on every view: ?theme=<name> pins one of the kind's themes, and
// anything else (missing or unknown) gets a random one.
router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const { slug } = req.params;
    const wrap = await findWrap(slug);
    if (!wrap) return res.status(404).send('Not found');
    if (wrap.invalid) return res.status(422).send(INVALID);

    const { kind, data } = wrap;
    const requested = typeof req.query.theme === 'string' ? req.query.theme : undefined;
    const base = baseUrl(req);
    const title = `@${data.login}'s ${data.year} in code`;
    const totals = data.totals || {};
    const fmt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '0');
    renderWrapPage(res, {
      kind,
      theme: pickTheme(kind, requested),
      data,
      meta: {
        title: `${title} · wr4pped`,
        description: `${fmt(totals.contributions)} contributions and ${fmt(totals.commits)} commits in ${data.year}. The year-in-code report you didn't know you needed.`,
        url: `${base}/w/${slug}`,
        image: `${base}/w/${slug}/og.png?v=${dataVersion(data)}`,
        imageWidth: OG_WIDTH,
        imageHeight: OG_HEIGHT,
      },
    });
  })
);

// The social preview image linked from each page's og:image tag.
router.get(
  '/:slug/og.png',
  asyncHandler(async (req, res) => {
    const wrap = await findWrap(req.params.slug);
    if (!wrap || wrap.invalid) return res.status(404).send('Not found');

    const png = await ogImage(req.params.slug, wrap.data);
    res.set('Content-Type', 'image/png');
    res.set('X-Content-Type-Options', 'nosniff');
    // The page links the image with ?v=<data hash>, so a republish gets a new URL.
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(png);
  })
);

module.exports = router;
