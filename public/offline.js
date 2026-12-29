// The "updating" page (shown by sw.js while the server restarts for a release): ask /api/health every 2 s; as soon as
// the republic answers, load the page the visitor asked for. No other request, nothing from outside.
const status = document.getElementById('status');
let tries = 0;
async function check() {
  tries++;
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    // (opened as /offline.html itself: go to the republic's front page, never reload this page in a loop)
    if (r.ok) { status.textContent = 'Back. Loading…'; if (location.pathname === '/offline.html') location.replace('/'); else location.reload(); return; }
  } catch { /* still updating */ }
  status.textContent = `Still updating… (${tries * 2} s)`;
  setTimeout(check, 2000);
}
setTimeout(check, 2000);
