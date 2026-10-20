import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

try {
  await import('dotenv/config');
} catch {
  // dotenv optional — ANTHROPIC_API_KEY may already be in the environment
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 4000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

function readReqBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => (body += c.toString()));
    req.on('end', () => resolve(body));
  });
}

async function handleApi(req, res, pathname) {
  const base = pathname.replace(/^\/api\//, '');
  const file = base.endsWith('.js') ? base : `${base}.js`;
  const full = path.join(__dirname, 'api', file);
  if (!full.startsWith(path.join(__dirname, 'api')) || !fs.existsSync(full)) {
    res.writeHead(404, { 'Content-Type': MIME['.json'] });
    res.end(JSON.stringify({ error: 'API endpoint not found' }));
    return;
  }

  const body = await readReqBody(req);
  const parsed = body ? JSON.parse(body) : {};

  const mod = await import(pathToFileURL(full).href);
  const handler = mod.default || mod.handler;

  // Vercel-like req/res compatibility first.
  if (typeof handler === 'function') {
    const fauxReq = { method: req.method, headers: req.headers, body: parsed };
    const fauxRes = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        res.writeHead(this.statusCode, {
          'Content-Type': MIME['.json'],
          ...this.headers,
        });
        res.end(JSON.stringify(payload));
      },
      end(payload = '') {
        res.writeHead(this.statusCode, this.headers);
        res.end(payload);
      },
    };
    const maybe = await handler(fauxReq, fauxRes);
    if (maybe && typeof maybe === 'object' && 'statusCode' in maybe) {
      res.writeHead(maybe.statusCode || 200, maybe.headers || { 'Content-Type': MIME['.json'] });
      res.end(maybe.body || '');
    }
    return;
  }

  res.writeHead(500, { 'Content-Type': MIME['.json'] });
  res.end(JSON.stringify({ error: 'Invalid API handler export' }));
}

// ──────────────────────────────────────────────────────────────────────────
// Live reload — watch src/ + index.html and tell open browsers to refresh.
// The browser only reloads when there are no unsaved on-screen edits; otherwise
// it shows a modal (see LIVE_RELOAD_SNIPPET). Dev convenience only.
// ──────────────────────────────────────────────────────────────────────────

const liveReloadClients = new Set();

function broadcastReload() {
  for (const res of liveReloadClients) {
    try { res.write('event: reload\ndata: 1\n\n'); } catch { /* client gone */ }
  }
}

(function watchForChanges() {
  let timer = null;
  const ping = () => {
    clearTimeout(timer);
    timer = setTimeout(broadcastReload, 120); // debounce editor-save bursts
  };
  const watch = (target, opts) => {
    try {
      fs.watch(path.join(__dirname, target), opts, ping);
    } catch (err) {
      console.warn(`[livereload] could not watch ${target}:`, err.message);
    }
  };
  watch('src', { recursive: true }); // all front-end modules
  watch('index.html', {});           // the app shell
})();

const LIVE_RELOAD_SNIPPET = `
<script>
(function () {
  if (!window.EventSource) return;
  var es = new EventSource('/__livereload');
  es.addEventListener('reload', function () {
    var unsaved = false;
    try { unsaved = typeof window.__signalHasUnsavedChanges === 'function' && window.__signalHasUnsavedChanges(); } catch (e) {}
    if (!unsaved) { location.reload(); return; }
    if (document.getElementById('__lr_modal')) return;
    var ov = document.createElement('div');
    ov.id = '__lr_modal';
    ov.setAttribute('style', 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.45);font-family:Helvetica,Arial,sans-serif;');
    ov.innerHTML =
      '<div style="background:#fff;max-width:380px;width:90%;border-radius:10px;padding:22px 22px 18px;box-shadow:0 12px 40px rgba(0,0,0,0.3);">' +
        '<div style="font-size:16px;font-weight:700;color:#111;margin-bottom:8px;">Code updated</div>' +
        '<div style="font-size:14px;line-height:1.5;color:#333;margin-bottom:18px;">You have unsaved edits on screen. Reloading now will discard them. Save your work first, or reload anyway.</div>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end;">' +
          '<button id="__lr_keep" style="padding:9px 14px;border:1px solid #ccc;background:#f5f5f5;border-radius:6px;font-size:14px;cursor:pointer;">Keep editing</button>' +
          '<button id="__lr_reload" style="padding:9px 14px;border:0;background:#c8102e;color:#fff;border-radius:6px;font-size:14px;font-weight:600;cursor:pointer;">Reload anyway</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    document.getElementById('__lr_reload').onclick = function () { location.reload(); };
    document.getElementById('__lr_keep').onclick = function () { ov.remove(); };
  });
})();
</script>`;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;

    if (pathname === '/__livereload') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      res.write('retry: 1000\n\n');
      liveReloadClients.add(res);
      req.on('close', () => liveReloadClients.delete(res));
      return;
    }

    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
      return;
    }

    const rawPath = pathname === '/' ? '/index.html' : pathname;
    let full = path.join(__dirname, rawPath);
    if (!full.startsWith(__dirname)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(full).toLowerCase();
    let content = fs.readFileSync(full);
    // Inject the live-reload client into the app shell so edits auto-refresh.
    if (ext === '.html') {
      const html = content.toString('utf8');
      content = html.includes('</body>')
        ? html.replace('</body>', `${LIVE_RELOAD_SNIPPET}\n</body>`)
        : html + LIVE_RELOAD_SNIPPET;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // Local dev tool: never let the browser run a stale module. Without this
      // the browser heuristically caches /src/*.js and keeps executing old code
      // after edits, so fixes appear "not to work" until a manual hard refresh.
      'Cache-Control': 'no-store, must-revalidate',
    });
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': MIME['.json'] });
    res.end(JSON.stringify({ error: err.message }));
  }
});

// Extraction endpoints hold the socket open for the whole Claude call — a
// single heavy .docx can run past a minute, and /api/batch-word-docs holds one
// request open for a whole weekly drop. Node's stock 5-minute requestTimeout
// killed those mid-flight, which surfaced in the UI as a bare "Import failed".
server.requestTimeout = 15 * 60 * 1000; // 15 min — long enough for a full drop
server.keepAliveTimeout = 61 * 1000;    // idle keep-alive sockets
server.headersTimeout = 66 * 1000;      // must exceed keepAliveTimeout

server.listen(PORT, () => {
  console.log(`MB_End_Game running on http://localhost:${PORT}`);
});

