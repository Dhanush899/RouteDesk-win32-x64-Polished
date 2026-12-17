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

  var api = { get: get, set: set, format: format, Label: Label, bump: null };
  window.RouteDeskNames = api;
})();
