const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, shell } = require('electron');

// The app was renamed from RouteDesk to Pumped Desk and then Pump Data. Keep using the RouteDesk settings folder, so saved traces,
// trace names, tag marks and the theme carry over (this has to happen before the single-instance lock).
app.setPath('userData', path.join(app.getPath('appData'), 'RouteDesk'));

const webRoot = path.resolve(__dirname, '..', 'dist');
// new page files from GitHub without a new zip (see updater.cjs); set up once the app is ready
const createUpdater = require('./updater.cjs');
let updater = null;
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
let server;
const localPort = 43182;
const hasSingleInstanceLock = app.requestSingleInstanceLock();

function startLocalServer() {
  server = http.createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    } catch {
      response.writeHead(400).end('Bad request');
      return;
    }
    if (pathname.startsWith('/__update/')) {
      if (!updater) { response.writeHead(404).end('Not found'); return; }
      updater.handle(pathname, response).then(done => { if (!done) response.writeHead(404).end('Not found'); })
        .catch(() => { if (!response.headersSent) response.writeHead(500).end('Update check failed'); });
      return;
    }
    if (pathname === '/') pathname = '/index.html';
    const filePath = path.resolve(webRoot, `.${pathname}`);
    const relative = path.relative(webRoot, filePath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    const servedPath = (updater && updater.resolve(relative)) || filePath;      // an updated copy, when there is one
    fs.stat(servedPath, (statError, stat) => {
      if (statError || !stat.isFile()) {
        response.writeHead(404).end('Not found');
        return;
      }
      response.writeHead(200, {
        'Content-Type': mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; script-src 'self'; worker-src 'self' blob:; connect-src 'self'",
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      });
      if (request.method === 'HEAD') response.end();
      else fs.createReadStream(servedPath).pipe(response);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(localPort, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(localPort);
    });
  });
}

async function createWindow() {
  if (!updater) updater = createUpdater({ app, appRoot: path.resolve(__dirname, '..') });
  const port = await startLocalServer();
  const window = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#e9edf1',
    title: 'Pump Data — Signalling Layout Inspector',
    icon: path.join(__dirname, process.platform === 'win32' ? 'pump-data.ico' : 'pump-data.png'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  await window.loadURL(`http://127.0.0.1:${port}/`);
  updater.start();
}

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.whenReady().then(() => createWindow()).catch(error => {
    console.error('Pump Data could not start:', error);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (server) server.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});
