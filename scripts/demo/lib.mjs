// Shared by record.mjs and og.mjs: arguments, static server, Playwright lookup, page checks.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { validateDemoData } from './capture-helpers.mjs';

export const KIT_DIR = path.dirname(fileURLToPath(import.meta.url));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export function readArgs(usage, extra = {}) {
  let values;
  try {
    ({ values } = parseArgs({ options: { data: { type: 'string' }, out: { type: 'string' }, ...extra } }));
  } catch (error) {
    console.error(`${error.message}\nUsage: ${usage}`);
    process.exit(2);
  }
  if (!values.data || (!values.out && !values.estimate)) {
    console.error(`Usage: ${usage}`);
    process.exit(2);
  }
  return values;
}

export async function loadData(file) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  validateDemoData(data);
  return data;
}

/** Serve the kit folder on 127.0.0.1, with /demo-data.json taken from memory. */
export async function startServer(data) {
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    const name = pathname.slice(1);
    const type = TYPES[path.extname(name)];
    // Every file the pages need is directly in this folder, so no other path is served.
    if (!type || !/^[\w.-]+$/.test(name)) return response.writeHead(404).end();
    try {
      const body = name === 'demo-data.json' ? JSON.stringify(data) : await readFile(path.join(KIT_DIR, name));
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Playwright from PLAYWRIGHT_DIR if set, otherwise from the nearest node_modules. */
export function loadPlaywright() {
  const base = process.env.PLAYWRIGHT_DIR ? path.resolve(process.env.PLAYWRIGHT_DIR) : KIT_DIR;
  try {
    return createRequire(path.join(base, 'noop.js'))('playwright');
  } catch (error) {
    throw new Error(
      `Playwright not found from ${base}. Run "npm install" and "npx playwright install chromium" in ${KIT_DIR}, or set PLAYWRIGHT_DIR.`,
      { cause: error },
    );
  }
}

/** Open a page, forward its warnings, and wait until window[flag] is true. */
export async function openAndWait(page, url, flag, timeout) {
  page.on('console', (message) => {
    if (['warning', 'error'].includes(message.type())) console.error(`page ${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
  await page.goto(url);
  await page.waitForFunction((name) => window[name] || window.__demoError, flag, { timeout, polling: 100 });
  const failure = await page.evaluate(() => window.__demoError);
  if (failure) throw new Error(`Page failed: ${failure}`);
}
