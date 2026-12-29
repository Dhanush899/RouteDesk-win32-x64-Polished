/* KAVACH tag data tool (version 5), calculation part from KAVACH_Tag_Tool.html, unchanged: reads the RFID layout DXF
   and encodes every tag's Page X / Page Y (Annexure-D fields, CRC-30/CDMA). Pump Data uses it for page x / page y when
   no TD workbook is added, to check an added TD workbook (TD errors), and for the TD workbook (.xlsx) export. */
/* KAVACH RFID layout (DXF text) -> Page X / Page Y. Same rules as kavach_layout.py. No dependencies. */
const Kavach = (() => {
  // ---------- tag encoder (Annexure-D) ----------
  const HEAD = [["type",4],["version",2],["uid",10],["abs_loc",23],["tin_nom",8],["tin_rev",8]];
  const TAIL = [["dup",1],["comm_nom",1],["comm_rev",1]];
  const LAYOUT = {
    9: [...HEAD,["stn_nom",16],["stn_rev",16],["sec_nom",2],["sec_rev",2],["placement",4],...TAIL],
    10: [...HEAD,["sec_nom",2],["sec_rev",2],["placement",4],["lc_approach",2],["lc_dir",1],["gate_id",10],
         ["gate_alpha",3],["gate_type",1],["gate_dist",10],["whistle",1],["whistle_type",1],["fill",3],...TAIL],
    11: [...HEAD,["adj1",8],["adj2",8],["adj3",8],["adj4",8],["adj5",8],["dup",1],["fill",2]],
    12: [...HEAD,["abs_loc2",23],["reset1",3],["reset2",3],["corr_type",1],["reserved1",2],["sec_nom",2],
         ["sec_rev",2],["reserved2",4],...TAIL]};
  const OPTIONAL = new Set(["fill","reserved1","reserved2"]);
  const M64 = (1n << 64n) - 1n, M34 = (1n << 34n) - 1n;

  function crc30(payload) {               // CRC-30/CDMA over 13 bytes, lowest byte first
    let crc = 0x3FFFFFFF;
    for (let i = 0n; i < 13n; i++) {
      crc ^= Number((payload >> (8n * i)) & 255n) << 22;
      for (let k = 0; k < 8; k++) crc = ((crc & 0x20000000) ? (crc << 1) ^ 0x2030B9C7 : crc << 1) & 0x3FFFFFFF;
    }
    return crc ^ 0x3FFFFFFF;
  }
  function encode(tag) {
    let p = 0n, shift = 0n;
    for (const [name, w] of LAYOUT[tag.type]) {
      const v = tag[name] ?? (OPTIONAL.has(name) ? 0 : undefined);
      if (!Number.isInteger(v) || v < 0 || v >= 2 ** w)
        throw new Error(`Tag R-${tag.uid}: ${name} = ${v} does not fit in ${w} bits`);
      p |= BigInt(v) << shift; shift += BigInt(w);
    }
    const crc = crc30(p), hex = (n, l) => n.toString(16).padStart(l, "0");
    return {page_x: hex(p & M64, 16), page_y: hex(p >> 64n | BigInt(crc) << 34n, 16), crc: hex(crc, 8)};
  }
  function decode(px, py) {
    let p = BigInt("0x" + px) | (BigInt("0x" + py) & M34) << 64n;
    const f = LAYOUT[Number(p & 15n)];
    if (!f) throw new Error(`Unknown tag type in ${px}`);
    const tag = {};
    for (const [name, w] of f) { tag[name] = Number(p & ((1n << BigInt(w)) - 1n)); p >>= BigInt(w); }
    return tag;
  }

  // ---------- DXF reader ----------
  function decodeBytes(buf) {
    const b = new Uint8Array(buf);
    const start = new TextDecoder("latin1").decode(b.subarray(0, 60000));
    if (start.startsWith("AutoCAD Binary DXF")) throw new Error("This is a binary DXF. Save it as an ASCII (text) DXF and try again.");
    if (/^AC10\d\d/.test(start)) throw new Error("This is a DWG file. Save it as DXF in your CAD program and try again.");
    if (!/^\s*(0|999)\s*\r?\n/.test(start) || !/SECTION/.test(start)) throw new Error("This is not a DXF file.");
    const ver = +(start.match(/\$ACADVER\s+1\s+AC(\d+)/) || [0, 0])[1];
    const cp = (start.match(/\$DWGCODEPAGE\s+3\s+ANSI_(\d+)/) || [0, "1252"])[1];
    let enc = ver >= 1021 ? "utf-8" : "windows-" + cp;
    try { return new TextDecoder(enc).decode(b); } catch { return new TextDecoder("windows-1252").decode(b); }
  }
  const plainMtext = s => s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\\/g, "\u0001").replace(/\\P/g, "\n").replace(/\\~/g, " ")
    .replace(/\\S([^;]*);/g, (_, a) => a.replace(/[\^#]/, "/"))
    .replace(/\\[ACcFfHQTWp][^;]*;/g, "").replace(/\\[LlOoKkNX]/g, "")
    .replace(/\\([{}])/g, (_, c) => c === "{" ? "\u0002" : "\u0003").replace(/[{}]/g, "")
    .replace(/%%[cC]/g, "\u2300").replace(/%%[dD]/g, "\u00b0").replace(/%%[pP]/g, "\u00b1")
    .replace(/\u0001/g, "\\").replace(/\u0002/g, "{").replace(/\u0003/g, "}");

  function readDxf(text) {
    const lines = text.split(/\r\n|\n|\r/), ents = [], order = new Map(), layers = new Map();
    let section = null, cur = null;
    const done = () => {
      if (!cur) return;
      if (cur.type === "SORTENTSTABLE") {
        let e = null;
        for (const [c, v] of cur.g) if (c === 331 || c === 5) { if (c === 331) e = v; else if (c === 5 && e) { order.set(e, parseInt(v, 16)); e = null; } }
      } else if (cur.type === "LAYER") {
        const at = c => cur.g.find(q => q[0] === c)?.[1];
        layers.set((at(2) || "").toUpperCase(), at(420) !== undefined ? [null, +at(420)] : [Math.abs(+at(62) || 7), null]);
      } else if (!cur.g.some(([c, v]) => c === 67 && +v === 1)) ents.push(cur);
      cur = null;
    };
    const keep = new Set(["TEXT","MTEXT","LWPOLYLINE","HATCH","DIMENSION"]);
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = +lines[i], v = lines[i + 1];
      if (code === 0) {
        done();
        const t = v.trim();
        if (t === "SECTION") section = (lines[i + 3] || "").trim();
        else if (t === "ENDSEC") section = null;
        else if ((section === "ENTITIES" && keep.has(t)) || (section === "OBJECTS" && t === "SORTENTSTABLE") || (section === "TABLES" && t === "LAYER"))
          cur = {type: t, g: []};
      } else if (cur) cur.g.push([code, code === 1 || code === 3 ? v : v.trim()]);
    }
    done();
    for (const e of ents) e.get = (c, d) => { const x = e.g.find(q => q[0] === c); return x ? x[1] : d; };
    ents.forEach((e, i) => { const h = e.get(5, "0"); e.i = i; e.z = order.get(h) ?? parseInt(h, 16);
      const own = +e.get(62, 256), rgb = e.get(420);           // colour as seen: own colour, or the layer's
      e.seen = rgb !== undefined ? [null, +rgb] : own === 256 ? layers.get(e.get(8, "0").toUpperCase()) || [7, null] : [own, null]; });
    return ents;
  }

  // ---------- geometry ----------
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }
  const edges = P => P.map((p, i) => [P[i ? i - 1 : P.length - 1], p]);
  function inside(p, P) {
    let c = false;
    for (const [a, b] of edges(P))
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    return c;
  }
  const polyDist = (p, P) => inside(p, P) ? 0 : Math.min(...edges(P).map(([a, b]) => segDist(p, a, b)));
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  function polyPolyDist(A, B, limit) {     // Infinity when certainly further than limit
    const p = A.box, q = B.box;
    if (Math.max(p[0] - q[2], q[0] - p[2], p[1] - q[3], q[1] - p[3]) >= limit) return Infinity;
    if (inside(A[0], B) || inside(B[0], A)) return 0;
    let m = Infinity;
    for (const [a, b] of edges(A)) for (const [c, d] of edges(B)) {
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
      m = Math.min(m, segDist(a, c, d), segDist(b, c, d), segDist(c, a, b), segDist(d, a, b));
    }
    return m;
  }
  const area2 = P => edges(P).reduce((s, [a, b]) => s + a[0] * b[1] - b[0] * a[1], 0);
  function centroid(P) {
    const o = P[0], a = area2(P); let x = 0, y = 0;
    for (const [p, q] of edges(P)) {
      const k = (p[0] - o[0]) * (q[1] - o[1]) - (q[0] - o[0]) * (p[1] - o[1]);
      x += (p[0] + q[0] - 2 * o[0]) * k; y += (p[1] + q[1] - 2 * o[1]) * k;
    }
    return a ? [o[0] + x / (3 * a), o[1] + y / (3 * a)] : o;
  }
  function arc(c, r, a0, a1) {             // radians, a0 -> a1 in either direction
    const n = Math.max(4, Math.ceil(Math.abs(a1 - a0) / .1));
    return Array.from({length: n + 1}, (_, i) => { const a = a0 + (a1 - a0) * i / n; return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]; });
  }
  function bulgeArc(a, b, k) {
    const th = 4 * Math.atan(k), d = dist(a, b), r = d / 2 / Math.sin(th / 2);
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], h = r * Math.cos(th / 2);
    const c = [m[0] - h * (b[1] - a[1]) / d, m[1] + h * (b[0] - a[0]) / d];
    const s = Math.atan2(a[1] - c[1], a[0] - c[0]);
    return arc(c, Math.abs(r), s, s + th);
  }
  function spline(deg, U, P, W) {          // de Boor on homogeneous points
    const H = P.map((p, i) => [p[0] * W[i], p[1] * W[i], W[i]]), out = [], n = P.length * 16;
    const lo = U[deg], hi = U[P.length];
    for (let s = 0; s <= n; s++) {
      const u = lo + (hi - lo) * s / n; let k = deg;
      while (k < P.length - 1 && u >= U[k + 1]) k++;
      const d = Array.from({length: deg + 1}, (_, j) => H[j + k - deg].slice());
      for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
        const den = U[j + 1 + k - r] - U[j + k - deg], a = den ? (u - U[j + k - deg]) / den : 0;
        for (let q = 0; q < 3; q++) d[j][q] = (1 - a) * d[j - 1][q] + a * d[j][q];
      }
      out.push([d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]]);
    }
    return out;
  }
  function hatchLoops(e) {
    const g = e.g; let i = g.findIndex(q => q[0] === 91); const loops = [];
    if (i < 0) return loops;
    let n = +g[i++][1];
    const find = c => { while (i < g.length && g[i][0] !== c) i++; if (i >= g.length) throw new Error("A coloured fill in this DXF could not be read."); return +g[i++][1]; };
    const pt = (x, y) => [find(x), find(y)];
    while (n-- > 0) {
      const flag = find(92);
      if (flag & 2) {
        find(72); find(73); const m = find(93), V = [];
        for (let k = 0; k < m; k++) { const p = pt(10, 20); let b = 0; if (g[i] && g[i][0] === 42) b = +g[i++][1]; V.push([...p, b]); }
        const L = [];
        V.forEach((v, k) => { L.push([v[0], v[1]]); const w = V[(k + 1) % m];
          if (Math.abs(v[2]) > 1e-9 && dist(v, w) > 1e-9) L.push(...bulgeArc(v, w, v[2]).slice(1, -1)); });
        loops.push(L);
      } else {
        const m = find(93), E = [];
        for (let k = 0; k < m; k++) {
          const t = find(72);
          if (t === 1) E.push([pt(10, 20), pt(11, 21)]);
          else if (t === 2 || t === 3) {
            const c = pt(10, 20), ax = t === 3 ? pt(11, 21) : null, r = find(40), rad = Math.PI / 180;
            let a = find(50) * rad, b = find(51) * rad; const ccw = find(73);
            if (b <= a) b += 2 * Math.PI;
            if (!ccw) { a = -a; b = -b; }
            E.push(t === 2 ? arc(c, r, a, b) : arc([0, 0], 1, a, b).map(([x, y]) => [c[0] + x * ax[0] - y * r * ax[1], c[1] + x * ax[1] + y * r * ax[0]]));
          } else if (t === 4) {
            const deg = find(94), rat = find(73); find(74); const nk = find(95), nc = find(96);
            const U = Array.from({length: nk}, () => find(40)), P = [], W = [];
            for (let q = 0; q < nc; q++) { P.push(pt(10, 20)); W.push(rat && g[i] && g[i][0] === 42 ? +g[i++][1] : 1); }
            E.push(spline(deg, U, P, W));
          }
        }
        while (E.length) {                 // join the edges into closed loops
          let L = E.shift().slice(), hit = true;
          while (hit && dist(L[0], L[L.length - 1]) > 1e-4) {
            hit = false;
            const end = L[L.length - 1];
            for (let k = 0; k < E.length; k++) {
              const s = E[k];
              if (dist(s[0], end) < 1e-3) { L = L.concat(s.slice(1)); E.splice(k, 1); hit = true; break; }
              if (dist(s[s.length - 1], end) < 1e-3) { L = L.concat(s.slice(0, -1).reverse()); E.splice(k, 1); hit = true; break; }
            }
          }
          loops.push(L);
        }
      }
    }
    return loops;
  }

  // ---------- drawing ----------
  const DEFAULTS = {version: 1, lc_approach: 0, gate_type: 0, whistle: 1, whistle_type: 0, corr_type: 0};
  const by = (...f) => (a, b) => { for (const g of f) { const x = g(a), y = g(b); if (x < y) return -1; if (x > y) return 1; } return 0; };
  const least = (list, f) => list.reduce((m, x) => { const v = f(x); return !m || v < m[0] ? [v, x] : m; }, null)?.[1];
  const COMM = /^(.+?)\s*\bCOMM\.?\s*(?:ENTRY|EXIT)$/;

  const stationName = s => s.replace(/\s+/g, " ").replace(/\s*\(\s*/g, " (").trim();   // "LSC-10(X)" and "LSC-10 (X)" are one station

  function readTexts(ents) {
    return ents.filter(e => e.type === "TEXT" || e.type === "MTEXT").map(e => {
      const m = e.type === "MTEXT";
      const raw = m ? e.g.filter(q => q[0] === 3 || q[0] === 1).map(q => q[1]).join("") : e.get(1, "");
      const rot = m && e.get(11) !== undefined ? Math.atan2(+e.get(21, 0), +e.get(11)) : +e.get(50, 0) * Math.PI / 180;
      const s = (m ? plainMtext(raw) : raw).trim(), h = +e.get(40, 1), xy = [+e.get(10, 0), +e.get(20, 0)];
      const w = s.length * h * .42, c = Math.cos(rot), n = Math.sin(rot);
      return {s, xy, rot, h, mid: [xy[0] + w * c - h / 2 * n, xy[1] + w * n + h / 2 * c]};
    });
  }
  function open(buf) {
    if (typeof buf !== "string" && /^AC1\d{3}/.test(String.fromCharCode(...new Uint8Array(buf.buffer || buf, buf.byteOffset || 0, 6)))) throw new Error("This is a DWG file. Open it in AutoCAD and use Save As > DXF, then choose the DXF file.");
    const ents = readDxf(typeof buf === "string" ? buf : decodeBytes(buf)), texts = readTexts(ents);
    const seen = new Map();
    for (const t of texts) { const m = t.s.match(COMM); if (m) { const n = stationName(m[1]); seen.set(n, [...(seen.get(n) || []), t.xy[0]]); } }
    const xs = texts.filter(t => /^R\s*-\s*\d+$/.test(t.s)).map(t => t.xy[0]), mid = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    const home = [...seen].find(([, x]) => x.some(v => v < mid) && x.some(v => v >= mid));
    const title = [...new Set(texts.flatMap(t => t.s.match(/\b[A-Z0-9]+_TTL_\S+/g) || t.s.match(/^\S+\/TTL\/.+$/) || []))].join(", ") || null;
    const ids = {};                         // "ID-nnnnn" written under a COMM. ENTRY/EXIT text
    for (const t of texts) {
      const m = t.s.match(/^ID\s*-\s*(\d{4,5})$/); if (!m) continue;
      const c = least(texts.filter(k => COMM.test(k.s) && k.xy[1] > t.xy[1] && k.xy[1] - t.xy[1] < 8), k => dist(k.mid, t.mid));
      if (c && dist(c.mid, t.mid) < 45) { const n = stationName(c.s.match(COMM)[1]); (ids[n] = ids[n] || new Set()).add(+m[1]); }
    }
    for (const n in ids) if (ids[n].size === 1) ids[n] = [...ids[n]][0]; else delete ids[n];
    return {ents, texts, title, ids, stations: [...seen.keys()].sort(), home: home ? home[0] : [...seen.keys()][0] ?? null, labels: xs.length};
  }

  function solve(doc, cfg) {
    const {ents, texts} = doc, warnings = [], warn = (uid, message) => warnings.push({uid, message}), skipped = [], lost = (uid, message) => { skipped.push(uid); warn(uid, message); };
    const polylines = ents.filter(e => e.type === "LWPOLYLINE").map(e => {
      const pts = []; let x = null;
      for (const [c, v] of e.g) { if (c === 10) x = +v; else if (c === 20 && x !== null) { const p = [x, +v]; if (!pts.length || dist(p, pts[pts.length - 1]) > .05) pts.push(p); x = null; } }
      if (pts.length > 1 && dist(pts[0], pts[pts.length - 1]) < .3) pts.pop();
      const [index, rgb] = e.seen;
      const red = index === 1 || (rgb !== null && (rgb >> 16) > 180 && (rgb >> 8 & 255) < 90 && (rgb & 255) < 90);
      return [pts, red];
    });

    // tracks and TINs
    const raw = [];
    for (const e of ents.filter(e => e.type === "HATCH").sort(by(e => e.z, e => e.i))) {
      const colour = e.get(420) !== undefined ? +e.get(420) : -e.get(62, 256);
      for (const L of hatchLoops(e)) {
        if (L.length > 1 && dist(L[0], L[L.length - 1]) < 1e-6) L.pop();
        if (L.length < 3 || Math.abs(area2(L)) / 2 < 8) continue;
        L.box = [Math.min(...L.map(p => p[0])), Math.min(...L.map(p => p[1])), Math.max(...L.map(p => p[0])), Math.max(...L.map(p => p[1]))];
        raw.push([colour, L]);
      }
    }
    if (!raw.length) throw new Error("No coloured track fills were found on this drawing.");
    const group = raw.map((_, i) => i), root = i => { while (group[i] !== i) i = group[i]; return i; };
    raw.forEach(([c, g], i) => { for (let j = 0; j < i; j++) if (raw[j][0] === c && polyPolyDist(raw[j][1], g, 1.5) < 1.5) group[root(i)] = root(j); });
    const tinOf = new Map();
    for (const t of texts) {
      const m = t.s.match(/^\(\s*N\s*-\s*(\d+)\s*\)$/); if (!m) continue;
      const r = root(least(raw.map((_, i) => i), i => polyDist(t.mid, raw[i][1])));
      if (tinOf.has(r) && tinOf.get(r) !== +m[1]) warn(null, `track fill has two TIN labels: ${tinOf.get(r)} and ${m[1]}`);
      tinOf.set(r, +m[1]);
    }
    for (let again = true; again;) {       // a track interrupted where another line crosses over it
      again = false;
      raw.forEach(([c, g], i) => {
        if (tinOf.has(root(i))) return;
        let best = null;
        raw.forEach(([c2, g2], j) => { if (c2 === c && tinOf.has(root(j))) { const d = polyPolyDist(g2, g, 15), t = tinOf.get(root(j)); if (d < 15 && (!best || d < best[0] || (d === best[0] && t < best[1]))) best = [d, t]; } });
        if (best) { tinOf.set(root(i), best[1]); again = true; }
      });
    }
    const fills = raw.map(([, g], i) => [g, tinOf.get(root(i)) || 0]);
    const tinAt = (p, uid) => {
      let near = fills.map(([g, t], i) => [polyDist(p, g), -i, t]).filter(n => n[0] <= 1).map(n => [Math.round(n[0] * 100), n[1], n[2]]).sort(by(n => n[0], n => n[1]));
      if (near.length && !near[0][2]) {
        const lab = near.filter(n => n[2] && n[0] === near[0][0]);
        warn(uid, lab.length ? "unlabelled fill drawn over the track; used the labelled track beneath it" : "track fill beside the tag has no TIN label; TIN set to 0");
        if (lab.length) near = lab;
      }
      return near.length ? near[0][2] : 0;
    };

    // symbols
    const shapes = [];
    for (const [p] of polylines) {
      const n = p.length, side = p.map((_, i) => dist(p[i], p[(i + 1) % n]));
      if (n === 3) {
        const opp = [side[1], side[2], side[0]], k = opp.indexOf(Math.min(...opp));
        if (opp[k] > 2.5 && opp[k] < 6 && Math.max(...opp) > 4.5 && Math.max(...opp) < 9) {
          const a = p[(k + 1) % 3], b = p[(k + 2) % 3], base = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], l = dist(base, p[k]);
          shapes.push([p, base, [(p[k][0] - base[0]) / l, (p[k][1] - base[1]) / l]]);
        }
      } else if (n === 4 && Math.min(...side) > 2.5 && Math.max(...side) < 9) shapes.push([p, centroid(p), null]);
    }
    const symbols = [], strange = [];
    for (const t of texts) if (/^[A-Z]$/.test(t.s)) {
      const tri = !"TA".includes(t.s), fit = shapes.filter(s => (s[2] !== null) === tri && polyDist(t.mid, s[0]) < .8);
      if (fit.length) { const s = least(fit, s => dist(centroid(s[0]), t.mid)); if (!"NSXGLTAD".includes(t.s)) { strange.push([t.s, centroid(s[0])]); continue; } symbols.push({letter: t.s, xy: s[1], axis: s[2], at: centroid(s[0])}); }
    }

    // labels
    const labels = texts.filter(t => /^R\s*-\s*\d+$/.test(t.s)).map(t => [+t.s.match(/\d+/)[0], t]);
    const kms = texts.filter(t => /^\d{1,4}\.\d{3}$/.test(t.s)).map(t => [Math.round(+t.s * 1000), t]);
    const assign = (pairs, limit) => { const got = new Map(), used = new Set(); for (const [d, i, j] of pairs.sort(by(p => p[0], p => p[1], p => p[2]))) if (d < limit && !got.has(i) && !used.has(j)) { got.set(i, j); used.add(j); } return got; };
    const p1 = [], p2 = [];
    labels.forEach(([, t], i) => {
      symbols.forEach((s, j) => p1.push([dist(t.mid, s.at), i, j]));
      kms.forEach(([, k], j) => { if (Math.abs(Math.sin(t.rot - k.rot)) < .3) p2.push([dist(t.mid, k.mid), i, j]); });
    });
    const sym = assign(p1, 16), km = assign(p2, 7), tags = [], seen = new Set();
    const drawn = new Set(labels.filter((_, i) => sym.has(i)).map(q => q[0]));
    const abs = texts.map(k => {             // "Abs1:" and its number can be two separate texts
      if (!/^ABS\s*-?\s*[12]\s*[:=]\s*-?$/i.test(k.s)) return k;
      const n = least(kms.filter(([, q]) => Math.abs(q.xy[1] - k.xy[1]) < 1.6 && q.xy[0] > k.xy[0] && q.xy[0] - k.xy[0] < 14), ([, q]) => dist(q.xy, k.xy));
      return n ? {...k, s: k.s + n[1].s} : k;
    });
    labels.forEach(([uid, t], i) => {
      if (!sym.has(i) && drawn.has(uid)) return;               // the ID is only listed in a table here
      if (seen.has(uid)) return warn(uid, "tag ID appears more than once on the drawing");
      seen.add(uid);
      if (!sym.has(i)) {
        const odd = least(strange, q => dist(q[1], t.mid));
        return lost(uid, odd && dist(odd[1], t.mid) < 16 ? `tag symbol '${odd[0]}' is not known to this tool; TAG NOT CALCULATED` : "no tag symbol found beside the label; TAG NOT CALCULATED");
      }
      const s = symbols[sym.get(i)], tag = {uid, letter: s.letter, xy: s.xy, axis: s.axis};
      if (s.letter === "A") {
        for (const n of [1, 2]) {
          const near = [];
          for (const k of abs) for (const m of k.s.matchAll(new RegExp(`ABS\\s*-?\\s*${n}\\s*[:=]\\s*-?\\s*(\\d+\\.\\d{3})`, "gi"))) near.push([dist(k.mid, t.mid), m[1]]);
          const b = near.sort(by(q => q[0]))[0];
          if (b && b[0] < 14) tag[n === 1 ? "abs_loc" : "abs_loc2"] = Math.round(+b[1] * 1000);
        }
      } else if (km.has(i)) tag.abs_loc = kms[km.get(i)][0];
      if (tag.abs_loc === undefined || (s.letter === "A" && tag.abs_loc2 === undefined)) return lost(uid, "no location text found beside the label; TAG NOT CALCULATED");
      tags.push(tag);
    });
    if (!tags.length) throw new Error("No RFID tags (R-nnn labels with a symbol and location) were found on this drawing.");

    // TIN on each side of a tag
    for (const t of tags) {
      const [x, y] = t.xy; let right, left;
      if (t.axis) {
        const f = [x + 3.5 * t.axis[0], y + 3.5 * t.axis[1]], b = [x - 2 * t.axis[0], y - 2 * t.axis[1]];
        [right, left] = t.axis[0] > 0 ? [f, b] : [b, f];
      } else {
        const hit = Array.from({length: 36}, (_, k) => [x + 4 * Math.cos(Math.PI * k / 18), y + 4 * Math.sin(Math.PI * k / 18)]).filter(p => fills.some(([g]) => inside(p, g)));
        right = least(hit, p => -p[0]) || [x + 4, y]; left = least(hit, p => p[0]) || [x - 4, y];
      }
      t.tin_nom = tinAt(right, t.uid); t.tin_rev = tinAt(left, t.uid);
    }

    // a tag parked away from the tracks (removed from the layout) must not be programmed
    for (let i = tags.length - 1; i >= 0; i--) if (!"XS".includes(tags[i].letter) && !tags[i].tin_nom && !tags[i].tin_rev) {
      warn(tags[i].uid, "not on any coloured track (removed tag?); left out");
      tags.splice(i, 1);
    }

    // signal names: ahead of the tag, normally on the left of travel
    // "S19", "S19(MIA)", "A502 (FOG)", "UP ADV STR S20 CUM ..."; never the distant signals (DID S19, DD OF S19, DD IBS S37)
    const names = texts.map(k => { const m = k.s.match(/^([SA]\d+)(?:\s*\([^)]*\))?(?:\s+CUM\b.*)?$/s) || k.s.match(/\bSTR\w*\.?\s*(S\d+)\b/); return m && {...k, s: m[1]}; }).filter(k => k), pairs = [];
    tags.forEach((t, i) => {
      t.signal = null;
      if (t.letter !== "S") return;
      names.forEach((k, j) => {
        const dx = k.mid[0] - t.xy[0], dy = k.mid[1] - t.xy[1], ahead = dx * t.axis[0] + dy * t.axis[1], side = dy * t.axis[0] - dx * t.axis[1];
        if (ahead > -12 && ahead < 45 && Math.abs(side) < 27) pairs.push([Math.abs(ahead) + 1.5 * Math.abs(side) + (side < 0 ? 40 : 0), i, j]);
      });
    });
    for (const [i, j] of assign(pairs, Infinity)) tags[i].signal = names[j].s;

    // station IDs and section types
    const ids = cfg.station_ids, home = cfg.station;
    const comm = texts.map(t => [t.s.match(COMM), t.xy[0]]).filter(q => q[0]).map(([m, x]) => [stationName(m[1]), x]);
    for (const n of new Set([...comm.map(q => q[0]), home])) if (!Number.isInteger(ids[n])) throw new Error(`Enter the station ID for ${n}.`);
    for (const n in doc.ids || {}) if (ids[n] !== undefined && ids[n] !== doc.ids[n]) warn(null, `${n}: the drawing says station ID ${doc.ids[n]} but ${ids[n]} was entered; used ${ids[n]}`);
    const centre = tags.reduce((s, t) => s + t.xy[0], 0) / tags.length;
    const red = polylines.filter(([p, isRed]) => isRed && p.length === 4 && Math.abs(area2(p)) / 2 > 100).map(q => q[0]);
    for (const t of tags) Object.assign(t, {stn_nom: ids[home], stn_rev: ids[home], sec_nom: 0, sec_rev: 0, comm_point: false});
    const boxed = new Set();
    for (const g of red) {                 // the tag in a border box is normally the signal tag, but can be a normal tag
      const inBox = tags.filter(t => "SN".includes(t.letter) && inside(t.xy, g)), s = inBox.filter(t => t.letter === "S"), pick = s.length ? s : inBox;
      const near = texts.some(k => COMM.test(k.s) && k.mid[0] > Math.min(...g.map(p => p[0])) - 130 && k.mid[0] < Math.max(...g.map(p => p[0])) + 130 && k.mid[1] > Math.min(...g.map(p => p[1])) - 90 && k.mid[1] < Math.max(...g.map(p => p[1])) + 90);
      if (s.length || near) for (const t of pick) t.comm_point = true;
      if (near) boxed.add(g);
      if (near && !pick.length) warn(null, `a COMM. ENTRY/EXIT box near x=${Math.round(g[0][0])} holds no tag; check the station border there`);
    }
    const isAuto = t => (t.signal || "S")[0] === "A", touches = (t, tin) => t.tin_nom === tin || t.tin_rev === tin;
    const auto = [...new Set(tags.filter(isAuto).flatMap(t => [t.tin_nom, t.tin_rev]))].sort((a, b) => a - b);
    const approach = {left: new Map(), right: new Map()};
    const split = (line, edge, left, key, inn, out, tin, what) => {
      if (!edge.length) return warn(null, `TIN ${tin}: no ${what} found; ${key === "stn" ? "station ID" : "section type"} not split on this line`);
      const nom = edge.filter(t => t.axis[0] > 0).map(t => t.xy[0]), rev = edge.filter(t => t.axis[0] < 0).map(t => t.xy[0]);
      const nx = (nom.length ? nom : rev)[0], rx = (rev.length ? rev : nom)[0], [R, L] = left ? [inn, out] : [out, inn];
      for (const t of line) { t[key + "_nom"] = t.xy[0] >= nx ? R : L; t[key + "_rev"] = t.xy[0] <= rx ? L : R; }
    };
    const bordered = tags.filter(t => t.comm_point).flatMap(t => [t.tin_nom, t.tin_rev]).filter(n => n);
    for (const tin of [...new Set([...auto, ...bordered])].sort((a, b) => a - b)) {
      const line = tags.filter(t => touches(t, tin)), isA = auto.includes(tin), out = isA ? 2 : 1;      // autoblock, else absolute block
      const points = line.filter(t => t.comm_point), at = points.length ? points : line.filter(isAuto);
      const mean = at.reduce((s, t) => s + t.xy[0], 0) / at.length;
      const both = points.some(t => t.xy[0] < centre) && points.some(t => t.xy[0] >= centre);
      const sides = both ? [true, false] : [mean < centre];
      const pts = fills.filter(q => q[1] === tin).flatMap(q => q[0]);
      for (const left of sides) {
        const end = (left ? Math.min : Math.max)(...pts.map(p => p[0])), ys = pts.filter(p => Math.abs(p[0] - end) < 1).map(p => p[1]);
        approach[left ? "left" : "right"].set(tin, ys.reduce((a, b) => a + b, 0) / ys.length);   // height at the drawing's edge
      }
      const neighbour = left => { const o = comm.find(([n, x]) => n !== home && (x < centre) === left); return o ? ids[o[0]] : ids[home]; };
      // each side has its own border; a mid-section station has both on the same line
      for (const left of sides) split(both ? line.filter(t => (t.xy[0] < centre) === left) : line, both ? points.filter(t => (t.xy[0] < centre) === left) : points,
        left, "stn", ids[home], neighbour(left), tin, "COMM. ENTRY/EXIT box");
      const away = t => t.stn_nom !== ids[home] && t.stn_rev !== ids[home];
      const sig = line.filter(t => (t.signal || "A")[0] === "S");
      // outermost signal of a station in each direction; a neighbour's signals never bound this station
      const ends = (g, l) => [g.filter(t => t.axis[0] > 0), g.filter(t => t.axis[0] < 0)].filter(q => q.length).map(q => least(q, t => l ? t.xy[0] : -t.xy[0]));
      const ours = sig.filter(t => !away(t));
      if (!ours.length || both) {            // no station on this line here: block section throughout
        for (const t of line) t.sec_nom = t.sec_rev = out;
        if (ours.length) warn(null, `TIN ${tin}: station signals lie between two borders; section type set to ${out} for the whole line, check it`);
        else if (!both) warn(null, `TIN ${tin}: no station signal found; section type set to ${out}, check it`);
      } else split(line, ends(ours, sides[0]), sides[0], "sec", 0, out, tin, "station signal");
      for (const left of sides) {
        const mine = t => away(t) && (!both || (t.xy[0] < centre) === left), theirs = ends(sig.filter(mine), !left);
        if (theirs.length) split(line.filter(mine), theirs, !left, "sec", 0, out, tin, "station signal");
      }
      if (!isA && points.length) warn(null, `TIN ${tin}: no automatic signals (Annn) on this line; coded as absolute block (1)`);
    }
    if (!comm.some(q => q[0] === home)) warn(null, `no COMM. ENTRY/EXIT text for ${home}; every tag was given its station ID`);

    // tags beyond a border signal belong to the neighbour, except the normal tag approaching that signal
    for (const t of tags) t.own = true;
    for (const tin of new Set(bordered)) {
      const line = tags.filter(t => touches(t, tin)), xs = line.filter(t => t.comm_point), at = xs.map(t => t.xy[0]);
      const min = Math.min(...at), max = Math.max(...at), lo = at.some(x => x < centre) ? min : -Infinity, hi = at.some(x => x >= centre) ? max : Infinity;
      const approachTags = xs.filter(b => b.letter === "S").map(b => least(line.filter(t => t.letter === "N" && t.axis[0] * b.axis[0] > 0 && (b.xy[0] - t.xy[0]) * b.axis[0] > 0), t => Math.abs(t.xy[0] - b.xy[0])));
      for (const t of line) if ((t.xy[0] < lo - .01 || t.xy[0] > hi + .01) && !approachTags.includes(t)) t.own = false;
    }

    // the drawing checks itself: border table and written distances
    const title = texts.find(k => /^BORDER\s+(?:LINE\s+)?TAGS$/i.test(k.s));
    if (title) {
      const listed = new Set(texts.filter(k => /^R\s*-\s*\d+$/.test(k.s) && Math.abs(k.xy[0] - title.xy[0]) < 90 && title.xy[1] - k.xy[1] > 0 && title.xy[1] - k.xy[1] < 110).map(k => +k.s.match(/\d+/)[0]));
      const found = new Set(tags.filter(t => t.comm_point).map(t => t.uid));
      for (const u of listed) if (!found.has(u)) warn(u, "is in the BORDER LINE TAGS table but no border box was found around it; check station IDs on this line");
      if (listed.size) for (const u of found) if (!listed.has(u)) warn(u, "is in a border box but not in the BORDER LINE TAGS table; check station IDs on this line");
    }
    for (const e of ents.filter(e => e.type === "DIMENSION")) {
      const m = e.get(1, "").match(/(\d+)\s*m\b/i); if (!m) continue;
      const ends = [[13, 23], [14, 24]].map(([a, b]) => [+e.get(a, 0), +e.get(b, 0)]).map(q => tags.filter(t => Math.abs((t.axis ? t.xy[0] + 2.5 * t.axis[0] : t.xy[0]) - q[0]) < 5 && Math.abs(t.xy[1] - q[1]) < 40));
      const pairs = ends[0].flatMap(a => ends[1].map(b => [a, b])).filter(([a, b]) => a !== b && Math.abs(a.xy[1] - b.xy[1]) < 4);
      if (!pairs.length) continue;
      const gaps = pairs.flatMap(([a, b]) => [a.abs_loc, a.abs_loc2].flatMap(p => [b.abs_loc, b.abs_loc2].map(q => Math.abs(p - q)))).filter(v => v >= 0);
      if (Math.min(...gaps.map(v => Math.abs(v - m[1]))) > 2) warn(pairs[0][0].uid, `the drawing writes ${m[1]} m to R-${pairs[0][1].uid}, but their locations are ${gaps[0]} m apart; one of them is wrong`);
    }

    // along one line the locations must rise from left to right
    const real = t => +(((cfg.overrides || {})[t.uid] || {}).abs_loc ?? t.abs_loc), lined = new Set();
    for (const t0 of [...tags].sort((a, b) => a.xy[0] - b.xy[0])) {
      if (lined.has(t0) || !t0.tin_nom) continue;
      const line = tags.filter(o => Math.abs(o.xy[1] - t0.xy[1]) < 4 && touches(o, t0.tin_nom)).sort((a, b) => a.xy[0] - b.xy[0]);
      line.forEach(o => lined.add(o));
      const best = line.map(() => 1), prev = line.map(() => -1);
      line.forEach((o, i) => { for (let j = 0; j < i; j++) if (real(line[j]) <= real(o) + 2 && best[j] + 1 > best[i]) { best[i] = best[j] + 1; prev[i] = j; } });
      const good = new Set(); for (let i = best.indexOf(Math.max(...best)); i >= 0; i = prev[i]) good.add(i);
      line.forEach((o, i) => {
        if (good.has(i)) return;
        const l = line.filter((_, j) => j < i && good.has(j)).pop(), r = line.find((_, j) => j > i && good.has(j));
        warn(o.uid, `location ${real(o)} is out of order on its line: it is drawn ${l ? `after R-${l.uid} (${real(l)})` : ""}${l && r ? " and " : ""}${r ? `before R-${r.uid} (${real(r)})` : ""}; one of these locations is wrong on the drawing`);
        lined.add(o.uid);
      });
    }
    for (const t of tags) {                // loop lines have few tags: compare with everything drawn above and below
      const c = tags.filter(o => o !== t && Math.abs(o.xy[0] - t.xy[0]) < 60).map(real).sort((a, b) => a - b), gap = c.length > 3 ? real(t) - c[c.length >> 1] : 0;
      if (Math.abs(gap) > 850 && !lined.has(t.uid)) warn(t.uid, `location ${real(t)} is ${Math.abs(gap)} m away from the other tags drawn above and below it; check the location on the drawing`);
    }

    // gate, adjacent line and adjustment fields
    const gates = texts.map(k => [k.s.match(/LX\s*-?\s*NO\.?\s*(\d+)\s*([A-E]?)(\s*\/\s*[A-Z])?/i), k]).filter(q => q[0]);
    const gate = (t, nominal) => {
      let d = texts.map(k => [k.s.match(/^(\d+)\s*m$/i), k]).filter(q => q[0]).map(([m, k]) => [dist(k.mid, t.xy), +m[1]]).sort(by(q => q[0], q => q[1]))[0] || [99, 0];
      if (d[0] > 16) { warn(t.uid, "no distance text found beside the gate tag"); d = [0, 0]; }
      if (!gates.length) { warn(t.uid, "no LX-No. text found for the gate tag"); return {gate_id: 0, gate_alpha: 0, gate_dist: d[1]}; }
      const near = texts.filter(k => /^\d+\.\d{3}$/.test(k.s) && Math.abs(Math.sin(k.rot)) > .7).map(k => {
        const gap = (nominal ? 1 : -1) * (Math.round(+k.s * 1000) - t.abs_loc); return [Math.abs(gap - d[1]), dist(k.mid, t.xy), gap, k.xy]; })
        .filter(q => q[0] <= 15).sort(by(q => q[0], q => q[1]))[0];
      let m;
      if (near) {
        if (near[2] !== d[1]) warn(t.uid, `distance text says ${d[1]} m but the crossing location gives ${near[2]} m; used ${near[2]}`);
        d = [0, near[2]]; m = least(gates, g => dist(g[1].xy, near[3]))[0];
      } else {
        warn(t.uid, "crossing location not found; used the distance text");
        const ahead = gates.filter(g => (g[1].xy[0] > t.xy[0]) === nominal);
        if (!ahead.length) {
          const own = ((cfg.overrides || {})[t.uid] || {}).gate_id;
          if (own === undefined) { warn(t.uid, "its gate is not on this drawing; tag left out. Enter gate_id for it as a correction to include it"); skipped.push(t.uid); return null; }
          return {gate_id: own, gate_alpha: 0, gate_dist: d[1]};
        }
        m = least(ahead, g => Math.abs(g[1].xy[0] - t.xy[0]))[0];
      }
      if (m[3]) warn(t.uid, `gate '${m[1]}${m[2]}${m[3].trim()}' has a double suffix; only '${m[2]}' was coded`);
      return {gate_id: +m[1], gate_alpha: " ABCDE".indexOf((m[2] || " ").toUpperCase()), gate_dist: d[1]};
    };
    const adjacent = t => {
      const side = (t.xy[0] < centre ? [approach.left, approach.right] : [approach.right, approach.left]).find(s => s.has(t.tin_nom) || s.has(t.tin_rev)) || new Map();
      const rank = [...side.keys()].sort((a, b) => side.get(b) - side.get(a)), me = rank.findIndex(n => touches(t, n));
      const o = rank.filter(n => !touches(t, n)).sort(by(n => Math.abs(rank.indexOf(n) - me), n => cfg.adjacent_tie === "lower" ? -rank.indexOf(n) : rank.indexOf(n)));   // nearest line first
      if (me > 0 && me < rank.length - 1) warn(t.uid, `TIN ${rank[me - 1]} and TIN ${rank[me + 1]} are equally near; the ${cfg.adjacent_tie === "lower" ? "lower" : "upper"} line was written first`);
      if (!o.length || o.length > 5) warn(t.uid, `${o.length} adjacent lines found`);
      return Object.fromEntries([0, 1, 2, 3, 4].map(i => ["adj" + (i + 1), o[i] || 0]));
    };
    const dims = ents.filter(e => e.type === "DIMENSION");
    const resets = t => {
      const [x, y] = t.xy, same = tags.filter(o => o !== t && o.letter !== "A" && Math.abs(o.xy[1] - y) < 4 && touches(o, t.tin_nom));
      const L = same.filter(o => o.xy[0] < x).sort((a, b) => b.xy[0] - a.xy[0]).slice(0, 3).map(o => o.abs_loc);
      const R = same.filter(o => o.xy[0] > x).sort((a, b) => a.xy[0] - b.xy[0]).slice(0, 3).map(o => o.abs_loc), drawn = new Set();
      for (const e of dims) {
        const p = [[13, 23], [14, 24]].map(([a, b]) => [+e.get(a, 0), +e.get(b, 0)]);
        if (Math.min(...p.map(q => Math.abs(q[0] - x))) < 2 && Math.min(...p.map(q => Math.abs(q[1] - y))) < 40)
          for (const m of e.get(1, "").matchAll(/(\d+)\s*m/gi)) drawn.add(+m[1]);
      }
      const score = (l, r) => L.filter(v => drawn.has(l - v)).length + R.filter(v => drawn.has(v - r)).length;
      const one = score(t.abs_loc, t.abs_loc2), two = score(t.abs_loc2, t.abs_loc);
      if (one === two) warn(t.uid, "drawn distances do not show which side ABS1 belongs to; check reset1/reset2");
      return one >= two ? {reset1: 1, reset2: 4} : {reset1: 4, reset2: 1};
    };

    // final fields
    const def = {...DEFAULTS, ...(cfg.defaults || {})}, rows = [];
    for (const t of tags) {
      const nominal = !t.axis || t.axis[0] > 0, a = t.letter;
      t.direction = t.axis ? (nominal ? "nominal" : "reverse") : null;
      const f = {version: def.version, uid: t.uid, abs_loc: t.abs_loc, dup: 0, tin_nom: t.tin_nom, tin_rev: t.tin_rev,
        sec_nom: t.sec_nom, sec_rev: t.sec_rev, comm_nom: 0, comm_rev: 0};
      if (a === "X") {                     // first exit tag: not required outwards; next one: not required at all
        const second = tags.some(o => { const dx = t.xy[0] - o.xy[0], dy = t.xy[1] - o.xy[1], along = dx * t.axis[0] + dy * t.axis[1];
          return o !== t && o.letter === "X" && o.axis[0] * t.axis[0] > 0 && along > 0 && along < 60 && Math.abs(dy * t.axis[0] - dx * t.axis[1]) < 5; });
        f.comm_nom = +(nominal || second); f.comm_rev = +(!nominal || second);
      }
      if ("NSXTD".includes(a)) Object.assign(f, {type: 9, stn_nom: t.stn_nom, stn_rev: t.stn_rev, placement: {N: 0, S: nominal ? 1 : 2, X: nominal ? 4 : 5, T: 3, D: nominal ? 8 : 9}[a]});
      else if (a === "G") {
        const g = gate(t, nominal); if (!g) { t.skip = true; continue; }
        if (!t.own) {                      // beyond the border, but the gate it announces is inside
          const at = t.abs_loc + (nominal ? 1 : -1) * g.gate_dist, b = tags.filter(o => o.comm_point && touches(o, t.tin_nom)).map(o => [o.abs_loc, o.xy[0]]);
          const lo = Math.min(...b.filter(q => q[1] < centre).map(q => q[0])), hi = Math.max(...b.filter(q => q[1] >= centre).map(q => q[0]));
          if ((lo === Infinity || at > lo) && (hi === -Infinity || at < hi)) warn(t.uid, `gate tag beyond the border, but gate ${g.gate_id} is inside this station's area; check whether this station's tag data must include it`);
        }
        Object.assign(f, {type: 10, placement: 0, lc_dir: +!nominal, ...g, lc_approach: def.lc_approach, gate_type: def.gate_type, whistle: def.whistle, whistle_type: def.whistle_type});
      }
      else if (a === "L") Object.assign(f, {type: 11, ...adjacent(t)});
      else Object.assign(f, {type: 12, abs_loc2: t.abs_loc2, corr_type: def.corr_type, ...resets(t)});
      const {include, ...changes} = (cfg.overrides || {})[t.uid] || {};
      if (include !== undefined) t.own = include > 0;
      Object.assign(f, changes);
      if (f.type === 10 && (f.gate_dist < 600 || f.gate_dist > 800)) warn(t.uid, `gate distance ${f.gate_dist} m is unusual (issued data for MIA, LSC-10 and PNKD has 600 to 740 m); check this tag's location and distance on the drawing`);
      const d = {...f, dup: 1};
      if (t.direction) { d.abs_loc += nominal ? 4 : -4; if (a === "G") d.gate_dist -= 4; }
      t.main = f; t.duplicate = d;
    }
    for (const t of tags.filter(t => !t.skip).sort(by(t => t.abs_loc, t => t.uid))) for (const kind of ["main", "duplicate"]) {
      const f = t[kind];
      rows.push({uid: t.uid, kind, abs_loc: f.abs_loc, ...encode(f), direction: t.direction, signal: t.signal, own: t.own, fields: f});
    }
    // questions already answered by a correction
    const done = w => { const o = (cfg.overrides || {})[w.uid] || {}; return /^gate tag beyond/.test(w.message) && o.include !== undefined || /equally near/.test(w.message) && o.adj1 !== undefined; };
    return {tags: rows, warnings: warnings.filter(w => !done(w)), skipped};
  }

  // ---------- outputs ----------
  const line = (t, tin, extra = "") => [t.uid, t.abs_loc, t.fields[tin], t.page_x, t.page_y].join("|") + extra;
  const blank = Array(17).fill("");
  const tagPos = r => {
    const part = (tin, code) => r.tags.filter(t => t.kind === "main").map(t => line(t, tin, `|${code}|${t.signal || 0}|${+(t.fields.type === 12)}|${t.fields.abs_loc2 || 0}`));
    return [...part("tin_rev", 2), ...blank, ...part("tin_nom", 1)].join("\n");
  };
  const tagPosDup = r => [...blank, ...r.tags.filter(t => t.kind === "duplicate").sort(by(t => t.abs_loc, t => t.uid)).map(t => line(t, "tin_nom"))].join("\n");
  const csv = rows => rows.map(r => r.map(v => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(",")).join("\r\n") + "\r\n";
  const tagsCsv = r => {
    const top = ["uid","kind","abs_loc","page_x","page_y","crc","direction","signal"];
    const names = [...new Set(r.tags.flatMap(t => Object.keys(t.fields)))].filter(n => n !== "uid" && n !== "abs_loc").sort();
    return csv([[...top, ...names], ...r.tags.map(t => [...top.map(k => t[k]), ...names.map(n => t.fields[n])])]);
  };
  function readRep(text) {                 // {kind, tags: Map uid -> [x, y, signal]}
    const rows = text.split(/\r?\n/).filter(l => l.trim()).map(l => l.trim().split("|"));
    if (!rows.length || !rows.every(r => r.length >= 5 && /^\d+$/.test(r[0]) && /^[0-9a-f]{1,16}$/i.test(r[3]) && /^[0-9a-f]{1,16}$/i.test(r[4]))) return null;
    return {kind: rows[0].length > 6 ? "main" : "duplicate", tags: new Map(rows.map(r => [+r[0], [r[3].toLowerCase().padStart(16, "0"), r[4].toLowerCase().padStart(16, "0"), r[6] && r[6] !== "0" ? r[6] : null]]))};
  }
  function compare(r, reps) {              // reps: {main, duplicate} from readRep().tags; either may be missing
    const diffs = [], extra = []; let same = 0, checked = 0;
    for (const t of r.tags) {
      const rep = reps[t.kind]; if (!rep) continue;
      checked++;
      const w = rep.get(t.uid), add = (field, drawing, pumped) => diffs.push({uid: t.uid, kind: t.kind, field, drawing, pumped});
      if (!w) { checked--; if (t.kind === "main") extra.push(t.uid); continue; }
      if (t.kind === "main" && w[2] !== undefined && w[2] !== t.signal) add("signal name (not in Page X/Y)", t.signal, w[2]);
      if (w[0] === t.page_x && w[1] === t.page_y) { same++; continue; }
      const a = decode(t.page_x, t.page_y), b = decode(w[0], w[1]), n = diffs.length;
      const lines = f => [1, 2, 3, 4, 5].map(i => f["adj" + i]), text = f => lines(f).filter(v => v).join(", ");
      if (a.type === 11 && b.type === 11 && text(a) !== text(b) && lines(a).sort().join() === lines(b).sort().join()) {
        add("adjacent lines: same lines, different order", text(a), text(b)); for (let i = 1; i < 6; i++) a["adj" + i] = b["adj" + i];
      }
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) add(k, a[k], b[k]);
      if (n === diffs.length) add("CRC only", t.page_y, w[1]);
    }
    const drawn = new Set(r.tags.map(t => t.uid)), rep = reps.main || reps.duplicate;
    return {same, checked, diffs, extra, missing: rep ? [...rep.keys()].filter(u => !drawn.has(u)).sort((a, b) => a - b) : []};
  }

  // ---------- tag data workbook (.xlsx), same sheets and columns as the issued tag data ----------
  const SHEETS = {
    GEN_TAGINFO: "type version uid abs_loc placement dup comm_nom tin_nom stn_nom sec_nom comm_rev tin_rev stn_rev sec_rev".split(" "),
    AL_TAGINFO: "type version uid abs_loc tin_nom tin_rev adj1 adj2 adj3 adj4 adj5 dup".split(" "),
    JN_TAGINFO: "type version uid dup abs_loc reset1 abs_loc2 reset2 corr_type comm_nom tin_nom sec_nom comm_rev tin_rev sec_rev".split(" "),
    LG_TAGINFO: "type version uid abs_loc placement lc_approach lc_dir gate_id gate_alpha gate_type gate_dist whistle whistle_type dup comm_nom tin_nom sec_nom comm_rev tin_rev sec_rev".split(" ")};
  const SHEET_OF = {9: "GEN_TAGINFO", 10: "LG_TAGINFO", 11: "AL_TAGINFO", 12: "JN_TAGINFO"};
  const HEADS = {"GEN_TAGINFO": [["Normal Tags", null, null, null, null, null, "Nominal Dir", null, null, null, "Reverse", null, null, null, null, "Generated Data", null, null], ["Type of Tag", "Version", "TCAS UID", "Abs location meters", "Inline - 0 s/g in nominal - 1 s/g in reverse - 2 Turnout - 3 Exit in nominal - 4 Exit in reverse - 5 Adjustment - 6 junction - 7 Tag Placement", "0-Main tag 1-Dup tag", "com required 0-required 1-not required", "Tin", "Station Id", "SECTION 0-station 1-absolute 2-autoblock 3-virtual block", "com required 0-required 1-not required", "Tin", "Station Id", "SECTION 0-station 1-absolute 2-autoblock 3-virtual block", null, "Page#X", "Page#Y", "CRC"]], "AL_TAGINFO": [["Adjacent-Line Tags", null, null, null, null, null, null, null, null, null, null, null, null, "Generated Data", null, null], ["Type of Tag", "Version", "Tag ID", "Abs location In meters", "Tin in Nominal", "Tin in Reverse", "Adjacent Line-1 TIN", "Adjacent Line-2 TIN", "Adjacent Line-3 TIN", "Adjacent Line-4 TIN", "Adjacent Line-5 TIN", "Tag Duplication", null, "Page#X", "Page#Y", "CRC"]], "JN_TAGINFO": [["Adjustment/Junction", null, null, null, null, null, null, null, null, "Nominal Dir", null, null, "Reverse", null, null, null, "Generated Data", null, null], ["Type of Tag", "Version", "TCAS UID", "0-Main tag 1-Dup tag", "Abs location meters1", "ABS Reset-1", "Abs location meters2", "ABS Reset-2", "Location_correction_type", "com required 0-required 1-not required", "Tin1", "SECTION 0-station 1-absolute 2-autoblock 3-virtual block", "com required 0-required 1-not required", "Tin2", "SECTION 0-station 1-absolute 2-autoblock 3-virtual block", null, "Page#X", "Page#Y", "CRC"]], "LG_TAGINFO": [["Gate Tags", null, null, null, null, null, null, null, null, null, null, null, null, null, "Nominal Dir", null, null, "Reverse", null, null, null, "Generated Data", null, null], ["Type of Tag", "Version", "Tag ID", "Abs location In meters", "Tag Placement", "lc gate approch tag in direction of applicability", "Applicable Direction 0-nominal 1-reverse", "GateIdNumber", "GateId Alpha", "Gate Type 0-Man 1-UML", "DistIn Meters", "Auto Wisil 0-NO 1-YES", "Type of Auto Wisil", "Tag type", "com required 0-required 1-not required", "Tin in Nominal", "Section in Nominal", "com required 0-required 1-not required", "Tin in Reverse", "Section in Reverse", null, "Page#X", "Page#Y", "CRC"]]};
  const shortCrc = c => c.replace(/^0+(?=.)/, "");      // the issued tag data has no leading zeros in the CRC column

  async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
  async function unzip(buf) {
    const b = new Uint8Array(buf), v = new DataView(b.buffer, b.byteOffset, b.length), files = {}; let e = b.length - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) return null;
    for (let n = v.getUint16(e + 10, true), p = v.getUint32(e + 16, true); n--;) {
      const how = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
      const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl)), from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), raw = b.subarray(from, from + size);
      files[name] = async () => new TextDecoder().decode(how ? await pipe(raw, new DecompressionStream("deflate-raw")) : raw);
      p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    return files;
  }
  const unxml = t => t.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const attr = (t, n) => { const m = t.match(new RegExp(`(?:^|\\s)${n}="([^"]*)"`)); return m ? unxml(m[1]) : null; };
  const runs = x => [...x.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join("");

  // issued tag data -> {main, duplicate: Map uid -> [x, y, undefined, crc], order, problems}; null if it is not such a workbook
  async function readBook(buf) {
    const z = await unzip(buf); if (!z || !z["xl/workbook.xml"]) return null;
    const rel = {}; for (const m of (await z["xl/_rels/workbook.xml.rels"]()).matchAll(/<Relationship\s([^>]*)>/g)) rel[attr(m[1], "Id")] = attr(m[1], "Target");
    const shared = z["xl/sharedStrings.xml"] ? [...(await z["xl/sharedStrings.xml"]()).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map(m => runs(m[1] || "")) : [];
    const out = {main: new Map(), duplicate: new Map(), order: [], problems: []}; let found = 0;
    for (const m of (await z["xl/workbook.xml"]()).matchAll(/<sheet\s([^>]*)>/g)) {
      const name = attr(m[1], "name"), cols = SHEETS[name], grid = [];
      const path = rel[attr(m[1], "r:id")], xml = await z[path[0] === "/" ? path.slice(1) : "xl/" + path]();
      for (const row of xml.matchAll(/<row\s([^>]*)>([\s\S]*?)<\/row>/g)) {
        const c = []; grid[+attr(row[1], "r")] = c;
        for (const q of row[2].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          let k = 0; for (const ch of attr(q[1], "r").replace(/\d/g, "")) k = k * 26 + ch.charCodeAt(0) - 64;
          const val = (q[2] || "").match(/<v[^>]*>([\s\S]*?)<\/v>/), type = attr(q[1], "t");
          c[k - 1] = type === "inlineStr" ? runs(q[2]) : !val ? "" : type === "s" ? shared[+val[1]] : {n: type !== "str", v: unxml(val[1])};
        }
        if (!cols || +attr(row[1], "r") < 3) continue;
        found++;
        const text = i => String(typeof c[i] === "object" ? c[i].v : c[i] ?? "").trim(), uid = parseInt(text(cols.indexOf("uid")), 10);
        if (!text(0) || !uid) continue;
        const n = cols.length + 1, dup = +text(cols.indexOf("dup")), kind = dup ? "duplicate" : "main", hex = i => text(i).toLowerCase().padStart(16, "0");
        const x = hex(n), y = hex(n + 1), bad = t => out.problems.push(`R-${uid} ${kind}: ${t}`);
        if (!/^[0-9a-f]{16}$/.test(x) || !/^[0-9a-f]{16}$/.test(y)) { bad("Page X or Page Y is missing or damaged in this file"); continue; }
        if ([n, n + 1].some(i => typeof c[i] === "object" && c[i].n && c[i].v.replace(/\D/g, "").length > 14)) bad("Excel stored a page value as a number, so its last digits may be lost");
        const f = {}; cols.forEach((k, i) => { f[k] = +text(i); });
        try { const e = encode(f); if (e.page_x !== x || e.page_y !== y) bad("its Page X / Page Y do not agree with its own columns"); } catch (e) { bad(e.message); }
        if (out[kind].has(uid)) bad("is listed twice");
        out[kind].set(uid, [x, y, undefined, text(n + 2).toLowerCase()]); out.order.push(uid + "/" + kind);
      }
      if (cols) continue;
      // "formatted" tag data: one tag per column, headed 522/M or 522/D, with the field names in the first column
      const val = (q, i) => String(typeof grid[q]?.[i] === "object" ? grid[q][i].v : grid[q]?.[i] ?? "").trim();
      for (let q = 1; q < grid.length; q++) (grid[q] || []).forEach((_, i) => {
        const h = val(q, i).match(/^(\d+)\s*\/\s*([MD])$/i); if (!h) return;
        const at = want => { for (let k = q + 1; k < q + 30 && k < grid.length; k++) if (want.test(val(k, 0).replace(/\s/g, ""))) return val(k, i); return ""; };
        const uid = +h[1], kind = h[2].toUpperCase() === "D" ? "duplicate" : "main", x = at(/^PAGE-?X$/i).toLowerCase().padStart(16, "0"), y = at(/^PAGE-?Y$/i).toLowerCase().padStart(16, "0");
        const bad = t => out.problems.push(`R-${uid} ${kind}: ${t}`);
        found++;
        if (!/^[0-9a-f]{16}$/.test(x) || !/^[0-9a-f]{16}$/.test(y)) return bad("Page X or Page Y is missing or damaged in this file");
        try {
          const f = decode(x, y), e = encode(f);
          if (e.page_y !== y) bad("its CRC is wrong");
          if (f.uid !== uid || +at(/^UniqueID/i) !== uid || +at(/^AbsoluteLoc/i) !== f.abs_loc || +at(/^TINin?Nom|^TIN1/i) !== f.tin_nom || +at(/^TINin?Rev|^TIN2/i) !== f.tin_rev || f.dup !== +(kind === "duplicate")) bad("its Page X / Page Y do not agree with its own columns");
        } catch (e) { bad(e.message); }
        if (out[kind].has(uid)) bad("is listed twice");
        out[kind].set(uid, [x, y, undefined, at(/^CRC$/i).toLowerCase()]); out.order.push(uid + "/" + kind);
      });
    }
    return found && out.order.length ? out : null;
  }

  function zipStored(files) {
    const table = Array.from({length: 256}, (_, n) => { for (let k = 8; k--;) n = n & 1 ? n >>> 1 ^ 0xEDB88320 : n >>> 1; return n >>> 0; });
    const parts = [], central = []; let at = 0;
    for (const [name, text] of files) {
      const nm = new TextEncoder().encode(name), d = new TextEncoder().encode(text); let c = ~0; for (const x of d) c = table[(c ^ x) & 255] ^ c >>> 8; c = ~c >>> 0;
      const head = [20, 0x800, 0, 0, 0x21], h = new DataView(new ArrayBuffer(30)), q = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x04034b50, true); head.forEach((x, i) => h.setUint16(4 + 2 * i, x, true)); [c, d.length, d.length].forEach((x, i) => h.setUint32(14 + 4 * i, x, true)); h.setUint16(26, nm.length, true);
      q.setUint32(0, 0x02014b50, true); q.setUint16(4, 20, true); head.forEach((x, i) => q.setUint16(6 + 2 * i, x, true)); [c, d.length, d.length].forEach((x, i) => q.setUint32(16 + 4 * i, x, true)); q.setUint16(28, nm.length, true); q.setUint32(42, at, true);
      parts.push(new Uint8Array(h.buffer), nm, d); central.push(new Uint8Array(q.buffer), nm); at += 30 + nm.length + d.length;
    }
    const size = central.reduce((s, p) => s + p.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
    const all = [...parts, ...central, new Uint8Array(e.buffer)], out = new Uint8Array(at + size + 22); let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  }
  // r.tags -> workbook bytes; info: [[label, value]] for the Header sheet; order: "uid/kind" list of the issued tag data
  function book(r, info, order) {
    const xml = t => String(t).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
    const L = i => (i > 25 ? String.fromCharCode(64 + Math.floor(i / 26)) : "") + String.fromCharCode(65 + i % 26);
    const sheet = (rows, heads, width) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      (heads ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${heads}" topLeftCell="A${heads + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : "") +
      `<cols>${width.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>` + rows.map((q, i) => `<row r="${i + 1}">` + q.map((v, j) => v === null || v === "" ? "" :
        typeof v === "number" ? `<c r="${L(j)}${i + 1}" s="2"><v>${v}</v></c>` : `<c r="${L(j)}${i + 1}" s="${i < heads ? 1 : 3}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join("") + "</row>").join("") + "</sheetData></worksheet>";
    const pos = new Map((order || []).map((k, i) => [k, i])), key = t => pos.get(t.uid + "/" + t.kind) ?? 1e6;
    const tags = [...r.tags].sort(by(key, t => t.uid, t => t.kind === "main" ? 0 : 1)), names = ["Header", ...Object.keys(SHEETS)];
    const bodies = [sheet(info, 0, [28, 90]), ...Object.entries(SHEETS).map(([n, cols]) => sheet([...HEADS[n], ...tags.filter(t => SHEET_OF[t.fields.type] === n).map(t => [...cols.map(k => t.fields[k]), null, t.page_x, t.page_y, shortCrc(t.crc)])], 2, [...cols.map(() => 12), 4, 21, 21, 12]))];
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", P = "http://schemas.openxmlformats.org/package/2006/", M = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
    return zipStored([
      ["[Content_Types].xml", `${X}<Types xmlns="${P}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${M}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${M}styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${M}worksheet+xml"/>`).join("")}</Types>`],
      ["_rels/.rels", `${X}<Relationships xmlns="${P}relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ["xl/workbook.xml", `${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
      ["xl/_rels/workbook.xml.rels", `${X}<Relationships xmlns="${P}relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${names.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
      ["xl/styles.xml", `${X}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E2F0"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf><xf/><xf numFmtId="49" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
      ...bodies.map((b, i) => [`xl/worksheets/sheet${i + 1}.xml`, b])]);
  }

  return {open, solve, encode, decode, tagPos, tagPosDup, tagsCsv, csv, readRep, compare, readBook, book};
})();
if (typeof module !== "undefined") module.exports = Kavach;
window.Kavach = Kavach;
