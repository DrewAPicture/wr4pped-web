const statusEl = document.getElementById('status');
const codeInput = document.getElementById('code-input');
const approveBtn = document.getElementById('approve-btn');
const denyBtn = document.getElementById('deny-btn');
const PENDING_CODE_KEY = 'wr4pped_device_code';

// Restores only a code the user typed here before the login redirect, and the user still has
// to click Approve. There's deliberately no ?code= prefill: a link carrying someone else's
// code would make approving an attacker's terminal a single click.
function prefillCode() {
  let saved = null;
  try {
    saved = sessionStorage.getItem(PENDING_CODE_KEY);
    sessionStorage.removeItem(PENDING_CODE_KEY);
  } catch {}
  if (saved) codeInput.value = saved.trim().slice(0, 32);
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

  let res;
  try {
    res = await fetch(`/api/auth/device/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_code }),
    });
  } catch {
    setStatus("Couldn't reach wr4pped.dev — check your connection and try again.", 'error');
    return;
  }

  if (res.status === 401) {
    setStatus('You need to log in first — redirecting to GitHub…', 'error');
    // Only an approval is resumed after login (the page then asks to click Approve).
    if (action === 'approve') {
      try {
        sessionStorage.setItem(PENDING_CODE_KEY, user_code);
      } catch {}
    }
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
