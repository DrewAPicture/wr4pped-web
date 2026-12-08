// Copies scripts/wr4pped-normalize.js into every theme template, between the
// wr4pped:normalize markers. Usage: node scripts/sync-normalize.js [templatesDir...]
// With no arguments it updates templates/*/*.html in this repo.
const fs = require('fs');
const path = require('path');

const block = fs.readFileSync(path.join(__dirname, 'wr4pped-normalize.js'), 'utf8').trim();
const HOOK = "var data = JSON.parse(document.getElementById('wrapped-data').textContent);";
const CALL = "var data = wr4ppedNormalize(JSON.parse(document.getElementById('wrapped-data').textContent));";
const MARKED = /\/\/ wr4pped:normalize:start[\s\S]*?\/\/ wr4pped:normalize:end/;

const dirs = process.argv.length > 2
  ? process.argv.slice(2)
  : fs.readdirSync(path.join(__dirname, '..', 'templates'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(__dirname, '..', 'templates', d.name));

for (const dir of dirs) {
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.html'))) {
    const p = path.join(dir, file);
    let html = fs.readFileSync(p, 'utf8');
    if (MARKED.test(html)) {
      html = html.replace(MARKED, () => block);
    } else {
      if (!html.includes(HOOK)) throw new Error(`${p}: data hook not found`);
      // Put the function at the top of the main script, then call it on the data.
      html = html.replace('<script>\n(function(){', () => `<script>\n${block}\n(function(){`);
      if (!html.includes(block)) throw new Error(`${p}: main <script> not found`);
      html = html.replace(HOOK, () => CALL);
    }
    fs.writeFileSync(p, html);
    console.log('updated', p);
  }
}
