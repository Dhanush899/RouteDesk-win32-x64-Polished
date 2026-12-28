/* RouteDesk - route names for traces.
   Double-click a trace in the left panel to rename it. Tags.rep holds, for every exported trace (route),
   a line <route name>|<number of tags> and on the next line that route's tag numbers, comma separated. */
(function () {
  'use strict';
  var names = {};
  var key = function (file, id) { return String(file || '') + '|' + id; };

  function get(file, id, fallback) { var n = names[key(file, id)]; return n ? n : fallback; }
  function set(file, id, value) {
    var v = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
    if (v) names[key(file, id)] = v; else delete names[key(file, id)];
    if (typeof api.bump === 'function') api.bump();
  }

  /* text that goes to Tags.rep / the clipboard */
  function format(file, groups) {
    return groups.map(({ id, tags }) => {
      const label = get(file, id, 'Trace ' + id.slice(1)).replace(/[|\r\n]+/g, ' ').trim() || 'Trace ' + id.slice(1);
      const ids = tags.map(tag => tag.match(/^R-(\d+)$/i)?.[1]).filter(Boolean);
      return label + '|' + ids.length + '\n' + ids.join(',');
    }).join('\n');
  }

  const orderStore = 'routedesk-trace-order-v1';
  let orders = {};
  try { orders = JSON.parse(localStorage.getItem(orderStore) || '{}') || {}; } catch (e) { /* use the default order */ }

  function orderedTraces(drawing, ids) {
    const saved = (orders[drawing] || []).filter(id => ids.includes(id));
    return [...saved, ...ids.filter(id => !saved.includes(id))];
  }

  function restoreTraceLayout(drawing, labels, order) {
    for (const [id, label] of Object.entries(labels)) names[key(drawing, id)] = label;
    orders[drawing] = order;
  }

  function moveTrace(drawing, ids, from, to, after) {
    const order = ids.filter(id => id !== from);
    order.splice(order.indexOf(to) + Number(after), 0, from);
    orders[drawing] = order;
    try { localStorage.setItem(orderStore, JSON.stringify(orders)); } catch (e) { /* keep the order for this session */ }
    api.bump?.();
    return order;
  }

  function holdTrace(event, onDrop) {
    if (event.button !== 0 || event.shiftKey || event.target.closest('input')) return;
    const card = event.currentTarget.closest('[data-trace-id]');
    const list = card.parentElement, rect = card.getBoundingClientRect();
    const startX = event.clientX, startY = event.clientY, pointer = event.pointerId;
    let floating, target, after, slots, sourceIndex;
    const suppressClick = ev => { ev.preventDefault(); ev.stopPropagation(); };
    const timer = window.setTimeout(() => {
      if (!card.isConnected) return;
      const listTop = list.getBoundingClientRect().top;
      const cards = [...list.querySelectorAll('[data-trace-id]')];
      sourceIndex = cards.indexOf(card);
      slots = cards.filter(other => other !== card).map(other => {
        const box = other.getBoundingClientRect();
        return { card: other, midpoint: box.top + box.height / 2 - listTop };
      });
      floating = card.cloneNode(true);
      floating.classList.add('trace-floating');
      floating.setAttribute('aria-hidden', 'true');
      floating.inert = true;
      Object.assign(floating.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px' });
      list.append(floating);
      card.classList.add('trace-drag-source');
      window.addEventListener('click', suppressClick, { capture: true, once: true });
    }, 400);

    function move(ev) {
      if (ev.pointerId !== pointer) return;
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      if (!floating) {
        if (Math.hypot(dx, dy) > 7) finish();
        return;
      }
      floating.style.transform = `translate(${dx}px, ${dy}px)`;
      const bounds = list.getBoundingClientRect();
      const y = ev.clientY - bounds.top;
      let index = slots.findIndex(slot => y < slot.midpoint);
      if (index < 0) index = slots.length;
      const nextAfter = index === slots.length;
      const withinList = ev.clientX >= bounds.left && ev.clientX <= bounds.right &&
        y >= -rect.height && y <= bounds.height + rect.height;
      const nextTarget = withinList && index !== sourceIndex ? slots[nextAfter ? index - 1 : index]?.card : null;
      if (target === nextTarget && after === nextAfter) return;
      target?.classList.remove('trace-drop-before', 'trace-drop-after');
      target = nextTarget;
      after = nextAfter;
      target?.classList.add(after ? 'trace-drop-after' : 'trace-drop-before');
    }

    function finish(ev) {
      if (ev?.pointerId !== undefined && ev.pointerId !== pointer) return;
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      if (!floating) return;
      floating.remove();
      card.classList.remove('trace-drag-source');
      target?.classList.remove('trace-drop-before', 'trace-drop-after');
      window.setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);
      if (ev?.type === 'pointerup' && target) onDrop(card.dataset.traceId, target.dataset.traceId, after);
    }

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  }

  /* label shown on the trace card; double-click to rename */
  function Label(props) {
    var R = props.R, useState = R.useState, useRef = R.useRef, useEffect = R.useEffect, h = R.createElement;
    var st = useState(false), editing = st[0], setEditing = st[1];
    var vs = useState(''), value = vs[0], setValue = vs[1];
    var ref = useRef(null), done = useRef(false);
    useEffect(function () { if (editing && ref.current) { ref.current.focus(); ref.current.select(); } }, [editing]);
    var current = get(props.file, props.id, '');
    var shown = current || props.fallback;
    var stop = function (e) { e.stopPropagation(); };
    var finish = function (commit) {
      if (done.current) return; done.current = true;
      if (commit) set(props.file, props.id, value === props.fallback ? '' : value);
      setEditing(false);
    };
    if (editing) {
      return h('input', {
        ref: ref, value: value, type: 'text', maxLength: 80, spellCheck: false, placeholder: props.fallback,
        'aria-label': 'Route name',
        style: { width: '100%', font: 'inherit', fontWeight: 700, padding: '1px 4px', margin: '-2px 0', border: '1px solid #7ea3bd', borderRadius: 4, background: '#fff', color: '#1d2b38', outline: 'none', boxSizing: 'border-box' },
        onChange: function (e) { setValue(e.target.value); },
        onClick: stop, onMouseDown: stop, onDoubleClick: stop, onPointerDown: stop,
        onKeyDown: function (e) { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } },
        onKeyUp: stop,
        onBlur: function () { finish(true); }
      });
    }
    return h('b', {
      title: 'Double-click to rename this route',
      style: { cursor: 'text' },
      onDoubleClick: function (e) { e.stopPropagation(); e.preventDefault(); done.current = false; setValue(current); setEditing(true); }
    }, shown);
  }

  /* small right-click menu: items = [{label, run, danger}] */
  function menu(ev, items) {
    var old = document.getElementById('routedesk-ctx'); if (old) old.remove();
    var dark = !!document.querySelector('.theme-dark');
    var m = document.createElement('div'); m.id = 'routedesk-ctx';
    m.style.cssText = 'position:fixed;z-index:99999;min-width:150px;padding:4px;border-radius:8px;font:13px system-ui,Segoe UI,Arial,sans-serif;box-shadow:0 6px 22px rgba(0,0,0,.28);border:1px solid ' + (dark ? '#344351' : '#d5dce2') + ';background:' + (dark ? '#1b2733' : '#fff') + ';color:' + (dark ? '#dce4eb' : '#2a3947');
    var close = function () { m.remove(); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc, true); window.removeEventListener('blur', close); };
    var away = function (e) { if (!m.contains(e.target)) close(); };
    var esc = function (e) { if (e.key === 'Escape') close(); };
    items.forEach(function (it) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = it.label;
      b.style.cssText = 'display:block;width:100%;text-align:left;padding:7px 10px;border:0;border-radius:5px;background:transparent;cursor:pointer;font:inherit;color:' + (it.danger ? '#d92d20' : 'inherit');
      b.onmouseenter = function () { b.style.background = dark ? '#243342' : '#f1f4f7'; };
      b.onmouseleave = function () { b.style.background = 'transparent'; };
      b.onclick = function () { close(); it.run(); };
      m.appendChild(b);
    });
    document.body.appendChild(m);
    var w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(ev.clientX, window.innerWidth - w - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(ev.clientY, window.innerHeight - h - 4)) + 'px';
    document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', esc, true); window.addEventListener('blur', close);
  }

  /* one Ctrl+Z history for the whole app: trace changes, removed / added tags, and tags moved between lists */
  var U = window.RouteDeskUndo = {
    stack: [], toast: null,
    push: function (e) { e.ts = Date.now(); U.stack.push(e); if (U.stack.length > 300) U.stack.shift(); },
    dropLast: function (tag) { for (var i = U.stack.length - 1; i >= 0; i--) if (U.stack[i].tag === tag) { U.stack.splice(i, 1); return; } },
    undo: function () {
      var did = null;
      while (U.stack.length && !did) {
        var e = U.stack.pop(), ts = e.ts, labels = [];
        try { if (e.run() !== false) labels.push(e.label); } catch (x) { /* skip */ }
        // changes made in the same moment (e.g. deleting a trace and its tags) are undone together
        while (U.stack.length && Math.abs(U.stack[U.stack.length - 1].ts - ts) < 120) { var n = U.stack.pop(); try { if (n.run() !== false) labels.push(n.label); } catch (x) { /* skip */ } }
        if (labels.length) did = labels[0];
      }
      if (U.toast) { try { U.toast(did ? 'Undone: ' + did : 'Nothing to undo'); } catch (x) { /* ignore */ } }
      return !!did;
    }
  };
  window.addEventListener('keydown', function (ev) {
    if (!(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey || String(ev.key).toLowerCase() !== 'z') return;
    var el = ev.target, tag = el && el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (el && el.isContentEditable)) return;
    ev.preventDefault(); U.undo();
  }, true);

  var api = { get: get, set: set, format: format, Label: Label, menu: menu, orderedTraces, restoreTraceLayout, moveTrace, holdTrace, bump: null };
  window.RouteDeskNames = api;
})();
