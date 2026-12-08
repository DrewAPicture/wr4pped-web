const statusEl = document.getElementById('status');
const codeInput = document.getElementById('code-input');
const approveBtn = document.getElementById('approve-btn');
const denyBtn = document.getElementById('deny-btn');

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
    setStatus('You need to log in first.', 'error');
    window.location.href = '/auth/github';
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
