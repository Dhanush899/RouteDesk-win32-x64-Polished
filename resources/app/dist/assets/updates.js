/* Pumped Desk: the version and updates, in the status bar. The app looks for a new version on GitHub when it starts
   and every 15 minutes (electron/updater.cjs). When one has been downloaded this shows it and reloads the page to use
   it; the auto-save keeps the work in progress. Click the version to check now. */
(function () {
  // its own styles, so the notice shows whichever version of the other files is loaded
  const style = document.createElement('style');
  style.textContent = ".statusbar .pd-update{cursor:pointer;color:#4e5e6d;white-space:nowrap}\n.statusbar .pd-update:hover{color:#de4c3e}\n.statusbar .pd-update[data-state=\"ready\"]{color:#de4c3e;font-weight:700}\n.statusbar .pd-update[data-state=\"error\"]{color:#b45309}\n.pd-update-banner{position:fixed;z-index:9999;top:72px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;max-width:min(900px,calc(100vw - 40px));padding:10px 14px;border-radius:10px;background:#172433;color:#f4f6f8;box-shadow:0 10px 30px #0f172a55;font-size:12px;border-left:4px solid #eb6a59}\n.pd-update-banner button{flex:none;padding:5px 12px;border-radius:6px;border:1px solid #eb6a59;background:#eb6a59;color:#fff;font:600 12px/1.2 inherit;cursor:pointer}\n.pd-update-banner button+button{background:transparent;color:#f4f6f8;border-color:#55667a}";
  document.head.append(style);
  let last = null, banner = null, tick = 0, later = false;
  const two = n => String(n).padStart(2, '0');
  const when = d => { const x = new Date(d); return isNaN(x) ? '' : two(x.getDate()) + '-' + two(x.getMonth() + 1) + '-' + x.getFullYear() + ' ' + two(x.getHours()) + ':' + two(x.getMinutes()); };
  function chip() {
    const bar = document.querySelector('.statusbar');
    if (!bar) return null;
    let c = bar.querySelector('.pd-update');
    if (!c) { c = document.createElement('span'); c.className = 'pd-update'; c.addEventListener('click', check); bar.append(c); }
    return c;
  }
  function render(s) {
    // once the downloaded version is in use nothing is waiting any more, until the next check finds something
    if (s.state === 'ready' && !s.pending) s = { ...s, state: 'up-to-date' };
    last = s;
    const c = chip();
    if (!c) return;
    c.dataset.state = s.state;
    if (!s.enabled) { c.textContent = 'UPDATES OFF'; c.title = 'This copy has no update.json, so it does not look for new versions.'; return; }
    const v = s.current && s.current.commit ? s.current.commit.slice(0, 7) + ' · ' + when(s.current.date) : 'from the zip';
    const what = { checking: 'checking for updates…', ready: 'update ready', error: 'update check failed', 'up-to-date': 'up to date' }[s.state] || '';
    c.textContent = 'VERSION ' + v + (what ? ' · ' + what.toUpperCase() : '');
    c.title = (s.state === 'error' ? 'Could not check for updates: ' + s.error + '.\n' : '') + 'Updates come from GitHub ' + s.repo + ', branch ' + s.branch + '. Click to check now.' +
      (s.current && s.current.message ? '\nThis version: ' + s.current.message : '');
    if (s.state === 'ready' && s.pending && !later) showBanner(s);
  }
  function showBanner(s) {
    if (banner) return;
    let left = 20;
    banner = document.createElement('div'); banner.className = 'pd-update-banner'; banner.setAttribute('role', 'status');
    const text = document.createElement('span'), now = document.createElement('button'), wait = document.createElement('button');
    now.type = wait.type = 'button'; now.textContent = 'Reload now'; wait.textContent = 'Later';
    const zip = s.needZip && s.needZip.length ? ' Part of it (' + s.needZip.join(', ') + ') needs a new zip.' : '';
    const paint = () => { text.textContent = 'A new version of Pumped Desk is ready: ' + s.pending.message + ' (' + when(s.pending.date) + '). It loads in ' + left + ' s; your work is kept.' + zip; };
    paint();
    tick = setInterval(() => { if (--left <= 0) applyNow(); else paint(); }, 1000);
    now.addEventListener('click', applyNow);
    wait.addEventListener('click', () => { later = true; clearInterval(tick); banner.remove(); banner = null; });
    banner.append(text, now, wait);
    document.body.append(banner);
  }
  async function applyNow() {
    clearInterval(tick);
    try { await fetch('/__update/apply', { cache: 'no-store' }); } catch (e) { /* reload anyway */ }
    location.reload();
  }
  async function poll() {
    try { const r = await fetch('/__update/status', { cache: 'no-store' }); if (r.ok) render(await r.json()); } catch (e) { /* no local server: nothing to show */ }
    // often in the first two minutes (the app checks a few seconds after it starts) and while a check runs
    setTimeout(poll, (last && (last.state === 'checking' || last.state === 'idle')) || performance.now() < 120000 ? 3000 : 30000);
  }
  async function check() {
    const c = chip();
    if (c) c.textContent = 'VERSION · CHECKING FOR UPDATES…';
    later = false;
    try { const r = await fetch('/__update/check', { cache: 'no-store' }); if (r.ok) render(await r.json()); } catch (e) { /* shown on the next poll */ }
  }
  setTimeout(poll, 1500);
})();
