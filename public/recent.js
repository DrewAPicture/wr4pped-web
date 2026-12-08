const tickerEl = document.getElementById('recent-ticker');

// Only follow same-origin or http(s) links from the feed, never e.g. javascript: URLs.
function safeHref(url) {
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

// Built with DOM APIs and textContent, never innerHTML: login/year come from published data.
function renderTile(wrap) {
  const href = safeHref(wrap.url);
  if (!href) return null;

  const tile = document.createElement('a');
  tile.className = 'tile';
  tile.setAttribute('href', href);

  const avatar = document.createElement('img');
  avatar.setAttribute('src', `https://github.com/${encodeURIComponent(String(wrap.login))}.png`);
  avatar.setAttribute('alt', '');
  avatar.setAttribute('width', '40');
  avatar.setAttribute('height', '40');

  const name = document.createElement('span');
  name.textContent = String(wrap.login);

  const year = document.createElement('span');
  year.className = 'tile-year';
  year.textContent = String(wrap.year);

  tile.append(avatar, name, year);
  return tile;
}

async function loadRecent() {
  try {
    const res = await fetch('/api/wraps/recent');
    if (!res.ok) throw new Error('Failed to load');
    const { wraps } = await res.json();
    const tiles = (Array.isArray(wraps) ? wraps : []).map(renderTile).filter(Boolean);
    if (tiles.length) {
      tickerEl.replaceChildren(...tiles);
    } else {
      const empty = document.createElement('p');
      empty.textContent = 'Nothing published yet.';
      tickerEl.replaceChildren(empty);
    }
  } catch {
    tickerEl.replaceChildren();
  }
}

loadRecent();
