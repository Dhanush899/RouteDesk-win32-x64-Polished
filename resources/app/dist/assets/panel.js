/* Pump Data: the right-hand data panel can be hidden and shown (the tab on its left edge, or Ctrl+B) and made wider
   or narrower by dragging that edge; the drawing takes the room that is left. The width is kept on this computer and
   fitted to every window size, so it works on any screen. Also the choice of button layout (1, 2 or 3). */
(function () {
  const KEY_W = 'pumpdata-right-width', KEY_OFF = 'pumpdata-right-hidden', KEY_L = 'pumpdata-button-layout';
  const get = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } };
  const put = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, String(v)); } catch (e) { /* this session only */ } };
  window.PumpLayout = {
    get: () => { const v = Number(get(KEY_L, 1)); return v >= 1 && v <= 3 ? v : 1; },
    set: n => { put(KEY_L, n); try { window.RouteDeskNames.bump(); } catch (e) { /* shown on the next change */ } },
  };
  const MIN = 260, CENTER_MIN = 380;
  let ws = null, handle = null, btn = null, ro = null;
  const narrow = () => window.matchMedia('(max-width: 1020px)').matches;
  const hidden = () => get(KEY_OFF, '0') === '1';
  function maxWidth() {
    const total = ws.getBoundingClientRect().width, left = ws.querySelector('.left-panel');
    return Math.max(MIN, Math.min(Math.round(total * 0.62), total - (left ? left.getBoundingClientRect().width : 220) - CENTER_MIN));
  }
  const fit = w => Math.round(Math.max(MIN, Math.min(w, maxWidth())));
  function place() {
    if (!ws || !handle) return;
    const rp = ws.querySelector('.right-panel'), off = hidden(), n = narrow();
    handle.classList.toggle('narrow', n);
    btn.textContent = off ? '\u2039' : '\u203a';
    btn.title = (off ? 'Show' : 'Hide') + ' the data panel (Ctrl+B)' + (n || off ? '' : ' · drag this edge to make it wider or narrower, double-click for the usual width');
    btn.setAttribute('aria-label', off ? 'Show the data panel' : 'Hide the data panel');
    btn.setAttribute('aria-expanded', String(!off));
    if (n) { handle.style.right = ''; return; }
    const R = ws.getBoundingClientRect();
    handle.style.right = off || !rp ? '0px' : Math.max(0, Math.round(R.right - rp.getBoundingClientRect().left - 5)) + 'px';
  }
  function apply() {
    if (!ws) return;
    ws.classList.toggle('pd-right-off', hidden());
    const w = Number(get(KEY_W, 0));
    if (w && !narrow()) ws.style.setProperty('--pd-right-w', fit(w) + 'px'); else ws.style.removeProperty('--pd-right-w');
    place();
  }
  function toggle() { put(KEY_OFF, hidden() ? null : '1'); apply(); }
  function setup(w) {
    ws = w;
    handle = document.createElement('div');
    handle.className = 'pd-split'; handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical');
    btn = document.createElement('button'); btn.type = 'button'; btn.className = 'pd-split-btn';
    handle.append(btn); ws.append(handle);
    btn.addEventListener('click', e => { e.stopPropagation(); toggle(); });
    btn.addEventListener('pointerdown', e => e.stopPropagation());
    handle.addEventListener('dblclick', e => { if (e.target === btn) return; put(KEY_W, null); apply(); });
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || hidden() || narrow()) return;
      e.preventDefault(); handle.setPointerCapture(e.pointerId); document.body.classList.add('pd-resizing');
      const move = ev => { const w2 = fit(ws.getBoundingClientRect().right - ev.clientX); ws.style.setProperty('--pd-right-w', w2 + 'px'); place(); };
      const up = ev => {
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
        document.body.classList.remove('pd-resizing');
        const v = parseInt(ws.style.getPropertyValue('--pd-right-w'), 10); if (v) put(KEY_W, v);
        try { handle.releasePointerCapture(ev.pointerId); } catch (x) { /* already released */ }
      };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
    });
    ro = new ResizeObserver(() => place()); ro.observe(ws);
    apply();
  }
  window.addEventListener('resize', apply);
  window.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || String(e.key).toLowerCase() !== 'b') return;
    const t = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    if (t === 'input' || t === 'textarea' || t === 'select') return;
    e.preventDefault(); toggle();
  });
  // the workspace is drawn by the app: wait for it, and set up again if it is drawn anew
  const watch = () => { const w = document.querySelector('.workspace'); if (w && w !== ws) setup(w); else if (w && handle && !handle.isConnected) setup(w); else if (ws) { const rp = ws.querySelector('.right-panel'); if (rp && !rp._pdSeen) { rp._pdSeen = true; ro.observe(rp); place(); } } };
  new MutationObserver(watch).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', watch);
})();
