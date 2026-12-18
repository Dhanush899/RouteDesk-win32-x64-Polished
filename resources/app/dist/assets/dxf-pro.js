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
    if (/^AC10\d\d/.test(head)) throw new Error('This is a DWG file. RouteDesk reads DXF: in AutoCAD, BricsCAD or LibreCAD choose Save As > DXF, then open that file.');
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
      let mode = 'head', path = null, edge = null, grad = false, gcol, gaci;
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
        if (mode === 'head') { if (c === 70) e.solid = v === 1; if (c === 91) mode = 'paths'; continue; }
        if (mode === 'after') continue;
        if (c === 97) {
          if (edge && edge.t === 4 && !edge.fitSeen) { edge.fitSeen = true; continue; }   // a spline edge writes its own fit-point count with code 97
          finishEdge(); closePath(); mode = 'after'; continue;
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
              fills.push({ pts: wl[0], loops: wl, li, col, bb, alpha: (e.solid || bandLike(wl)) ? 1 : 0.16 }); layers[li].count++;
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
    const N = Math.max(2, A.length, B.length), out = [];
    for (let k = 0; k < N; k++) { const t = k / (N - 1), a = at(A, cA, tA, t), b = at(B, cB, tB, t); out.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); }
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
    for (let bi = 0; bi < bands.length; bi++) {
      const b = bands[bi], side = b.w * 1.3, gap = b.w * 3.4, P = b.pts, m = P.length;
      const ends = [[P[0], P[1]], [P[m - 1], P[m - 2]]];
      for (const [e, inner] of ends) {
        let dx0 = e[0] - inner[0], dy0 = e[1] - inner[1]; const dl = Math.hypot(dx0, dy0) || 1; dx0 /= dl; dy0 /= dl;
        let bd = Infinity, bq = null, touch = false;
        for (const s of segs) {
          if (s[2] === bi) continue;
          const dx = s[1][0] - s[0][0], dy = s[1][1] - s[0][1], l2 = dx * dx + dy * dy || 1e-12;
          let u = ((e[0] - s[0][0]) * dx + (e[1] - s[0][1]) * dy) / l2; u = Math.max(0, Math.min(1, u));
          const q = [s[0][0] + dx * u, s[0][1] + dy * u], d = Math.hypot(e[0] - q[0], e[1] - q[1]);
          if (d < b.w * .25) { touch = true; break; }
          if (d > gap || d >= bd) continue;
          // a link onto the side of another band (turnout) may come from any direction; a link across a gap must continue the track
          const ahead = ((q[0] - e[0]) * dx0 + (q[1] - e[1]) * dy0) / d;
          if (d <= side || ahead >= Math.cos(80 * Math.PI / 180)) { bd = d; bq = q; }
        }
        if (!touch && bq) out.push({ pts: [e, bq], li: b.li });
      }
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
        (notDrawn || scene.truncated) && h('span', { className: 'dxfpro-warn', title: 'These object types are not drawn by RouteDesk' }, scene.truncated ? 'Very large drawing: partly shown' : 'Not drawn: ' + notDrawn)));
  }

  window.RouteDeskDxf = {
    readFile,
    parseFile(TR, text) { try { return buildScene(parse(TR, text), text); } catch (e) { if (e && /^No drawable/.test(e.message)) throw e; throw new Error('Could not read this DXF: ' + (e && e.message ? e.message : e)); } },
    traceScene,
    tolerance: () => currentTolerance,
    focusTag: id => !!(activeView && activeView.focusTag(id)),
    zoomBy: f => { if (activeView) activeView.zoomBy(f); },
    _band: bandCentreline,
    goTo: (x, y, z) => { if (activeView) activeView.goTo(x, y, z); },
    View
  };
})();
