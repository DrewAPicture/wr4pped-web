const statusEl = document.getElementById('status');
const codeInput = document.getElementById('code-input');
const approveBtn = document.getElementById('approve-btn');
const denyBtn = document.getElementById('deny-btn');
const PENDING_CODE_KEY = 'wr4pped_device_code';

// Prefill only — the user still has to click Approve. A code saved before the login redirect
// wins over ?code= so the round trip lands back on exactly what they typed.
function prefillCode() {
  let saved = null;
  try {
    saved = sessionStorage.getItem(PENDING_CODE_KEY);
    sessionStorage.removeItem(PENDING_CODE_KEY);
  } catch {}
  const fromQuery = new URLSearchParams(window.location.search).get('code');
  const code = saved || fromQuery;
  if (code) codeInput.value = code.trim().slice(0, 32);
  return Boolean(saved);
}

function setStatus(message, kind) {
  statusEl.textContent = message;
  statusEl.className = kind || '';
}

async function submit(action) {
  const user_code = codeInput.value.trim();
  if (!user_code) {
    setStatus('Enter the code from your terminal first.', 'error');
    return;
  }

  const res = await fetch(`/api/auth/device/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_code }),
  });

  if (res.status === 401) {
    setStatus('You need to log in first — redirecting to GitHub…', 'error');
    try {
      sessionStorage.setItem(PENDING_CODE_KEY, user_code);
    } catch {}
    window.location.href = '/auth/github?next=/device';
    return;
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    setStatus(body.error?.message || 'Something went wrong.', 'error');
    return;
  }

  setStatus(action === 'approve' ? 'Approved — you can go back to your terminal.' : 'Denied.', 'ok');
}

approveBtn.addEventListener('click', () => submit('approve'));
denyBtn.addEventListener('click', () => submit('deny'));

const returnedFromLogin = prefillCode();

// Cheap login check so a signed-out user knows what Approve will do before clicking it.
fetch('/api/pages', { credentials: 'same-origin' })
  .then((res) => {
    if (statusEl.textContent) return; // don't clobber a result from a click that beat this check
    if (res.status === 401) {
      setStatus("You're not logged in — Approve will send you to GitHub to log in first, then back here.");
    } else if (res.ok && returnedFromLogin) {
      setStatus('Logged in. Check the code matches your terminal, then click Approve.');
    }
  })
  .catch(() => {});
