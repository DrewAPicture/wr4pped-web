const express = require('express');
const { pool } = require('../db');
const asyncHandler = require('../async-handler');
const { renderWrapPage } = require('../render-page');
const { WRAP_ID_RE } = require('../wrap-id');

const router = express.Router();

// /w/<id> serves both kinds of published wrap: skill-published ones (wrap_profiles) and
// dashboard-pasted ones (wrapped_pages). New IDs are checked against both tables
// (src/wrap-id.js), so a lookup in one then the other finds the right wrap.
router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const { slug } = req.params;
    if (!WRAP_ID_RE.test(slug)) return res.status(404).send('Not found');

    // Only kind 'github' has a payload table (github_wrap_data) so far.
    const [[profile]] = await pool.query(
      `SELECT wp.kind, wp.theme, d.data
       FROM wrap_profiles wp
       JOIN github_wrap_data d ON d.wrap_profile_id = wp.id
       WHERE wp.slug = ? AND wp.kind = 'github'`,
      [slug]
    );
    if (profile) return renderWrapPage(res, profile);

    const [[page]] = await pool.query('SELECT kind, theme, data FROM wrapped_pages WHERE slug = ?', [slug]);
    if (!page) return res.status(404).send('Not found');
    renderWrapPage(res, page);
  })
);

module.exports = router;
