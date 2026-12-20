/**
 * 轻量高性能静态网页服务器（支持 Gzip 流式压缩，加速手机端浏览器加载）。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');

const PORT = Number(process.env.PORT) || 8788;
const ROOT = path.resolve(__dirname, '..', 'dist-web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.apk': 'application/vnd.android.package-archive'
};

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.wasm', '.onnx', '.txt', '.json', '.svg']);

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.resolve(ROOT, rel);
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const keepLongCache = ext === '.wasm' || ext === '.onnx';
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': keepLongCache ? 'public, max-age=86400' : 'no-cache, no-store, must-revalidate'
  };
  if (ext === '.apk') {
    const rawName = path.basename(filePath);
    const asciiFallback = rawName.replace(/[^\x20-\x7E]/g, '_') || 'tongxing.apk';
    headers['Content-Disposition'] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(rawName)}`;
  }
  const acceptEnc = req.headers['accept-encoding'] || '';
  if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(acceptEnc)) {
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(zlib.createGzip({ level: 6 })).pipe(res);
  } else {
    headers['Content-Length'] = fs.statSync(filePath).size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  const nets = os.networkInterfaces();
  const lanIps = [];
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) lanIps.push(iface.address);
    }
  }
  console.log(`同行读经 5.2.0 网页服务已启动：`);
  console.log(`  本机访问: http://localhost:${PORT}`);
  for (const ip of lanIps) {
    console.log(`  局域网手机访问: http://${ip}:${PORT}`);
  }
});
