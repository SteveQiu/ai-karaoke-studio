import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertDownloadContinuity, downloadFiles, LATEST_INSTALLER, MAX_SITE_BYTES, pagesBudget, readDeployedDownloads, validateDownloads } from './website-downloads.mjs';
const docs = fileURLToPath(new URL('../docs/', import.meta.url));

export async function verifyInstaller(file, expected) {
  const details = await lstat(file);
  if (!details.isFile() || details.nlink !== 1 || details.size !== expected.size) {
    throw new Error(`Installer size/type/link mismatch: ${file}`);
  }
  const hash = createHash('sha256');
  let header = Buffer.alloc(0);
  for await (const chunk of createReadStream(file)) {
    if (header.length < 2) header = Buffer.concat([header, chunk]).subarray(0, 2);
    hash.update(chunk);
  }
  if (header?.toString('ascii') !== 'MZ') {
    throw new Error(`Installer is not an MZ executable: ${file}`);
  }
  if (hash.digest('hex') !== expected.sha256) {
    throw new Error(`Installer SHA256 mismatch: ${file}`);
  }
}

async function copyDocs(source, destination, excluded) {
  for (const name of await readdir(source)) {
    const from = path.join(source, name);
    if (from === excluded) continue;
    const to = path.join(destination, name);
    const details = await lstat(from);
    if (details.isDirectory()) {
      await mkdir(to);
      await copyDocs(from, to, excluded);
    } else if (details.isFile() && details.nlink === 1) {
      await copyFile(from, to, constants.COPYFILE_EXCL);
    } else {
      throw new Error(`Docs must contain only regular files/directories, without links: ${from}`);
    }
  }
}

export async function siteSize(directory, excluded) {
  let bytes = 0;
  for (const name of await readdir(directory)) {
    const file = path.join(directory, name);
    if (file === excluded) continue;
    const details = await lstat(file);
    if (details.isDirectory()) {
      bytes += await siteSize(file, excluded);
    } else if (details.isFile() && details.nlink === 1) {
      bytes += details.size;
    } else {
      throw new Error(`Pages staging contains a link or unsupported file: ${file}`);
    }
  }
  return bytes;
}

async function downloadInstaller(entry, destination, fetcher) {
  const partial = `${destination}.download.tmp`;
  let owned = false;
  try {
    const response = await fetcher(entry.url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(10 * 60 * 1000)
    });
    if (response.status !== 200 || !response.url.startsWith('https://') || !response.body) {
      throw new Error(`Installer download failed: HTTP ${response.status}`);
    }
    const type = response.headers.get('content-type') ?? '';
    const length = response.headers.get('content-length');
    if (/text\/|html|json/i.test(type) || (length !== null && Number(length) !== entry.size)) {
      throw new Error('Installer response has unexpected content type or size');
    }
    let bytes = 0;
    const stream = createWriteStream(partial, { flags: 'wx' });
    await new Promise((resolve, reject) => {
      stream.once('open', () => { owned = true; resolve(); });
      stream.once('error', reject);
    });
    await pipeline(
      response.body,
      async function* (source) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (bytes > entry.size) throw new Error('Installer response exceeds pinned size');
          yield chunk;
        }
      },
      stream
    );
    await verifyInstaller(partial, entry);
    await rename(partial, destination);
    console.log(`Verified ${destination}: ${entry.size} bytes, SHA256 ${entry.sha256}`);
  } finally {
    if (owned) await rm(partial, { force: true });
  }
}

export async function syncLocalInstaller({ docsDirectory = docs, fetcher = fetch } = {}) {
  const catalog = validateDownloads(JSON.parse(await readFile(path.join(docsDirectory, 'downloads', 'releases.json'), 'utf8')));
  const destination = path.join(docsDirectory, 'downloads', LATEST_INSTALLER);
  const details = await lstat(destination).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (details && (!details.isFile() || details.nlink !== 1)) throw new Error('Local installer must be a regular, unlinked file');
  if (details) {
    try {
      await verifyInstaller(destination, catalog.releases.at(-1));
      return destination;
    } catch { /* Replace stale bytes only after a fully verified download. */ }
  }
  await downloadInstaller(catalog.releases.at(-1), destination, fetcher);
  return destination;
}

export async function preparePages(output, { docsDirectory = docs, fetcher = fetch, baseUrl = process.env.PAGES_BASE_URL } = {}) {
  const catalog = validateDownloads(JSON.parse(await readFile(path.join(docsDirectory, 'downloads', 'releases.json'), 'utf8')));
  if (process.env.GITHUB_ACTIONS === 'true' && !baseUrl) throw new Error('Pages workflow must supply its configured base URL');
  if (baseUrl) {
    const previous = await readDeployedDownloads(baseUrl, fetcher);
    if (previous) assertDownloadContinuity(previous, catalog);
    else if (catalog.latest !== '0.4.0' || catalog.releases.length !== 1) {
      throw new Error('Deploy the initial 0.4.0 downloads registry before publishing a newer release');
    }
  }
  const downloads = catalog.releases.filter(entry => entry.destination);
  const managed = downloadFiles(catalog);
  const names = await readdir(path.join(docsDirectory, 'downloads'));
  if (names.some(name => !['index.html', 'latest.json', 'releases.json', LATEST_INSTALLER].includes(name))) {
    throw new Error('docs/downloads may contain only managed landing/metadata files and the local latest installer');
  }
  for (const [file, content] of Object.entries(managed)) {
    const sourceFile = path.join(docsDirectory, ...file.slice('docs/'.length).split('/'));
    if ((await readFile(sourceFile, 'utf8')).replaceAll('\r\n', '\n') !== content) {
      throw new Error(`Managed downloads file differs from its pinned registry: ${file}`);
    }
  }
  const localAlias = path.join(docsDirectory, 'downloads', LATEST_INSTALLER);
  const expectedSize = pagesBudget(catalog, await siteSize(docsDirectory, localAlias));
  // Require a new directory, never delete an existing tree or stage inside docs.
  const resolved = path.resolve(output);
  const stage = path.join(await realpath(path.dirname(resolved)), path.basename(resolved));
  const source = await realpath(docsDirectory);
  const relative = path.relative(source, stage);
  if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('Pages output must be outside docs');
  }
  await mkdir(stage);
  await copyDocs(source, stage, localAlias);
  const latest = catalog.releases.at(-1);
  for (const entry of downloads) {
    const destination = path.join(stage, ...entry.destination.split('/'));
    await mkdir(path.dirname(destination), { recursive: true });
    await downloadInstaller(entry, destination, fetcher);
  }
  const alias = path.join(stage, 'downloads', LATEST_INSTALLER);
  if (latest.destination) {
    await copyFile(path.join(stage, ...latest.destination.split('/')), alias, constants.COPYFILE_EXCL);
  } else {
    await downloadInstaller(latest, alias, fetcher);
  }
  await verifyInstaller(alias, latest);
  const bytes = await siteSize(stage);
  if (bytes !== expectedSize || bytes > MAX_SITE_BYTES) throw new Error('Pages staging size mismatch');
  console.log(`Pages staging ready: ${stage} (${bytes} bytes, no links)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !args[0]) {
    console.error('Usage: node scripts/prepare-pages.mjs <new-output-directory> | --sync-local-installer');
    process.exitCode = 1;
  } else {
    await (args[0] === '--sync-local-installer' ? syncLocalInstaller() : preparePages(args[0])).catch(error => {
      console.error(`Pages preparation failed: ${error.message}`);
      process.exitCode = 1;
    });
  }
}
