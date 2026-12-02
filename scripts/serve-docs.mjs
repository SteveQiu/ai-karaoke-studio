import http from 'node:http';
import path from 'node:path';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { LATEST_INSTALLER, publicInstallerPath, validateDownloads } from './website-downloads.mjs';

const args = process.argv.slice(2);
const portText = args.length === 0 ? '4173' : args.length === 2 && args[0] === '--port' ? args[1] : '';
const port = Number(portText);
if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Usage: node scripts\\serve-docs.mjs [--port 4173]');
  process.exit(1);
}

const root = await realpath(fileURLToPath(new URL('../docs/', import.meta.url)));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function insideRoot(file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function servePublishedInstaller(request, response) {
  const catalog = validateDownloads(JSON.parse(await readFile(path.join(root, 'downloads', 'releases.json'), 'utf8')));
  const latest = catalog.releases.at(-1);
  if (new URL(latest.url).origin !== 'https://github.com' ||
      !new URL(latest.url).pathname.startsWith('/SteveQiu/ai-karaoke-studio/releases/download/')) {
    throw new Error('Preview fallback requires the canonical public release repository');
  }
  const range = request.headers.range;
  const match = range === undefined ? null : /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = match ? Number(match[1]) : 0;
  const end = match?.[2] ? Math.min(Number(match[2]), latest.size - 1) : latest.size - 1;
  if (range !== undefined && (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start > end || start >= latest.size)) {
    response.writeHead(416, { 'Content-Range': `bytes */${latest.size}`, 'Content-Length': '0' });
    response.end();
    return;
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  response.once('close', cancel);
  try {
    // The fallback stays on our own Pages origin, never a caller-supplied URL.
    const url = new URL(publicInstallerPath(catalog), 'https://steveqiu.github.io/ai-karaoke-studio/');
    const upstream = await fetch(url, {
      method: request.method, redirect: 'error', cache: 'no-store',
      headers: { 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)])
    });
    const partial = upstream.status === 206;
    const length = Number(upstream.headers.get('content-length'));
    if ((upstream.status !== 200 && !(partial && range)) ||
        length !== (partial ? end - start + 1 : latest.size) ||
        (partial && upstream.headers.get('content-range') !== `bytes ${start}-${end}/${latest.size}`) ||
        /text\/|html|json/i.test(upstream.headers.get('content-type') ?? '') ||
        ![null, 'identity'].includes(upstream.headers.get('content-encoding'))) {
      await upstream.body?.cancel();
      throw new Error('Published installer response differs from the pinned release');
    }
    response.writeHead(upstream.status, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(length),
      'Content-Disposition': `attachment; filename="${LATEST_INSTALLER}"`,
      'Accept-Ranges': 'bytes',
      ...(partial ? { 'Content-Range': upstream.headers.get('content-range') } : {}),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    if (request.method === 'HEAD') response.end();
    else await pipeline(upstream.body, response, { signal: controller.signal });
  } finally {
    response.off('close', cancel);
    controller.abort();
  }
}

const server = http.createServer(async (request, response) => {
  const send = (status, text, headers = {}) => {
    response.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers
    });
    response.end(request.method === 'HEAD' ? undefined : text);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    send(405, 'Method not allowed\n', { Allow: 'GET, HEAD' });
    return;
  }
  try {
    const rawPath = request.url.split('?')[0];
    const pathname = decodeURIComponent(rawPath);
    const segments = pathname.split('/').filter(Boolean);
    if (!pathname.startsWith('/') || pathname.startsWith('//') ||
        /[\\\u0000-\u001f\u007f:*?"<>|]/.test(pathname) ||
        segments.some(segment => segment === '.' || segment === '..' || /[ .]$/.test(segment))) {
      send(400, 'Invalid path\n');
      return;
    }

    let installer = pathname === `/downloads/${LATEST_INSTALLER}`;
    if (pathname.startsWith('/downloads/v')) {
      const catalog = validateDownloads(JSON.parse(await readFile(path.join(root, 'downloads', 'releases.json'), 'utf8')));
      installer = pathname === `/${publicInstallerPath(catalog)}`;
    }
    // Preview the public latest path using the same verified local plain EXE, without a redirect.
    let file = installer ? path.join(root, 'downloads', LATEST_INSTALLER) : path.resolve(root, ...segments);
    if (!insideRoot(file)) {
      send(403, 'Forbidden\n');
      return;
    }
    try {
      file = await realpath(file);
    } catch (error) {
      if (error.code === 'ENOENT' && installer) {
        await servePublishedInstaller(request, response);
        return;
      }
      throw error;
    }
    if (!insideRoot(file)) {
      send(403, 'Forbidden\n');
      return;
    }
    let details = await stat(file);
    if (details.isDirectory()) {
      if (!pathname.endsWith('/')) {
        const query = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
        const location = `/${segments.map(encodeURIComponent).join('/')}/${query}`;
        send(301, 'Moved permanently\n', { Location: location });
        return;
      }
      file = await realpath(path.join(file, 'index.html'));
      if (!insideRoot(file)) {
        send(403, 'Forbidden\n');
        return;
      }
      details = await stat(file);
    }
    if (!details.isFile()) {
      send(404, 'Not found\n');
      return;
    }
    let start = 0;
    let end = details.size - 1;
    const range = installer ? request.headers.range : undefined;
    if (range !== undefined) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      start = match ? Number(match[1]) : NaN;
      end = match?.[2] ? Math.min(Number(match[2]), end) : end;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= details.size) {
        response.writeHead(416, { 'Content-Range': `bytes */${details.size}`, 'Content-Length': '0' });
        response.end();
        return;
      }
    }
    response.writeHead(range === undefined ? 200 : 206, {
      'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': range === undefined ? details.size : end - start + 1,
      ...(installer ? {
        'Content-Disposition': `attachment; filename="${LATEST_INSTALLER}"`,
        'Accept-Ranges': 'bytes',
        ...(range === undefined ? {} : { 'Content-Range': `bytes ${start}-${end}/${details.size}` })
      } : {}),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    if (request.method === 'HEAD') response.end();
    else await pipeline(createReadStream(file, range === undefined ? {} : { start, end }), response);
  } catch (error) {
    if (response.destroyed) return;
    if (response.headersSent) {
      response.destroy();
      return;
    }
    const status = ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code) ? 404 : error instanceof URIError ? 400 : 500;
    send(status, status === 404 ? 'Not found\n' : status === 400 ? 'Invalid path\n' : 'Unable to serve file\n');
  }
});

server.on('error', error => {
  console.error(`Docs preview could not start: ${error.message}`);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Karaoke Studio docs: http://127.0.0.1:${port}/`);
});
