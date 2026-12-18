/* RouteDesk - route names for traces.
   Double-click a trace in the left panel to rename it. A named trace is exported / copied as
       <name>
       <tag ids, comma separated>
   Names are remembered on this computer, per drawing file. */
(function () {
  'use strict';
  var STORE = 'routedesk-trace-names';
  var names = {};
  try { names = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (e) { names = {}; }
  var key = function (file, id) { return String(file || '') + '|' + id; };
  var save = function () { try { localStorage.setItem(STORE, JSON.stringify(names)); } catch (e) { /* storage unavailable: names last for this session */ } };

  function get(file, id, fallback) { var n = names[key(file, id)]; return n ? n : fallback; }
  function set(file, id, value) {
    var v = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
    if (v) names[key(file, id)] = v; else delete names[key(file, id)];
    save();
    if (typeof api.bump === 'function') api.bump();
  }

  /* text that goes to Tags.rep / the clipboard */
  function format(file, id, tags) {
    var line = tags.join(',');
    var n = names[key(file, id)];
    return n ? n + '\n' + line : line;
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

  var api = { get: get, set: set, format: format, Label: Label, menu: menu, bump: null };
  window.RouteDeskNames = api;
})();
