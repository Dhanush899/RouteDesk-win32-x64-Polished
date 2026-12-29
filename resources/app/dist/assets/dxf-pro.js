/* RouteDesk DXF engine
   - reads ASCII and binary DXF (clear message for DWG)
   - expands block INSERTs (nested, rotated, scaled, arrays), DIMENSION blocks, ATTRIB text
   - keeps layers, colours, line types, true text height / rotation / alignment
   - canvas viewer: wheel zoom to cursor, drag pan, pinch, fit / zoom-all, layer panel
   - tracing: click returns drawing coordinates; hidden layers are left out of the route graph
*/
(() => {
  'use strict';
  const TAU = Math.PI * 2, DEG = Math.PI / 180, MAX_DEPTH = 10, MAX_POLYS = 3000000;
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

  /* ------------------------------------------------------------------ file reading */
  function isDouble(c) { return (c >= 10 && c <= 59) || (c >= 110 && c <= 149) || (c >= 210 && c <= 239) || (c >= 460 && c <= 469) || (c >= 1010 && c <= 1059); }
  function isInt16(c) { return (c >= 60 && c <= 79) || (c >= 170 && c <= 179) || (c >= 270 && c <= 289) || (c >= 370 && c <= 389) || (c >= 400 && c <= 409) || (c >= 1060 && c <= 1070); }
  function isInt32(c) { return (c >= 90 && c <= 99) || c === 1071; }
  function isInt64(c) { return c >= 160 && c <= 169; }
  function isBool(c) { return c >= 290 && c <= 299; }
  function isChunk(c) { return (c >= 310 && c <= 319) || c === 1004; }

  function binaryToAscii(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), dec = new TextDecoder('utf-8'), n = u8.length, out = [];
    let p = 22;
    const twoByte = u8[22] === 0 && u8[23] === 0;           // R13 and later use 16-bit group codes
    const readStr = () => { let q = p; while (q < n && u8[q] !== 0) q++; const s = dec.decode(u8.subarray(p, q)); p = q + 1; return s; };
    while (p < n) {
      let code;
      if (twoByte) { code = dv.getInt16(p, true); p += 2; }
      else { code = u8[p++]; if (code === 255) { code = dv.getInt16(p, true); p += 2; } }
      let val;
      if (isDouble(code)) { val = String(dv.getFloat64(p, true)); p += 8; }
      else if (isInt16(code)) { val = String(dv.getInt16(p, true)); p += 2; }
      else if (isInt32(code)) { val = String(dv.getInt32(p, true)); p += 4; }
      else if (isInt64(code)) { val = String(Number(dv.getBigInt64(p, true))); p += 8; }
      else if (isBool(code)) { val = String(u8[p++]); }
      else if (isChunk(code)) { const len = u8[p++]; let hex = ''; for (let i = 0; i < len; i++) hex += u8[p + i].toString(16).padStart(2, '0'); p += len; val = hex; }
      else val = readStr();
      out.push(String(code).padStart(3, ' '), val);
      if (code === 0 && val === 'EOF') break;
    }
    return out.join('\n');
  }

  function decodeText(u8) {
    const view = (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) ? u8.subarray(3) : u8;
    try { return new TextDecoder('utf-8', { fatal: true }).decode(view); }
    catch (_) { return new TextDecoder('windows-1252').decode(view); }
  }

  async function readFile(file) {
    const u8 = new Uint8Array(await file.arrayBuffer());
    const head = String.fromCharCode(...u8.subarray(0, 22));
    if (/^AC10\d\d/.test(head)) throw new Error('This is a DWG file. Pump Data reads DXF: in AutoCAD, BricsCAD or LibreCAD choose Save As > DXF, then open that file.');
    if (head.startsWith('AutoCAD Binary DXF')) return binaryToAscii(u8);
    return decodeText(u8);
  }

  /* ------------------------------------------------------------------ text helpers */
  function cleanText(s) {
    if (s == null) return '';
    s = String(s)
      .replace(/\\\\/g, '\u0001').replace(/\\\{/g, '\u0002').replace(/\\\}/g, '\u0003')
      .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/%%[cC]/g, '⌀').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoO]/g, '')
      .replace(/\\S([^;^#\\]*)[\^#\/]([^;]*);/g, '$1/$2')
      .replace(/\\[fFHCcTtQqWwAaKk][^;]*;/g, '')
      .replace(/\\~/g, ' ').replace(/\\[LlOo]/g, '')
      .replace(/[{}]/g, '')
      .replace(/\u0001/g, '\\').replace(/\u0002/g, '{').replace(/\u0003/g, '}');
    return s;
  }
  const textLines = raw => cleanText(raw).split(/\\[Pp]|\n/).map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);

  /* ------------------------------------------------------------------ parser extension: ATTRIB */
  class AttribHandler {
    constructor() { this.ForEntityName = 'ATTRIB'; }
    parseEntity(scanner, curr) {
      const e = { type: 'ATTRIB', startPoint: { x: 0, y: 0 } };
      for (curr = scanner.next(); !scanner.isEOF() && curr.code !== 0; curr = scanner.next()) {
        switch (curr.code) {
          case 1: e.text = curr.value; break;
          case 2: e.tag = curr.value; break;
          case 6: e.lineType = curr.value; break;
          case 8: e.layer = curr.value; break;
          case 10: e.startPoint.x = curr.value; break;
          case 20: e.startPoint.y = curr.value; break;
          case 11: (e.endPoint = e.endPoint || { x: 0, y: 0 }).x = curr.value; break;
          case 21: (e.endPoint = e.endPoint || { x: 0, y: 0 }).y = curr.value; break;
          case 40: e.textHeight = curr.value; break;
          case 41: e.xScale = curr.value; break;
          case 50: e.rotation = curr.value; break;
          case 62: e.colorIndex = curr.value; break;
          case 67: e.inPaperSpace = curr.value !== 0; break;
          case 70: e.invisible = (curr.value & 1) !== 0; break;
          case 72: e.halign = curr.value; break;
          case 74: e.valign = curr.value; break;
          default: break;
        }
      }
      return e;
    }
  }

  /* ------------------------------------------------------------------ parser extensions: HATCH, LEADER */
  class HatchHandler {
    constructor() { this.ForEntityName = 'HATCH'; }
    parseEntity(scanner, curr) {
      const e = { type: 'HATCH', loops: [], solid: false };
      let mode = 'head', path = null, edge = null, grad = false, gcol, gaci, nPaths = 1, done = 0;
      const closePath = () => {
        if (path && path.poly === false && path.edges && path.edges.length) {
          const ed = path.edges.slice(), ends = x => [x[0], x[x.length - 1]];
          const near = (p, skip) => { let b = Infinity; ed.forEach((o, k) => { if (k === skip) return; for (const q of ends(o.seg)) b = Math.min(b, Math.hypot(p[0] - q[0], p[1] - q[1])); }); return b; };
          // a clockwise arc can be written with mirrored angles: use whichever reading meets its neighbours
          ed.forEach((o, k) => { if (o.alt) { const f = c => { const e2 = ends(c); return near(e2[0], k) + near(e2[1], k); }; if (f(o.alt) + 1e-9 < f(o.seg)) o.seg = o.alt; } });
          // join the edges end to end whatever direction each was written in
          const rest = ed.map(o => o.seg), loop = rest.shift().slice();
          while (rest.length) {
            const cur = loop[loop.length - 1]; let bi = 0, bd = Infinity, rev = false;
            rest.forEach((sg, k) => { const d0 = Math.hypot(sg[0][0] - cur[0], sg[0][1] - cur[1]), d1 = Math.hypot(sg[sg.length - 1][0] - cur[0], sg[sg.length - 1][1] - cur[1]); if (d0 < bd) { bd = d0; bi = k; rev = false; } if (d1 < bd) { bd = d1; bi = k; rev = true; } });
            const sg = rest.splice(bi, 1)[0]; for (const q of (rev ? sg.slice().reverse() : sg)) loop.push(q);
          }
          path.pts = loop;
        }
        if (path && path.pts.length > 1) {
          const pp = path.pts; let per = 0; for (let i = 1; i < pp.length; i++) per += Math.hypot(pp[i][0] - pp[i - 1][0], pp[i][1] - pp[i - 1][1]);
          if (Math.hypot(pp[0][0] - pp[pp.length - 1][0], pp[0][1] - pp[pp.length - 1][1]) > 0.03 * per) e.open = true;   // the edges do not close up: do not trust it as a fill
          e.loops.push(pp);
        }
        path = null; edge = null;
      };
      const finishEdge = () => {
        if (!edge || !path) return;
        const E = edge; edge = null;
        let seg = [];
        if (E.t === 1) seg = [[E.x, E.y], [E.x2, E.y2]];
        else if (E.t === 2) { const a0 = E.a0 * DEG, a1 = E.a1 * DEG; if (E.ccw === 0) { seg = arcPts(E.x, E.y, E.r, -a1, -a0, 1.5 * DEG).reverse(); path.edges.push({ seg, alt: arcPts(E.x, E.y, E.r, a0, a1, 1.5 * DEG) }); return; } seg = arcPts(E.x, E.y, E.r, a0, a1, 1.5 * DEG); }
        else if (E.t === 3) {
          const ratio = E.ratio || 1; let s = E.a0 * DEG, t = E.a1 * DEG; if (E.ccw === 0) { const k = s; s = -t; t = -k; }
          while (t <= s) t += TAU;
          const n = Math.max(16, Math.ceil((t - s) / (2 * DEG)));
          for (let i = 0; i <= n; i++) { const u = s + (t - s) * i / n, co = Math.cos(u), si = Math.sin(u); seg.push([E.x + E.mx * co - E.my * ratio * si, E.y + E.my * co + E.mx * ratio * si]); }
        } else if (E.t === 4) seg = E.ctrl.length > 1 ? splinePts({ controlPoints: E.ctrl.map(q => ({ x: q[0], y: q[1] })), knotValues: E.knots, degreeOfSplineCurve: E.deg }) : (E.fit.length > 1 ? E.fit : []);
        if (seg.length > 1) path.edges.push({ seg });
      };
      for (curr = scanner.next(); !scanner.isEOF() && curr.code !== 0; curr = scanner.next()) {
        const c = curr.code, v = curr.value;
        if (c === 8) { e.layer = v; continue; }
        if (c === 6) { e.lineType = v; continue; }
        if (c === 62) { e.colorIndex = v; continue; }
        if (c === 420) { e.color = v; continue; }
        if (c === 67) { e.inPaperSpace = v !== 0; continue; }
        if (c === 450) { grad = v === 1; continue; }
        if (grad && c === 421 && gcol === undefined) { gcol = v; continue; }
        if (grad && c === 63 && gaci === undefined) { gaci = v; continue; }
        if (mode === 'head') { if (c === 70) e.solid = v === 1; if (c === 91) { mode = 'paths'; nPaths = v; } continue; }
        if (mode === 'after') continue;
        if (c === 97) {
          if (edge && edge.t === 4 && !edge.fitSeen) { edge.fitSeen = true; continue; }   // a spline edge writes its own fit-point count with code 97
          finishEdge(); closePath(); if (++done >= nPaths) mode = 'after'; continue;      // 97 ends one boundary path; the hatch may have more
        }
        if (c === 92) { finishEdge(); closePath(); path = { poly: (v & 2) !== 0, pts: [], edges: [], bulge: false, closed: true, vs: [] }; continue; }
        if (!path) continue;
        if (path.poly) {
          if (c === 72) path.bulge = v !== 0;
          else if (c === 73) path.closed = v !== 0;
          else if (c === 10) path.vs.push({ x: v, y: 0, b: 0 });
          else if (c === 20 && path.vs.length) path.vs[path.vs.length - 1].y = v;
          else if (c === 42 && path.vs.length) path.vs[path.vs.length - 1].b = v;
          if (c === 93) path.vs = [];
          path.pts = null;
          // rebuild polyline points lazily when the path closes
          if (!path.rebuild) { path.rebuild = true; const p = path; Object.defineProperty(p, 'pts', { configurable: true, get() { const out = []; const n = p.vs.length; if (!n) return out; out.push([p.vs[0].x, p.vs[0].y]); const cnt = p.closed ? n : n - 1; for (let i = 0; i < cnt; i++) { const a = [p.vs[i].x, p.vs[i].y], b = [p.vs[(i + 1) % n].x, p.vs[(i + 1) % n].y], bu = p.vs[i].b; const sg = Math.abs(bu) > 1e-9 ? bulgePts(a, b, bu) : [a, b]; for (let k = 1; k < sg.length; k++) out.push(sg[k]); } return out; }, set() {} }); }
          continue;
        }
        if (c === 93) continue;
        if (c === 72) { finishEdge(); edge = { t: v, x: 0, y: 0, x2: 0, y2: 0, r: 0, a0: 0, a1: 0, ccw: 1, ratio: 1, mx: 0, my: 0, ctrl: [], fit: [], knots: [], deg: 3 }; continue; }
        if (!edge) continue;
        if (edge.t === 4) { if (c === 10) edge.ctrl.push([v, 0]); else if (c === 20 && edge.ctrl.length) edge.ctrl[edge.ctrl.length - 1][1] = v; else if (c === 40) edge.knots.push(v); else if (c === 94) edge.deg = v; else if (c === 11) edge.fit.push([v, 0]); else if (c === 21 && edge.fit.length) edge.fit[edge.fit.length - 1][1] = v; continue; }
        if (c === 10) edge.x = v; else if (c === 20) edge.y = v;
        else if (c === 11) { edge.x2 = v; edge.mx = v; } else if (c === 21) { edge.y2 = v; edge.my = v; }
        else if (c === 40) { edge.r = v; edge.ratio = v; }
        else if (c === 50) edge.a0 = v; else if (c === 51) edge.a1 = v; else if (c === 73) edge.ccw = v;
      }
      finishEdge(); closePath();
      if (grad) { if (gcol !== undefined) { e.color = gcol; e.colorIndex = undefined; } else if (gaci !== undefined) { e.colorIndex = gaci; } }
      return e;
    }
  }
  class LeaderHandler {
    constructor() { this.ForEntityName = 'LEADER'; }
    parseEntity(scanner, curr) {
      const e = { type: 'LEADER', vertices: [] };
      let first = true;
      for (curr = scanner.next(); !scanner.isEOF() && curr.code !== 0; curr = scanner.next()) {
        const c = curr.code, v = curr.value;
        if (c === 8) e.layer = v; else if (c === 6) e.lineType = v; else if (c === 62) e.colorIndex = v; else if (c === 420) e.color = v; else if (c === 67) e.inPaperSpace = v !== 0;
        else if (c === 10) e.vertices.push({ x: v, y: 0 }); else if (c === 20 && e.vertices.length) e.vertices[e.vertices.length - 1].y = v;
      }
      return e;
    }
  }

  function parse(TR, text) {
    const parser = new TR();
    parser.registerEntityHandler(AttribHandler);
    parser.registerEntityHandler(HatchHandler);
    parser.registerEntityHandler(LeaderHandler);
    return parser.parseSync(text);
  }

  /* ------------------------------------------------------------------ colour */
  function aciToRgb(i) {
    const base = { 1: 0xff0000, 2: 0xffff00, 3: 0x00ff00, 4: 0x00ffff, 5: 0x0000ff, 6: 0xff00ff, 7: 0xffffff, 8: 0x808080, 9: 0xc0c0c0 };
    if (base[i] !== undefined) return base[i];
    if (i >= 250 && i <= 255) { const g = Math.round(51 + (i - 250) * 40.8); return (g << 16) | (g << 8) | g; }
    if (i >= 10 && i <= 249) {
      const k = i - 10, hue = Math.floor(k / 10) * 15, j = k % 10, v = [1, 1, .65, .65, .5, .5, .3, .3, .25, .25][j], s = j % 2 ? .5 : 1;
      const c = v * s, x = c * (1 - Math.abs((hue / 60) % 2 - 1)), m = v - c;
      let r = 0, g = 0, b = 0; const sec = Math.floor(hue / 60);
      [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][sec % 6].forEach((val, idx) => { if (idx === 0) r = val; else if (idx === 1) g = val; else b = val; });
      return (Math.round((r + m) * 255) << 16) | (Math.round((g + m) * 255) << 8) | Math.round((b + m) * 255);
    }
    return 0xffffff;
  }
  const lumOf = c => (0.299 * ((c >> 16) & 255) + 0.587 * ((c >> 8) & 255) + 0.114 * (c & 255)) / 255;
  const hex = c => '#' + (c & 0xffffff).toString(16).padStart(6, '0');
  const colorCache = new Map();
  function paint(col, dark, mono) {
    if (mono) return dark ? '#b9c6d2' : '#38485a';
    const key = col + (dark ? 'd' : 'l');
    let v = colorCache.get(key);
    if (!v) {
      const l = lumOf(col);
      if (!dark && l > 0.82) v = '#2b3a49';          // white / very pale lines would vanish on white paper
      else if (dark && l < 0.05) v = '#e3e9ee';
      else if (dark && l < 0.35) v = hex((((((col >> 16) & 255) + 255) >> 1) << 16) | (((((col >> 8) & 255) + 255) >> 1) << 8) | (((col & 255) + 255) >> 1));
      else if (!dark && l > 0.62) v = hex(((((col >> 16) & 255) * .55) << 16) | ((((col >> 8) & 255) * .55) << 8) | ((col & 255) * .55));
      else v = hex(col);
      colorCache.set(key, v);
    }
    return v;
  }

  /* ------------------------------------------------------------------ matrices [a b c d e f] */
  const IDENT = [1, 0, 0, 1, 0, 0];
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const T = (x, y) => [1, 0, 0, 1, x, y];
  const Rm = a => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
  const S = (x, y) => [x, 0, 0, y, 0, 0];
  const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const pt = p => [num(p && (p.x ?? p[0])), num(p && (p.y ?? p[1]))];

  /* ------------------------------------------------------------------ geometry sampling (local coordinates) */
  function arcPts(cx, cy, r, a0, a1, step) {
    while (a1 <= a0) a1 += TAU;
    const n = Math.max(4, Math.ceil((a1 - a0) / step)), out = new Array(n + 1);
    for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; out[i] = [cx + r * Math.cos(a), cy + r * Math.sin(a)]; }
    return out;
  }
  function bulgePts(a, b, bulge) {
    const dx = b[0] - a[0], dy = b[1] - a[1], chord = Math.hypot(dx, dy), theta = 4 * Math.atan(bulge);
    if (chord < 1e-12 || Math.abs(theta) < 1e-6) return [a, b];
    const off = chord * (1 - bulge * bulge) / (4 * bulge), cx = (a[0] + b[0]) / 2 - dy / chord * off, cy = (a[1] + b[1]) / 2 + dx / chord * off;
    const r = Math.hypot(a[0] - cx, a[1] - cy), s = Math.atan2(a[1] - cy, a[0] - cx), n = Math.max(2, Math.ceil(Math.abs(theta) / (1.5 * DEG)));
    const out = new Array(n + 1);
    for (let i = 0; i <= n; i++) { const t = s + theta * i / n; out[i] = [cx + r * Math.cos(t), cy + r * Math.sin(t)]; }
    out[0] = a; out[n] = b;
    return out;
  }
  function splinePts(e) {
    const fit = (e.fitPoints || []).map(pt);
    if (fit.length > 1) return fit;
    const c = (e.controlPoints || []).map(pt);
    if (c.length < 2) return c;
    const degree = Math.max(1, Math.min(num(e.degreeOfSplineCurve, 3), c.length - 1)), n = c.length - 1;
    let k = (e.knotValues || []).map(Number);
    if (k.length !== n + degree + 2) { k = []; for (let i = 0; i < n + degree + 2; i++) k.push(i <= degree ? 0 : i >= n + 1 ? 1 : (i - degree) / (n - degree + 1)); }
    const lo = k[degree], hi = k[n + 1];
    const at = t => {
      let s = n;
      for (let i = degree; i <= n; i++) if (t >= k[i] && t < k[i + 1]) { s = i; break; }
      if (t >= hi) s = n;
      const d = [];
      for (let j = 0; j <= degree; j++) d.push(c[s - degree + j].slice());
      for (let r = 1; r <= degree; r++) for (let j = degree; j >= r; j--) {
        const i = s - degree + j, den = k[i + degree - r + 1] - k[i], a = den ? Math.max(0, Math.min(1, (t - k[i]) / den)) : 0;
        d[j] = [d[j - 1][0] * (1 - a) + d[j][0] * a, d[j - 1][1] * (1 - a) + d[j][1] * a];
      }
      return d[degree];
    };
    const steps = Math.max(24, Math.min(2048, c.length * 24));
    return Array.from({ length: steps + 1 }, (_, i) => at(lo + (hi - lo) * i / steps));
  }

  const lineStyleId = name => {
    const s = String(name || '').toUpperCase();
    if (!s || s === 'BYLAYER' || s === 'BYBLOCK' || s === 'CONTINUOUS') return 0;
    if (/DASHDOT|CENTER|PHANTOM|DIVIDE/.test(s)) return 2;
    if (/DASH|HIDDEN/.test(s)) return 1;
    if (/DOT/.test(s)) return 3;
    return 0;
  };

  const TAG_RE = /\bR-[0-9]+\b/gi;
  /* tag-type filter: shared with the app, which asks it to narrow the tag list, trace, count and export */
  const TAG_TYPES = [['N', 'Normal tag'], ['S', 'Signal foot tag'], ['SH', 'Shunt foot tag'], ['T', 'TIN discrimination / turnout tag'], ['G', 'Gate tag'], ['X', 'Exit tag'], ['L', 'Adjacent line info. tag'], ['A', 'Adjustment / junction tag']];
  const Filt = window.RouteDeskFilter = {
    off: new Set(),
    apply(list, kind) { return (kind === 'dxf' && Filt.off.size && Array.isArray(list)) ? list.filter(r => !Filt.off.has(r.type || '?')) : list; },
    set(next) { Filt.off = next; Filt.bump(); },
    bump() { try { if (window.RouteDeskNames && window.RouteDeskNames.bump) window.RouteDeskNames.bump(); } catch (e) { /* ignore */ } if (Filt.refresh) Filt.refresh(); if (activeView && activeView.redraw) activeView.redraw(); },
    /* signal / shunt marks the user made by right-click, remembered per drawing file */
    kinds: (() => { try { return JSON.parse(localStorage.getItem('routedesk-tag-kinds') || '{}') || {}; } catch (e) { return {}; } })(),
    scene: null, file: '',
    rehome(sc) {
      if (!sc.tagItems || !sc.sigShLi) return;
      for (const it of sc.tagItems) {
        const t = it.tagRec.type, to = t === 'S' ? sc.sigShLi.sig : t === 'SH' ? sc.sigShLi.sh : it.li0;
        if (to === undefined || to < 0 || it.li === to) continue;
        if (sc.layers[it.li]) sc.layers[it.li].count = Math.max(0, sc.layers[it.li].count - 1);
        it.li = to; sc.layers[to].count++;
      }
    },
    recount(sc) { const c = {}; for (const r of sc.tags) { const k = r.type || '?'; c[k] = (c[k] || 0) + 1; } sc.tagTypes = c; },
    applyKinds(sc, file) {
      Filt.scene = sc; Filt.file = file || '';
      for (const r of sc.tags) if (r.base) r.type = Filt.kinds[Filt.file + '|' + r.id] || r.auto;
      Filt.recount(sc); Filt.rehome(sc);
    },
    mark(id, kind, noUndo) {
      const k = Filt.file + '|' + id, was = Filt.kinds[k], file = Filt.file;
      if (!noUndo && window.RouteDeskUndo) window.RouteDeskUndo.push({ tag: 'K', label: 'tag move ' + id, run: () => { if (Filt.file !== file) return false; Filt.mark(id, was || null, true); } });
      if (kind) Filt.kinds[k] = kind; else delete Filt.kinds[k];
      try { localStorage.setItem('routedesk-tag-kinds', JSON.stringify(Filt.kinds)); } catch (e) { /* ignore */ }
      if (Filt.scene) Filt.applyKinds(Filt.scene, Filt.file);
      Filt.bump();
    },
    /* the tag a search text points at: that exact number first, then one starting with it, then any containing it */
    find(list, q) {
      const s = String(q || '').trim().toLowerCase(), n = s.replace(/^r-?/, '');
      if (!s || !Array.isArray(list)) return { hit: null, count: 0 };
      const all = list.filter(r => { const id = String(r.id).toLowerCase(); return id.includes(s) || (n && id.slice(2).includes(n)); });
      const hit = all.find(r => String(r.id).toLowerCase() === 'r-' + n) || all.find(r => String(r.id).toLowerCase().slice(2).startsWith(n)) || all[0] || null;
      return { hit, count: all.length };
    },
    label(r) { return !r || !r.type ? 'DXF text' : r.type === 'S' ? 'S signal' : r.type === 'SH' ? 'SH shunt' : r.type === 'S?' ? 'S? not sure' : r.type; },
    menu(ev, r) {
      if (!r || !r.base || !window.RouteDeskNames || !window.RouteDeskNames.menu) return;
      const mine = Filt.kinds[Filt.file + '|' + r.id], items = [];
      if (r.type !== 'S') items.push({ label: 'Mark ' + r.id + ' as signal foot (S)', run: () => Filt.mark(r.id, 'S') });
      if (r.type !== 'SH') items.push({ label: 'Mark ' + r.id + ' as shunt (SH)', run: () => Filt.mark(r.id, 'SH') });
      if (mine) items.push({ label: 'Back to automatic', run: () => Filt.mark(r.id, null) });
      ev.preventDefault(); window.RouteDeskNames.menu(ev, items);
    }
  };

  /* ------------------------------------------------------------------ scene builder */
  function buildScene(parsed, rawText) {
    const layerTable = (parsed.tables && parsed.tables.layer && parsed.tables.layer.layers) || {};
    const blocks = parsed.blocks || {};
    const layers = [], layerIndex = new Map();
    const getLayer = name => {
      name = name || '0';
      let i = layerIndex.get(name);
      if (i === undefined) {
        const rec = layerTable[name] || {};
        const color = Number.isFinite(rec.color) ? rec.color : 0xffffff;
        i = layers.push({ name, color, off: false, wasOff: rec.visible === false || rec.frozen === true, count: 0 }) - 1;
        layerIndex.set(name, i);
      }
      return i;
    };
    getLayer('0');
    Object.keys(layerTable).forEach(getLayer);

    const polys = [], fills = [], texts = [], points = [], circles = [];
    const skippedTypes = {};
    let truncated = false, drawnModel = 0;

    const resolveColor = (e, li, ctx) => {
      const ci = e.colorIndex === undefined ? undefined : Math.abs(num(e.colorIndex, 256));
      if (ci === undefined) return Number.isFinite(e.color) ? e.color : layers[li].color;      // true colour (group 420) or by layer
      if (ci === 256) return layers[li].color;
      if (ci === 0) return ctx.color != null ? ctx.color : layers[li].color;
      return Number.isFinite(e.color) ? e.color : aciToRgb(ci);
    };
    const resolveStyle = (e, ctx) => {
      const lt = String(e.lineType || 'BYLAYER').toUpperCase();
      const ls = lt === 'BYBLOCK' ? (ctx.ls || 0) : lineStyleId(lt);
      const w = Number(e.lineweight);
      const lw = Number.isFinite(w) && w >= 50 ? 2 : 1;
      return { ls, lw };
    };

    const pushPoly = (local, closed, li, col, st, ctx) => {
      if (local.length < 2 || polys.length >= MAX_POLYS) { if (polys.length >= MAX_POLYS) truncated = true; return; }
      if (closed) { const a = local[0], b = local[local.length - 1]; if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) local = local.concat([a]); }
      const n = local.length, arr = new Float64Array(n * 2), m = ctx.m;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < n; i++) {
        const q = m === IDENT ? local[i] : ap(m, local[i][0], local[i][1]), x = q[0], y = q[1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        arr[2 * i] = x; arr[2 * i + 1] = y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      polys.push({ p: arr, li, col, ls: st.ls, lw: st.lw, bb: [x0, y0, x1, y1], dim: !!ctx.dim });
      layers[li].count++;
    };

    const textEntity = (e, type, li, col, ctx) => {
      if (e.invisible) return;
      const m = ctx.m;
      let raw = e.text != null ? e.text : e.string, p, h = 0, rot = 0, ha = 'l', va = 'a';
      if (type === 'MTEXT') {
        p = pt(e.position); h = num(e.height);
        if (e.directionVector) rot = Math.atan2(num(e.directionVector.y), num(e.directionVector.x)); else rot = num(e.rotation) * DEG;
        const a = num(e.attachmentPoint, 1) - 1;
        ha = ['l', 'c', 'r'][((a % 3) + 3) % 3] || 'l'; va = ['t', 'm', 'b'][Math.floor(a / 3)] || 't';
      } else {
        h = num(e.textHeight); rot = num(e.rotation) * DEG;
        const H = num(e.halign), V = num(e.valign);
        p = pt(e.startPoint);
        if ((H || V) && H !== 3 && H !== 5 && e.endPoint) p = pt(e.endPoint);
        ha = H === 1 || H === 4 ? 'c' : H === 2 ? 'r' : 'l';
        va = H === 4 ? 'm' : V === 1 ? 'b' : V === 2 ? 'm' : V === 3 ? 't' : 'a';
        if ((H === 3 || H === 5) && e.endPoint) { const s = pt(e.startPoint), q = pt(e.endPoint); rot = Math.atan2(q[1] - s[1], q[0] - s[0]); }
      }
      const lines = textLines(raw);
      if (!lines.length) return;
      const w = ap(m, p[0], p[1]), sc = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
      rot += Math.atan2(m[1], m[0]);
      texts.push({ x: w[0], y: w[1], h: h * sc, rot, lines, li, col, ha, va, tags: null, maxLen: Math.max(...lines.map(l => l.length)) });
      layers[li].count++;
    };

    const handle = (e, ctx, includePaper) => {
      const type = String(e.type || '').toUpperCase();
      if (e.visible === false || (!includePaper && e.inPaperSpace)) return;
      const inherited = ctx.layer;
      const layerName = inherited && (!e.layer || e.layer === '0') ? inherited : (e.layer || '0');
      const li = getLayer(layerName);
      const col = resolveColor(e, li, ctx), st = resolveStyle(e, ctx);
      const step = 1.5 * DEG;
      const flipZ = num(e.extrusionDirectionZ, num(e.extrusionDirection && e.extrusionDirection.z, 1)) < 0;
      const ocs = pts => flipZ ? pts.map(q => [-q[0], q[1]]) : pts;      // mirrored object coordinate system
      switch (type) {
        case 'LINE': {
          const v = e.vertices && e.vertices.length >= 2 ? e.vertices : [e.startPoint, e.endPoint];
          if (v[0] && v[1]) pushPoly([pt(v[0]), pt(v[1])], false, li, col, st, ctx);
          break;
        }
        case 'LWPOLYLINE': case 'POLYLINE': {
          if (e.isPolyfaceMesh || e.is3dPolygonMesh) break;
          const v = e.vertices || [], closed = !!(e.shape || e.closed);
          if (v.length < 2) break;
          const out = [pt(v[0])], count = closed ? v.length : v.length - 1;
          for (let i = 0; i < count; i++) {
            const a = pt(v[i]), b = pt(v[(i + 1) % v.length]), bulge = num(v[i].bulge);
            const seg = Math.abs(bulge) > 1e-9 ? bulgePts(a, b, bulge) : [a, b];
            for (let k = 1; k < seg.length; k++) out.push(seg[k]);
          }
          pushPoly(ocs(out), false, li, col, st, ctx);
          break;
        }
        case 'ARC': pushPoly(ocs(arcPts(...pt(e.center), num(e.radius), num(e.startAngle), num(e.endAngle), step)), false, li, col, st, ctx); break;
        case 'CIRCLE': { const c0 = ocs([pt(e.center)])[0], cw = ap(ctx.m, c0[0], c0[1]); circles.push({ x: cw[0], y: cw[1], r: num(e.radius) * Math.hypot(ctx.m[0], ctx.m[1]) }); }
          pushPoly(ocs(arcPts(...pt(e.center), num(e.radius), 0, TAU, 2.25 * DEG)), false, li, col, st, ctx); break;
        case 'ELLIPSE': {
          const c = pt(e.center), a = pt(e.majorAxisEndPoint), ratio = num(e.axisRatio, 1);
          let s = num(e.startAngle, 0), t = num(e.endAngle, TAU);
          if (Math.abs(t - s) < 1e-9) { s = 0; t = TAU; }
          while (t <= s) t += TAU;
          const n = Math.max(16, Math.ceil((t - s) / (2 * DEG))), out = [];
          for (let i = 0; i <= n; i++) { const u = s + (t - s) * i / n, co = Math.cos(u), si = Math.sin(u); out.push([c[0] + a[0] * co - a[1] * ratio * si, c[1] + a[1] * co + a[0] * ratio * si]); }
          pushPoly(out, false, li, col, st, ctx);
          break;
        }
        case 'SPLINE': pushPoly(splinePts(e), !!e.closed, li, col, st, ctx); break;
        case '3DFACE': { const v = (e.vertices || []).map(pt); if (v.length > 1) pushPoly(v, true, li, col, st, ctx); break; }
        case 'SOLID': {
          const q = e.points || []; if (q.length < 3) break;
          const quad = q.length > 3 && q[3] ? [pt(q[0]), pt(q[1]), pt(q[3]), pt(q[2])] : [pt(q[0]), pt(q[1]), pt(q[2])];
          const w = quad.map(v => ap(ctx.m, v[0], v[1]));
          fills.push({ pts: w, li, col, bb: [Math.min(...w.map(v => v[0])), Math.min(...w.map(v => v[1])), Math.max(...w.map(v => v[0])), Math.max(...w.map(v => v[1]))] });
          layers[li].count++;
          break;
        }
        case 'LEADER': { const v = (e.vertices || []).map(pt); if (v.length > 1) pushPoly(v, false, li, col, st, ctx); break; }
        case 'HATCH': {
          const loops = (e.loops || []).filter(l => l.length > 2);
          if (e.open) { for (const l of loops) pushPoly(l, false, li, col, st, ctx); break; }
          {
            const wl = loops.map(l => l.map(q => ap(ctx.m, q[0], q[1])));
            if (wl.length) {
              const bb = [Infinity, Infinity, -Infinity, -Infinity];
              for (const l of wl) for (const q of l) { if (q[0] < bb[0]) bb[0] = q[0]; if (q[1] < bb[1]) bb[1] = q[1]; if (q[0] > bb[2]) bb[2] = q[0]; if (q[1] > bb[3]) bb[3] = q[1]; }
              // a hatch made of separate pieces (no boundary inside another, e.g. the two halves of one track band): one fill per piece
              const inLoop = (l, x, y) => { let c = false; for (let i = 0, j = l.length - 1; i < l.length; j = i++) { const a = l[i], b = l[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
              const apart = wl.length > 1 && wl.every((l, i) => wl.every((k, j) => i === j || !inLoop(k, l[0][0], l[0][1])));
              if (apart) for (const l of wl) {
                const b1 = [Infinity, Infinity, -Infinity, -Infinity];
                for (const q of l) { if (q[0] < b1[0]) b1[0] = q[0]; if (q[1] < b1[1]) b1[1] = q[1]; if (q[0] > b1[2]) b1[2] = q[0]; if (q[1] > b1[3]) b1[3] = q[1]; }
                fills.push({ pts: l, loops: [l], li, col, bb: b1, alpha: (e.solid || bandLike([l])) ? 1 : 0.16 }); layers[li].count++;
              }
              else { fills.push({ pts: wl[0], loops: wl, li, col, bb, alpha: (e.solid || bandLike(wl)) ? 1 : 0.16 }); layers[li].count++; }
            }
          }
          break;
        }
        case 'POINT': { const w = ap(ctx.m, ...pt(e.position)); points.push({ x: w[0], y: w[1], li, col }); layers[li].count++; break; }
        case 'TEXT': case 'MTEXT': case 'ATTRIB': textEntity(e, type, li, col, ctx); break;
        case 'ATTDEF': break;
        case 'DIMENSION': {
          const blk = e.block && blocks[e.block];
          if (blk && blk.entities && ctx.depth < MAX_DEPTH) walk(blk.entities, { ...ctx, layer: layerName, color: col, ls: st.ls, dim: true, depth: ctx.depth + 1 }, includePaper);
          break;
        }
        case 'INSERT': {
          const blk = blocks[e.name];
          if (!blk || !blk.entities || ctx.depth >= MAX_DEPTH) break;
          const sx = num(e.xScale, 1) || 1, sy = num(e.yScale, 1) || 1, rot = num(e.rotation) * DEG, pos = pt(e.position), base = pt(blk.position);
          const cols = Math.max(1, Math.min(2000, num(e.columnCount, 1))), rows = Math.max(1, Math.min(2000, num(e.rowCount, 1)));
          const cs = num(e.columnSpacing), rs = num(e.rowSpacing);
          const local = mul(S(sx, sy), T(-base[0], -base[1]));
          for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
            if (polys.length >= MAX_POLYS) { truncated = true; return; }
            const m = mul(ctx.m, mul(T(pos[0], pos[1]), mul(Rm(rot), mul(T(c * cs, r * rs), local))));
            walk(blk.entities, { m, layer: layerName, color: col, ls: st.ls, dim: ctx.dim, depth: ctx.depth + 1 }, includePaper);
          }
          break;
        }
        default: skippedTypes[type] = (skippedTypes[type] || 0) + 1;
      }
    };
    const walk = (list, ctx, includePaper) => { for (const e of list) handle(e, ctx, includePaper); };

    walk(parsed.entities || [], { m: IDENT, layer: null, color: null, ls: 0, dim: false, depth: 0 }, false);
    if (!polys.length && !texts.length && !fills.length && !points.length) {
      walk(parsed.entities || [], { m: IDENT, layer: null, color: null, ls: 0, dim: false, depth: 0 }, true);     // drawings kept only in a paper-space layout
    }
    drawnModel = polys.length;
    if (!polys.length && !texts.length && !fills.length && !points.length) {
      throw new Error('No drawable lines, arcs, polylines, circles, splines, blocks or text were found in this DXF.');
    }

    /* extents (robust: a stray far-away entity must not shrink the drawing to a dot) */
    let fx0 = Infinity, fy0 = Infinity, fx1 = -Infinity, fy1 = -Infinity;
    const xs = [], ys = [];
    const grow = (x, y) => { if (x < fx0) fx0 = x; if (x > fx1) fx1 = x; if (y < fy0) fy0 = y; if (y > fy1) fy1 = y; xs.push(x); ys.push(y); };
    for (const q of polys) { grow(q.bb[0], q.bb[1]); grow(q.bb[2], q.bb[3]); }
    for (const q of fills) { grow(q.bb[0], q.bb[1]); grow(q.bb[2], q.bb[3]); }
    for (const q of points) grow(q.x, q.y);
    if (!xs.length) for (const q of texts) grow(q.x, q.y);
    const quant = (arr, q) => { const a = Float64Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; };
    // window of "normal" geometry, then the tight box of everything inside it (stray far-away objects are left out of the first view)
    const wx0 = quant(xs, .02), wx1 = quant(xs, .98), wy0 = quant(ys, .02), wy1 = quant(ys, .98);
    const wmx = (wx1 - wx0) * .5, wmy = (wy1 - wy0) * .5;
    const inWin = (x, y) => x >= wx0 - wmx && x <= wx1 + wmx && y >= wy0 - wmy && y <= wy1 + wmy;
    let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
    const take = (x0, y0, x1, y1) => { if (inWin((x0 + x1) / 2, (y0 + y1) / 2)) { if (x0 < rx0) rx0 = x0; if (x1 > rx1) rx1 = x1; if (y0 < ry0) ry0 = y0; if (y1 > ry1) ry1 = y1; } };
    for (const q of polys) take(q.bb[0], q.bb[1], q.bb[2], q.bb[3]);
    for (const q of fills) take(q.bb[0], q.bb[1], q.bb[2], q.bb[3]);
    for (const q of points) take(q.x, q.y, q.x, q.y);
    if (!(rx1 >= rx0) || !(ry1 >= ry0)) { rx0 = fx0; rx1 = fx1; ry0 = fy0; ry1 = fy1; }
    const span = Math.max(rx1 - rx0, ry1 - ry0, 1e-6);
    const pad = span * 0.03;
    const bounds = { minX: rx0 - pad, minY: ry0 - pad, maxX: rx1 + pad, maxY: ry1 + pad };
    const fullBounds = { minX: fx0 - pad, minY: fy0 - pad, maxX: fx1 + pad, maxY: fy1 + pad };

    /* text: fallback height, tags */
    const fallbackH = span * 0.006, labels = [], tags = [], tagIndex = new Map();
    for (const t of texts) {
      if (!(t.h > 0)) t.h = fallbackH;
      const cw = 0.62 * t.h, cosr = Math.cos(t.rot), sinr = Math.sin(t.rot), n = t.lines.length;
      t.lines.forEach((line, li) => {
        labels.push(line);
        TAG_RE.lastIndex = 0;
        let m;
        while ((m = TAG_RE.exec(line))) {
          const id = m[0].toUpperCase(), w = line.length * cw, startOff = t.ha === 'c' ? -w / 2 : t.ha === 'r' ? -w : 0;
          const along = startOff + (m.index + m[0].length / 2) * cw;
          const lineOff = t.va === 't' ? -li * 1.4 * t.h : t.va === 'm' ? -(li - (n - 1) / 2) * 1.4 * t.h : -(li - (n - 1)) * 1.4 * t.h;
          const up = (t.va === 't' ? -t.h * 0.5 : t.va === 'b' || t.va === 'a' ? t.h * 0.5 : 0) + lineOff;
          const x = t.x + along * cosr - up * sinr, y = t.y + along * sinr + up * cosr;
          const rec = { id, page: 0, x, y, size: t.h };
          tags.push(rec);
          (tagIndex.get(id) || tagIndex.set(id, []).get(id)).push(rec);
          (t.tags || (t.tags = [])).push({ id, line: li, index: m.index, length: m[0].length, rec });
        }
      });
    }

    /* tag type = the letter printed beside each R tag in its flag (N S T G X L A); each letter serves one tag, nearest pairs first */
    const tagTypes = {};
    let postInfo = null;
    const sigShLi = { sig: -1, sh: -1 }, tagItems = [];
    {
      const TYPES = 'NSTGXLA', lets = [];
      for (const t of texts) {
        if (t.lines.length !== 1) continue;
        const sv = String(t.lines[0]).trim().toUpperCase();
        if (sv.length === 1 && TYPES.indexOf(sv) >= 0) lets.push({ x: t.x, y: t.y, c: sv, rot: t.rot || 0, t, used: false });
      }
      if (lets.length && tags.length) {
        const sizes = tags.map(r => r.size).sort((a, b) => a - b);
        const R = 9.5 * (sizes[sizes.length >> 1] || fallbackH), cell = Math.max(R, 1e-6), grid = new Map();
        lets.forEach((l, i) => { const k = Math.floor(l.x / cell) + ',' + Math.floor(l.y / cell); (grid.get(k) || grid.set(k, []).get(k)).push(i); });
        const pairs = [];
        tags.forEach((r, ti) => {
          const gx = Math.floor(r.x / cell), gy = Math.floor(r.y / cell);
          for (let ax = gx - 1; ax <= gx + 1; ax++) for (let ay = gy - 1; ay <= gy + 1; ay++) {
            const arr = grid.get(ax + ',' + ay); if (!arr) continue;
            for (const li of arr) { const d = Math.hypot(lets[li].x - r.x, lets[li].y - r.y); if (d <= R) pairs.push([d, ti, li]); }
          }
        });
        pairs.sort((a, b) => a[0] - b[0]);
        for (const [, ti, li] of pairs) { if (tags[ti].type || lets[li].used) continue; tags[ti].type = lets[li].c; tags[ti].lx = lets[li].x; tags[ti].ly = lets[li].y; tags[ti].lrot = lets[li].rot; tags[ti].lt = lets[li].t; lets[li].used = true; }
      }
      /* the same R number also appears in the tag-ID table (no type letter); the real tag on the layout wins, the table copy is dropped */
      const typedIds = new Set(tags.filter(r => r.type).map(r => r.id));
      for (let i = tags.length - 1; i >= 0; i--) {
        const r = tags[i];
        if (r.type || !typedIds.has(r.id)) continue;
        tags.splice(i, 1);
        const arr = tagIndex.get(r.id); if (arr) { const k = arr.indexOf(r); if (k >= 0) arr.splice(k, 1); }
      }
      /* S tags are either a signal foot or a shunt foot. Primary clue = the symbol on the post the tag's arrow leads to:
         lamp circles (touching equal circles) = signal, a quarter-disc with dots and no lamps = shunt (a post carrying both is a signal).
         Second clue = the signal name beside the post (S## signal, SH### shunt). If the clues disagree or none is clear -> 'S?' (not sure). */
      {
        const sTags = tags.filter(r => r.type === 'S');
        if (sTags.length || circles.length > 5) {
          const sizes2 = tags.map(r => r.size).sort((a, b) => a - b), u = (sizes2[sizes2.length >> 1] || fallbackH) / 1.5;
          const keyOf = (x, y, c) => Math.floor(x / c) + ',' + Math.floor(y / c);
          const gridOf = (arr, c) => { const g = new Map(); arr.forEach((q, i) => { const k = keyOf(q.x, q.y, c); (g.get(k) || g.set(k, []).get(k)).push(i); }); return g; };
          const near = (g, x, y, c, fn) => { const gx = Math.floor(x / c), gy = Math.floor(y / c); for (let ax = gx - 1; ax <= gx + 1; ax++) for (let ay = gy - 1; ay <= gy + 1; ay++) { const a2 = g.get(ax + ',' + ay); if (a2) for (const i of a2) fn(i); } };
          const makeUF = n => { const p = Array.from({ length: n }, (_, i) => i); const f = i => { while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; }; return { f, u: (a, b) => { p[f(a)] = f(b); } }; };
          const syms = [];
          // lamp groups: two or more touching circles of equal radius
          const big = circles.filter(c => c.r >= 1.2 * u), bc = 10 * u, bg = gridOf(big, bc), bu = makeUF(big.length);
          big.forEach((c, i) => near(bg, c.x, c.y, bc, j => { if (j < i) { const k = big[j]; if (Math.abs(c.r - k.r) < 0.05 * u && Math.abs(Math.hypot(c.x - k.x, c.y - k.y) - 2 * c.r) < 0.25 * c.r) bu.u(i, j); } }));
          const lg = new Map(); big.forEach((c, i) => { const k = bu.f(i); (lg.get(k) || lg.set(k, []).get(k)).push(c); });
          for (const v of lg.values()) if (v.length >= 2) syms.push({ k: 'L', x: v.reduce((a, c) => a + c.x, 0) / v.length, y: v.reduce((a, c) => a + c.y, 0) / v.length });
          // shunt symbol: a few small dots close together
          const sm = circles.filter(c => c.r >= 0.4 * u && c.r <= 0.7 * u), sc = 4.5 * u, sg = gridOf(sm, sc), su = makeUF(sm.length);
          sm.forEach((c, i) => near(sg, c.x, c.y, sc, j => { if (j < i && Math.hypot(c.x - sm[j].x, c.y - sm[j].y) < 4.5 * u) su.u(i, j); }));
          const dg = new Map(); sm.forEach((c, i) => { const k = su.f(i); (dg.get(k) || dg.set(k, []).get(k)).push(c); });
          for (const v of dg.values()) if (v.length >= 2) syms.push({ k: v.length >= 3 ? 'D' : 'G', x: v.reduce((a, c) => a + c.x, 0) / v.length, y: v.reduce((a, c) => a + c.y, 0) / v.length });
          // posts = symbols in a row (lamps, calling-on circle, disc), tag -> nearest post, one tag per post
          const pc = 26 * u, pg = gridOf(syms, pc), pu = makeUF(syms.length);
          syms.forEach((q, i) => near(pg, q.x, q.y, pc, j => { if (j < i && Math.hypot(q.x - syms[j].x, q.y - syms[j].y) <= pc) pu.u(i, j); }));
          const posts = new Map(); syms.forEach((q, i) => { const k = pu.f(i); (posts.get(k) || posts.set(k, []).get(k)).push(q); });
          const postArr = [...posts.values()], pairs = [], reach = 60 * u;
          Filt.debug = { syms, postArr, u }; postInfo = { postArr, u };
          /* the arrow always leaves the flag on the side opposite the R-number label, so only look for the post on that side */
          const sideOf = r => {
            if (r.lx === undefined) return null;
            let nx = -Math.sin(r.lrot), ny = Math.cos(r.lrot); const dl = (r.x - r.lx) * nx + (r.y - r.ly) * ny;
            if (Math.abs(dl) < 0.3 * u) return null;
            if (dl < 0) { nx = -nx; ny = -ny; }
            return { nx, ny };
          };
          const verdictOf = ps => ps.some(q => q.k === 'D') && !ps.some(q => q.k === 'L') ? 'SH' : 'S';
          const vmap = new Map();     // (tag, post-side) -> verdict from the symbols on the arrow's side only
          sTags.forEach((r, ti) => {
            const sd = sideOf(r), bit = sd ? ((sd.nx + 0.37 * sd.ny) >= 0 ? 1 : 0) : 2;
            postArr.forEach((ps, pi) => {
              let md = Infinity; const vs = [];
              for (const q of ps) {
                if (sd && (q.x - r.lx) * sd.nx + (q.y - r.ly) * sd.ny > 0.5 * u) continue;
                vs.push(q); const dd = Math.hypot(q.x - r.x, q.y - r.y); if (dd < md) md = dd;
              }
              if (vs.length && md <= reach) { const item = pi * 3 + bit; pairs.push([md, ti, item]); vmap.set(ti * 1e6 + item, verdictOf(vs)); }
            });
          });
          const unsure = new Set();        // two different posts almost equally close: cannot tell which one the arrow leads to
          sTags.forEach((r, ti) => {
            const mine = pairs.filter(q => q[1] === ti).sort((a, b) => a[0] - b[0]);
            if (mine.length > 1 && mine[1][0] <= mine[0][0] * 1.3 + u && vmap.get(ti * 1e6 + mine[0][2]) !== vmap.get(ti * 1e6 + mine[1][2])) unsure.add(ti);
          });
          pairs.sort((a, b) => a[0] - b[0]);
          const tu = new Set(), pused = new Set(), sym = new Map();
          const asg = new Map(), cost = new Map(pairs.map(q => [q[1] * 1e6 + q[2], q[0]]));
          for (const [, ti, pi] of pairs) { if (tu.has(ti) || pused.has(pi)) continue; tu.add(ti); pused.add(pi); asg.set(ti, pi); }
          // nearest-first can hand a tag its neighbour's post; swap two tags' posts while that makes the total distance shorter
          for (let pass = 0; pass < 6; pass++) {
            let changed = false; const ent = [...asg.entries()];
            for (let a = 0; a < ent.length; a++) for (let b2 = a + 1; b2 < ent.length; b2++) {
              const [t1, p1] = [ent[a][0], asg.get(ent[a][0])], [t2, p2] = [ent[b2][0], asg.get(ent[b2][0])];
              const c12 = cost.get(t1 * 1e6 + p2), c21 = cost.get(t2 * 1e6 + p1);
              if (c12 === undefined || c21 === undefined) continue;
              if (c12 + c21 < cost.get(t1 * 1e6 + p1) + cost.get(t2 * 1e6 + p2) - 1e-9) { asg.set(t1, p2); asg.set(t2, p1); changed = true; }
            }
            if (!changed) break;
          }
          asg.forEach((item, ti) => sym.set(ti, vmap.get(ti * 1e6 + item)));
          // TagPos.rep: remember where the post each S tag leads to stands (signal id and above/below the track)
          asg.forEach((item, ti) => { const ps = postArr[Math.floor(item / 3)]; if (ps && ps.length) sTags[ti].post = { x: ps.reduce((a, q) => a + q.x, 0) / ps.length, y: ps.reduce((a, q) => a + q.y, 0) / ps.length }; });
          // names
          const nameRe = /^(SH|S)\s?\d+[A-Za-z]?$/i, names = [];
          for (const t of texts) {
            if (t.lines.length !== 1) continue;
            const sv = String(t.lines[0]).trim();
            if (nameRe.test(sv)) names.push({ x: t.x, y: t.y, h: t.h || fallbackH, sh: /^SH/i.test(sv) });
          }
          sTags.forEach((r, ti) => {
            r.base = 'S';
            let n0 = null, bd = Infinity;
            for (const n of names) { const dd = Math.hypot(n.x - r.x, n.y - r.y); if (dd < bd) { bd = dd; n0 = n; } }
            let nv = null;
            if (n0 && bd <= 22 * (r.size || fallbackH)) {
              const row = names.filter(n => Math.hypot(n.x - n0.x, n.y - n0.y) < n0.h * 25 && (Math.abs(n.y - n0.y) < n0.h * 1.2 || Math.abs(n.x - n0.x) < n0.h * 1.2));
              nv = row.some(n => !n.sh) ? 'S' : 'SH';
            }
            const sv = unsure.has(ti) ? null : (sym.get(ti) || null);
            r.type = r.auto = sv ? (sv === 'SH' && nv === 'S' ? 'S?' : sv) : (nv || 'S?');
          });
        }
      }
      for (const r of tags) { const k = r.type || '?'; tagTypes[k] = (tagTypes[k] || 0) + 1; }
    }

    /* two layers of their own for the signal posts: SIGNALS (lamp circles) and SHUNT SIGNALS (quarter-disc with dots, no lamps).
       Each post takes the small drawing items around its symbols: stems, circles, discs, lamp fills and its name label. */
    if (postInfo && postInfo.postArr.length) {
      const u = postInfo.u, M = 9 * u, lblRe = /^[A-Z]{1,2}\s?\d{1,4}[A-Za-z]?$/i;
      const reg = [];
      for (const ps of postInfo.postArr) {
        const hasL = ps.some(q => q.k === 'L'), hasD = ps.some(q => q.k === 'D');
        if (!hasL && !hasD) continue;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cx = 0, cy = 0;
        for (const q of ps) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; cx += q.x; cy += q.y; }
        reg.push({ x0: x0 - M, y0: y0 - M, x1: x1 + M, y1: y1 + M, cx: cx / ps.length, cy: cy / ps.length, sig: hasL });
      }
        const sigL = () => { if (sigShLi.sig < 0) sigShLi.sig = layers.push({ name: 'ALL SIGNALS', color: 0xd92d20, off: false, count: 0 }) - 1; return sigShLi.sig; };
        const shL = () => { if (sigShLi.sh < 0) sigShLi.sh = layers.push({ name: 'ALL SHUNT SIGNALS', color: 0x2563eb, off: false, count: 0 }) - 1; return sigShLi.sh; };
        const setLi = (item, to) => { const old = item.li; if (old === to) return; if (layers[old]) layers[old].count = Math.max(0, layers[old].count - 1); item.li = to; layers[to].count++; };
        const move = (item, r) => setLi(item, r.sig ? sigL() : shL());
      if (reg.length) {
        const cell = 40 * u, grid = new Map();
        reg.forEach((r, i) => { for (let gx = Math.floor(r.x0 / cell); gx <= Math.floor(r.x1 / cell); gx++) for (let gy = Math.floor(r.y0 / cell); gy <= Math.floor(r.y1 / cell); gy++) { const k = gx + ',' + gy; (grid.get(k) || grid.set(k, []).get(k)).push(i); } });
        const pick = (bx0, by0, bx1, by1, needInside) => {
          const mx = (bx0 + bx1) / 2, my = (by0 + by1) / 2, list = grid.get(Math.floor(mx / cell) + ',' + Math.floor(my / cell));
          let best = null, bd = Infinity;
          if (list) for (const i of list) {
            const r = reg[i];
            const ok = needInside ? (mx >= r.x0 && mx <= r.x1 && my >= r.y0 && my <= r.y1) : (bx1 >= r.x0 && bx0 <= r.x1 && by1 >= r.y0 && by0 <= r.y1);
            if (!ok) continue;
            const dd = Math.hypot(mx - r.cx, my - r.cy); if (dd < bd) { bd = dd; best = r; }
          }
          return best;
        };
        for (const q of polys) {
          if (q.dim) continue;
          const w = q.bb[2] - q.bb[0], hgt = q.bb[3] - q.bb[1];
          if (Math.hypot(w, hgt) > 45 * u) continue;
          const r = pick(q.bb[0], q.bb[1], q.bb[2], q.bb[3], false); if (r) move(q, r);
        }
        for (const q of fills) {
          const w = q.bb[2] - q.bb[0], hgt = q.bb[3] - q.bb[1];
          if (Math.max(w, hgt) > 8 * u || Math.max(w, hgt) > 1.4 * Math.max(Math.min(w, hgt), 1e-9)) continue;     // small and round: lamp fills
          const r = pick(q.bb[0], q.bb[1], q.bb[2], q.bb[3], true); if (r) move(q, r);
        }
        for (const t of texts) {
          if (t.tags || t.lines.length !== 1 || !lblRe.test(String(t.lines[0]).trim())) continue;
          const r = pick(t.x, t.y, t.x, t.y, true); if (r) move(t, r);
        }
      }
      /* the tag attached to each post (flag, arrow head, letter, R-number, its box and elevation) goes with it */
      sigL(); shL();
      const tc = 30 * u, cellOf = (x, y) => Math.floor(x / tc) + ',' + Math.floor(y / tc), gP = new Map(), gF = new Map(), gT = new Map();
      const addG = (g, x, y, it) => { const k = cellOf(x, y); (g.get(k) || g.set(k, []).get(k)).push(it); };
      for (const q of polys) if (!q.dim && Math.hypot(q.bb[2] - q.bb[0], q.bb[3] - q.bb[1]) <= 10 * u) addG(gP, (q.bb[0] + q.bb[2]) / 2, (q.bb[1] + q.bb[3]) / 2, q);
      for (const q of fills) if (Math.hypot(q.bb[2] - q.bb[0], q.bb[3] - q.bb[1]) <= 6 * u) addG(gF, (q.bb[0] + q.bb[2]) / 2, (q.bb[1] + q.bb[3]) / 2, q);
      for (const t of texts) addG(gT, t.x, t.y, t);
      const around = (g, x, y, fn) => { const gx = Math.floor(x / tc), gy = Math.floor(y / tc); for (let ax = gx - 1; ax <= gx + 1; ax++) for (let ay = gy - 1; ay <= gy + 1; ay++) { const a = g.get(ax + ',' + ay); if (a) for (const it of a) fn(it); } };
      const own = new Set(), elevRe = /^\d{3,4}\.\d{3}$/;
      const take = (it, r) => { if (own.has(it)) return; own.add(it); it.tagRec = r; it.li0 = it.li; tagItems.push(it); };
      for (const r of tags) {
        if (!r.base || r.lx === undefined) continue;
        around(gP, r.lx, r.ly, q => { const cx = (q.bb[0] + q.bb[2]) / 2, cy = (q.bb[1] + q.bb[3]) / 2; if (Math.hypot(cx - r.lx, cy - r.ly) <= 5 * u || Math.hypot(cx - r.x, cy - r.y) <= 6 * u) take(q, r); });
        around(gF, r.lx, r.ly, q => { const cx = (q.bb[0] + q.bb[2]) / 2, cy = (q.bb[1] + q.bb[3]) / 2; if (Math.hypot(cx - r.lx, cy - r.ly) <= 4 * u) take(q, r); });
        if (r.lt) take(r.lt, r);
        around(gT, r.x, r.y, t => {
          if (t.tags && t.tags.some(g => g.rec === r)) { take(t, r); return; }
          if (!t.tags && t.lines.length === 1 && elevRe.test(String(t.lines[0]).trim()) && Math.hypot(t.x - r.x, t.y - r.y) <= 9 * u) take(t, r);
        });
      }
    }

    /* a layer of its own for the N tags, e.g. (N-124), so they can be switched on and off like the S TAG layer */
    {
      const nRe = /^\(?\s*N\s*-\s*\d+[A-Za-z]?\s*\)?$/i;
      let ni = -1;
      for (const t of texts) {
        if (!t.lines.length || !t.lines.every(l => nRe.test(String(l).trim()))) continue;
        if (ni < 0) ni = layers.push({ name: 'N TAGS', color: layers[t.li] ? layers[t.li].color : 0xff00aa, off: false, count: 0 }) - 1;
        if (layers[t.li]) layers[t.li].count = Math.max(0, layers[t.li].count - 1);
        t.li = ni; layers[ni].count++;
      }
    }

    /* first view: when the drawing has route tags, frame the area they cover (title blocks and borders sit outside it) */
    let viewBounds = bounds;
    if (tags.length >= 5) {
      const tx = tags.map(t => t.x), ty = tags.map(t => t.y);
      const ax = quant(tx, .02), bx = quant(tx, .98), ay = quant(ty, .02), by = quant(ty, .98);
      const px = Math.max((bx - ax) * .12, 1e-6), py = Math.max((by - ay) * .12, 1e-6);
      if (bx > ax && by > ay) viewBounds = { minX: ax - px, minY: ay - py, maxX: bx + px, maxY: by + py };
    }

    /* draw groups (one path per colour/line style) */
    const groupMap = new Map();
    for (const q of polys) {
      const key = q.col + '|' + q.ls + '|' + q.lw;
      let g = groupMap.get(key);
      if (!g) groupMap.set(key, g = { col: q.col, ls: q.ls, lw: q.lw, items: [] });
      g.items.push(q);
    }

    /* skipped entity types worth telling the user about */
    const notDrawn = {};
    const rawSkip = rawText ? (rawText.match(/(?:^|\n)\s*0\s*\r?\n(MLEADER|WIPEOUT|IMAGE|MLINE|ACAD_PROXY_ENTITY|OLE2FRAME|REGION|3DSOLID|XLINE|RAY)\s*\r?(?=\n)/g) || []) : [];
    for (const s of rawSkip) { const k = s.trim().split(/\s+/).pop(); notDrawn[k] = (notDrawn[k] || 0) + 1; }

    const scene = {
      kind: 'dxf-pro', bounds, viewBounds, fullBounds, layers, groups: [...groupMap.values()], polys, fills, points, texts,
      tags, tagTypes, tagIndex, labels, notDrawn, tagItems, sigShLi, truncated, drawnPolys: drawnModel,
      lines: [], polylines: [], circles: [], _traceCache: new Map()
    };
    let cachedEntities = null;
    let cachedCl = null;
    Object.defineProperty(scene, 'centerlines', { enumerable: true, configurable: true, get() { return cachedCl || (cachedCl = buildCenterlines(scene)); } });
    Object.defineProperty(scene, 'entities', { enumerable: true, configurable: true, get() { return cachedEntities || (cachedEntities = entitiesFor(scene, null)); } });
    return { scene, labels, tags };
  }


  /* a long, thin hatch is a track band whatever its pattern: draw it solid so it never looks missing */
  function bandLike(wl) {
    if (wl.length !== 1) return false;
    const l = wl[0]; let a = 0, per = 0;
    for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; a += p[0] * q[1] - q[0] * p[1]; per += Math.hypot(q[0] - p[0], q[1] - p[1]); }
    a = Math.abs(a) / 2; if (!(a > 0) || !(per > 0)) return false;
    const w = 2 * a / per; return (per / 2 - w) / w >= 2.5;
  }

  /* ------------------------------------------------------------------ track centrelines from filled bands */
  function bandCentreline(loop) {
    const shoe = pp => { let a = 0, pr = 0; for (let i = 0; i < pp.length; i++) { const x = pp[i], y = pp[(i + 1) % pp.length]; a += x[0] * y[1] - y[0] * x[1]; pr += Math.hypot(y[0] - x[0], y[1] - x[1]); } return [Math.abs(a) / 2, pr]; };
    const [a0, p0] = shoe(loop); if (!(a0 > 0) || !(p0 > 0)) return null;
    const w0 = 2 * a0 / p0;
    // drop repeated points and vertices that lie on a straight run (a cap or side split in two pieces)
    let p = [];
    for (const q of loop) { const l = p[p.length - 1]; if (!l || Math.hypot(q[0] - l[0], q[1] - l[1]) > .01 * w0) p.push(q); }
    if (p.length > 2 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) <= .01 * w0) p.pop();
    for (let again = true; again && p.length > 4;) {
      again = false;
      for (let i = 0; i < p.length && p.length > 4; i++) {
        const a = p[(i - 1 + p.length) % p.length], b = p[i], c = p[(i + 1) % p.length], dx = c[0] - a[0], dy = c[1] - a[1], l = Math.hypot(dx, dy);
        if (l > 0 && Math.abs((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) / l < .01 * w0) { p.splice(i, 1); i--; again = true; }
      }
    }
    const n = p.length; if (n < 4) return null;
    let area = 0, per = 0; const len = new Array(n);
    for (let i = 0; i < n; i++) { const a = p[i], b = p[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; len[i] = Math.hypot(b[0] - a[0], b[1] - a[1]); per += len[i]; }
    area = Math.abs(area) / 2; if (area <= 0 || per <= 0) return null;
    const w = 2 * area / per, L = per / 2 - w;
    if (!(w > 0) || L / w < 2.5) return null;
    const dir = i => { const a = p[i], b = p[(i + 1) % n], l = len[i] || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    const turn = i => { const d0 = dir((i - 1 + n) % n), d1 = dir(i); return Math.acos(Math.max(-1, Math.min(1, d0[0] * d1[0] + d0[1] * d1[1]))); };
    const cand = [];
    for (let i = 0; i < n; i++) if (len[i] >= .4 * w && len[i] <= 3 * w && turn(i) >= .5 && turn((i + 1) % n) >= .5) cand.push(i);
    if (cand.length < 2) return null;
    const arc = (i, j) => { let s = 0; for (let k = (i + 1) % n; k !== (j + 1) % n; k = (k + 1) % n) s += len[k]; return s; };
    let best = null, bs = -1;
    for (let x = 0; x < cand.length; x++) for (let y = x + 1; y < cand.length; y++) {
      const i = cand[x], j = cand[y]; if ((i + 1) % n === j || (j + 1) % n === i) continue;
      const sc = Math.min(arc(i, j) - len[j], arc(j, i) - len[i]); if (sc > bs) { bs = sc; best = [i, j]; }
    }
    if (!best || bs < 1.5 * w) return null;
    const [i, j] = best;
    const A = [], B = [];
    for (let k = (i + 1) % n; ; k = (k + 1) % n) { A.push(p[k]); if (k === j) break; }
    for (let k = (j + 1) % n; ; k = (k + 1) % n) { B.push(p[k]); if (k === i) break; }
    B.reverse();
    const cum = ch => { const c = [0]; for (let k = 1; k < ch.length; k++) c.push(c[k - 1] + Math.hypot(ch[k][0] - ch[k - 1][0], ch[k][1] - ch[k - 1][1])); return c; };
    const cA = cum(A), cB = cum(B), tA = cA[cA.length - 1], tB = cB[cB.length - 1];
    if (tA <= 0 || tB <= 0) return null;
    const at = (ch, c, tot, t) => { const d = t * tot; let k = 1; while (k < c.length - 1 && c[k] < d) k++; const sp = c[k] - c[k - 1] || 1, u = Math.max(0, Math.min(1, (d - c[k - 1]) / sp)); return [ch[k - 1][0] + (ch[k][0] - ch[k - 1][0]) * u, ch[k - 1][1] + (ch[k][1] - ch[k - 1][1]) * u]; };
    // sample both sides at every corner of either side (as a share of that side's length), so bends stay on the centreline
    const fr = cA.map(c => c / tA).concat(cB.map(c => c / tB)).sort((x, y) => x - y);
    const minStep = 0.3 * w / Math.max(tA, tB), T = [0];
    for (const t of fr) if (t - T[T.length - 1] > minStep && t < 1 - minStep) T.push(t);
    T.push(1);
    const out = T.map(t => { const a = at(A, cA, tA, t), b = at(B, cB, tB, t); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; });
    return { pts: out, w };
  }


  /* A track section drawn only as two thin parallel rail lines (no fill) still has a centre: find such pairs,
     spaced about one band-width apart, and add their middle line as another "band". */
  function railPairs(scene, bands) {
    const ws = bands.map(b => b.w).sort((a, b) => a - b), W = ws[ws.length >> 1];
    if (!(W > 0)) return;
    const cell = 2 * W, key = (x, y) => Math.floor(x / cell) + ',' + Math.floor(y / cell);
    const grid = new Map(), segs = [];
    const addSeg = (poly, k, ax, ay, bx, by) => {
      const L = Math.hypot(bx - ax, by - ay); if (L < 0.05 * W) return;
      const id = segs.push({ poly, k, ax, ay, bx, by, L, ux: (bx - ax) / L, uy: (by - ay) / L }) - 1;
      const n = Math.max(1, Math.ceil(L / cell));
      const seen = new Set();
      for (let t = 0; t <= n; t++) {
        const x = ax + (bx - ax) * t / n, y = ay + (by - ay) * t / n;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const kk = key(x + dx * cell, y + dy * cell); if (seen.has(kk)) continue; seen.add(kk);
          (grid.get(kk) || grid.set(kk, []).get(kk)).push(id);
        }
      }
    };
    const lens = [];
    scene.polys.forEach((q, pi) => {
      const a = q.p; let L = 0;
      for (let k = 2; k < a.length; k += 2) L += Math.hypot(a[k] - a[k - 2], a[k + 1] - a[k - 1]);
      lens.push(L);
      if (L < 4 * W || L > 5000 * W) return;
      for (let k = 2, si = 0; k < a.length; k += 2, si++) addSeg(pi, si, a[k - 2], a[k - 1], a[k], a[k + 1]);
    });
    if (segs.length > 400000) return;
    // existing centrelines: do not repeat a section already covered by a filled band
    const cgrid = new Map(), csegs = [];
    const addC = (ax, ay, bx, by) => {
      const id = csegs.push([ax, ay, bx, by]) - 1, L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(L / cell));
      for (let t = 0; t <= n; t++) { const x = ax + (bx - ax) * t / n, y = ay + (by - ay) * t / n; const kk = key(x, y); const l = cgrid.get(kk) || cgrid.set(kk, []).get(kk); if (l[l.length - 1] !== id) l.push(id); }
    };
    for (const b of bands) for (let k = 1; k < b.pts.length; k++) addC(b.pts[k - 1][0], b.pts[k - 1][1], b.pts[k][0], b.pts[k][1]);
    const covered = (x, y) => {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
        for (const id of cgrid.get(key(x + dx * cell, y + dy * cell)) || []) {
          const c = csegs[id], vx = c[2] - c[0], vy = c[3] - c[1], l2 = vx * vx + vy * vy || 1e-12;
          let u = ((x - c[0]) * vx + (y - c[1]) * vy) / l2; u = Math.max(0, Math.min(1, u));
          if (Math.hypot(x - c[0] - vx * u, y - c[1] - vy * u) < 0.45 * W) return true;
        }
      return false;
    };
    const cosMax = Math.cos(12 * Math.PI / 180), found = [];
    scene.polys.forEach((P, pi) => {
      if (lens[pi] < 4 * W || lens[pi] > 5000 * W) return;
      const a = P.p, step = 0.7 * W; let run = null, lastQ = -1;
      const flush = () => { if (run && run.pts.length >= 3) found.push(run); run = null; lastQ = -1; };
      for (let k = 2; k < a.length; k += 2) {
        const ax = a[k - 2], ay = a[k - 1], bx = a[k], by = a[k + 1], L = Math.hypot(bx - ax, by - ay); if (L < 1e-9) continue;
        const ux = (bx - ax) / L, uy = (by - ay) / L, n = Math.max(1, Math.round(L / step));
        for (let t = 0; t <= n; t++) {
          const x = ax + (bx - ax) * t / n, y = ay + (by - ay) * t / n;
          let best = null, bd = Infinity;
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
            for (const id of grid.get(key(x + dx * cell, y + dy * cell)) || []) {
              const sg = segs[id];
              if (sg.poly === pi && Math.abs(sg.k - (k / 2 - 1)) < 4) continue;
              if (Math.abs(sg.ux * ux + sg.uy * uy) < cosMax) continue;
              let u = ((x - sg.ax) * sg.ux + (y - sg.ay) * sg.uy); if (u < -0.15 * W || u > sg.L + 0.15 * W) continue;
              u = Math.max(0, Math.min(sg.L, u));
              const qx = sg.ax + sg.ux * u, qy = sg.ay + sg.uy * u, d = Math.hypot(x - qx, y - qy);
              if (d < 0.75 * W || d > 1.3 * W) continue;
              if (Math.abs(d - W) < bd) { bd = Math.abs(d - W); best = { q: sg.poly, mx: (x + qx) / 2, my: (y + qy) / 2 }; }
            }
          if (best && !covered(best.mx, best.my)) {
            if (run && lastQ !== best.q) flush();
            if (!run) run = { pts: [], li: P.li };
            run.pts.push([best.mx, best.my]); lastQ = best.q;
          } else flush();
        }
      }
      flush();
    });
    // keep only pair-sections that continue a filled track band (or another accepted section), once each; this
    // leaves out tick marks, boxes and dimension lines that merely happen to run side by side
    const ends = bands.map(b => [b.pts[0], b.pts[b.pts.length - 1]]).flat();
    const near = (p) => ends.some(e => Math.hypot(e[0] - p[0], e[1] - p[1]) <= 1.8 * W);
    let pool = found.filter(r => { let L = 0; for (let k = 1; k < r.pts.length; k++) L += Math.hypot(r.pts[k][0] - r.pts[k - 1][0], r.pts[k][1] - r.pts[k - 1][1]); return L >= 1.5 * W; });
    for (let pass = 0; pass < 6 && pool.length; pass++) {
      const rest = [];
      for (const r of pool) {
        const a = r.pts[0], b = r.pts[r.pts.length - 1];
        if (!(near(a) || near(b))) { rest.push(r); continue; }
        let hit = 0; for (const q of r.pts) if (covered(q[0], q[1])) hit++;
        if (hit > r.pts.length * 0.6) continue;
        for (let k = 1; k < r.pts.length; k++) addC(r.pts[k - 1][0], r.pts[k - 1][1], r.pts[k][0], r.pts[k][1]);
        bands.push({ pts: r.pts, w: W, li: r.li, rail: true });
        ends.push(a, b);
      }
      if (rest.length === pool.length) break;
      pool = rest;
    }
  }

  function buildCenterlines(scene) {
    const bands = [];
    for (const f of scene.fills) {
      if (!f.loops || f.loops.length !== 1 || (f.alpha && f.alpha < 1)) continue;
      const c = bandCentreline(f.loops[0]); if (c) bands.push({ pts: c.pts, w: c.w, li: f.li });
    }
    if (bands.length < 3) return [];
    railPairs(scene, bands);
    const out = bands.map(b => ({ pts: b.pts, li: b.li, rail: !!b.rail }));
    // a band that starts or ends against the SIDE of another band (a turnout) stops half a track-width short
    // of that band's centreline, so add a short link onto it
    const segs = []; bands.forEach((b, bi) => { for (let k = 1; k < b.pts.length; k++) segs.push([b.pts[k - 1], b.pts[k], bi]); });
    if (segs.length > 150000) return out;
    const loose = [];
    for (let bi = 0; bi < bands.length; bi++) {
      const b = bands[bi], side = b.w * 1.3, gap = b.w * 3.4, P = b.pts, m = P.length;
      // the direction at an end is taken from about two track widths back, so a slanted cut at the band end does not mislead it
      const back = (k0, step) => { for (let k = k0 + step; k >= 0 && k < m; k += step) if (Math.hypot(P[k][0] - P[k0][0], P[k][1] - P[k0][1]) >= 2 * b.w) return P[k]; return P[k0 + step]; };
      const ends = [[P[0], back(0, 1)], [P[m - 1], back(m - 1, -1)]];
      for (const [e, inner] of ends) {
        let dx0 = e[0] - inner[0], dy0 = e[1] - inner[1]; const dl = Math.hypot(dx0, dy0) || 1; dx0 /= dl; dy0 /= dl;
        let bd = Infinity, bq = null, touch = false;
        // another band that only meets this end with its own end (a branch drawn in two pieces) does not join it to a third band
        const meets = new Set();
        for (const s of segs) {
          if (s[2] === bi || meets.has(s[2]) || (meets.size && bands[s[2]].rail)) continue;
          const dx = s[1][0] - s[0][0], dy = s[1][1] - s[0][1], l2 = dx * dx + dy * dy || 1e-12;
          let u = ((e[0] - s[0][0]) * dx + (e[1] - s[0][1]) * dy) / l2; u = Math.max(0, Math.min(1, u));
          const q = [s[0][0] + dx * u, s[0][1] + dy * u], d = Math.hypot(e[0] - q[0], e[1] - q[1]);
          if (d < b.w * .25) {
            const o = bands[s[2]].pts;
            if (Math.hypot(o[0][0] - e[0], o[0][1] - e[1]) < b.w * .25 || Math.hypot(o[o.length - 1][0] - e[0], o[o.length - 1][1] - e[1]) < b.w * .25) { meets.add(s[2]); continue; }
            touch = true; break;
          }
          if (d > gap || d >= bd) continue;
          // a link onto the side of another band (turnout) may come from any direction; a link across a gap must continue the track
          const ahead = ((q[0] - e[0]) * dx0 + (q[1] - e[1]) * dy0) / d;
          // a branch that runs in almost parallel to the other band (a turnout) may stop a little further off its side
          const par = Math.abs(dx * dx0 + dy * dy0) / Math.sqrt(l2) >= Math.cos(30 * Math.PI / 180) && d <= b.w * 2 && ahead >= -0.6;
          if (d <= side || par || ahead >= Math.cos(80 * Math.PI / 180)) { bd = d; bq = q; }
        }
        if (bq && meets.size) for (const k of meets) { const o = bands[k].pts; for (let j = 1; j < o.length; j++) { const a = o[j - 1], c = o[j], vx = c[0] - a[0], vy = c[1] - a[1], l2 = vx * vx + vy * vy || 1e-12, u = Math.max(0, Math.min(1, ((bq[0] - a[0]) * vx + (bq[1] - a[1]) * vy) / l2)); if (Math.hypot(bq[0] - a[0] - vx * u, bq[1] - a[1] - vy * u) < b.w * .25) { bq = null; break; } } if (!bq) break; }
        if (!touch && bq) out.push({ pts: [e, bq], li: b.li });
        else if (!touch && !meets.size) loose.push({ bi, e, dir: [dx0, dy0], w: b.w });
      }
    }
    // a joint drawn as two pieces shifted sideways leaves two loose ends side by side, the second piece carrying on the way
    // the first one was heading: join them with a slanted link (not a sharp sideways step)
    const used = new Set(), linked = out.slice(bands.length).map(l => l.pts[1]);
    const isLoose = L => !linked.some(q => Math.hypot(q[0] - L.e[0], q[1] - L.e[1]) < L.w * .5);
    for (const a of loose) {
      if (used.has(a) || !isLoose(a)) continue;
      let best = null, bs = Infinity;
      for (const c of loose) {
        if (c === a || c.bi === a.bi || used.has(c) || !isLoose(c)) continue;
        if (-(c.dir[0] * a.dir[0] + c.dir[1] * a.dir[1]) < Math.cos(20 * Math.PI / 180)) continue;
        const W = Math.max(a.w, c.w), rx = c.e[0] - a.e[0], ry = c.e[1] - a.e[1];
        const along = rx * a.dir[0] + ry * a.dir[1], lat = Math.abs(rx * a.dir[1] - ry * a.dir[0]);
        if (along < -W || along > 2 * W || lat < 0.5 * W || lat > 2.5 * W) continue;
        if (Math.hypot(along, lat) < bs) { bs = Math.hypot(along, lat); best = { c, along, lat }; }
      }
      if (!best) continue;
      // land on the second piece far enough along it that the link leaves the first piece at no more than 35 degrees
      const P = bands[best.c.bi].pts, fromStart = Math.hypot(P[0][0] - best.c.e[0], P[0][1] - best.c.e[1]) < 1e-6;
      let need = Math.max(0.5 * best.c.w, best.lat / Math.tan(35 * Math.PI / 180) - best.along), g = null;
      for (let k = 1; k < P.length && !g; k++) {
        const a0 = fromStart ? P[k - 1] : P[P.length - k], a1 = fromStart ? P[k] : P[P.length - k - 1], L = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
        if (L >= need) g = [a0[0] + (a1[0] - a0[0]) * need / L, a0[1] + (a1[1] - a0[1]) * need / L]; else need -= L;
      }
      if (!g) continue;
      out.push({ pts: [a.e, g], li: bands[a.bi].li });
      used.add(a); used.add(best.c);
    }
    return out;
  }

  function entitiesFor(scene, hidden) {
    const out = [];
    for (const q of scene.polys) {
      if (q.dim || (hidden && hidden.has(q.li))) continue;
      const n = q.p.length / 2, layer = scene.layers[q.li].name;
      if (n === 2) {
        const a = { x: q.p[0], y: q.p[1] }, b = { x: q.p[2], y: q.p[3] };
        out.push({ type: 'LINE', layer, startPoint: a, endPoint: b, vertices: [a, b] });
      } else {
        const v = new Array(n);
        for (let i = 0; i < n; i++) v[i] = { x: q.p[2 * i], y: q.p[2 * i + 1] };
        out.push({ type: 'LWPOLYLINE', layer, vertices: v, shape: false });
      }
    }
    return out;
  }

  /* route graph input: the same scene, minus hidden layers. Cached so the graph is built once per layer set. */
  let currentHidden = null, currentTolerance = 0;
  function traceScene(scene) {
    if (!scene || scene.kind !== 'dxf-pro' || !currentHidden || !currentHidden.size) return scene;
    const key = [...currentHidden].sort((a, b) => a - b).join(',');
    let s = scene._traceCache.get(key);
    if (!s) {
      const ents = entitiesFor(scene, currentHidden);
      s = Object.assign({}, scene, { entities: ents, _traceCache: new Map() });
      scene._traceCache.set(key, s);
    }
    return s;
  }

  /* ------------------------------------------------------------------ viewer */
  let activeView = null;
  const css = (o) => o;

  function View(props, R) {
    const { useRef, useState, useEffect, createElement: h } = R;
    const scene = props.scene;
    const wrapRef = useRef(null), cvRef = useRef(null), infoRef = useRef(null), coordRef = useRef(null);
    const eng = useRef(null);
    if (!eng.current) eng.current = { view: { cx: 0, cy: 0, scale: 1 }, w: 0, h: 0, dpr: 1, fit: 1, raf: 0, lastZoom: 1, sceneFor: null, pulse: null, anim: 0 };
    const initialHidden = sc => new Set(sc.layers.map((l, i) => l.off ? i : -1).filter(i => i >= 0));
    const [hidden, setHidden] = useState(() => initialHidden(scene));
    const [showText, setShowText] = useState(true);
    const [mono, setMono] = useState(false);
    const [panel, setPanel] = useState(false);
    const [fpanel, setFpanel] = useState(false);
    const [listType, setListType] = useState(null);
    const [dropKey, setDropKey] = useState(null), [moveMsg, setMoveMsg] = useState('');
    const [findText, setFindText] = useState(''), [findMsg, setFindMsg] = useState('');
    const findTag = (text, next) => {
      const raw = String(text).trim().toUpperCase();
      if (!raw) { E.found = null; E.findKey = ''; setFindMsg(''); schedule(); return; }
      const digits = raw.replace(/^R\s*-?\s*/, '');
      let ids = [...scene.tagIndex.keys()].filter(id => scene.tagIndex.get(id).length);
      let hit = ids.filter(id => id === 'R-' + digits);
      if (!hit.length) hit = ids.filter(id => id.indexOf(digits) >= 0).sort((a, b) => parseInt(a.slice(2), 10) - parseInt(b.slice(2), 10));
      const recs = []; hit.forEach(id => scene.tagIndex.get(id).forEach(r => recs.push(r)));
      if (!recs.length) { E.found = null; E.findKey = ''; setFindMsg('Not found'); schedule(); return; }
      E.findIdx = (E.findKey === raw && next) ? ((E.findIdx || 0) + 1) % recs.length : 0; E.findKey = raw;
      const r = recs[E.findIdx]; E.found = r;
      setFindMsg(r.id + ' · ' + Filt.label(r) + (recs.length > 1 ? '  (' + (E.findIdx + 1) + '/' + recs.length + ', Enter = next)' : ''));
      if (activeView && activeView.focusRec) activeView.focusRec(r);
    };
    const [off, setOffState] = useState(() => new Set(Filt.off));
    const setOff = n => { Filt.set(n); setOffState(n); };
    const [, tick] = useState(0);
    useEffect(() => { Filt.refresh = () => tick(x => x + 1); return () => { Filt.refresh = null; }; }, []);
    const [filter, setFilter] = useState('');
    const pr = useRef(props); pr.current = props;
    const op = useRef({}); op.current = { hidden, showText, mono };
    currentHidden = hidden;
    window.RouteDeskDxf.lastScene = scene;

    const E = eng.current;

    const schedule = () => { if (!E.raf) E.raf = requestAnimationFrame(() => { E.raf = 0; draw(); }); };

    const bars = useRef({});
    const extent = () => {
      const b = pr.current.scene.bounds, w = b.maxX - b.minX, hgt = b.maxY - b.minY, v = E.view;
      const vw = E.w / v.scale, vh = E.h / v.scale;
      const vx0 = v.cx - vw / 2, vy1 = v.cy + vh / 2;
      return { x0: Math.min(b.minX - w * .25, vx0), x1: Math.max(b.maxX + w * .25, vx0 + vw), y0: Math.min(b.minY - hgt * .25, vy1 - vh), y1: Math.max(b.maxY + hgt * .25, vy1), vw, vh, vx0, vy1 };
    };
    const updateBars = () => {
      const B = bars.current; if (!B.ht || !E.w) return;
      const x = extent(), tl = Math.max(20, E.w - 14), vl = Math.max(20, E.h - 14);
      const hl = Math.max(26, Math.min(tl, tl * x.vw / (x.x1 - x.x0))), hp = Math.max(0, Math.min(tl - hl, (x.vx0 - x.x0) / (x.x1 - x.x0) * tl));
      const vtl = Math.max(26, Math.min(vl, vl * x.vh / (x.y1 - x.y0))), vp = Math.max(0, Math.min(vl - vtl, (x.y1 - x.vy1) / (x.y1 - x.y0) * vl));
      B.ht.style.width = hl + 'px'; B.ht.style.transform = 'translateX(' + hp + 'px)';
      B.vt.style.height = vtl + 'px'; B.vt.style.transform = 'translateY(' + vp + 'px)';
    };
    const barDown = (axis, thumb) => ev => {
      ev.preventDefault(); ev.stopPropagation(); E.zt = null;
      const el = ev.currentTarget, x = extent(), c0 = { cx: E.view.cx, cy: E.view.cy }, p0 = axis === 'h' ? ev.clientX : ev.clientY;
      const tl = axis === 'h' ? Math.max(20, E.w - 14) : Math.max(20, E.h - 14);
      if (!thumb) {                                  // click on the track: jump there
        const r = el.getBoundingClientRect(), f = axis === 'h' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
        if (axis === 'h') E.view = { ...E.view, cx: x.x0 + f * (x.x1 - x.x0) }; else E.view = { ...E.view, cy: x.y1 - f * (x.y1 - x.y0) };
        report(); schedule(); return;
      }
      el.setPointerCapture(ev.pointerId);
      const move = e => {
        const d = (axis === 'h' ? e.clientX : e.clientY) - p0;
        if (axis === 'h') E.view = { ...E.view, cx: c0.cx + d / tl * (x.x1 - x.x0) }; else E.view = { ...E.view, cy: c0.cy - d / tl * (x.y1 - x.y0) };
        report(); schedule();
      };
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    };

    const fitTo = full => {
      E.zt = null;
      const cur = pr.current.scene, b = full ? cur.fullBounds : (cur.viewBounds || cur.bounds);
      if (!E.w || !E.h) return;
      const bw = Math.max(b.maxX - b.minX, 1e-9), bh = Math.max(b.maxY - b.minY, 1e-9);
      const s = Math.min((E.w - 24) / bw, (E.h - 24) / bh);
      E.view = { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, scale: s };
      if (!full) E.fit = s;
      report(); schedule();
    };

    const report = () => {
      if (infoRef.current) infoRef.current.textContent = Math.round(E.view.scale / (E.fit || 1) * 100) + '%';
      clearTimeout(E.timer);
      E.timer = setTimeout(() => {
        const p = pr.current; if (!p.onZoom) return;
        const z = Math.max(.25, Math.min(8, Math.round(E.view.scale / (E.fit || 1) * 4) / 4));
        E.lastZoom = z; p.onZoom(z);
      }, 140);
      currentTolerance = 14 / E.view.scale;
    };

    const zoomAt = (sx, sy, factor) => {
      E.zt = null;
      const v = E.view, ns = Math.max(E.fit * 0.05, Math.min(E.fit * 200000, v.scale * factor)), f = ns / v.scale;
      const wx = v.cx + (sx - E.w / 2) / v.scale, wy = v.cy - (sy - E.h / 2) / v.scale;
      E.view = { scale: ns, cx: wx - (sx - E.w / 2) / ns, cy: wy + (sy - E.h / 2) / ns };
      report(); schedule();
    };


    /* gentle, eased zoom: the view glides to the target scale instead of jumping, keeping the point under the pointer fixed */
    const easeZoom = (sx, sy, f) => {
      const base = E.zt ? E.zt.scale : E.view.scale;
      const tgt = Math.max(E.fit * 0.05, Math.min(E.fit * 200000, base * f));
      const v0 = E.view, wx = v0.cx + (sx - E.w / 2) / v0.scale, wy = v0.cy - (sy - E.h / 2) / v0.scale;
      E.zt = { scale: tgt, sx, sy, wx, wy };
      if (E.ztRaf) return;
      const tick = () => {
        const z = E.zt; if (!z) { E.ztRaf = 0; return; }
        const cur = E.view.scale, r = Math.log(z.scale / cur);
        const ns = Math.abs(r) < 0.003 ? z.scale : cur * Math.exp(r * 0.3);
        E.view = { scale: ns, cx: z.wx - (z.sx - E.w / 2) / ns, cy: z.wy + (z.sy - E.h / 2) / ns };
        report(); schedule();
        if (ns === z.scale) { E.zt = null; E.ztRaf = 0; } else E.ztRaf = requestAnimationFrame(tick);
      };
      E.ztRaf = requestAnimationFrame(tick);
    };

    const toWorld = (sx, sy) => [E.view.cx + (sx - E.w / 2) / E.view.scale, E.view.cy - (sy - E.h / 2) / E.view.scale];

    function draw() {
      const cv = cvRef.current; if (!cv || !E.w) return;
      const ctx = cv.getContext('2d'), p = pr.current, o = op.current, sc = p.scene, dpr = E.dpr;
      const dark = !!document.querySelector('.app-shell.theme-dark');
      const { cx, cy, scale } = E.view, W = E.w, H = E.h, hw = W / 2, hh = H / 2;
      const x0 = cx - hw / scale, x1 = cx + hw / scale, y0 = cy - hh / scale, y1 = cy + hh / scale;
      const bg = dark ? '#111b24' : '#ffffff';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      updateBars();
      ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
      const hid = o.hidden;

      for (const f of sc.fills) {
        if (hid.has(f.li) || f.bb[2] < x0 || f.bb[0] > x1 || f.bb[3] < y0 || f.bb[1] > y1) continue;
        ctx.fillStyle = paint(f.col, dark, o.mono); ctx.beginPath();
        for (const lp of (f.loops || [f.pts])) {
          lp.forEach((v, i) => { const sx = (v[0] - cx) * scale + hw, sy = hh - (v[1] - cy) * scale; i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
          ctx.closePath();
        }
        ctx.globalAlpha = f.alpha || 1; ctx.fill('evenodd'); ctx.globalAlpha = 1;
      }

      for (const g of sc.groups) {
        ctx.strokeStyle = paint(g.col, dark, o.mono);
        ctx.lineWidth = g.lw === 2 ? 1.8 : 1;
        ctx.setLineDash(g.ls === 1 ? [8, 5] : g.ls === 2 ? [10, 4, 2, 4] : g.ls === 3 ? [2, 4] : []);
        ctx.beginPath();
        for (const q of g.items) {
          const bb = q.bb;
          if (bb[2] < x0 || bb[0] > x1 || bb[3] < y0 || bb[1] > y1 || hid.has(q.li)) continue;
          if ((bb[2] - bb[0]) * scale < 0.5 && (bb[3] - bb[1]) * scale < 0.5) continue;
          const a = q.p, n = a.length;
          let lx = (a[0] - cx) * scale + hw, ly = hh - (a[1] - cy) * scale;
          ctx.moveTo(lx, ly);
          for (let i = 2; i < n; i += 2) {
            const sx = (a[i] - cx) * scale + hw, sy = hh - (a[i + 1] - cy) * scale;
            if (i < n - 2 && Math.abs(sx - lx) + Math.abs(sy - ly) < 0.6) continue;
            ctx.lineTo(sx, sy); lx = sx; ly = sy;
          }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      for (const q of sc.points) {
        if (hid.has(q.li)) continue;
        const sx = (q.x - cx) * scale + hw, sy = hh - (q.y - cy) * scale;
        if (sx < -5 || sx > W + 5 || sy < -5 || sy > H + 5) continue;
        ctx.strokeStyle = paint(q.col, dark, o.mono); ctx.lineWidth = 1; ctx.beginPath();
        ctx.moveTo(sx - 3, sy); ctx.lineTo(sx + 3, sy); ctx.moveTo(sx, sy - 3); ctx.lineTo(sx, sy + 3); ctx.stroke();
      }

      if (o.showText) {
        const tagCol = dark ? '#ff8a80' : '#c22626', fam = 'Consolas, "Segoe UI", Arial, sans-serif';
        ctx.textBaseline = 'alphabetic';
        for (const t of sc.texts) {
          if (hid.has(t.li)) continue;
          const hpx = t.h * scale, isTag = !!t.tags;
          const FOFF = window.RouteDeskFilter && window.RouteDeskFilter.off, dimmed = isTag && FOFF && FOFF.size && t.tags.every(g => FOFF.has((g.rec && g.rec.type) || '?'));
          const sx = (t.x - cx) * scale + hw, sy = hh - (t.y - cy) * scale;
          const reach = Math.max(t.h * 0.62 * t.maxLen, t.h * t.lines.length * 1.4) * scale;
          if (sx < -reach || sx > W + reach || sy < -reach || sy > H + reach) continue;
          if (hpx < 3) {
            if (isTag) { ctx.fillStyle = tagCol; ctx.globalAlpha = dimmed ? 0.22 : 1; ctx.beginPath(); ctx.arc(sx, sy, 1.8, 0, TAU); ctx.fill(); ctx.globalAlpha = 1; }
            continue;
          }
          const fpx = Math.min(1500, hpx * 1.4), n = t.lines.length, lh = fpx * 1.25;
          ctx.save();
          if (dimmed) ctx.globalAlpha = 0.22;
          ctx.translate(sx, sy); ctx.rotate(-t.rot);
          ctx.font = (isTag ? '700 ' : '') + fpx.toFixed(1) + 'px ' + fam;
          ctx.textAlign = t.ha === 'c' ? 'center' : t.ha === 'r' ? 'right' : 'left';
          ctx.textBaseline = t.va === 't' ? 'top' : t.va === 'm' ? 'middle' : t.va === 'b' ? 'bottom' : 'alphabetic';
          const fill = isTag ? tagCol : paint(t.col, dark, o.mono);
          for (let i = 0; i < n; i++) {
            const dy = t.va === 't' ? i * lh : t.va === 'm' ? (i - (n - 1) / 2) * lh : (i - (n - 1)) * lh;
            if (isTag && fpx > 7) { ctx.lineWidth = Math.max(2, fpx * .16); ctx.strokeStyle = bg; ctx.strokeText(t.lines[i], 0, dy); }
            ctx.fillStyle = fill; ctx.fillText(t.lines[i], 0, dy);
          }
          ctx.restore();
        }
      }

      /* selected tag and focus pulse */
      const ring = (wx, wy, r, color, wd) => { const sx = (wx - cx) * scale + hw, sy = hh - (wy - cy) * scale; ctx.strokeStyle = color; ctx.lineWidth = wd; ctx.beginPath(); ctx.arc(sx, sy, r, 0, TAU); ctx.stroke(); };
      if (p.selected && sc.tagIndex.has(p.selected)) for (const r of sc.tagIndex.get(p.selected)) ring(r.x, r.y, Math.max(12, r.size * scale * 1.6), '#f59e0b', 2.5);
      if (E.found) ring(E.found.x, E.found.y, Math.max(14, E.found.size * scale * 1.8), '#2563eb', 3);
      if (E.pulse) {
        const age = (performance.now() - E.pulse.t0) / 1600;
        if (age < 1) { ring(E.pulse.x, E.pulse.y, 14 + age * 40, 'rgba(245,158,11,' + (1 - age).toFixed(2) + ')', 3); schedule(); } else E.pulse = null;
      }

      /* traces */
      const traces = (p.traces || []).filter(v => v.page === 0 && v.points && v.points.length > 0);
      for (const tr of traces) {
        const pts = tr.points, path = () => { ctx.beginPath(); pts.forEach((v, i) => { const sx = (v[0] - cx) * scale + hw, sy = hh - (v[1] - cy) * scale; i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); }); };
        const color = tr.color || (p.colorOf ? p.colorOf(0) : '#e63f32');
        ctx.lineCap = 'round';
        ctx.globalAlpha = .75; ctx.strokeStyle = dark ? '#0b121a' : '#ffffff'; ctx.lineWidth = 9; path(); ctx.stroke();
        ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 4; path(); ctx.stroke();
        const marks = tr.stops ? tr.stops.map(i => pts[i]).filter(Boolean) : pts;
        ctx.fillStyle = dark ? '#111b24' : '#fff'; ctx.lineWidth = 2;
        for (const v of marks) { const sx = (v[0] - cx) * scale + hw, sy = hh - (v[1] - cy) * scale; ctx.beginPath(); ctx.arc(sx, sy, 4.5, 0, TAU); ctx.fill(); ctx.stroke(); }
        ctx.lineCap = 'butt';
      }
    }

    /* mount: size observer, input listeners */
    useEffect(() => {
      const wrap = wrapRef.current, cv = cvRef.current; if (!wrap || !cv) return;
      const resize = () => {
        const r = wrap.getBoundingClientRect(), w = Math.max(1, Math.floor(r.width)), hgt = Math.max(1, Math.floor(r.height)), dpr = Math.min(3, window.devicePixelRatio || 1);
        if (w === E.w && hgt === E.h && dpr === E.dpr) return;
        const first = !E.w;
        E.w = w; E.h = hgt; E.dpr = dpr; cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); cv.style.width = w + 'px'; cv.style.height = hgt + 'px';
        if (first || E.sceneFor !== pr.current.scene) { E.sceneFor = pr.current.scene; fitTo(false); } else schedule();
      };
      const ro = new ResizeObserver(resize); ro.observe(wrap); resize();

      const ptrs = new Map(); let drag = null, pinch = null, moved = false;
      const local = ev => { const r = cv.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
      const down = ev => {
        E.zt = null;
        ev.stopPropagation();
        if (ev.button !== 0 && ev.button !== 1) return;
        if (ev.button === 1) ev.preventDefault();
        cv.setPointerCapture(ev.pointerId);
        ptrs.set(ev.pointerId, local(ev));
        if (ptrs.size === 1) { drag = { x: ev.clientX, y: ev.clientY, cx: E.view.cx, cy: E.view.cy, id: ev.pointerId }; moved = false; }
        else if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), scale: E.view.scale }; drag = null; moved = true; }
        cv.focus({ preventScroll: true });
      };
      const move = ev => {
        ev.stopPropagation();
        const [sx, sy] = local(ev);
        if (coordRef.current) { const [wx, wy] = toWorld(sx, sy), d = E.view.scale > 50 ? 3 : E.view.scale > 1 ? 2 : E.view.scale > .05 ? 1 : 0; const t = 'X ' + wx.toFixed(d) + '  Y ' + wy.toFixed(d); coordRef.current.textContent = t; const r = document.getElementById('cursor-values'); if (r) r.textContent = t; }
        if (ptrs.has(ev.pointerId)) ptrs.set(ev.pointerId, [sx, sy]);
        if (pinch && ptrs.size >= 2) {
          const [a, b] = [...ptrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          if (pinch.d > 0) zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (pinch.scale * d / pinch.d) / E.view.scale);
          return;
        }
        if (drag && drag.id === ev.pointerId) {
          const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
          if (!moved && Math.hypot(dx, dy) > 4) { moved = true; cv.style.cursor = 'grabbing'; }
          if (moved) { E.view = { scale: E.view.scale, cx: drag.cx - dx / E.view.scale, cy: drag.cy + dy / E.view.scale }; schedule(); }
        }
      };
      const up = ev => {
        ev.stopPropagation();
        ptrs.delete(ev.pointerId);
        if (ptrs.size < 2) pinch = null;
        if (drag && drag.id === ev.pointerId) drag = null;
        cv.style.cursor = pr.current.tracing ? 'crosshair' : 'grab';
      };
      const click = ev => {
        ev.stopPropagation();
        if (moved || ev.button !== 0) { moved = false; return; }
        const p = pr.current; if (!p.tracing) return;
        const [sx, sy] = local(ev), w = toWorld(sx, sy);
        p.onTracePoint(0, w);
      };
      const dbl = ev => { ev.stopPropagation(); if (!pr.current.tracing) fitTo(false); };
      const wheel = ev => {
        ev.preventDefault(); ev.stopPropagation();
        const [sx, sy] = local(ev), k = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
        const dy = Math.max(-240, Math.min(240, ev.deltaY * k));
        easeZoom(sx, sy, Math.exp(-dy * (ev.ctrlKey ? 0.006 : 0.0008)));
      };
      const key = ev => {
        if (ev.target && /INPUT|SELECT|TEXTAREA/.test(ev.target.tagName)) return;
        const c = [E.w / 2, E.h / 2];
        if (ev.key === '+' || ev.key === '=') zoomAt(c[0], c[1], 1.25);
        else if (ev.key === '-' || ev.key === '_') zoomAt(c[0], c[1], 0.8);
        else if (ev.key === '0' || ev.key === 'f') fitTo(false);
        else if (ev.key.startsWith('Arrow')) { const st = 60 / E.view.scale; E.view = { scale: E.view.scale, cx: E.view.cx + (ev.key === 'ArrowRight' ? st : ev.key === 'ArrowLeft' ? -st : 0), cy: E.view.cy + (ev.key === 'ArrowUp' ? st : ev.key === 'ArrowDown' ? -st : 0) }; schedule(); }
        else return;
        ev.preventDefault();
      };
      cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      cv.addEventListener('click', click); cv.addEventListener('dblclick', dbl); cv.addEventListener('wheel', wheel, { passive: false }); cv.addEventListener('keydown', key);
      cv.addEventListener('contextmenu', ev => ev.preventDefault());

      activeView = {
        redraw() { schedule(); },
        zoomBy(f) { easeZoom(E.w / 2, E.h / 2, f); },
        goTo(x, y, z) { E.zt = null; E.view = { cx: x, cy: y, scale: E.fit * z }; report(); schedule(); },
        focusTag(id) {
          const list = pr.current.scene.tagIndex.get(id); if (!list || !list.length) return false;
          return activeView.focusRec(list.find(q => q.type) || list[0]);
        },
        focusRec(r) {
          const want = 7 / Math.max(r.size, 1e-12);
          E.zt = null; E.view = { cx: r.x, cy: r.y, scale: Math.min(want, E.fit * 4000) };
          E.pulse = { x: r.x, y: r.y, t0: performance.now() };
          report(); schedule(); return true;
        }
      };
      return () => {
        ro.disconnect(); clearTimeout(E.timer); cancelAnimationFrame(E.raf); E.raf = 0;
        cv.removeEventListener('pointerdown', down); cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointercancel', up);
        cv.removeEventListener('click', click); cv.removeEventListener('dblclick', dbl); cv.removeEventListener('wheel', wheel); cv.removeEventListener('keydown', key);
        activeView = null; currentHidden = null;
      };
    }, []);

    /* new drawing */
    useEffect(() => { E.sceneFor = scene; E.found = null; setFindMsg(''); setFindText(''); Filt.applyKinds(scene, props.file); setHidden(initialHidden(scene)); setFpanel(false); setListType(null); if (Filt.off.size) setOff(new Set()); fitTo(false); }, [scene]);
    useEffect(() => { if (Filt.scene === scene && Filt.file !== (props.file || '')) { Filt.applyKinds(scene, props.file); Filt.bump(); } }, [props.file]);
    useEffect(() => { schedule(); }, [hidden, showText, mono, off, props.traces, props.selected, props.tracing]);
    useEffect(() => { if (cvRef.current) cvRef.current.style.cursor = props.tracing ? 'crosshair' : 'grab'; }, [props.tracing]);
    /* toolbar zoom buttons / select */
    useEffect(() => {
      if (!E.w) return;
      if (Math.abs(props.zoom - E.lastZoom) > 1e-6) { E.lastZoom = props.zoom; zoomAt(E.w / 2, E.h / 2, (props.zoom * E.fit) / E.view.scale); }
    }, [props.zoom]);
    useEffect(() => { if (props.fit) fitTo(false); }, [props.fit]);

    /* ---------------- overlay UI ---------------- */
    const stop = ev => ev.stopPropagation();
    const btn = (label, title, onClick, active) => h('button', { type: 'button', className: 'tool-button dxfpro-btn' + (active ? ' active' : ''), title, 'aria-label': title, onClick }, label);
    const visibleCount = scene.layers.length - hidden.size;
    const fTypes = TAG_TYPES.concat((scene.tagTypes && scene.tagTypes['S?']) ? [['S?', 'S: signal or shunt not sure']] : [], (scene.tagTypes && scene.tagTypes['?']) ? [['?', 'Other / no type letter']] : []);
    const fOffCount = fTypes.filter(x => off.has(x[0])).length;
    const q = filter.trim().toLowerCase();
    const order = scene.layers.map((l, i) => i).filter(i => !q || scene.layers[i].name.toLowerCase().includes(q)).sort((a, b) => scene.layers[a].name.localeCompare(scene.layers[b].name, undefined, { numeric: true }));
    const toggleLayer = i => setHidden(prev => { const n = new Set(prev); n.has(i) ? n.delete(i) : n.add(i); return n; });
    const notDrawn = Object.entries(scene.notDrawn || {}).map(([k, v]) => k + ' x' + v).join(', ');

    return h('div', { ref: wrapRef, className: 'dxfpro-root', onPointerDown: stop, onWheel: stop },
      h('canvas', { ref: cvRef, className: 'dxfpro-canvas', tabIndex: 0, 'aria-label': 'DXF drawing' }),
      h('div', { className: 'dxfpro-bar dxfpro-bar-h', onPointerDown: barDown('h', false), title: 'Scroll left / right' },
        h('div', { className: 'dxfpro-thumb', ref: el => { bars.current.ht = el; }, onPointerDown: barDown('h', true) })),
      h('div', { className: 'dxfpro-bar dxfpro-bar-v', onPointerDown: barDown('v', false), title: 'Scroll up / down' },
        h('div', { className: 'dxfpro-thumb', ref: el => { bars.current.vt = el; }, onPointerDown: barDown('v', true) })),
      h('div', { className: 'dxfpro-find', onPointerDown: stop, onClick: stop, onWheel: stop },
        h('input', { className: 'dxfpro-find-input', placeholder: 'Find tag, e.g. 930', value: findText, 'aria-label': 'Find a tag in the layout',
          onChange: ev => { setFindText(ev.target.value); findTag(ev.target.value, false); },
          onKeyDown: ev => { ev.stopPropagation(); if (ev.key === 'Enter') findTag(findText, true); else if (ev.key === 'Escape') { setFindText(''); findTag('', false); } } }),
        findText && h('button', { type: 'button', className: 'dxfpro-link', 'aria-label': 'Clear search', onClick: () => { setFindText(''); findTag('', false); } }, '×'),
        findMsg && h('span', { className: 'dxfpro-find-msg' + (findMsg === 'Not found' ? ' bad' : '') }, findMsg)),
      h('div', { className: 'dxfpro-tools', onPointerDown: stop, onClick: stop },
        btn('+', 'Zoom in (+)', () => easeZoom(E.w / 2, E.h / 2, 1.25)),
        btn('−', 'Zoom out (-)', () => easeZoom(E.w / 2, E.h / 2, 0.8)),
        btn('Fit', 'Fit drawing to window (0)', () => fitTo(false)),
        btn('All', 'Zoom to everything, including far-away objects', () => fitTo(true)),
        btn('Text', 'Show or hide text', () => setShowText(v => !v), showText),
        btn('Colour', 'Layer colours or single colour', () => setMono(v => !v), !mono),
        btn('Layers ' + visibleCount + '/' + scene.layers.length, 'Show or hide layers', () => { setPanel(v => !v); setFpanel(false); }, panel),
        btn('Filter ' + (fTypes.length - fOffCount) + '/' + fTypes.length, 'Choose which tag types are listed, traced and exported', () => { setFpanel(v => !v); setPanel(false); setListType(null); }, fpanel || fOffCount > 0)),
      fpanel && h('div', { className: 'dxfpro-panel', onPointerDown: stop, onClick: stop, onWheel: stop },
        h('div', { className: 'dxfpro-panel-head' },
          h('b', null, 'Tag filter'),
          h('span', { className: 'dxfpro-spacer' }),
          h('button', { type: 'button', className: 'dxfpro-link', onClick: () => setOff(new Set()) }, 'All'),
          h('button', { type: 'button', className: 'dxfpro-link', onClick: () => setOff(new Set(fTypes.map(x => x[0]))) }, 'None'),
          h('button', { type: 'button', className: 'dxfpro-link', onClick: () => setFpanel(false), 'aria-label': 'Close filter' }, '×')),
        h('div', { className: 'dxfpro-layers' }, fTypes.map(([k, name]) =>
          h('label', { key: k, 'data-fkey': k, className: 'dxfpro-layer' + (dropKey === k ? ' dxfpro-drop' : ''), title: 'Double-click to list all ' + name + 's', onDoubleClick: ev => { ev.preventDefault(); setListType(k); } },
            h('input', { type: 'checkbox', checked: !off.has(k), onChange: () => { const n = new Set(off); n.has(k) ? n.delete(k) : n.add(k); setOff(n); } }),
            h('b', { className: 'dxfpro-tagbadge' }, k),
            h('span', { className: 'dxfpro-layer-name', title: name }, name),
            h('em', null, (scene.tagTypes && scene.tagTypes[k]) || 0)))),
        h('div', { className: 'dxfpro-panel-note' }, 'Double-click a row to list all its tags. Only ticked tag types are listed, traced, counted and exported. Unticked ones are dimmed. S / SH is read from the post symbol (lamps = signal, quarter-disc only = shunt), then the signal name; fix any wrong one by right-clicking the tag in the R-NUMBER TAGS list.')),
      panel && h('div', { className: 'dxfpro-panel', onPointerDown: stop, onClick: stop, onWheel: stop },
        h('div', { className: 'dxfpro-panel-head' },
          h('b', null, 'Layers'),
          h('span', { className: 'dxfpro-spacer' }),
          h('button', { type: 'button', className: 'dxfpro-link', onClick: () => setHidden(new Set()) }, 'All'),
          h('button', { type: 'button', className: 'dxfpro-link', onClick: () => setHidden(new Set(scene.layers.map((_, i) => i))) }, 'None'),
          h('button', { type: 'button', className: 'dxfpro-link', onClick: () => setPanel(false), 'aria-label': 'Close layers' }, '×')),
        scene.layers.length > 8 && h('input', { className: 'dxfpro-search', placeholder: 'Find layer', value: filter, onChange: ev => setFilter(ev.target.value) }),
        h('div', { className: 'dxfpro-layers' }, order.map(i => {
          const l = scene.layers[i];
          return h('label', { key: i, className: 'dxfpro-layer' },
            h('input', { type: 'checkbox', checked: !hidden.has(i), onChange: () => toggleLayer(i) }),
            h('i', { style: { background: paint(l.color, false, false) } }),
            h('span', { className: 'dxfpro-layer-name', title: l.name }, l.name),
            h('em', null, l.count));
        })),
        h('div', { className: 'dxfpro-panel-note' }, 'Tracing ignores hidden layers. Hide frames, dimensions and title blocks so the route follows only the track.')),
      fpanel && listType && (() => {
        const row = fTypes.find(x => x[0] === listType) || [listType, listType];
        const recs = scene.tags.filter(r => (r.type || '?') === listType).slice().sort((a, b) => parseInt(a.id.slice(2), 10) - parseInt(b.id.slice(2), 10));
        const go = r => { E.found = r; if (activeView && activeView.focusRec) activeView.focusRec(r); schedule(); };
        const startDrag = (ev, r) => {
          if (ev.button !== 0) return; ev.preventDefault();
          const st = { x0: ev.clientX, y0: ev.clientY, moved: false, key: null }; let ghost = null;
          const mv = e => {
            if (!st.moved && Math.hypot(e.clientX - st.x0, e.clientY - st.y0) > 5) {
              st.moved = true;
              ghost = document.createElement('div'); ghost.textContent = r.id;
              ghost.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;padding:4px 10px;border-radius:6px;font:700 13px Consolas,system-ui,sans-serif;color:#fff;box-shadow:0 6px 18px rgba(0,0,0,.35);background:' + (r.base ? '#2563eb' : '#6b7885');
              document.body.appendChild(ghost);
            }
            if (!st.moved) return;
            ghost.style.left = (e.clientX + 14) + 'px'; ghost.style.top = (e.clientY + 14) + 'px';
            const el = document.elementFromPoint(e.clientX, e.clientY), row = el && el.closest ? el.closest('[data-fkey]') : null;
            st.key = row ? row.getAttribute('data-fkey') : null; setDropKey(r.base && ['S', 'SH', 'S?'].indexOf(st.key) >= 0 ? st.key : null);
          };
          const up = () => {
            window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
            if (ghost) ghost.remove(); setDropKey(null);
            if (!st.moved) { go(r); return; }
            if (!st.key) return;
            const nm = (fTypes.find(x => x[0] === st.key) || [st.key, st.key]);
            if (!r.base) { setMoveMsg(r.id + ' is not an S tag, so it cannot be moved.'); return; }
            if (['S', 'SH', 'S?'].indexOf(st.key) < 0) { setMoveMsg('Drop it on the S, SH or S? row.'); return; }
            if (r.type === st.key) { setMoveMsg(r.id + ' is already in ' + nm[1] + '.'); return; }
            Filt.mark(r.id, st.key); setMoveMsg(r.id + ' moved to ' + nm[0] + ' · ' + nm[1] + '.');
          };
          window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
        };
        return h('div', { className: 'dxfpro-panel dxfpro-taglist', onPointerDown: stop, onClick: stop, onWheel: stop },
          h('div', { className: 'dxfpro-panel-head' },
            h('b', null, row[0] + ' · ' + row[1] + '  (' + recs.length + ')'),
            h('span', { className: 'dxfpro-spacer' }),
            h('button', { type: 'button', className: 'dxfpro-link', onClick: () => { try { navigator.clipboard.writeText(recs.map(r => r.id).join(',')); } catch (e) { /* ignore */ } } }, 'Copy'),
            h('button', { type: 'button', className: 'dxfpro-link', onClick: () => setListType(null), 'aria-label': 'Close list' }, '×')),
          h('div', { className: 'dxfpro-chips' }, recs.length ? recs.map((r, i) => h('button', { key: i, type: 'button', className: 'dxfpro-chip' + (r.base ? ' movable' : ''), title: 'Click: show ' + r.id + ' in the drawing' + (r.base ? '. Drag onto the S / SH row to move it.' : ''), onPointerDown: ev => startDrag(ev, r), onKeyDown: ev => { if (ev.key === 'Enter') go(r); } }, r.id)) : h('span', { className: 'dxfpro-panel-note' }, 'No tags of this type.')),
          h('div', { className: 'dxfpro-panel-note' }, moveMsg || 'Click a tag to find it. Drag an S tag onto the Signal / Shunt row in the filter to move it.'));
      })(),
      h('div', { className: 'dxfpro-hud' },
        h('span', { ref: infoRef }, '100%'), h('span', { className: 'dxfpro-sep' }, '·'),
        h('span', { ref: coordRef }, 'X –  Y –'),
        (notDrawn || scene.truncated) && h('span', { className: 'dxfpro-warn', title: 'These object types are not drawn by Pump Data' }, scene.truncated ? 'Very large drawing: partly shown' : 'Not drawn: ' + notDrawn)));
  }

  /* ------------------------------------------------------------------ TagPos.rep
     One line per tag of the marked trace:  tag | ABS | TIN | x | y | direction | signal id or 0 | 0 | 0
     - ABS: the chainage printed beside the tag (1027.658 -> 1027658)
     - TIN: the (N-xxx) label of the coloured track band the tag stands in; a tag drawn where two colours meet
       takes the band that comes next in the direction of travel
     - which way is nominal: the Nominal / Reverse arrows of the direction legend (top left corner); usually nominal =
       left to right, reverse = right to left. No legend: nominal = left to right
     - direction: 1 nominal, 2 reverse. The signals along the trace decide it: a signal on the left of the nominal way
       (above the track when nominal runs left to right, below when it runs right to left) = nominal, on the other
       side = reverse, both = bidirectional. Output: all reverse lines, a blank line, then all nominal lines
     - signal id: the S / A signal on the post a signal tag leads to; shunt tags and all other tags get 0 */
  const TP_TIN_RE = /^\(?\s*N\s*-\s*(\d+)[A-Za-z]?\s*\)?$/i;
  const TP_ABS_RE = /^(\d{3,4})\.(\d{1,3})$/, TP_ABS1_RE = /\bABS\s*1\s*[-:=\s]*(\d{1,4})\s*\.\s*(\d{1,3})(?!\d)/i;
  const TP_ABS2_RE = /\bABS\s*2\s*[-:=\s]*(\d{1,4})\s*\.\s*(\d{1,3})(?!\d)/i;      // the second chainage of an adjustment tag
  const TP_SIG_RE = /^(SH|S|A)\s?(\d{1,4})([A-SU-Z]?)$/i;

  function tpPrepare(scene) {
    if (scene._tagPos) return scene._tagPos;
    const tags = scene.tags || [], texts = scene.texts || [], fills = scene.fills || [];
    const sizes = tags.map(r => r.size).filter(v => v > 0).sort((a, b) => a - b), s = sizes[sizes.length >> 1] || 1;
    const centre = (t, line) => {
      const w = String(line).length * 0.62 * t.h, along = t.ha === 'c' ? 0 : t.ha === 'r' ? -w / 2 : w / 2;
      const up = t.va === 't' ? -t.h / 2 : t.va === 'm' ? 0 : t.h / 2, c = Math.cos(t.rot || 0), sn = Math.sin(t.rot || 0);
      return { x: t.x + along * c - up * sn, y: t.y + along * sn + up * c };
    };
    const one = [];
    for (const t of texts) {
      if (t.tags || !t.lines || !t.lines.length) continue;
      t.lines.forEach(line => { const v = String(line).trim(); if (v) one.push({ v, ...centre(t, v) }); });
    }
    /* coloured track bands (grey / black / white fills are not TIN colours) */
    const vivid = c => { const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255; return Math.max(r, g, b) - Math.min(r, g, b) >= 40; };
    const bands = [];
    for (const f of fills) {
      if (!Number.isFinite(f.col) || !vivid(f.col)) continue;
      for (const l of (f.loops && f.loops.length ? f.loops : [f.pts])) {
        if (!l || l.length < 3 || !bandLike([l])) continue;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of l) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
        bands.push({ l, col: f.col, bb: [x0, y0, x1, y1], tin: null });
      }
    }
    const inside = (l, x, y) => { let c = false; for (let i = 0, j = l.length - 1; i < l.length; j = i++) { const a = l[i], b = l[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
    const segD = (x, y, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, k = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0; return Math.hypot(x - a[0] - k * dx, y - a[1] - k * dy); };
    const dist = (bd, x, y) => {
      const b = bd.bb; if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && inside(bd.l, x, y)) return 0;
      let m = Infinity; for (let i = 0, j = bd.l.length - 1; i < bd.l.length; j = i++) { const d = segD(x, y, bd.l[j], bd.l[i]); if (d < m) m = d; } return m;
    };
    const boxD = (b, x, y) => Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3]));
    const bandAt = (x, y, reach) => {
      let best = null, bd = Infinity;
      for (const b of bands) { if (boxD(b.bb, x, y) > Math.min(bd, reach)) continue; const d = dist(b, x, y); if (d < bd) { bd = d; best = b; } }
      return bd <= reach ? best : null;
    };
    /* pieces of one colour that touch belong to the same TIN (main band, turnout legs) */
    const tol = 2.2 * s, adj = bands.map(() => []);
    for (let i = 0; i < bands.length; i++) for (let j = i + 1; j < bands.length; j++) {
      const A = bands[i], B = bands[j];
      if (A.col !== B.col || A.bb[0] > B.bb[2] + tol || B.bb[0] > A.bb[2] + tol || A.bb[1] > B.bb[3] + tol || B.bb[1] > A.bb[3] + tol) continue;
      let hit = false;
      for (const p of A.l) if (dist(B, p[0], p[1]) <= tol) { hit = true; break; }
      if (!hit) for (const p of B.l) if (dist(A, p[0], p[1]) <= tol) { hit = true; break; }
      if (hit) { adj[i].push(j); adj[j].push(i); }
    }
    /* each (N-xxx) label names the band it is written beside; the rest of a colour run takes the nearest label along it */
    const queue = [];
    for (const q of one) {
      const m = q.v.match(TP_TIN_RE); if (!m) continue;
      const b = bandAt(q.x, q.y, 8 * s); if (!b || b.tin) continue;
      b.tin = m[1]; queue.push(b);
    }
    const idx = new Map(bands.map((b, i) => [b, i]));
    for (let k = 0; k < queue.length; k++) for (const j of adj[idx.get(queue[k])]) if (!bands[j].tin) { bands[j].tin = queue[k].tin; queue.push(bands[j]); }
    /* ABS1 takes priority over ordinary chainage text for a tag with two chainages. */
    const absOf = new Map(), abs1Of = new Map(), abs2Of = new Map(), pairs = [], abs1Pairs = [], abs2Pairs = [];
    const metres = m => String(Number(m[1]) * 1000 + Number(m[2].padEnd(3, '0')));
    for (const t of texts) {
      if (t.tags?.length !== 1) continue;
      const m = t.lines.map(line => line.match(TP_ABS1_RE)).find(Boolean);
      if (m) abs1Of.set(t.tags[0].rec, metres(m));
      const m2 = t.lines.map(line => line.match(TP_ABS2_RE)).find(Boolean);
      if (m2) abs2Of.set(t.tags[0].rec, metres(m2));
    }
    one.forEach((q, qi) => {
      const abs2 = q.v.match(TP_ABS2_RE);
      if (abs2) { const v2 = metres(abs2); tags.forEach(r => { const d = Math.hypot(q.x - r.x, q.y - r.y); if (d <= 7 * s) abs2Pairs.push([d, r, qi, v2]); }); }
      const abs1 = q.v.match(TP_ABS1_RE), m = abs1 || q.v.match(TP_ABS_RE);
      if (!m) return;
      const candidates = abs1 ? abs1Pairs : pairs, v = metres(m);
      tags.forEach(r => { const d = Math.hypot(q.x - r.x, q.y - r.y); if (d <= 7 * s) candidates.push([d, r, qi, v]); });
    });
    const assignNearest = (candidates, output) => {
      candidates.sort((a, b) => a[0] - b[0]);
      const usedQ = new Set();
      for (const [, r, qi, v] of candidates) {
        if (output.has(r) || usedQ.has(qi)) continue;
        output.set(r, v);
        usedQ.add(qi);
      }
    };
    assignNearest(abs1Pairs, abs1Of);
    for (const [r, abs] of abs1Of) absOf.set(r, abs);
    assignNearest(pairs, absOf);
    assignNearest(abs2Pairs, abs2Of);
    /* signal names */
    const sigs = [];
    for (const q of one) { const m = q.v.match(TP_SIG_RE); if (m) sigs.push({ x: q.x, y: q.y, name: (m[1] + m[2] + m[3]).toUpperCase(), sh: /^SH$/i.test(m[1]) }); }
    const sigOf = r => {
      if (!r.post || !/^S\??$/.test(r.type || '')) return null;
      let best = null, bd = Infinity;
      for (const g of sigs) { if (g.sh) continue; const d = Math.hypot(g.x - r.post.x, g.y - r.post.y); if (d < bd) { bd = d; best = g; } }   // a post with a shunt and a main signal: the main one
      return best && bd <= 16 * s ? best : null;
    };
    /* which way is nominal: the arrows of the Nominal / Reverse legend nearest the top left corner */
    const legRe = /^(nominal|reverse)(\s+dir(ection)?\.?)?$/i, labs = [];
    for (const t of texts) {
      if (!t.lines || t.lines.length !== 1) continue;
      const v = String(t.lines[0]).trim(); if (legRe.test(v)) labs.push({ nom: /^n/i.test(v), h: t.h, ...centre(t, v) });
    }
    let nom = 1, legend = 'no Nominal / Reverse legend found';
    const legPairs = [];
    for (const a of labs) if (a.nom) for (const b of labs) if (!b.nom && Math.hypot(a.x - b.x, a.y - b.y) < 40 * a.h) legPairs.push([a, b]);
    legPairs.sort((p, q) => (p[0].x - p[0].y) - (q[0].x - q[0].y));
    if (legPairs.length) {
      const [nl, rl] = legPairs[0];
      /* arrow head = small filled triangle beside the word; it points from the middle of its short side to its tip */
      const headDx = lab => {
        let best = null, bd = Infinity;
        for (const f of fills) {
          const b = f.bb, d = Math.hypot((b[0] + b[2]) / 2 - lab.x, (b[1] + b[3]) / 2 - lab.y);
          if (d >= bd || d > 6 * lab.h || Math.max(b[2] - b[0], b[3] - b[1]) > 4 * lab.h) continue;
          const v = []; for (const q of f.pts || []) if (!v.some(w => Math.hypot(w[0] - q[0], w[1] - q[1]) < 1e-6)) v.push(q);
          if (v.length !== 3) continue;
          let k = 0, m = Infinity;
          for (let i = 0; i < 3; i++) { const a = v[(i + 1) % 3], c = v[(i + 2) % 3], L = Math.hypot(a[0] - c[0], a[1] - c[1]); if (L < m) { m = L; k = i; } }
          bd = d; best = v[k][0] - (v[(k + 1) % 3][0] + v[(k + 2) % 3][0]) / 2;
        }
        return best;
      };
      const hn = headDx(nl), hr = headDx(rl);
      if (hn && Math.abs(hn) > 1e-6) { nom = hn > 0 ? 1 : -1; legend = 'legend arrows'; }
      else if (hr && Math.abs(hr) > 1e-6) { nom = hr > 0 ? -1 : 1; legend = 'legend arrows'; }
      else if (Math.abs(nl.x - rl.x) > nl.h) { nom = nl.x > rl.x ? 1 : -1; legend = 'legend'; }
    }
    /* which way each tag points: its type letter sits in a small triangle, the apex is the way it points (TagPosDup.rep).
       A letter in a square box (adjustment A, turnout T) has no direction: its duplicate keeps the same ABS */
    const shp = new Map(), sc = 4 * s, sk = (x, y) => Math.floor(x / sc) + ',' + Math.floor(y / sc);
    for (const q of scene.polys || []) {
      if (!q || !q.bb) continue;
      const w = q.bb[2] - q.bb[0], h = q.bb[3] - q.bb[1];
      if (q.dim || !q.p || w > 6 * s || h > 6 * s || w + h < 0.5 * s) continue;
      const u = [];
      for (let i = 0; i < q.p.length && u.length <= 4; i += 2) { const x = q.p[i], y = q.p[i + 1]; if (!u.some(v => Math.hypot(v[0] - x, v[1] - y) < 1e-3 * s)) u.push([x, y]); }
      if (u.length !== 3 && u.length !== 4) continue;
      const k = sk((q.bb[0] + q.bb[2]) / 2, (q.bb[1] + q.bb[3]) / 2);
      (shp.get(k) || shp.set(k, []).get(k)).push({ u, bb: q.bb });
    }
    const pointOf = r => {      // { dx, dy } apex direction, 0 = square box, null = not found
      if (!r || r.lx === undefined) return null;
      const gx = Math.floor(r.lx / sc), gy = Math.floor(r.ly / sc), m = 0.3 * s;
      let tri = null, box = false;
      for (let ax = gx - 1; ax <= gx + 1; ax++) for (let ay = gy - 1; ay <= gy + 1; ay++) for (const q of shp.get(ax + ',' + ay) || []) {
        if (r.lx < q.bb[0] - m || r.lx > q.bb[2] + m || r.ly < q.bb[1] - m || r.ly > q.bb[3] + m) continue;
        if (q.u.length === 3) tri = tri || q.u; else box = true;
      }
      if (!tri) return box ? 0 : null;
      let bi = 0, bl = Infinity;      // apex = the corner opposite the shortest side
      for (let i = 0; i < 3; i++) { const a = tri[(i + 1) % 3], b = tri[(i + 2) % 3], l = Math.hypot(a[0] - b[0], a[1] - b[1]); if (l < bl) { bl = l; bi = i; } }
      const a = tri[(bi + 1) % 3], b = tri[(bi + 2) % 3];
      return { dx: tri[bi][0] - (a[0] + b[0]) / 2, dy: tri[bi][1] - (a[1] + b[1]) / 2 };
    };
    return (scene._tagPos = { s, bands, bandAt, absOf, abs1Of, abs2Of, sigOf, nom, legend, pointOf });
  }

  /* ------------------------------------------------------------------ TD workbook (optional) for page x / page y
     Page#X / Page#Y are the tag's two 64-bit RFID memory pages: type, version, UID, ABS, TIN, station ID, section,
     placement, duplicate and com-required fields for both directions, closed by a CRC-30. They are never worked out
     from the layout. TagPos.rep takes them from the main tag rows of every sheet that has UID, Page#X and Page#Y columns.
     Without a unique match, the defaults x and y are written. */
  let tdData = null, tdFile = null, tdRequest = 0;
  const bumpApp = () => { try { if (window.RouteDeskNames && window.RouteDeskNames.bump) window.RouteDeskNames.bump(); } catch (e) { /* ignore */ } };
  const tagUid = value => /^(?:R-)?(\d+)$/i.exec(String(value ?? '').trim())?.[1].replace(/^0+(?=\d)/, '');

  async function unzipText(u8, want) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = new Map(), dec = new TextDecoder();
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('This is not an .xlsx workbook.');
    let p = dv.getUint32(e + 16, true);
    for (let i = 0, n = dv.getUint16(e + 10, true); i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), off = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
      if (!want(name)) continue;
      const at = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), raw = u8.subarray(at, at + size);
      if (method !== 0 && method !== 8) continue;
      const bytes = method === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      out.set(name, dec.decode(bytes));
    }
    return out;
  }

  /* a TD workbook: the usual sheets with UID / Page#X / Page#Y columns, else the "formatted" tag data (one tag per
     column, headed 522/M or 522/D) that the KAVACH tool reads */
  async function readTd(file) {
    let err;
    try { return await readTagData(file); } catch (e) { err = e; }
    const b = await tdReadBook(file);
    if (!b || !(b.main.size || b.duplicate.size)) throw err;
    const conv = m => new Map([...m].map(([u, v]) => [String(u), { x: v[0], y: v[1] }]));
    return { name: file.name, map: conv(b.main), dupMap: conv(b.duplicate), ambiguous: new Set(), count: b.main.size, dupCount: b.duplicate.size, sheets: ['formatted tag data'] };
  }
  async function readTagData(file) {
    const files = await unzipText(new Uint8Array(await file.arrayBuffer()), n => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/i.test(n));
    const doc = t => new DOMParser().parseFromString(t || '<x/>', 'application/xml'), all = (el, tag) => [...el.getElementsByTagNameNS('*', tag)];
    const shared = all(doc(files.get('xl/sharedStrings.xml')), 'si').map(si => all(si, 't').filter(t => t.parentNode === si || t.parentNode.localName === 'r').map(t => t.textContent).join(''));
    const rels = new Map(all(doc(files.get('xl/_rels/workbook.xml.rels')), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
    const colOf = ref => { let c = 0; for (const ch of String(ref).replace(/\d+$/, '')) c = c * 26 + ch.toUpperCase().charCodeAt(0) - 64; return c - 1; };
    const norm = v => String(v == null ? '' : v).replace(/\s+/g, '').toLowerCase();
    const map = new Map(), dupMap = new Map(), ambiguous = new Set(), used = [];
    const sheets = all(doc(files.get('xl/workbook.xml')), 'sheet');
    for (const sh of sheets) {
      const sheetName = sh.getAttribute('name');
      const rid = sh.getAttribute('r:id') || [...sh.attributes].find(a => a.localName === 'id')?.value, tg = rels.get(rid);
      if (!tg) continue;
      const path = tg.startsWith('/') ? tg.slice(1) : 'xl/' + tg.replace(/^\.\//, ''), xml = files.get(path);
      if (!xml) continue;
      const rows = all(doc(xml), 'row').map(row => {
        const cells = []; let k = 0;
        for (const c of all(row, 'c')) {
          const ref = c.getAttribute('r'); if (ref) k = colOf(ref);
          const t = c.getAttribute('t'), v = all(c, 'v')[0];
          cells[k++] = t === 's' ? shared[Number(v && v.textContent)] : t === 'inlineStr' ? all(c, 't').map(x => x.textContent).join('') : v ? v.textContent : '';
        }
        return cells;
      });
      const isUid = v => /^(?:tcasuid|tagid|uid)$/.test(v);
      const hi = rows.findIndex(r => {
        const headers = r.map(norm);
        return headers.some(isUid) && headers.some(v => /^page#?x$/.test(v)) && headers.some(v => /^page#?y$/.test(v));
      });
      if (hi < 0) continue;
      const H = rows[hi].map(norm), cx = H.findIndex(v => /^page#?x$/.test(v)), cy = H.findIndex(v => /^page#?y$/.test(v));
      const cu = H.findIndex(isUid);
      let cd = H.findIndex(v => /dup/.test(v));
      // Gate-tag worksheets use Tag type for the main (0) and duplicate (1) rows.
      if (cd < 0 && norm(sheetName) === 'lg_taginfo') cd = H.indexOf('tagtype');
      let n = 0;
      for (const r of rows.slice(hi + 1)) {
        const uid = tagUid(r[cu]), rx = String(r[cx] ?? '').trim(), ry = String(r[cy] ?? '').trim();
        if (uid === undefined || !/^[0-9a-f]{1,16}$/i.test(rx) || !/^[0-9a-f]{1,16}$/i.test(ry)) continue;
        const x = rx.toLowerCase().padStart(16, '0'), y = ry.toLowerCase().padStart(16, '0');      // as 16 hex digits, like the duplicate rows
        const duplicate = cd >= 0 ? String(r[cd] ?? '').trim() : '';
        if (duplicate === '1') {
          if (!dupMap.has(uid)) { dupMap.set(uid, { x, y }); n++; }
          continue;
        }
        if ((duplicate !== '' && duplicate !== '0') || ambiguous.has(uid)) continue;
        const previous = map.get(uid);
        if (previous && (previous.x !== x || previous.y !== y)) {
          map.delete(uid);
          ambiguous.add(uid);
        } else if (!previous) {
          map.set(uid, { x, y });
          n++;
        }
      }
      if (n) used.push(sheetName);
    }
    if (!map.size && !dupMap.size && !ambiguous.size) throw new Error('No sheet with UID, Page#X and Page#Y columns found in this workbook.');
    return { name: file.name, map, dupMap, ambiguous, count: map.size, dupCount: dupMap.size, sheets: used };
  }

  /* a normal tag's pages (type 9) carry its ABS and TINs: used to warn when the workbook and the layout disagree */
  function tdDecode(x, y) {
    try {
      const P = BigInt('0x' + x) | ((BigInt('0x' + y) & ((1n << 34n) - 1n)) << 64n), f = (a, w) => Number((P >> BigInt(a)) & ((1n << BigInt(w)) - 1n));
      return f(0, 4) === 9 ? { abs: String(f(16, 23)), tinN: String(f(39, 8)), tinR: String(f(47, 8)) } : null;
    } catch (e) { return null; }
  }

  /* TD workbook status for the panel */
  const tagDataInfo = () => ({ added: !!tdData, name: tdData ? tdData.name : '', count: tdData ? tdData.count : 0, dupCount: tdData ? tdData.dupCount : 0, kv: kvStatus() });

  /* a .zip of text files (stored, not compressed) for "Export all" */
  const CRC_T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  function zipFiles(files, type) {
    const enc = new TextEncoder(), body = [], dir = [], d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let off = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = enc.encode(f.text);
      let c = 0xFFFFFFFF; for (const b of data) c = CRC_T[(c ^ b) & 255] ^ (c >>> 8); c = (c ^ 0xFFFFFFFF) >>> 0;
      const h = new DataView(new ArrayBuffer(30)), e = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(10, time, true); h.setUint16(12, date, true);
      h.setUint32(14, c, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
      e.setUint32(0, 0x02014b50, true); e.setUint16(4, 20, true); e.setUint16(6, 20, true); e.setUint16(8, 0x0800, true); e.setUint16(12, time, true); e.setUint16(14, date, true);
      e.setUint32(16, c, true); e.setUint32(20, data.length, true); e.setUint32(24, data.length, true); e.setUint16(28, name.length, true); e.setUint32(42, off, true);
      body.push(h, name, data); dir.push(e, name); off += 30 + name.length + data.length;
    }
    const size = dir.reduce((a, v) => a + v.byteLength, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, off, true);
    return new Blob([...body, ...dir, end], { type: type || 'application/zip' });
  }

  /* ------------------------------------------------------------------ Manual TD: page x / page y from the layout
     kavach.js (the KAVACH tag data tool) reads the same DXF and encodes every tag's Page X / Page Y (Annexure-D
     fields, CRC-30). It needs the ID of each station named on the drawing: an ID entered in Manual TD, else the
     "ID-nnnnn" written on the drawing under its COMM. ENTRY / EXIT box, else an ID known here. While a station ID or a
     correction is still needed the data is incomplete. A TD workbook, when added, gives the page x / page y and nothing
     has to be entered: the calculated pages then only check it (TD errors) and fill in tags it does not list. */
  const KV_STORE = 'pumpeddesk-kavach-settings';      // same key as before, so entered IDs carry over
  const KV_KNOWN = { PNKD: 37074, GMC: 37075, 'LSC-104': 37073, BEO: 37151, BDL: 37152, 'BEO-RH1-GAE': 37150 };
  const kvSet = (() => {
    const d = { ids: {}, home: {}, fixes: {}, gate_type: 0, whistle: 1, whistle_type: 0, adjacent_tie: 'upper' };
    try { return Object.assign(d, JSON.parse(localStorage.getItem(KV_STORE) || '{}') || {}); } catch (e) { return d; }
  })();
  const kvKeep = () => { try { localStorage.setItem(KV_STORE, JSON.stringify(kvSet)); } catch (e) { /* kept for this session */ } };
  let kv = null;      // { scene, text, doc, sig, cfg, state: 'waiting' | 'ok' | 'error' | 'off', error, needs, result, byUid }
  const kvSig = doc => [doc.title || '', doc.stations.join(','), doc.labels].join('|');
  function kvFixes(text) {      // corrections, one per line: tag number, field, value (as in the KAVACH tool)
    const o = {};
    String(text || '').split('\n').map(l => l.trim()).filter(Boolean).forEach(l => {
      const m = l.match(/^R?-?(\d+)[\s,:]+([a-z_0-9]+)[\s,:=]+(\d+)$/i);
      if (!m) throw new Error('this correction is not understood: "' + l + '" (write it like: 832 gate_alpha 0)');
      (o[m[1]] = o[m[1]] || {})[m[2].toLowerCase()] = +m[3];
    });
    return o;
  }
  function kvDoc() {
    if (kv && !kv.doc && kv.text) { kv.doc = window.Kavach.open(kv.text); kv.sig = kvSig(kv.doc); kv.text = null; }
    return kv && kv.doc;
  }
  const kvAuto = (doc, n) => (doc && doc.ids && Number.isInteger(doc.ids[n]) ? doc.ids[n] : KV_KNOWN[n]);      // drawing first, then known here
  const kvFrom = (doc, n) => (Number.isInteger(kvSet.ids[n]) ? 'entered' : doc && doc.ids && Number.isInteger(doc.ids[n]) ? 'drawing' : KV_KNOWN[n] !== undefined ? 'known' : '');
  function kvRun() {
    if (!kv) return;
    kv.needs = [];
    try {
      if (!window.Kavach) { kv.state = 'off'; kv.error = 'the KAVACH engine is not loaded'; return; }
      const doc = kvDoc(), home = kvSet.home[kv.sig] || doc.home || doc.stations[0] || 'This station';
      const ids = {}, missing = [];
      for (const n of new Set([...doc.stations, home])) { const v = kvSet.ids[n] ?? kvAuto(doc, n); if (Number.isInteger(v)) ids[n] = v; else missing.push(n); }
      kv.cfg = { station: home, station_ids: ids, defaults: { gate_type: kvSet.gate_type, whistle: kvSet.whistle, whistle_type: kvSet.whistle_type }, adjacent_tie: kvSet.adjacent_tie === 'lower' ? 'lower' : 'upper', overrides: {} };
      if (missing.length) {
        kv.needs = missing.map(n => 'the station ID for ' + n);
        throw new Error('the station ID for ' + missing.join(', ') + (missing.length > 1 ? ' are' : ' is') + ' needed');
      }
      let overrides;
      try { overrides = kvFixes(kvSet.fixes[kv.sig]); } catch (e) { kv.needs = ['a correction that can be read (' + e.message + ')']; throw e; }
      kv.cfg.overrides = overrides;
      const result = window.Kavach.solve(doc, kv.cfg);
      for (const [u, f] of Object.entries(overrides)) {
        const t = result.tags.find(r => r.uid === +u);
        if (!t) { kv.needs = ['a correction for a tag on this drawing (R-' + u + ' is not)']; throw new Error('correction for R-' + u + ': that tag is not on this drawing'); }
        for (const k of Object.keys(f)) if ((k !== 'include' && !(k in window.Kavach.decode(t.page_x, t.page_y))) || ['uid', 'type', 'dup'].includes(k)) { kv.needs = ['a correction field that R-' + u + ' has ("' + k + '" is not)']; throw new Error('correction for R-' + u + ': "' + k + '" is not a field you can change on this tag'); }
      }
      kv.result = result; kv.byUid = new Map();
      for (const r of result.tags) { const e = kv.byUid.get(r.uid) || {}; e[r.kind] = r; kv.byUid.set(r.uid, e); }
      // a tag the calculation left out until something is entered for it (a gate that is not on this drawing), and the
      // tags it could not calculate at all (an unknown symbol, no location text): their page x / page y are missing
      kv.needs = result.warnings.filter(w => w.uid && /\bEnter\b[\s\S]*\bcorrection\b/i.test(w.message))
        .map(w => 'R-' + w.uid + ': ' + w.message.replace(/;?\s*tag left out\.?/i, '').replace(/\s*Enter\s+([a-z_]+)[\s\S]*$/i, ' (enter $1 as a correction)'));
      for (const u of result.skipped || []) {
        if (kv.needs.some(n => n.startsWith('R-' + u + ':'))) continue;
        const w = result.warnings.find(q => q.uid === u);
        kv.needs.push('R-' + u + ': not calculated' + (w ? ' (' + w.message.replace(/;?\s*TAG NOT CALCULATED\.?/i, '') + ')' : '') + ': correct the drawing, or add a TD workbook that lists it');
      }
      kv.state = 'ok'; kv.error = '';
    } catch (e) { kv.state = 'error'; kv.error = e && e.message ? e.message.replace(/\.$/, '') : String(e); kv.result = kv.byUid = null; }
  }
  /* after a DXF is read: work the pages out a moment later, so the drawing shows first */
  function kvStart(scene, text) {
    const mine = kv = { scene, text, state: 'waiting', needs: [] };
    setTimeout(() => { if (kv !== mine) return; kvRun(); bumpApp(); }, 60);
  }
  const kvPages = scene => (kv && kv.scene === scene && kv.state === 'ok' ? kv.byUid : null);
  const kvStatus = () => (kv ? { state: kv.state, error: kv.error || '', tags: kv.result ? kv.result.tags.length / 2 : 0, warnings: kv.result ? kv.result.warnings.length : 0,
    station: kv.cfg ? kv.cfg.station : '', stationId: kv.cfg ? kv.cfg.station_ids[kv.cfg.station] : null,
    needs: (kv.needs || []).slice(), incomplete: kv.state === 'error' || (kv.needs || []).length > 0 } : null);

  /* TD errors: an added TD workbook is used as it is, but its pages are checked against the pages worked out from the
     layout, and its rows against their own columns (a row whose Page X / Page Y do not encode its own values) */
  let tdBook = null, tdErrCache = null;
  async function tdReadBook(file) {
    try { return file && window.Kavach && window.Kavach.readBook ? await window.Kavach.readBook(await file.arrayBuffer()) : null; } catch (e) { return null; }
  }
  function tdErrors() {
    if (!tdData || !kv) return null;
    if (kv.state === 'waiting') return { state: 'waiting', rows: [], problems: [], count: 0 };
    // rows of the workbook itself that do not hold together; when no row agrees with its own columns those columns are
    // simply not filled in, and that is said once instead of for every row
    let problems = [...((tdBook && tdBook.problems) || []), ...[...(tdData.ambiguous || [])].map(u => 'R-' + u + ' main: listed more than once with different pages')];
    const own = problems.filter(p => /do not agree with its own columns/.test(p)), rowsInBook = tdBook ? tdBook.order.length : 0;
    if (own.length && own.length === rowsInBook) problems = ['The tag columns of this workbook (type, TIN, station, section …) do not match its Page X / Page Y in any row: they are probably not filled in. Its Page X / Page Y are used as they are.', ...problems.filter(p => !own.includes(p))];
    if (kv.state !== 'ok') return { state: 'unchecked', reason: kv.error, rows: [], problems, count: 0 };
    if (tdErrCache && tdErrCache.result === kv.result && tdErrCache.data === tdData && tdErrCache.book === tdBook) return tdErrCache.value;
    const rows = []; let checked = 0;
    for (const [kind, map] of [['main', tdData.map], ['duplicate', tdData.dupMap]]) for (const [uid, w] of map) {
      const k = kv.byUid.get(Number(uid)), c = k && k[kind];
      if (!c) continue;
      checked++;
      if (c.page_x === w.x && c.page_y === w.y) continue;
      const fields = [];
      try {
        const a = window.Kavach.decode(c.page_x, c.page_y), b = window.Kavach.decode(w.x, w.y);
        for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[f] !== b[f]) fields.push({ field: f, layout: a[f], workbook: b[f] });
      } catch (e) { fields.push({ field: 'the workbook pages could not be read', layout: '', workbook: '' }); }
      if (!fields.length) fields.push({ field: 'CRC only', layout: c.page_y, workbook: w.y });
      rows.push({ uid: Number(uid), kind, workbook: [w.x, w.y], layout: [c.page_x, c.page_y], fields });
    }
    rows.sort((a, b) => a.uid - b.uid || (a.kind === 'main' ? -1 : 1));
    const notInBook = kv.result.tags.filter(t => t.kind === 'main' && !tdData.map.has(String(t.uid))).map(t => t.uid).sort((a, b) => a - b);
    const tags = new Set(rows.map(r => r.uid)).size;
    const value = { state: 'ok', rows, problems, checked, tags, notInBook, count: tags };      // TD errors: tags whose pages differ from the layout
    tdErrCache = { result: kv.result, data: tdData, book: tdBook, value };
    return value;
  }
  function openTdErrors() {
    const t = tdErrors();
    if (!t) return;
    const el = (tag, props, ...kids) => { const n = document.createElement(tag); Object.assign(n, props || {}); for (const k of kids) n.append(k); return n; };
    const dialog = el('dialog', { className: 'dxfpro-report-dialog pd-kavach pd-tderr' });
    if (document.querySelector('.theme-dark')) dialog.classList.add('dxfpro-report-dark');
    const close = el('button', { type: 'button', textContent: 'Close' }); close.addEventListener('click', () => dialog.close());
    const body = el('div', { className: 'pd-kv-body' });
    const lead = el('p', { className: 'pd-kv-msg ' + (t.count ? 'bad' : 'ok') });
    lead.textContent = t.state === 'unchecked' ? 'The pages in the TD workbook could not be compared with the layout: ' + t.reason + '. Enter what is missing in Manual TD to check them.'
      : t.state === 'waiting' ? 'Working out the pages…'
      : t.tags ? `${t.tags} tag${t.tags > 1 ? 's have' : ' has'} a Page X / Page Y in ${tdData.name} that differs from the one worked out from the layout (${t.rows.length} of ${t.checked} rows checked). The TD workbook values are what TagPos.rep and TagPosDup.rep use: decide which is right before pumping.`
      : `All ${t.checked} rows of ${tdData.name} that are on this layout have the same Page X / Page Y as worked out from the layout.`;
    const sec = [el('section', { className: 'pd-kv-wide' }, lead)];
    if (t.rows.length) {
      const table = el('table', { className: 'pd-tderr-table' });
      table.append(el('thead', {}, el('tr', {}, ...['Tag', 'Row', 'Differs in', 'TD workbook', 'From the layout', 'Page X / Page Y in the workbook', 'Page X / Page Y from the layout'].map(h => el('th', { textContent: h })))));
      const tb = el('tbody');
      for (const r of t.rows) r.fields.forEach((f, i) => tb.append(el('tr', { className: i ? 'more' : '' },
        el('td', { textContent: i ? '' : 'R-' + r.uid }), el('td', { textContent: i ? '' : r.kind }), el('td', { textContent: f.field }),
        el('td', { textContent: String(f.workbook ?? '') }), el('td', { textContent: String(f.layout ?? '') }),
        el('td', { className: 'm', textContent: i ? '' : r.workbook.join(' / ') }), el('td', { className: 'm', textContent: i ? '' : r.layout.join(' / ') }))));
      table.append(tb);
      sec.push(el('section', { className: 'pd-kv-wide pd-tderr-wrap' }, table));
    }
    if (t.problems.length) sec.push(el('section', { className: 'pd-kv-wide' }, el('h3', { textContent: 'Also found inside the TD workbook' }), el('ul', { className: 'pd-kv-warns' }, ...t.problems.slice(0, 200).map(p => el('li', { textContent: p })), ...(t.problems.length > 200 ? [el('li', { textContent: `and ${t.problems.length - 200} more` })] : []))));
    if (t.notInBook && t.notInBook.length) sec.push(el('section', { className: 'pd-kv-wide' }, el('p', { className: 'pd-kv-note', textContent: `On the layout but not in the TD workbook (their pages are worked out from the layout): ${t.notInBook.map(u => 'R-' + u).join(', ')}.` })));
    body.append(...sec);
    const save = el('button', { type: 'button', className: 'pd-kv-save', textContent: 'Save the list (.csv)' });
    save.disabled = !t.rows.length && !t.problems.length;
    save.addEventListener('click', () => {
      const q = v => { v = String(v ?? ''); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
      const lines = [['tag', 'row', 'differs in', 'TD workbook', 'from the layout', 'workbook page x', 'workbook page y', 'layout page x', 'layout page y'].join(',')];
      for (const r of t.rows) for (const f of r.fields) lines.push(['R-' + r.uid, r.kind, f.field, f.workbook, f.layout, ...r.workbook, ...r.layout].map(q).join(','));
      for (const p of t.problems) lines.push([p.split(':')[0], '', 'problem inside the TD workbook', p.split(':').slice(1).join(':').trim(), '', '', '', '', ''].map(q).join(','));
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv' })); a.download = 'TD_errors.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    });
    dialog.append(el('header', {}, el('h2', { textContent: 'TD errors · ' + tdData.name }), close), body, el('footer', {}, save));
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  /* Manual TD: station IDs, gate defaults, corrections, and what the drawing check found */
  function openKavachSettings() {
    if (!kv) return;
    let doc;
    try { doc = kvDoc(); } catch (e) { kv.state = 'error'; kv.error = e.message; }
    if (kv.state === 'waiting') kvRun();
    const el = (tag, props, ...kids) => { const n = document.createElement(tag); Object.assign(n, props || {}); for (const k of kids) n.append(k); return n; };
    const dialog = el('dialog', { className: 'dxfpro-report-dialog pd-kavach' });
    if (document.querySelector('.theme-dark')) dialog.classList.add('dxfpro-report-dark');
    const close = el('button', { type: 'button', textContent: 'Close' }); close.addEventListener('click', () => dialog.close());
    const body = el('div', { className: 'pd-kv-body' }), msg = el('p', { className: 'pd-kv-msg' }), need = el('div', { className: 'pd-kv-need' });
    const field = (label, input, hint) => el('label', { className: 'pd-kv-field' }, el('span', { textContent: label }), input, ...(hint ? [el('i', { className: 'pd-kv-hint', textContent: hint })] : []));
    const stations = doc ? (doc.stations.length ? doc.stations : ['This station']) : [];
    const home = kv.cfg ? kv.cfg.station : (doc && (kvSet.home[kv.sig] || doc.home)) || stations[0];
    const homeSel = el('select'); for (const n of stations) homeSel.append(el('option', { value: n, textContent: n, selected: n === home }));
    const idInputs = stations.map(n => { const v = kvSet.ids[n] ?? kvAuto(doc, n); return [n, el('input', { type: 'text', inputMode: 'numeric', value: v === undefined ? '' : String(v), placeholder: 'needed: 1 to 65535' })]; });
    const pick = (opts, v) => { const s = el('select'); for (const [val, t] of opts) s.append(el('option', { value: String(val), textContent: t, selected: +val === +v })); return s; };
    const gate = pick([[0, 'Manned'], [1, 'Unmanned']], kvSet.gate_type), whistle = pick([[1, 'Yes'], [0, 'No']], kvSet.whistle), wtype = pick([[0, 'Distance'], [1, 'Time']], kvSet.whistle_type);
    const tie = el('select'); for (const [v, t] of [['upper', 'Upper line'], ['lower', 'Lower line']]) tie.append(el('option', { value: v, textContent: t, selected: (kvSet.adjacent_tie || 'upper') === v }));
    const fixes = el('textarea', { value: (kv.sig && kvSet.fixes[kv.sig]) || '', placeholder: '832 gate_alpha 0\n586 include 1', spellcheck: false, rows: 4 });
    const warnList = el('ul', { className: 'pd-kv-warns' });
    const showResult = () => {
      const st = kvStatus();
      msg.className = 'pd-kv-msg' + (st.state === 'ok' ? ' ok' : ' bad');
      msg.textContent = st.state === 'ok' ? `${st.tags} tags worked out (Page X / Page Y for every main and duplicate tag) for ${st.station}, station ID ${st.stationId}. ${st.warnings ? st.warnings + ' things to check on the drawing:' : 'Nothing to check on the drawing.'}`
        : st.state === 'waiting' ? 'Working out the pages…' : 'Page x / page y could not be worked out: ' + st.error + '.';
      warnList.replaceChildren(...(kv.result ? kv.result.warnings : []).map(w => el('li', {}, el('b', { textContent: w.uid ? 'R-' + w.uid + ': ' : '' }), w.message)));
      need.replaceChildren();
      if (tdData) need.append(el('p', { className: 'pd-kv-td', textContent: `A TD workbook is added (${tdData.name}): its page x / page y are used, so nothing has to be entered here. These values only work out the pages that check it (TD errors) and the tags it does not list.` }));
      else if (st.incomplete && st.needs.length) need.append(el('p', { className: 'pd-kv-incomplete' }, el('b', { textContent: 'Incomplete data! ' }), 'Still needed: ' + st.needs.join('; ') + '.'));
      else if (st.incomplete) need.append(el('p', { className: 'pd-kv-incomplete' }, el('b', { textContent: 'Incomplete data! ' }), st.error + '.'));
    };
    if (doc) {
      body.append(
        el('section', { className: 'pd-kv-wide' }, need),
        el('section', {}, el('h3', { textContent: 'Station IDs' }), field('This drawing is for', homeSel),
          ...idInputs.map(([n, i]) => field(n + ' station ID', i, { entered: 'entered', drawing: 'from the drawing', known: 'known' }[kvFrom(doc, n)] || 'needed')),
          el('p', { className: 'pd-kv-note', textContent: 'The stations are those named in COMM. ENTRY / EXIT boxes on the drawing. An ID written on the drawing (ID-nnnnn) is used unless you enter another; IDs you enter are remembered on this computer.' })),
        el('section', {}, el('h3', { textContent: 'Gate tags and adjacent lines' }), field('Gate type', gate), field('Auto whistling', whistle), field('Whistling type', wtype),
          field('Adjacent lines equally near: write first', tie),
          el('p', { className: 'pd-kv-note', textContent: 'These are not on the drawing. The gate settings apply to every gate tag.' })),
        el('section', { className: 'pd-kv-wide' }, el('h3', { textContent: 'Corrections' }), fixes,
          el('p', { className: 'pd-kv-note', textContent: 'One per line: tag number, field, value (field names as in the TD workbook columns, for example gate_alpha, gate_id, placement, adj1). A correction replaces what was read from the drawing; the duplicate follows it. To put a tag that lies beyond the border into the TD workbook export, write its number and include 1; to leave a tag out of it, include 0. Corrections are remembered on this computer for this drawing.' })),
        el('section', { className: 'pd-kv-wide' }, el('h3', { textContent: 'Result' }), msg, warnList));
    } else body.append(msg);
    const save = el('button', { type: 'button', className: 'pd-kv-save', textContent: 'Save and calculate' });
    save.addEventListener('click', () => {
      for (const [n, i] of idInputs) {
        const v = i.value.trim();
        if (v === '' || +v === kvAuto(doc, n)) { delete kvSet.ids[n]; continue; }      // keep only what differs from the drawing / known ID
        if (!/^\d+$/.test(v) || +v < 1 || +v > 65535) { msg.className = 'pd-kv-msg bad'; msg.textContent = 'Enter the station ID for ' + n + ' as a number from 1 to 65535.'; i.focus(); return; }
        kvSet.ids[n] = +v;
      }
      kvSet.home[kv.sig] = homeSel.value; kvSet.fixes[kv.sig] = fixes.value.trim();
      kvSet.gate_type = +gate.value; kvSet.whistle = +whistle.value; kvSet.whistle_type = +wtype.value; kvSet.adjacent_tie = tie.value;
      kvKeep(); kvRun(); bumpApp(); showResult();
    });
    dialog.append(el('header', {}, el('h2', { textContent: 'Manual TD · page x / page y worked out from the layout' }), close), body, el('footer', {}, save));
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    showResult();
    dialog.showModal();
  }

  /* number of tags and TINs on the whole layout (the main window shows them) */
  function layoutStats(scene) {
    if (!scene || !scene.tags) return null;
    if (scene._pdStats) return scene._pdStats;
    let tins = 0;
    try { tins = new Set(tpPrepare(scene).bands.map(b => b.tin).filter(Boolean)).size; } catch (e) { tins = 0; }
    return (scene._pdStats = { tags: scene.tagIndex ? scene.tagIndex.size : new Set(scene.tags.map(t => t.id)).size, tins });
  }

  /* TD workbook (.xlsx) for every tag on the drawing, laid out like the TD workbooks that are added */
  function kavachWorkbook(fileName) {
    if (!kv) throw new Error('Open a DXF layout first');
    if (kv.state === 'waiting') kvRun();
    if (kv.state !== 'ok') throw new Error('The TD workbook could not be made: ' + kv.error + '. Check Manual TD');
    if (!window.PumpedTD) throw new Error('The TD workbook writer is not loaded');
    const d = new Date(), dd = String(d.getDate()).padStart(2, '0') + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + d.getFullYear();
    const home = kv.cfg.station, base = String(fileName || '').replace(/\.[^.]+$/, ''), fx = kv.cfg.overrides || {};
    const inBook = t => !!(tdData && (t.kind === 'main' ? tdData.map : tdData.dupMap).has(String(t.uid)));
    const saved = t => (fx[t.uid] && fx[t.uid].include !== undefined ? fx[t.uid].include > 0 : t.own !== false || inBook(t));
    const left = [...new Set(kv.result.tags.filter(t => !saved(t)).map(t => t.uid))].sort((a, b) => a - b);
    const { blob, counts } = window.PumpedTD.build({ ...kv.result, tags: kv.result.tags.filter(saved) }, { left, stationName: home, code: home, stationId: kv.cfg.station_ids[home], stationIds: kv.cfg.station_ids,
      drawing: kv.doc.title || base, file: fileName, date: dd, warnings: kv.result.warnings });
    return { name: 'TD_' + String(home).replace(/[\\/:*?"<>|\s]+/g, '_') + '_' + dd + '.xlsx', blob, counts };
  }

  /* Tags along a trace (DXF). A tag is on the trace when its symbol (the N / S / X triangle or the box drawn on the
     track) is within two text heights (about 3 units) of the trace, or within about 7 units and on the same TIN band
     as the trace there: signal and shunt tags are drawn beside the track. Only where the bands cannot tell does the
     R-number label decide, as before. The R-number label alone used to decide, and labels drawn further than about
     4.5 units from the track (R-825, R-764, R-349 to R-364 ...) were never picked up. Returns ids in trace order. */
  function pickTags(tags, strokes, bounds) {
    const scene = Filt.scene;
    if (!scene || !Array.isArray(tags) || !tags.length || !scene.tags || scene.tags.indexOf(tags[0]) < 0) return null;
    const P = tpPrepare(scene), s = P.s || 1;
    const span = bounds ? Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) : 0;
    const tinAt = (x, y) => { const b = P.bandAt(x, y, 0.4 * s); return b && b.tin ? b.tin : null; };
    const near = (x, y) => {      // the nearest point of the trace: distance, progress along its stroke, the point
      let best = { d: Infinity, progress: Infinity, q: null };
      for (const st of strokes || []) {
        const p = (st && st.points) || []; let acc = 0;
        for (let i = 1; i < p.length; i++) {
          const ax = p[i - 1][0], ay = p[i - 1][1], vx = p[i][0] - ax, vy = p[i][1] - ay, L2 = vx * vx + vy * vy, L = Math.sqrt(L2);
          const u = L2 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / L2)) : 0, qx = ax + vx * u, qy = ay + vy * u, d = Math.hypot(x - qx, y - qy);
          if (d < best.d) best = { d, progress: acc + L * u, q: [qx, qy] };
          acc += L;
        }
        if (p.length === 1) { const d = Math.hypot(x - p[0][0], y - p[0][1]); if (d < best.d) best = { d, progress: 0, q: p[0] }; }
      }
      return best;
    };
    const out = [];
    for (const u of tags) {
      const lim = !u.size ? Math.max(1, Math.min(8, span * .0015)) : Math.max(u.size * 3, span * .0008);
      if (u.lx === undefined) { const n = near(u.x, u.y); if (n.d <= lim) out.push({ id: u.id, progress: n.progress, distance: n.d }); continue; }
      const n = near(u.lx, u.ly);
      if (!n.q) continue;
      let on = n.d <= 2 * s;
      if (!on && n.d <= 4.7 * s) {
        const a = tinAt(u.lx, u.ly), b = tinAt(n.q[0], n.q[1]);
        on = a && b ? a === b : near(u.x, u.y).d <= lim;
      }
      if (on) out.push({ id: u.id, progress: n.progress, distance: n.d });
    }
    return out.sort((a, b) => a.progress - b.progress || a.distance - b.distance).map(o => o.id).filter((v, i, a) => a.indexOf(v) === i);
  }

  function tagPos(scene, strokes, ids) {
    const out = { lines: [], direction: '', note: '' };
    if (!scene || !scene.tags || !Array.isArray(ids) || !ids.length) return out;
    const P = tpPrepare(scene), s = P.s, segs = [];
    for (const st of strokes || []) { const p = st.points || []; for (let i = 1; i < p.length; i++) segs.push([p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]]); }
    if (!segs.length) return out;
    /* nearest point of the trace and its direction, turned to point the nominal way (P.nom: 1 = left to right, -1 = right to left) */
    const onTrace = (x, y) => {
      let best = null, bd = Infinity;
      for (const [ax, ay, bx, by] of segs) {
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; if (!L) continue;
        const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)), px = ax + k * dx, py = ay + k * dy, d = Math.hypot(x - px, y - py);
        if (d < bd) { const n = Math.sqrt(L); let tx = dx / n, ty = dy / n; if (tx * P.nom < -1e-9 || (Math.abs(tx) <= 1e-9 && ty * P.nom < 0)) { tx = -tx; ty = -ty; } bd = d; best = { x: px, y: py, tx, ty }; }
      }
      return best;
    };
    const rows = [];
    for (const id of ids) {
      const tid = /^R-/i.test(id) ? String(id).toUpperCase() : 'R-' + id, recs = (scene.tagIndex && scene.tagIndex.get(tid)) || [];
      let r = null, at = null, bd = Infinity;
      for (const c of recs) { const a = onTrace(c.x, c.y), d = a ? Math.hypot(a.x - c.x, a.y - c.y) : Infinity; if (d < bd) { bd = d; r = c; at = a; } }
      const row = { num: tid.slice(2), r, at, abs: r && P.absOf.get(r) || '?', sig: '0', side: 0 };
      if (r && at) {
        const g = P.sigOf(r);
        if (g) {
          row.sig = g.name;
          const v = (r.post.x - at.x) * -at.ty + (r.post.y - at.y) * at.tx;      // + = left of the nominal way = nominal signal (above the track when nominal runs left to right)
          row.side = v > 0 ? 1 : v < 0 ? -1 : 0;
        }
        /* TIN just ahead of the tag in each direction */
        const tinAt = sgn => {
          for (const k of [3, 2, 4.5, 1.2]) {
            const b = P.bandAt(at.x + sgn * k * s * at.tx, at.y + sgn * k * s * at.ty, 1.5 * s);
            if (b && b.tin) return b.tin;
          }
          const b = P.bandAt(at.x, at.y, 3 * s); return b && b.tin ? b.tin : '?';
        };
        row.tinN = tinAt(1); row.tinR = tinAt(-1);
      } else { row.tinN = row.tinR = '?'; }
      rows.push(row);
    }
    out.info = {};
    for (const w of rows) out.info['R-' + w.num] = { tin: w.tinN === w.tinR ? String(w.tinN) : w.tinN + '/' + w.tinR, type: (w.r && w.r.type) || '' };
    const up = rows.some(w => w.side > 0), down = rows.some(w => w.side < 0);
    out.direction = up && !down ? 'nominal' : down && !up ? 'reverse' : 'bidirectional';
    out.note = 'nominal = ' + (P.nom > 0 ? 'left to right' : 'right to left') + ' (' + P.legend + ')' + (!up && !down ? ' · no signal found along this trace: written for both directions' : '');
    /* page x / page y: from the TD workbook when added; else (and for tags it does not list) worked out from the
       layout with the KAVACH rules; else x / y */
    const K = kvPages(scene), off = [], ambiguous = [], diff = [], calc = [], cDiff = [];
    for (const w of rows) {
      const uid = tagUid(w.num), t = tdData && tdData.map.get(uid), k = !t && K ? K.get(Number(uid)) : null, c = k && k.main ? { x: k.main.page_x, y: k.main.page_y } : null;
      const src = t || c;
      w.px = src ? src.x : 'x'; w.py = src ? src.y : 'y';
      if (!src) { (tdData?.ambiguous.has(uid) ? ambiguous : off).push(w.num); continue; }
      if (c) calc.push(w.num);
      const d = tdDecode(src.x, src.y);
      if (d && ((w.abs !== '?' && d.abs !== w.abs) || (w.tinN !== '?' && d.tinN !== w.tinN) || (w.tinR !== '?' && d.tinR !== w.tinR))) (c ? cDiff : diff).push(w.num);
    }
    const few = a => a.slice(0, 6).join(', ') + (a.length > 6 ? ' +' + (a.length - 6) : '');
    const kvNote = () => (kv && kv.scene === scene ? (kv.state === 'waiting' ? 'still being worked out from the layout' : kv.state === 'error' ? 'not worked out from the layout (' + kv.error + ')' : '') : '');
    if (!tdData) {
      if (calc.length) out.note += ' · page x / page y worked out from the layout (KAVACH rules)';
      if (off.length) out.note += ' · page x / page y ' + (kvNote() || 'not worked out') + ', x and y written' + (calc.length ? ' for ' + few(off) : '');
    } else {
      if (calc.length) out.note += ' · not in the TD workbook, worked out from the layout: ' + few(calc);
      if (off.length) out.note += ' · not in the TD workbook (x and y written): ' + few(off);
      if (ambiguous.length) out.note += ' · conflicting TD workbook pages (x and y written): ' + few(ambiguous);
      if (diff.length) out.note += ' · check: TD workbook ABS / TIN differ from the layout for ' + few(diff);
    }
    if (cDiff.length) out.note += ' · check: the KAVACH pages carry another ABS / TIN than this trace for ' + few(cDiff);
    /* the last two values: 0|0, but 1|<second chainage (Abs2)> for an adjustment tag (A, in a square box) */
    const noAbs2 = [];
    for (const w of rows) {
      w.tail = ['0', '0'];
      if (!w.r || w.r.type !== 'A') continue;
      const k = K && K.get(Number(tagUid(w.num))), a2 = P.abs2Of.get(w.r) ?? (k && k.main && k.main.fields.abs_loc2 ? String(k.main.fields.abs_loc2) : undefined);
      w.tail = ['1', a2 ?? '?'];
      if (a2 === undefined) noAbs2.push(w.num);
    }
    if (noAbs2.length) out.note += ' · adjustment tag without an Abs2 chainage (? written): ' + few(noAbs2);
    const rev = rows.map(w => [w.num, w.abs, w.tinR, w.px, w.py, '2', w.sig, ...w.tail].join('|'));
    const nomL = rows.map(w => [w.num, w.abs, w.tinN, w.px, w.py, '1', w.sig, ...w.tail].join('|'));
    out.lines = up && !down ? nomL : down && !up ? rev : rev.concat([''], nomL);      // reverse lines, a blank line, then nominal lines

    /* TagPosDup.rep: every tag has a duplicate 4 m away in the way the tag points (+4 when it points the nominal way,
       -4 against it); a tag in a square box (A, T) has its duplicate at the same ABS. The duplicate keeps the tag's
       nominal TIN unless its ABS goes past another tag of this trace: then it lies in the TIN beyond that tag */
    try {
    for (const w of rows) {
      w.dAbs = '?'; w.dTin = w.tinN;
      const abs1 = P.abs1Of.get(w.r);
      if (abs1 !== undefined) { w.dAbs = abs1; continue; }
      const v = w.r && w.at && w.abs !== '?' ? P.pointOf(w.r) : null;
      if (v === null) continue;
      const k = v === 0 ? 0 : Math.sign(v.dx * w.at.tx + v.dy * w.at.ty);
      if (v !== 0 && !k) continue;
      const a = Number(w.abs), d = a + 4 * k;
      w.dAbs = String(d);
      let far = null;
      for (const o of rows) {
        if (o === w || o.abs === '?') continue;
        const b = Number(o.abs);
        if ((k > 0 && b > a && b < d) || (k < 0 && b < a && b > d)) if (!far || Math.abs(b - d) < Math.abs(Number(far.abs) - d)) far = o;
      }
      if (far) w.dTin = k > 0 ? far.tinN : far.tinR;
    }
    const dOff = [], dDiff = [], noDir = rows.filter(w => w.dAbs === '?').map(w => w.num);
    const dCalc = [], dcDiff = [];
    for (const w of rows) {
      const t = tdData && tdData.dupMap.get(tagUid(w.num)), k = !t && K ? K.get(Number(tagUid(w.num))) : null, c = k && k.duplicate ? { x: k.duplicate.page_x, y: k.duplicate.page_y } : null;
      const src = t || c;
      w.dpx = src ? src.x : 'x'; w.dpy = src ? src.y : 'y';
      if (!src) { dOff.push(w.num); continue; }
      if (c) dCalc.push(w.num);
      const dd = tdDecode(src.x, src.y);
      if (dd && ((w.dAbs !== '?' && dd.abs !== w.dAbs) || (w.dTin !== '?' && dd.tinN !== w.dTin))) (c ? dcDiff : dDiff).push(w.num);
    }
    out.dupLines = rows.map(w => [w.num, w.dAbs, w.dTin, w.dpx, w.dpy].join('|'));
    out.dupNote = 'duplicate uses ABS1 when shown, the same ABS for tags in a square box, or tag ABS ' + String.fromCharCode(177) + ' 4 m the way the tag points';
    if (noDir.length) out.dupNote += ' · tag direction not found (? written): ' + few(noDir);
    if (!tdData) {
      if (dCalc.length) out.dupNote += ' · page x / page y worked out from the layout (KAVACH rules)';
      if (dOff.length) out.dupNote += ' · page x / page y ' + (kvNote() || 'not worked out') + ', x and y written' + (dCalc.length ? ' for ' + few(dOff) : '');
    } else {
      if (dCalc.length) out.dupNote += ' · no duplicate row in the TD workbook, worked out from the layout: ' + few(dCalc);
      if (dOff.length) out.dupNote += ' · no duplicate row in the TD workbook (x and y written): ' + few(dOff);
      if (dDiff.length) out.dupNote += ' · check: TD workbook duplicate ABS / TIN differ from the layout for ' + few(dDiff);
    }
    if (dcDiff.length) out.dupNote += ' · check: the KAVACH duplicate pages carry another ABS / TIN than this trace for ' + few(dcDiff);
    } catch (e) {      // TagPos.rep still exports; the duplicates are written with ?
      console.warn(e);
      out.dupLines = rows.map(w => [w.num, '?', w.tinN, 'x', 'y'].join('|'));
      out.dupNote = 'duplicate tags could not be worked out: ' + (e && e.message ? e.message : e);
    }
    /* ConflictTags.rep: the header only for now */
    out.conflictLines = ['RID,TID,ABS,CURRPOS'];
    out.rows = rows;
    return out;
  }

  function openReportPreview(event) {
    if (event.type === 'keydown') {
      if (event.key !== 'Enter') return;
      event.preventDefault();
    }
    const source = event.currentTarget;
    const [heading, report, note] = source.children;
    const dialog = document.createElement('dialog');
    dialog.className = 'dxfpro-report-dialog';
    if (source.closest('.theme-dark')) dialog.classList.add('dxfpro-report-dark');
    dialog.setAttribute('aria-label', heading.textContent);

    const header = document.createElement('header');
    const title = document.createElement('h2');
    title.textContent = heading.textContent;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    close.autofocus = true;
    close.addEventListener('click', () => dialog.close());
    header.append(title, close);

    const content = document.createElement('pre');
    content.textContent = report.textContent;
    content.tabIndex = 0;
    const footer = document.createElement('p');
    footer.textContent = note ? note.textContent : '';
    dialog.append(header, content, footer);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  /* Auto-save: the open layout and its traces are kept in this computer's app storage (IndexedDB, in the app's
     settings folder), so work left half-way is back when the app starts again. Opening a layout (even the same
     file again) starts a new session and replaces the saved one; Clear layout removes it. */
  const AS_DB = 'pumpeddesk-autosave', AS_STORE = 'session';
  let asOn = false, asTimer = 0, asPending = null;
  const asOpen = () => new Promise((resolve, reject) => {
    const q = indexedDB.open(AS_DB, 1);
    q.onupgradeneeded = () => q.result.createObjectStore(AS_STORE);
    q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error);
  });
  const asTx = async (mode, fn) => {
    const db = await asOpen();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(AS_STORE, mode), req = fn(tx.objectStore(AS_STORE));
        tx.oncomplete = () => resolve(req && 'result' in req ? req.result : undefined);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  };
  const asFlush = () => {
    const state = asPending; asPending = null; clearTimeout(asTimer);
    if (!state || !asOn) return;
    const tdWorkbook = tdFile ? { name: tdFile.name, blob: tdFile } : null;
    asTx('readwrite', st => st.put({ ...state, tdWorkbook, savedAt: Date.now() }, 'state')).catch(e => console.warn('auto-save', e));
  };
  window.addEventListener('pagehide', asFlush);
  window.addEventListener('beforeunload', asFlush);
  const autosave = {
    /* a layout was opened: store it and forget the traces of the previous session */
    begin(layout) {
      asOn = true; asPending = null; clearTimeout(asTimer);
      return asTx('readwrite', st => { st.put({ ...layout, savedAt: Date.now() }, 'layout'); return st.delete('state'); }).catch(e => console.warn('auto-save', e));
    },
    /* traces, names, order, selection or tag edits changed: written shortly after the last change */
    update(state) { if (!asOn) return; asPending = state; clearTimeout(asTimer); asTimer = setTimeout(asFlush, 400); },
    /* the session saved last time, ready for the app to reopen, or null */
    async load() {
      try {
        const layout = await asTx('readonly', st => st.get('layout'));
        if (!layout || !layout.name || !(layout.dxfText || layout.pdfData)) return null;
        const state = (await asTx('readonly', st => st.get('state'))) || {};
        const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}), ids = v => (Array.isArray(v) ? v.filter(id => /^T\d+$/.test(id)) : []);
        let workbook = null, data = null;
        if (state.tdWorkbook && state.tdWorkbook.blob) {
          try { workbook = new File([state.tdWorkbook.blob], state.tdWorkbook.name || 'TD workbook.xlsx'); data = await readTd(workbook); } catch (e) { workbook = data = null; }
        }
        asOn = true;
        return {
          name: layout.name, kind: layout.kind === 'pdf' ? 'pdf' : 'dxf', dxfText: layout.dxfText || '', pdfData: layout.kind === 'pdf' ? layout.pdfData : null,
          traces: obj(state.traces), order: ids(state.order), active: /^T\d+$/.test(state.active) ? state.active : 'T1', selection: ids(state.selection),
          mode: state.mode === 'manual' ? 'manual' : 'auto', labels: obj(state.labels), edits: obj(state.edits), workbook, data,
        };
      } catch (e) { console.warn('auto-save', e); return null; }
    },
    clear() { asOn = false; asPending = null; clearTimeout(asTimer); return asTx('readwrite', st => st.clear()).catch(e => console.warn('auto-save', e)); },
  };

  async function saveProject(workspace) {
    const workbook = tdFile;
    let tdWorkbook = null;
    if (workbook) {
      const bytes = new Uint8Array(await workbook.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16384) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
      }
      tdWorkbook = { name: workbook.name, data: btoa(binary) };
    }
    return new Blob([JSON.stringify({ version: 1, ...workspace, tdWorkbook })], { type: 'application/json' });
  }

  async function readProject(file) {
    const invalid = () => new Error('Could not read this RouteDesk DXF project.');
    let project;
    try { project = JSON.parse(await file.text()); } catch (e) { throw invalid(); }
    const record = value => value && typeof value === 'object' && !Array.isArray(value);
    const traceId = value => typeof value === 'string' && /^T\d+$/.test(value);
    const idList = values => Array.isArray(values) && values.every(traceId) && new Set(values).size === values.length;
    const point = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
    const stroke = value => record(value) && Number.isFinite(value.page) &&
      Array.isArray(value.points) && value.points.every(point) &&
      (value.stops === undefined || (Array.isArray(value.stops) && value.stops.every(i => Number.isInteger(i) && i >= 0 && i < value.points.length)));
    const edits = value => record(value) && Array.isArray(value.removed) && value.removed.every(tag => typeof tag === 'string') &&
      Array.isArray(value.added) && value.added.every(entry => record(entry) && typeof entry.value === 'string');
    if (!record(project) || project.version !== 1 || typeof project.name !== 'string' || !project.name ||
        typeof project.dxfText !== 'string' || !project.dxfText || !traceId(project.active) ||
        !idList(project.order) || !idList(project.selection) || !record(project.labels) ||
        !Object.entries(project.labels).every(([id, label]) => traceId(id) && typeof label === 'string' && !/[\r\n]/.test(label)) ||
        !record(project.traces) || !Object.entries(project.traces).every(([id, strokes]) => traceId(id) && Array.isArray(strokes) && strokes.every(stroke)) ||
        !record(project.edits) || !Object.entries(project.edits).every(([id, entry]) => traceId(id) && edits(entry))) throw invalid();

    let workbook = null, data = null;
    if (project.tdWorkbook) {
      const { name, data: encoded } = project.tdWorkbook;
      if (typeof name !== 'string' || typeof encoded !== 'string') throw invalid();
      let bytes;
      try { bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0)); } catch (e) { throw invalid(); }
      workbook = new File([bytes], name);
      data = await readTd(workbook);
    }
    return { ...project, workbook, data };
  }

  window.RouteDeskDxf = {
    readFile,
    parseFile(TR, text) { try { const out = buildScene(parse(TR, text), text); kvStart(out.scene, text); return out; } catch (e) { if (e && /^No drawable/.test(e.message)) throw e; throw new Error('Could not read this DXF: ' + (e && e.message ? e.message : e)); } },
    traceScene,
    tagPos,      // TagPos.rep lines for a marked trace
    pickTags,    // the tags along a trace (DXF)
    openReportPreview,
    tagData: tagDataInfo,   // is a TD workbook added (page x / page y)
    zipFiles,    // [{ name, text }] -> .zip Blob (Export all)
    loadTagData: async file => {
      const request = ++tdRequest;
      const data = await readTd(file);
      const book = await tdReadBook(file);
      if (request === tdRequest) { tdData = data; tdFile = file; tdBook = book; bumpApp(); }
      return data;
    },
    clearTagData: () => { tdRequest++; tdData = tdFile = tdBook = null; bumpApp(); },
    saveProject,
    readProject,
    autosave,
    kavach: { status: () => kvStatus(), settings: openKavachSettings, workbook: kavachWorkbook, tdErrors: () => { const t = tdErrors(); return t && { state: t.state, count: t.count, tags: t.tags || 0, problems: t.problems.length, reason: t.reason || '' }; }, openTdErrors },
    layoutStats,      // { tags, tins } on the whole layout
    restoreProjectWorkbook: project => {
      const request = ++tdRequest; tdData = project?.data ?? null; tdFile = project?.workbook ?? null; tdBook = null;
      if (tdFile) tdReadBook(tdFile).then(book => { if (request === tdRequest) { tdBook = book; bumpApp(); } });
    },
    tolerance: () => currentTolerance,
    focusTag: id => !!(activeView && activeView.focusTag(id)),
    zoomBy: f => { if (activeView) activeView.zoomBy(f); },
    _band: bandCentreline,
    goTo: (x, y, z) => { if (activeView) activeView.goTo(x, y, z); },
    View
  };
})();
