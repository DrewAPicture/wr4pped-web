const tickerEl = document.getElementById('recent-ticker');

function renderTile(wrap) {
  return `
    <a class="tile" href="${wrap.url}">
      <img src="https://github.com/${wrap.login}.png" alt="" width="40" height="40" />
      <span>${wrap.login}</span>
      <span class="tile-year">${wrap.year}</span>
    </a>`;
}

async function loadRecent() {
  try {
    const res = await fetch('/api/wraps/recent');
    if (!res.ok) throw new Error('Failed to load');
    const { wraps } = await res.json();
    tickerEl.innerHTML = wraps.length
      ? wraps.map(renderTile).join('')
      : '<p style="color:#9bb89b;">Nothing published yet.</p>';
  } catch {
    tickerEl.innerHTML = '';
  }
}

loadRecent();
