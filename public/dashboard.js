const statusEl = document.getElementById('status');
const pagesEl = document.getElementById('pages');
const form = document.getElementById('publish-form');
const gistInput = document.getElementById('gist-input');

function setStatus(message, kind) {
  statusEl.textContent = message;
  statusEl.className = kind || '';
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function renderPages(pages) {
  if (pages.length === 0) {
    pagesEl.innerHTML = '<p style="color:#9bb89b;">Nothing published yet.</p>';
    return;
  }
  pagesEl.innerHTML = pages
    .map(
      (p) => `
      <div class="card page-row" data-id="${esc(p.id)}">
        <div>
          <a href="/w/${esc(encodeURIComponent(p.slug))}" target="_blank" rel="noopener">/w/${esc(p.slug)}</a>
          <div style="color:#9bb89b;font-size:0.85rem;">${esc(p.kind)} &middot; ${esc(p.theme)}</div>
        </div>
        <button class="btn danger" data-delete="${esc(p.id)}" style="padding:6px 12px;">Unpublish</button>
      </div>`
    )
    .join('');
}

async function loadPages() {
  const res = await fetch('/api/pages');
  if (!res.ok) return;
  renderPages(await res.json());
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setStatus('Publishing...', '');
  try {
    const res = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gist: gistInput.value }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || 'Failed to publish');
    setStatus(`Published: ${body.url}`, 'ok');
    gistInput.value = '';
    loadPages();
  } catch (err) {
    setStatus(err.message, 'error');
  }
});

pagesEl.addEventListener('click', async (e) => {
  const id = e.target.getAttribute('data-delete');
  if (!id) return;
  if (!confirm('Unpublish this page?')) return;
  const res = await fetch(`/api/pages/${id}`, { method: 'DELETE' });
  if (res.ok) loadPages();
});

loadPages();
