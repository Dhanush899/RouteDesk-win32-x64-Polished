/* RouteDesk v2 - waypoint auto-routing along filled track shapes and colored stroked lines in a PDF layout.
   Click = waypoint (route follows the track). Shift+click = straight manual point. */
(function () {
  'use strict';
  const O = { save: 10, restore: 11, transform: 12, moveTo: 13, lineTo: 14, curveTo: 15, curveTo2: 16,
    curveTo3: 17, closePath: 18, rect: 19, strokes: [20, 21, 24, 25, 26, 27], fills: [22, 23, 24, 25, 26, 27],
    constructPath: 91, setStroke: 58, setFill: 59, formBegin: 74, formEnd: 75 };
  // All sizes are in PDF points at scale 1.
  const MIN_W = 3, MAX_W = 12, GAP = 60, JOIN = 32, SNAP = 45, MAX_TURN = 60, CURVE_TURN = 100;

  const mul = (m, n) => [m[0]*n[0]+m[2]*n[1], m[1]*n[0]+m[3]*n[1], m[0]*n[2]+m[2]*n[3],
    m[1]*n[2]+m[3]*n[3], m[0]*n[4]+m[2]*n[5]+m[4], m[1]*n[4]+m[3]*n[5]+m[5]];
  const tx = (m, x, y) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]];
  const dist = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1]);

  // Black, white and very pale fills are annotation, not track.
  function isTrackColor(c) {
    let [r, g, b] = c;
    // PDF.js may expose RGB as normalized floats (0..1) or byte values (0..255).
    if (Math.max(r, g, b) <= 1.001) { r *= 255; g *= 255; b *= 255; }
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    return max - min > 40 || (max > 50 && max < 200);
  }

  // Centre line of one thin filled polygon, using the edge direction that gives the narrowest width.
  function centreLine(pts) {
    let best = null;
    for (let i = 0; i < pts.length; i++) for (let j = i+1; j < pts.length; j++) {
      const a = pts[i], b = pts[j], len = dist(a, b);
      if (len < 1) continue;
      let ux = (b[0]-a[0])/len, uy = (b[1]-a[1])/len;
      if (ux < -1e-6 || (Math.abs(ux) <= 1e-6 && uy < 0)) { ux = -ux; uy = -uy; }
      const along = pts.map(p => p[0]*ux + p[1]*uy), across = pts.map(p => -p[0]*uy + p[1]*ux);
      const w = Math.max(...across) - Math.min(...across);
      if (!best || w < best.w) best = { ux, uy, w, t0: Math.min(...along), t1: Math.max(...along),
        off: (Math.max(...across) + Math.min(...across)) / 2 };
    }
    if (!best || best.w < MIN_W || best.w > MAX_W || best.t1 - best.t0 < best.w * 1.2) return null;
    const p = t => [t*best.ux - best.off*best.uy, t*best.uy + best.off*best.ux];
    return { a: p(best.t0), b: p(best.t1) };
  }

  function flattenCubic(p0,p1,p2,p3,out){
    const estimate=dist(p0,p1)+dist(p1,p2)+dist(p2,p3),steps=Math.max(8,Math.min(32,Math.ceil(estimate/8))),run=[p0];
    for(let i=1;i<=steps;i++){const t=i/steps,u=1-t;const q=[u*u*u*p0[0]+3*u*u*t*p1[0]+3*u*t*t*p2[0]+t*t*t*p3[0],u*u*u*p0[1]+3*u*u*t*p1[1]+3*u*t*t*p2[1]+t*t*t*p3[1]];out.push(q);run.push(q)}
    return run;
  }
  function samplePath(points,t){
    const lengths=[];let total=0;for(let i=1;i<points.length;i++){const d=dist(points[i-1],points[i]);lengths.push(d);total+=d}
    if(total<1e-8)return points[0];let target=t*total;for(let i=0;i<lengths.length;i++){if(target<=lengths[i]||i===lengths.length-1){const f=lengths[i]?target/lengths[i]:0,a=points[i],b=points[i+1];return[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f]}target-=lengths[i]}return points[points.length-1];
  }

  // Retain connected CAD stroke chains that turn gradually. Precise mode requires matching
  // colors; broad mode tolerates color changes and gentler/coarser bends. Straight rails stay out.
  function curvedStrokes(segs, broad = false) {
    const nodes = [], buckets = new Map(), incident = [];
    const node = p => {
      const x = Math.floor(p[0]/3), y = Math.floor(p[1]/3);
      for (let dx=-1;dx<=1;dx++) for (let dy=-1;dy<=1;dy++) {
        const ids = buckets.get((x+dx)+','+(y+dy)) || [];
        for (const i of ids) if (dist(nodes[i],p) < 2.5) return i;
      }
      const i = nodes.push(p)-1, key=x+','+y;
      if (!buckets.has(key)) buckets.set(key,[]);
      buckets.get(key).push(i); incident.push([]); return i;
    };
    const edges = [];
    for (const s of segs) {
      const a=node(s.a), b=node(s.b);
      if (a===b) continue;
      const i=edges.push({...s,ends:[a,b],neighbors:new Set()})-1;
      incident[a].push(i); incident[b].push(i);
    }
    const turns = [];
    for (let n=0;n<incident.length;n++) {
      const list=incident[n];
      for(let i=0;i<list.length;i++)for(let j=i+1;j<list.length;j++){
        const a=edges[list[i]],b=edges[list[j]];
        const pa=nodes[a.ends[0]===n?a.ends[1]:a.ends[0]],pb=nodes[b.ends[0]===n?b.ends[1]:b.ends[0]],c=nodes[n];
        const u=[c[0]-pa[0],c[1]-pa[1]],v=[pb[0]-c[0],pb[1]-c[1]];
        const angle=Math.atan2(u[0]*v[1]-u[1]*v[0],u[0]*v[0]+u[1]*v[1])*180/Math.PI;
        // Geometry, not RGB identity, determines whether two pieces continue the same rail.
        // A colour change at a CAD split must not break an otherwise aligned track.
        const minTurn = 0, maxTurn = broad ? 78 : 62;
        if(Math.abs(angle)>=minTurn&&Math.abs(angle)<=maxTurn){a.neighbors.add(list[j]);b.neighbors.add(list[i]);turns.push({a:list[i],b:list[j],angle});}
      }
    }
    const seen=new Set(), out=[];
    for(let i=0;i<edges.length;i++){
      if(seen.has(i)||!edges[i].neighbors.size)continue;
      const component=[],stack=[i];seen.add(i);
      while(stack.length){const k=stack.pop();component.push(k);for(const j of edges[k].neighbors)if(!seen.has(j)){seen.add(j);stack.push(j);}}
      const set=new Set(component), links=turns.filter(t=>set.has(t.a)&&set.has(t.b));
      const length=component.reduce((sum,k)=>sum+dist(edges[k].a,edges[k].b),0);
      const total=links.reduce((sum,t)=>sum+Math.abs(t.angle),0);
      const minEdges=broad?2:3,minLinks=broad?2:3,minLength=broad?20:36,minTotal=broad?6:9;
      if(component.length>=minEdges&&links.length>=minLinks&&length>=minLength&&total>=minTotal)
        for(const k of component)out.push({a:edges[k].a,b:edges[k].b,curve:true,chain:edges[k].chain,color:edges[k].color});
    }
    return out;
  }

  async function extractShapes(page) {
    const { fnArray, argsArray } = await page.getOperatorList();
    let m = page.getViewport({ scale: 1 }).transform, color = [0, 0, 0], strokeColor = [0, 0, 0], path = [], curveRuns = [];
    const stack = [], polys = [], curvedSegments = [], strokeSegments = [];
    let nextChain = 0;
    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i], args = argsArray[i];
      if (fn === O.save) stack.push([m, color, strokeColor]);
      else if (fn === O.restore) { const s = stack.pop(); if (s) [m, color, strokeColor] = s; }
      else if (fn === O.transform) m = mul(m, args);
      else if (fn === O.formBegin) { stack.push([m, color, strokeColor]); if (args && args[0]) m = mul(m, args[0]); }
      else if (fn === O.formEnd) { const s = stack.pop(); if (s) [m, color, strokeColor] = s; }
      else if (fn === O.setStroke) strokeColor = typeof args[0] === 'string'
        ? [1, 3, 5].map(k => parseInt(args[0].slice(k, k+2), 16)) : [args[0], args[1], args[2]];
      else if (fn === O.setFill) color = typeof args[0] === 'string'
        ? [1, 3, 5].map(k => parseInt(args[0].slice(k, k+2), 16)) : [args[0], args[1], args[2]];
      else if (fn === O.constructPath) {
        path = []; curveRuns = [];
        const [ops, v] = args;
        let k = 0, cur = null;
        const start = () => { cur = []; path.push(cur); };
        for (const op of ops) {
          if (op === O.moveTo) { start(); cur.push(tx(m, v[k], v[k+1])); k += 2; }
          else if (op === O.lineTo) { if (!cur) start(); cur.push(tx(m, v[k], v[k+1])); k += 2; }
          else if (op === O.curveTo) {
            if (cur && cur.length) { const p0=cur[cur.length-1],p1=tx(m,v[k],v[k+1]),p2=tx(m,v[k+2],v[k+3]),p3=tx(m,v[k+4],v[k+5]);curveRuns.push(flattenCubic(p0,p1,p2,p3,cur)); }
            k += 6;
          } else if (op === O.curveTo2 || op === O.curveTo3) {
            if (cur && cur.length) { const p0=cur[cur.length-1],p3=tx(m,v[k+2],v[k+3]),p1=op===O.curveTo2?p0:tx(m,v[k],v[k+1]),p2=op===O.curveTo2?tx(m,v[k],v[k+1]):p3;curveRuns.push(flattenCubic(p0,p1,p2,p3,cur)); }
            k += 4;
          }
          else if (op === O.rect) {
            const [x, y, w, h] = [v[k], v[k+1], v[k+2], v[k+3]]; k += 4;
            path.push([tx(m,x,y), tx(m,x+w,y), tx(m,x+w,y+h), tx(m,x,y+h)]); cur = null;
          }
        }
      } else if (O.fills.includes(fn) || O.strokes.includes(fn)) {
        if (O.fills.includes(fn) && isTrackColor(color)) {
          for (const poly of path) {
            const c = [];
            for (const q of poly) if (!c.some(p => dist(p, q) < 0.3)) c.push(q);
            if (c.length >= 3 && c.length <= 12) polys.push(c);
          }
          if (curveRuns.length) {
          const used = new Set();
          for (let i=0;i<curveRuns.length;i++) {
            if (used.has(i)) continue;
            let match=-1,reverse=true,best=Infinity;
            for (let k=i+1;k<curveRuns.length;k++) {
              if (used.has(k)) continue;
              const a=curveRuns[i],b=curveRuns[k];if(a.length<2||b.length<2)continue;
              const direct=dist(a[0],b[0])+dist(a[a.length-1],b[b.length-1]);
              const reversed=dist(a[0],b[b.length-1])+dist(a[a.length-1],b[0]);
              const score=Math.min(direct,reversed);
              if(score<best){best=score;match=k;reverse=reversed<direct;}
            }
            if(match>=0&&best<=MAX_W*2){
              const a=curveRuns[i],raw=curveRuns[match],b=reverse?raw.slice().reverse():raw;
              const count=Math.max(a.length,b.length,8),mid=[];
              for(let t=0;t<count;t++){const u=t/(count-1),pa=samplePath(a,u),pb=samplePath(b,u);mid.push([(pa[0]+pb[0])/2,(pa[1]+pb[1])/2]);}
              const chain=nextChain++;
              for(let t=1;t<mid.length;t++)if(dist(mid[t-1],mid[t])>.5)curvedSegments.push({a:mid[t-1],b:mid[t],curve:true,chain});
              used.add(i);used.add(match);
            }
          }
          // Keep unmatched cubic center paths too; this covers drawings that encode a curve as a single path.
          curveRuns.forEach((run,i)=>{if(!used.has(i)){const chain=nextChain++;for(let t=1;t<run.length;t++)if(dist(run[t-1],run[t])>.5)curvedSegments.push({a:run[t-1],b:run[t],curve:true,chain});}});
          }
        }
        // CAD route lines are commonly stroked rather than filled. Preserve each meaningful
        // colored subpath as a connected chain; this also follows arcs exported as many short
        // line segments instead of PDF cubic curves. Ignore tiny colored symbols and ticks.
        if (O.strokes.includes(fn) && isTrackColor(strokeColor)) for (const run of path) {
          let length = 0;
          for (let j = 1; j < run.length; j++) length += dist(run[j-1], run[j]);
          if (length < 12) continue;
          const chain = nextChain++;
          for (let j = 1; j < run.length; j++) if (dist(run[j-1], run[j]) > 0.5)
            strokeSegments.push({ a: run[j-1], b: run[j], curve: true, chain, color: strokeColor.map(Math.round).join(',') });
        }
        path = []; curveRuns = [];
      }
    }
    // Keep the original filled-track graph separate. It remains authoritative for existing
    // straight routes; colored CAD strokes are only a fallback for paths the base graph misses.
    return { base: [...toCentreLines(polys), ...curvedSegments], strokes: curvedStrokes(strokeSegments),
      broadStrokes: curvedStrokes(strokeSegments, true), allStrokes: strokeSegments };
  }

  // Track strips are drawn as triangles: pair the two halves (they share the longest edge) first.
  function toCentreLines(polys) {
    const key = q => Math.round(q[0]*2) + ',' + Math.round(q[1]*2);
    const unique = [...new Map(polys.map(c => [c.map(key).sort().join(';'), c])).values()];
    const edges = new Map(), pairs = [], used = new Set(), out = [];
    unique.forEach((c, n) => {
      if (c.length !== 3) return;
      for (let i = 0; i < 3; i++) {
        const a = c[i], b = c[(i+1) % 3], k = [key(a), key(b)].sort().join(';');
        if (edges.has(k)) pairs.push({ m: edges.get(k), n, len: dist(a, b) });
        else edges.set(k, n);
      }
    });
    const add = corners => { const s = centreLine(corners); if (s) out.push(s); return !!s; };
    pairs.sort((x, y) => y.len - x.len).forEach(({ m, n }) => {
      if (used.has(m) || used.has(n)) return;
      const c = unique[m].slice();
      for (const q of unique[n]) if (!c.some(p => dist(p, q) < 0.3)) c.push(q);
      if (add(c)) { used.add(m); used.add(n); }
    });
    unique.forEach((c, n) => { if (!used.has(n)) add(c); });
    return out;
  }

  // Join duplicate and touching pieces that lie on the same straight line.
  function mergeCollinear(segs) {
    const curved = segs.filter(s => s.curve), straight = segs.filter(s => !s.curve);
    segs = straight;
    const groups = [];
    segs.slice().sort((p, q) => dist(q.a, q.b) - dist(p.a, p.b)).forEach(s => {
      let g = groups.find(g => {
        const off = p => Math.abs(-(p[0]-g.o[0])*g.u[1] + (p[1]-g.o[1])*g.u[0]);
        const t = p => (p[0]-g.o[0])*g.u[0] + (p[1]-g.o[1])*g.u[1];
        const lo = Math.min(t(s.a), t(s.b)), hi = Math.max(t(s.a), t(s.b));
        return off(s.a) < 2.5 && off(s.b) < 2.5 && g.spans.some(([x, y]) => lo <= y + GAP && hi >= x - GAP);
      });
      if (!g) {
        const l = dist(s.a, s.b);
        g = { o: s.a, u: [(s.b[0]-s.a[0])/l, (s.b[1]-s.a[1])/l], spans: [] };
        groups.push(g);
      }
      const t = p => (p[0]-g.o[0])*g.u[0] + (p[1]-g.o[1])*g.u[1];
      let lo = Math.min(t(s.a), t(s.b)), hi = Math.max(t(s.a), t(s.b));
      g.spans = g.spans.filter(([x, y]) => {
        if (lo <= y + GAP && hi >= x - GAP) { lo = Math.min(lo, x); hi = Math.max(hi, y); return false; }
        return true;
      });
      g.spans.push([lo, hi]);
    });
    return [...groups.flatMap(g => g.spans.map(([x, y]) => ({
      a: [g.o[0]+g.u[0]*x, g.o[1]+g.u[1]*x], b: [g.o[0]+g.u[0]*y, g.o[1]+g.u[1]*y] }))),...curved];
  }

  // Bridge tiny CAD/PDF gaps between geometrically aligned rail fragments. The bridge
  // is endpoint-only: it cannot join two tracks merely because their interiors cross.
  function bridgeTrackGaps(segs, maxGap = 9) {
    const ends = [];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i], dx = s.b[0]-s.a[0], dy = s.b[1]-s.a[1], len = Math.hypot(dx,dy);
      if (len < 3) continue;
      ends.push({ p:s.a, other:s.b, ux:-dx/len, uy:-dy/len, chain:s.chain, i, side:0 });
      ends.push({ p:s.b, other:s.a, ux:dx/len, uy:dy/len, chain:s.chain, i, side:1 });
    }
    const bridges = [], used = new Set();
    for (let i=0;i<ends.length;i++) {
      const a=ends[i]; if(used.has(i)) continue;
      let best=-1, score=Infinity;
      for(let j=i+1;j<ends.length;j++) {
        const b=ends[j]; if(used.has(j)||a.i===b.i) continue;
        const gap=dist(a.p,b.p); if(gap<0.5||gap>maxGap) continue;
        const vx=(b.p[0]-a.p[0])/gap, vy=(b.p[1]-a.p[1])/gap;
        // Both rail directions must point into the gap; reject transverse cut marks.
        const da=a.ux*vx+a.uy*vy, db=-(b.ux*vx+b.uy*vy);
        if(da<0.72||db<0.72) continue;
        const cost=gap+(2-da-db)*maxGap;
        if(cost<score){score=cost;best=j;}
      }
      if(best>=0){const b=ends[best];used.add(i);used.add(best);
        bridges.push({a:a.p,b:b.p,curve:true,chain:a.chain===b.chain?a.chain:undefined,bridge:true});}
    }
    return [...segs,...bridges];
  }

  // Nodes at segment ends and wherever two tracks meet or cross.
  function buildGraph(segs, strictTopology = false) {
    const crossingTolerance = strictTopology ? 2.5 : JOIN;
    const endpointTolerance = strictTopology ? 4 : JOIN;
    const nodes = [], adj = [];
    const node = p => {
      let i = nodes.findIndex(n => dist(n, p) < 2.5);
      if (i < 0) { i = nodes.push(p) - 1; adj.push(new Set()); }
      return i;
    };
    const link = (i, j) => { if (i !== j) { adj[i].add(j); adj[j].add(i); } };
    const S = segs.map(s => ({ ...s, len: dist(s.a, s.b), cuts: [] }));
    S.forEach(s => { s.u = [(s.b[0]-s.a[0])/s.len, (s.b[1]-s.a[1])/s.len];
      s.cuts.push([0, node(s.a)], [s.len, node(s.b)]); });
    for (let i = 0; i < S.length; i++) for (let j = i+1; j < S.length; j++) {
      const p = S[i], q = S[j], den = p.u[0]*q.u[1] - p.u[1]*q.u[0];
      if (Math.abs(den) < 0.05) continue;
      const dx = q.a[0]-p.a[0], dy = q.a[1]-p.a[1];
      const t = (dx*q.u[1] - dy*q.u[0]) / den, r = (dx*p.u[1] - dy*p.u[0]) / den;
      if (t < -crossingTolerance || t > p.len+crossingTolerance || r < -crossingTolerance || r > q.len+crossingTolerance) continue;
      // Distinct CAD subpaths that merely cross in their interiors are separate tracks,
      // not a turnout. Keep only crossings explicitly touching an end of one chain.
      if (strictTopology && (p.chain != null || q.chain != null) && p.chain !== q.chain) {
        const pEnd = Math.min(Math.abs(t), Math.abs(p.len-t)) <= crossingTolerance;
        const qEnd = Math.min(Math.abs(r), Math.abs(q.len-r)) <= crossingTolerance;
        if (!pEnd && !qEnd) continue;
      }
      const k = node([p.a[0]+p.u[0]*t, p.a[1]+p.u[1]*t]);
      p.cuts.push([t, k]); q.cuts.push([r, k]);
    }
    S.forEach(s => {
      // A junction just short of (or past) a rail end replaces that end.
      const inner = s.cuts.slice(2);
      let list = s.cuts;
      if (inner.some(c => Math.abs(c[0]) < crossingTolerance)) list = list.filter((c, i) => i !== 0);
      if (inner.some(c => Math.abs(c[0]-s.len) < crossingTolerance)) list = list.filter(c => c !== s.cuts[1]);
      list.sort((x, y) => x[0]-y[0]);
      for (let i = 1; i < list.length; i++) link(list[i-1][1], list[i][1]);
    });
    // Slight bends: join nearly touching dead ends.
    const ends = nodes.map((_, i) => i).filter(i => adj[i].size === 1);
    for (const i of ends) for (const j of ends) if (i < j && dist(nodes[i], nodes[j]) < endpointTolerance) link(i, j);
    return { nodes, adj };
  }

  // Closest place on any track to a click.
  function snap(g, p, maxDistance = (g && g.snapOverride) || SNAP) {
    let best = null;
    g.adj.forEach((set, i) => set.forEach(j => {
      if (j < i) return;
      const a = g.nodes[i], b = g.nodes[j], dx = b[0]-a[0], dy = b[1]-a[1], L = dx*dx+dy*dy;
      const t = Math.max(0, Math.min(1, ((p[0]-a[0])*dx + (p[1]-a[1])*dy) / L));
      const q = [a[0]+dx*t, a[1]+dy*t], d = dist(p, q);
      if (!best || d < best.d) best = { d, i, j, q };
    }));
    return best && best.d <= maxDistance ? best : null;
  }

  // Shortest path that never reverses sharply at a set of points.
  // `came` is the previous track point, so the route keeps its direction through waypoints.
  function route(g, from, to, came) {
    const nodes = g.nodes.slice(), adj = g.adj.map(s => new Set(s));
    const add = s => {
      const k = nodes.push(s.q) - 1;
      adj.push(new Set([s.i, s.j])); adj[s.i].add(k); adj[s.j].add(k);
      return k;
    };
    const A = add(from), B = add(to);
    if ((from.i === to.i && from.j === to.j) || (from.i === to.j && from.j === to.i)) { adj[A].add(B); adj[B].add(A); }
    const okTurn = (p, c, n) => {
      const a = [c[0]-p[0], c[1]-p[1]], b = [n[0]-c[0], n[1]-c[1]];
      const la = Math.hypot(...a), lb = Math.hypot(...b);
      if (la < 3 || lb < 3) return true;
      return (a[0]*b[0] + a[1]*b[1]) / (la*lb) >= Math.cos((g.turnLimit ?? MAX_TURN)*Math.PI/180);
    };
    const bendCost = (p,c,n) => {
      if (!p) return 0;
      const a=[c[0]-p[0],c[1]-p[1]],b=[n[0]-c[0],n[1]-c[1]];
      const la=Math.hypot(...a),lb=Math.hypot(...b); if(la<3||lb<3)return 0;
      const co=Math.max(-1,Math.min(1,(a[0]*b[0]+a[1]*b[1])/(la*lb)));
      const angle=Math.acos(co)*180/Math.PI;
      return Math.max(0,angle-18)*0.10;
    };
    // DXF track: judge each bend over at least 3 units of track on both sides of it, so a U-turn made through a
    // short piece (a turnout link, or a stop placed next to a node) is refused like any other sharp turn
    const behind = (s, p) => { for (let x = s; x; x = x.back) if (dist(nodes[x.at], p) >= 3) return { q: nodes[x.at], s: x, i: x.at }; return came && dist(came, p) >= 3 ? { q: came, s: null, i: 'c' } : null; };
    // and the heading may not swing round by more than 135° over two such stretches, so a small loop at a joint
    // (several moderate turns in a row) cannot turn the route back either
    const okBend = (s, n) => {
      const X = behind(s, nodes[n]); if (!X) return true;
      const Y = X.s ? behind(X.s.back, X.q) : null; if (!Y) return true;
      if (!okTurn(Y.q, X.q, nodes[n])) return false;
      const Z = Y.s ? behind(Y.s.back, Y.q) : null; if (!Z) return true;
      const a = [Y.q[0]-Z.q[0], Y.q[1]-Z.q[1]], b = [nodes[n][0]-X.q[0], nodes[n][1]-X.q[1]];
      return (a[0]*b[0] + a[1]*b[1]) / (Math.hypot(...a) * Math.hypot(...b)) >= Math.cos(135*Math.PI/180);
    };
    const history = s => { const a = s.back ? behind(s.back, nodes[s.at]) : null, b = a && a.s ? behind(a.s.back, a.q) : null, c = b && b.s ? behind(b.s.back, b.q) : null; return ':' + (a ? a.i : '') + ':' + (b ? b.i : '') + ':' + (c ? c.i : ''); };
    const open = [{ c: 0, at: A, prev: -1, back: null }], seen = new Set();
    while (open.length) {
      let m = 0;
      for (let i = 1; i < open.length; i++) if (open[i].c < open[m].c) m = i;
      const s = open.splice(m, 1)[0];
      if (s.at === B) { const out = []; for (let x = s; x; x = x.back) out.unshift(nodes[x.at]); return out; }
      const key = s.prev + ':' + s.at + (g.dxf ? history(s) : '');
      if (seen.has(key)) continue;
      seen.add(key);
      const last = s.prev >= 0 ? nodes[s.prev] : came;
      for (const n of adj[s.at]) {
        if (n === s.prev || (g.dxf ? !okBend(s, n) : (last && !okTurn(last, nodes[s.at], nodes[n])))) continue;
        const here=nodes[s.at], next=nodes[n];
        open.push({ c: s.c + dist(here, next) + bendCost(last,here,next), at: n, prev: s.at, back: s });
      }
    }
    return null;
  }

  const cache = new WeakMap(), ready = new WeakSet();
  function graphFor(pdf, pageNumber) {
    if (!cache.has(pdf)) cache.set(pdf, new Map());
    const pages = cache.get(pdf);
    if (!pages.has(pageNumber)) pages.set(pageNumber, pdf.getPage(pageNumber).then(extractShapes).then(s => {
      const base = buildGraph(mergeCollinear(s.base));
      const expanded = buildGraph(mergeCollinear([...s.base, ...s.strokes]));
      expanded.broad = buildGraph(mergeCollinear([...s.base, ...s.broadStrokes]));
      expanded.broadStrict = buildGraph(mergeCollinear([...s.base, ...s.broadStrokes]), true);
      // Geometry-first fallback: ignore colour identity, preserve each drawn polyline's
      // own point order, and bridge only short, directionally aligned endpoint gaps.
      const structural = bridgeTrackGaps(s.allStrokes, 9);
      expanded.structural = buildGraph(structural, true);
      expanded.structural.turnLimit = 135;
      expanded.turnLimit = CURVE_TURN;
      expanded.broad.turnLimit = CURVE_TURN;
      expanded.broadStrict.turnLimit = CURVE_TURN;
      expanded.base = base;
      expanded.baseSegments = s.base;
      expanded.allStrokes = s.allStrokes;
      return expanded;
    }));
    return pages.get(pageNumber);
  }

  // Lazy broad fallback for CAD loops whose stroke geometry is too coarse or fragmented
  // for the smooth-curve filter. It is never used if the original or filtered graph succeeds.
  function fullStrokeGraph(g, strictTopology = true) {
    const key = strictTopology ? 'fullStrictGraph' : 'fullLooseGraph';
    if (!g[key] && g.dxfPaths) {
      const full = buildDxfGraph(g.dxfPaths, !!g.centreline);
      full.turnLimit = CURVE_TURN;
      full.dxf = !!g.dxf;
      g[key] = full;
    }
    if (!g[key]) {
      const full = buildGraph(mergeCollinear([...g.baseSegments, ...g.allStrokes]), strictTopology);
      full.turnLimit = CURVE_TURN;
      g[key] = full;
    }
    return g[key];
  }

  const pathLength = path => path.reduce((sum,p,i)=>i ? sum+dist(path[i-1],p) : 0,0);

  // Track graph for CAD line work: ends that nearly touch are merged, and a line end that lands on the
  // side of another line (a turnout leaving a running rail) splits that line so the route can turn there.
  function buildDxfGraph(paths, mergeAll) {
    const TOL = 0.5, TJ = 0.9, CELL = 4, GAPJOIN = 1.2;
    const nodes = [], adj = [], grid = new Map(), isEnd = [];
    const cellKey = (x, y) => x + ',' + y;
    const addNode = (p, end) => { const i = nodes.push(p) - 1; adj.push(new Set()); isEnd.push(end); return i; };
    const endNode = p => {
      const cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
        for (const i of grid.get(cellKey(cx + dx, cy + dy)) || []) if (dist(nodes[i], p) < TOL) return i;
      const i = addNode(p, true), k = cellKey(cx, cy);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
      return i;
    };
    const link = (i, j) => { if (i !== j) { adj[i].add(j); adj[j].add(i); } };
    const segs = [];
    for (const pts of paths) {
      if (pts.length < 2) continue;
      const ids = pts.map((q, k) => (mergeAll || k === 0 || k === pts.length - 1) ? endNode(q) : addNode(q, false));
      for (let k = 1; k < pts.length; k++) if (ids[k - 1] !== ids[k]) segs.push([ids[k - 1], ids[k]]);
    }
    const cuts = new Map();
    segs.forEach(([ia, ib], si) => {
      const a = nodes[ia], b = nodes[ib], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
      if (L < 2 * TOL) return;
      const ux = dx / L, uy = dy / L, steps = Math.max(1, Math.ceil(L / CELL)), seen = new Set(), found = [];
      for (let s = 0; s <= steps; s++) {
        const px = a[0] + dx * s / steps, py = a[1] + dy * s / steps, cx = Math.floor(px / CELL), cy = Math.floor(py / CELL);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++)
          for (const n of grid.get(cellKey(cx + ox, cy + oy)) || []) {
            if (n === ia || n === ib || seen.has(n)) continue;
            seen.add(n);
            const q = nodes[n], t = (q[0] - a[0]) * ux + (q[1] - a[1]) * uy;
            if (t <= TOL || t >= L - TOL) continue;
            if (Math.abs(-(q[0] - a[0]) * uy + (q[1] - a[1]) * ux) <= TJ) found.push([t, n]);
          }
      }
      if (found.length) cuts.set(si, found.sort((x, y) => x[0] - y[0]));
    });
    segs.forEach(([ia, ib], si) => {
      const list = cuts.get(si);
      if (!list) { link(ia, ib); return; }
      let prev = ia;
      for (const [, n] of list) { link(prev, n); prev = n; }
      link(prev, ib);
    });
    // Rails drawn with a small gap: join dead ends that almost meet.
    for (let i = 0; i < nodes.length; i++) {
      if (!isEnd[i] || adj[i].size !== 1) continue;
      const p = nodes[i], cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
      let best = -1, bd = GAPJOIN;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
        for (const j of grid.get(cellKey(cx + dx, cy + dy)) || []) {
          if (j === i || adj[i].has(j)) continue;
          const d = dist(p, nodes[j]);
          if (d < bd) { bd = d; best = j; }
        }
      if (best >= 0) link(i, best);
    }
    return { nodes, adj };
  }

  const dxfGraphCache = new WeakMap();
  const dxfPoint = p => [Number(p?.x ?? p?.[0] ?? 0), Number(p?.y ?? p?.[1] ?? 0)];

  function dxfGraphFor(scene) {
    if (dxfGraphCache.has(scene)) return dxfGraphCache.get(scene);
    const bounds = scene.bounds || {}, span = Math.max(Number(bounds.maxX)-Number(bounds.minX), Number(bounds.maxY)-Number(bounds.minY), 1);
    const scale = 3500 / span, paths = [];
    const asRoute = p => { const q=dxfPoint(p); return [q[0]*scale,-q[1]*scale]; };
    const sampleArc = (cx,cy,r,start,end) => {
      while (end <= start) end += Math.PI*2;
      const steps=Math.max(8,Math.min(4096,Math.ceil((end-start)*Math.max(r,1)*scale/7)));
      return Array.from({length:steps+1},(_,i)=>{const a=start+(end-start)*i/steps;return [cx+r*Math.cos(a),cy+r*Math.sin(a)];});
    };
    const bulgeArc = (a,b,bulge) => {
      const dx=b[0]-a[0],dy=b[1]-a[1],chord=Math.hypot(dx,dy),theta=4*Math.atan(bulge);
      if(chord<1e-8||Math.abs(theta)<1e-5)return [a,b];
      const offset=chord*(1-bulge*bulge)/(4*bulge),cx=(a[0]+b[0])/2-dy/chord*offset,cy=(a[1]+b[1])/2+dx/chord*offset;
      return sampleArc(cx,cy,Math.hypot(a[0]-cx,a[1]-cy),Math.atan2(a[1]-cy,a[0]-cx),Math.atan2(b[1]-cy,b[0]-cx));
    };
    const splinePoints = e => {
      const fit=(e.fitPoints||[]).map(dxfPoint);
      if(fit.length>1)return fit;
      const c=(e.controlPoints||[]).map(dxfPoint); if(c.length<2)return c;
      const degree=Math.max(1,Math.min(Number(e.degreeOfSplineCurve)||3,c.length-1)),n=c.length-1;
      let U=(e.knotValues||[]).map(Number);
      if(U.length!==n+degree+2){U=[];for(let i=0;i<n+degree+2;i++)U.push(i<=degree?0:i>=n+1?1:(i-degree)/(n-degree+1));}
      const lo=U[degree],hi=U[n+1];
      const at=t=>{let k=n;for(let i=degree;i<=n;i++)if(t>=U[i]&&t<U[i+1]){k=i;break;}if(t>=hi)k=n;const d=[];for(let j=0;j<=degree;j++)d.push(c[k-degree+j].slice());for(let r=1;r<=degree;r++)for(let j=degree;j>=r;j--){const i=k-degree+j,den=U[i+degree-r+1]-U[i],a=den?Math.max(0,Math.min(1,(t-U[i])/den)):0;d[j]=[d[j-1][0]*(1-a)+d[j][0]*a,d[j-1][1]*(1-a)+d[j][1]*a];}return d[degree];};
      const steps=Math.max(16,Math.min(4096,Math.ceil(span*scale/7),c.length*48));
      return Array.from({length:steps+1},(_,i)=>at(lo+(hi-lo)*i/steps));
    };
    const entities=scene.entities||[];
    for(const e of entities){
      const type=String(e.type||'').toUpperCase(); let raw=[];
      if(type==='LINE') raw=(e.vertices&&e.vertices.length>=2)?[dxfPoint(e.vertices[0]),dxfPoint(e.vertices[1])]:[dxfPoint(e.startPoint),dxfPoint(e.endPoint)];
      else if(type==='ARC') raw=sampleArc(...dxfPoint(e.center),Number(e.radius)||0,Number(e.startAngle)||0,Number(e.endAngle)||0);
      else if(type==='CIRCLE') raw=sampleArc(...dxfPoint(e.center),Number(e.radius)||0,0,Math.PI*2);
      else if(type==='ELLIPSE'){
        const c=dxfPoint(e.center),a=dxfPoint(e.majorAxisEndPoint),ratio=Number(e.axisRatio)||1,start=Number(e.startParameter)||0;let end=Number(e.endParameter)||Math.PI*2;while(end<=start)end+=Math.PI*2;
        const steps=Math.max(12,Math.min(4096,Math.ceil((end-start)*Math.hypot(...a)*scale/7)));raw=Array.from({length:steps+1},(_,i)=>{const t=start+(end-start)*i/steps,co=Math.cos(t),si=Math.sin(t);return[c[0]+a[0]*co-a[1]*ratio*si,c[1]+a[1]*co+a[0]*ratio*si];});
      }
      else if(type==='LWPOLYLINE'||type==='POLYLINE'){
        const v=e.vertices||[],closed=!!(e.shape||e.closed);if(v.length>1){for(let i=0;i<v.length;i++){const a=dxfPoint(v[i]);if(!raw.length)raw.push(a);if(i<v.length-1||closed){const j=(i+1)%v.length,b=dxfPoint(v[j]),bulge=Number(v[i].bulge)||0,arc=Math.abs(bulge)>1e-8?bulgeArc(a,b,bulge):[a,b];for(const q of arc.slice(1))raw.push(q);}}}
      }
      else if(type==='SPLINE') raw=splinePoints(e);
      if(raw.length>1){const pts=raw.map(asRoute);if(pathLength(pts)>3)paths.push(pts);}
    }
    // Older scene data without raw entities remains traceable from the rendered primitives.
    if(!paths.length){
      for(const s of scene.lines||[])paths.push([asRoute(s.a),asRoute(s.b)]);
      for(const p of scene.polylines||[])if(p.points?.length>1)paths.push(p.points.map(asRoute));
      for(const c of scene.circles||[])paths.push(sampleArc(c.x,c.y,c.r,0,Math.PI*2).map(asRoute));
    }
    // Long runs of line work are the tracks; symbols, ticks and text boxes are short. Route over the
    // long ones first and fall back to everything (see fullStrokeGraph) when a leg cannot be found.
    // Filled track bands (HATCH) have a centreline: trace along it, not along the band outline.
    const cl = (scene.centerlines || []).map(c => c.pts.map(asRoute)).filter(pts => pts.length > 1);
    if (cl.length >= 3) {
      const cg = buildDxfGraph(cl, true);
      // fallback graph: the same centrelines plus short links across real breaks in the drawing (rail gaps, joints)
      const comp = new Array(cg.nodes.length).fill(-1); let nc = 0;
      for (let i = 0; i < cg.nodes.length; i++) { if (comp[i] >= 0) continue; const st = [i]; comp[i] = nc; while (st.length) { const x = st.pop(); for (const y of cg.adj[x]) if (comp[y] < 0) { comp[y] = nc; st.push(y); } } nc++; }
      const links = [], maxGap = 40 * scale;
      for (let i = 0; i < cg.nodes.length; i++) {
        if (cg.adj[i].size !== 1) continue;
        let best = -1, bd = maxGap;
        for (let j = 0; j < cg.nodes.length; j++) { if (comp[j] === comp[i]) continue; const d = dist(cg.nodes[i], cg.nodes[j]); if (d < bd) { bd = d; best = j; } }
        if (best >= 0) links.push([cg.nodes[i], cg.nodes[best]]);
      }
      Object.assign(cg, { turnLimit: CURVE_TURN, scale, base: null, baseSegments: [], allStrokes: [], dxfPaths: cl.concat(links), centreline: true, dxf: true });
      dxfGraphCache.set(scene, cg); return cg;
    }
    const minTrack = 30;
    const longPaths = paths.filter(pts => pathLength(pts) >= minTrack);
    const graph = buildDxfGraph(longPaths.length ? longPaths : paths);
    Object.assign(graph, { turnLimit: CURVE_TURN, scale, base: null, baseSegments: [], allStrokes: [], dxfPaths: paths, dxf: true });
    graph.fullStrokeGraph = graph;
    dxfGraphCache.set(scene,graph);return graph;
  }

  // Previous point far enough back to give a reliable direction.
  function heading(points) {
    const end = points[points.length-1];
    for (let i = points.length-2; i >= 0; i--) if (dist(points[i], end) >= 3) return points[i];
    return null;
  }

  function extend(segment, g, click, manual) {
    const points = segment.points.slice(), stops = segment.stops.slice();
    let add;
    if (manual) add = [click];
    else {
        const to = snap(g, click);
      if (!points.length) {
        const baseTo = g.base && snap(g.base, click);
        let target = baseTo || to;
        if (!target) target = snap(fullStrokeGraph(g), click);
        if (!target) return { error: 'No track near that spot. Click on a line (Shift+click for a manual point).' };
        add = [target.q];
      }
      else {
        const came = stops.length > 1 ? heading(points) : null;
        let path = null, chosenLength = Infinity;
        // Preserve the pre-curve router whenever it can make this leg.
        if (g.base) {
          const baseFrom = snap(g.base, points[points.length-1], 6), baseTo = snap(g.base, click);
          if (baseFrom && baseTo) {
            path = route(g.base, baseFrom, baseTo, came);
            if (path) chosenLength = pathLength(path)+baseFrom.d+baseTo.d;
          }
        }
        // Geometry-first route: follow the CAD polyline structure without requiring
        // adjacent pieces to share a colour. This is specifically for split-colour rails.
        if (!path && g.structural) {
          const from=snap(g.structural,points[points.length-1],6), to=snap(g.structural,click);
          if(from&&to){path=route(g.structural,from,to,came);if(path)chosenLength=pathLength(path)+from.d+to.d;}
        }
        // Try precise, then broad curve chains; use mixed-colour CAD strokes only for
        // otherwise unreachable geometry (including fragmented/coarsely drawn arcs).
        if (!path) {
          const from = snap(g, points[points.length-1], 6), to = snap(g, click);
          if (from && to) {
            path = route(g, from, to, came);
            if (path) chosenLength = pathLength(path)+from.d+to.d;
          }
        }
        if (!path && g.broad) {
          const from = snap(g.broad, points[points.length-1], 6), to = snap(g.broad, click);
          if (from && to) {
            path = route(g.broad, from, to, came);
            if (path) chosenLength = pathLength(path)+from.d+to.d;
          }
        }
        // If a permissive graph found a suspicious detour, compare it with a strict
        // finite-segment graph that cannot bridge distant endpoints or separate CAD chains.
        if (g.broadStrict) {
          const from = snap(g.broadStrict, points[points.length-1], 6), to = snap(g.broadStrict, click);
          if (from && to) {
            const candidate = route(g.broadStrict, from, to, came);
            const candidateLength = candidate && pathLength(candidate)+from.d+to.d;
            if (candidate && (!path || candidateLength < chosenLength*0.85)) {
              path = candidate;
              chosenLength = candidateLength;
            }
          }
        }
        if (!path) {
          const full = fullStrokeGraph(g);
          const from = snap(full, points[points.length-1], 6), to = snap(full, click);
          if (from && to) path = route(full, from, to, came);
        }
        if (!path) {
          const full = fullStrokeGraph(g, false);
          const from = snap(full, points[points.length-1], 6), to = snap(full, click);
          if (from && to) path = route(full, from, to, came);
        }
        if (!path) return { error: 'No track path to that point in this direction. Add a point in between.' };
        add = path.slice(1);
      }
    }
    for (const p of add) if (!points.length || dist(points[points.length-1], p) > 0.5) points.push(p);
    if (stops[stops.length-1] !== points.length-1) stops.push(points.length-1);
    return { segment: { ...segment, points, stops } };
  }

  let queue = Promise.resolve(), manualKey = false;
  window.addEventListener('click', e => { manualKey = e.shiftKey; }, true);

  window.RouteDeskAuto = {
    _dxfGraph(scene) { return dxfGraphFor(scene); },
    addDxf(o) {
      const manual=!!o.manual||manualKey;
      queue=queue.then(async()=>{
        if(!ready.has(o.scene))o.toast('Preparing DXF route geometry…');
        const g=dxfGraphFor(o.scene),page=o.page??0,scale=g.scale;
        g.snapOverride=o.tolerance>0?Math.max(1,Math.min(o.tolerance*scale,420)):0;
        ready.add(o.scene);
        let error=null;
        await new Promise(done=>{
          o.setTraces(all=>{
            const drawing=all[o.drawing]??{},list=[...(drawing[o.trace]??[])];
            let last=list[list.length-1];
            const reuse=last&&last.page===page;
            if(!reuse)last={page,points:[],stops:[],color:o.color};
            else if(!last.stops)last={...last,stops:last.points.map((_,i)=>i)};
            const normalized={...last,points:last.points.map(p=>[p[0]*scale,-p[1]*scale])};
            const point=[o.point[0]*scale,-o.point[1]*scale];
            const result=extend({...normalized,color:o.color},g,point,manual||!g.nodes.length);
            done();
            if(result.error){error=result.error;return all;}
            const segment={...result.segment,points:result.segment.points.map(p=>[p[0]/scale,-p[1]/scale])};
            if(reuse)list[list.length-1]=segment;else list.push(segment);
            return{...all,[o.drawing]:{...drawing,[o.trace]:list}};
          });
        });
        if(error)o.toast(error);
      }).catch(err=>{console.error(err);o.toast('DXF auto trace failed: '+err.message);});
    },
    add(o) {
      const manual = !!o.manual || manualKey;
      queue = queue.then(async () => {
        if (!ready.has(o.pdf)) o.toast('Reading the track layout…');
        const g = await graphFor(o.pdf, o.page);
        ready.add(o.pdf);
        let error = null;
        await new Promise(done => {
          o.setTraces(all => {
            const drawing = all[o.drawing] ?? {}, list = [...(drawing[o.trace] ?? [])];
            let last = list[list.length-1];
            const reuse = last && last.page === o.page;
            if (!reuse) last = { page: o.page, points: [], stops: [], color: o.color };
            else if (!last.stops) last = { ...last, stops: last.points.map((_, i) => i) };
            const r = extend({ ...last, color: o.color }, g, o.point, manual || !g.nodes.length);
            done();
            if (r.error) { error = r.error; return all; }
            if (reuse) list[list.length-1] = r.segment; else list.push(r.segment);
            return { ...all, [o.drawing]: { ...drawing, [o.trace]: list } };
          });
        });
        if (error) o.toast(error);
      }).catch(err => { console.error(err); o.toast('Auto trace failed: ' + err.message); });
    },
    // Remove the last waypoint and the whole leg that led to it.
    undo(segment) {
      const stops = (segment.stops ?? segment.points.map((_, i) => i)).slice(0, -1);
      if (!stops.length) return null;
      return { ...segment, stops, points: segment.points.slice(0, stops[stops.length-1] + 1) };
    },
    // Called when a page is first shown, so the first click does not have to wait.
    prepare(pdf, page) { graphFor(pdf, page).then(() => ready.add(pdf), err => console.error(err)); }
  };
})();
