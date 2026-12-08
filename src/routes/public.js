const express = require('express');
const { pool } = require('../db');
const asyncHandler = require('../async-handler');
const { renderWrapPage } = require('../render-page');

const router = express.Router();

router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const [[page]] = await pool.query('SELECT kind, theme, data FROM wrapped_pages WHERE slug = ?', [
      req.params.slug,
    ]);
    if (!page) return res.status(404).send('Not found');
    renderWrapPage(res, page);
  })
);

module.exports = router;
