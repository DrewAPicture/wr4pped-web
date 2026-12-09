const tickerEl = document.getElementById('recent-ticker');
const recentSection = tickerEl.closest('.recent');

// Hide the whole "Recently published" section when there's nothing to show.
function hideRecent() {
  if (recentSection) recentSection.hidden = true;
  else tickerEl.replaceChildren();
}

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

  // The feed links each wrap pinned to the theme it names.
  if (typeof wrap.theme === 'string' && wrap.theme) {
    const theme = document.createElement('span');
    theme.className = 'tile-theme';
    theme.textContent = wrap.theme;
    tile.append(theme);
  }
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
      hideRecent();
    }
  } catch {
    hideRecent();
  }
}

loadRecent();
