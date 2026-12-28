// Pumped Desk updates: new app code from GitHub without a new zip.
//
// The app follows one branch of its GitHub repository (resources/app/update.json). It asks GitHub for the latest
// commit of that branch, downloads only the files under resources/app/dist that differ from the files it already has,
// checks every downloaded file against the git hash GitHub lists for it, and keeps them in the settings folder
// (app-update). The local server then serves those files in place of the ones that came with the zip.
// Only the page files (dist) are updated this way. A change to the start-up files (electron/, package.json) still
// needs a new zip, and the app says so.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { net } = require('electron');

module.exports = function createUpdater({ app, appRoot }) {
  const webRoot = path.join(appRoot, 'dist');
  const root = path.join(app.getPath('userData'), 'app-update');
  const stateFile = path.join(root, 'state.json');
  const TEXT = /\.(js|mjs|cjs|css|html|json|svg|txt|md)$/i;

  let cfg = { enabled: false };
  try {
    cfg = { enabled: true, branch: 'main', path: 'resources/app', intervalMinutes: 15, ...JSON.parse(fs.readFileSync(path.join(appRoot, 'update.json'), 'utf8')) };
    if (!cfg.owner || !cfg.repo) cfg.enabled = false;
  } catch (e) { /* no update.json: updates are off */ }
  // the commit the zip was made from (written into each zip): GitHub never replaces a newer zip with older files
  let build = null;
  try { build = JSON.parse(fs.readFileSync(path.join(appRoot, 'build.json'), 'utf8')); } catch (e) { /* a zip without it */ }

  // git's own file hash; text files are compared with Windows line endings turned into Unix ones, as git stores them
  const gitHash = buf => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
  const fileHash = file => {
    try {
      let b = fs.readFileSync(file);
      if (TEXT.test(file)) b = Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
      return gitHash(b);
    } catch (e) { return null; }
  };
  const walk = (dir, base = dir, out = []) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p, base, out); else out.push(p);
    }
    return out;
  };
  // the files that came with the zip: a new zip (other files) makes earlier downloads void
  const fingerprint = () => {
    const h = crypto.createHash('sha1');
    for (const f of walk(webRoot).sort()) { const s = fs.statSync(f); h.update(`${path.relative(webRoot, f)}:${s.size}:${Math.round(s.mtimeMs)}\n`); }
    return h.digest('hex');
  };

  let state = {};
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch (e) { state = {}; }
  const save = () => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(state, null, 1)); };
  const info = v => (v ? { commit: v.commit, date: v.date, message: v.message } : null);
  let status = { state: cfg.enabled ? 'idle' : 'off', error: '', needZip: state.needZip || [], checkedAt: null };
  let busy = null, timer = null;

  // at start: forget downloads made for other zip files, and use a version downloaded last time but not yet applied
  if (cfg.enabled) {
    try {
      const fp = fingerprint();
      if (state.base !== fp) { fs.rmSync(root, { recursive: true, force: true }); state = { base: fp }; save(); }
      if (state.pending && Object.keys(state.pending.files).every(rel => fs.existsSync(path.join(root, state.pending.dir, rel)))) {
        state.current = state.pending; state.pending = null; save();
      }
      const keep = new Set([state.current && state.current.dir].filter(Boolean));
      for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) if (d.startsWith('v-') && !keep.has(d)) fs.rmSync(path.join(root, d), { recursive: true, force: true });
    } catch (e) { console.warn('update state:', e); }
  }

  // the file to serve for a path under dist (relative, already checked to stay inside dist)
  function resolve(rel) {
    const cur = state.current, key = rel.split(path.sep).join('/');
    if (!cfg.enabled || !cur || !cur.files || !cur.files[key]) return null;
    const p = path.join(root, cur.dir, key);
    return fs.existsSync(p) ? p : null;
  }

  // GitHub allows 60 unsigned requests an hour per internet address (shared by the PCs of an office). A question
  // "has the branch moved since this ETag?" answered 304 does not count, so a check that finds nothing new costs
  // nothing; the file list is only asked for when there is a new commit.
  async function get(url, json, etag) {
    const headers = { 'User-Agent': 'PumpedDesk-updater', Accept: json ? 'application/vnd.github+json' : '*/*' };
    if (etag) headers['If-None-Match'] = etag;
    try { const t = fs.readFileSync(path.join(app.getPath('userData'), 'update-token.txt'), 'utf8').trim(); if (t) headers.Authorization = 'Bearer ' + t; } catch (e) { /* public repository */ }
    const ctl = new AbortController(), stop = setTimeout(() => ctl.abort(), 30000);
    try {
      const r = await net.fetch(url, { headers, signal: ctl.signal, cache: 'no-store' });
      if (r.status === 304) return { notModified: true };
      if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
        const reset = Math.max(1, Math.round((Number(r.headers.get('x-ratelimit-reset')) * 1000 - Date.now()) / 60000));
        throw new Error(`GitHub's hourly limit for update checks from this internet address is used up; trying again in about ${reset} min`);
      }
      if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${url.replace(/^https:\/\/[^/]+/, '')}`);
      if (!json) return Buffer.from(await r.arrayBuffer());
      const body = await r.json();
      if (etag !== undefined) return { body, etag: r.headers.get('etag') };
      return body;
    } finally { clearTimeout(stop); }
  }

  async function runCheck() {
    status = { ...status, state: 'checking', error: '' };
    const api = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}`, prefix = cfg.path.replace(/\/+$/, '') + '/';
    try {
      const asked = await get(`${api}/commits/${encodeURIComponent(cfg.branch)}`, true, state.checked && state.checked.etag || '');
      if (asked.notModified || (asked.body && state.checked && asked.body.sha === state.checked.commit)) {      // nothing new
        if (asked.etag) { state.checked.etag = asked.etag; save(); }
        status = { state: state.pending ? 'ready' : 'up-to-date', error: '', needZip: status.needZip || [], checkedAt: new Date().toISOString(), answer: asked.notModified ? 'unchanged (free)' : 'same commit' };
        return;
      }
      const head = asked.body;
      const sha = head.sha, date = head.commit.committer.date, message = String(head.commit.message).split('\n')[0];
      const checked = { commit: sha, etag: asked.etag || '' };
      if (build && build.date && Date.parse(date) < Date.parse(build.date)) {
        state.current = { dir: '', commit: build.commit, date: build.date, message: build.message, files: {} }; state.pending = null; state.checked = checked; save();
        status = { state: 'up-to-date', error: '', needZip: [], checkedAt: new Date().toISOString(), note: 'this zip is newer than GitHub' };
        return;
      }
      const tree = await get(`${api}/git/trees/${sha}?recursive=1`, true);
      if (tree.truncated) throw new Error('the repository file list was too long to read');
      const blobs = tree.tree.filter(e => e.type === 'blob' && e.path.startsWith(prefix));
      // start-up files cannot be updated here
      const needZip = state.needZip = blobs.filter(e => !e.path.startsWith(prefix + 'dist/') && /^(electron\/|package\.json$)/.test(e.path.slice(prefix.length)))
        .filter(e => fileHash(path.join(appRoot, e.path.slice(prefix.length))) !== e.sha).map(e => e.path.slice(prefix.length));
      const files = {}, want = [];
      for (const e of blobs) {
        if (!e.path.startsWith(prefix + 'dist/')) continue;
        const rel = e.path.slice(prefix.length + 5);
        if (fileHash(path.join(webRoot, rel)) === e.sha) continue;          // the zip has this file already
        files[rel] = e.sha; want.push({ rel, sha: e.sha, path: e.path });
      }
      const same = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());
      if (same(files, state.current && state.current.files)) {            // nothing new to show
        state.current = { ...(state.current || { dir: '' }), commit: sha, date, message, files };
        state.pending = null; state.checked = checked; save();
        status = { state: 'up-to-date', error: '', needZip, checkedAt: new Date().toISOString() };
        return;
      }
      if (state.pending && state.pending.commit === sha) { state.checked = checked; save(); status = { state: 'ready', error: '', needZip, checkedAt: new Date().toISOString() }; return; }
      const dir = 'v-' + sha.slice(0, 12), target = path.join(root, dir);
      fs.rmSync(target, { recursive: true, force: true });
      for (const f of want) {
        const old = state.current && state.current.files && state.current.files[f.rel] === f.sha ? path.join(root, state.current.dir, f.rel) : null;
        let buf = old && fs.existsSync(old) ? fs.readFileSync(old) : null;
        if (!buf || gitHash(buf) !== f.sha) buf = await get(`https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${sha}/${f.path.split('/').map(encodeURIComponent).join('/')}`);
        if (gitHash(buf) !== f.sha) throw new Error(`${f.rel} did not arrive intact`);
        const out = path.join(target, f.rel);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, buf);
      }
      state.pending = { commit: sha, date, message, dir, files }; state.checked = checked; save();
      status = { state: 'ready', error: '', needZip, checkedAt: new Date().toISOString() };
    } catch (e) {
      status = { ...status, state: 'error', error: e && e.message ? e.message : String(e), checkedAt: new Date().toISOString() };
    }
  }

  function check() {
    if (!cfg.enabled) return Promise.resolve();
    if (!busy) busy = runCheck().finally(() => { busy = null; });
    return busy;
  }

  // switch to the downloaded version; the page reloads right after
  function apply() {
    if (state.pending) { state.current = state.pending; state.pending = null; save(); status = { ...status, state: 'up-to-date' }; }
  }

  function start() {
    if (!cfg.enabled || timer) return;
    setTimeout(check, 4000);
    timer = setInterval(check, Math.max(5, Number(cfg.intervalMinutes) || 15) * 60000);
  }

  const report = () => ({
    enabled: !!cfg.enabled, branch: cfg.branch, repo: cfg.enabled ? `${cfg.owner}/${cfg.repo}` : '',
    ...status, current: info(state.current) || info(build), pending: info(state.pending),
  });

  // /__update/status, /__update/check and /__update/apply on the local server (same origin as the page)
  async function handle(pathname, response) {
    if (pathname === '/__update/check') await check();
    else if (pathname === '/__update/apply') apply();
    else if (pathname !== '/__update/status') return false;
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(report()));
    return true;
  }

  return { resolve, start, check, handle };
};
