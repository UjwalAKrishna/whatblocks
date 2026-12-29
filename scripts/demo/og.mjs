// Screenshot og.html to a 1280x640 PNG.
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { loadData, loadPlaywright, openAndWait, readArgs, startServer } from './lib.mjs';

async function main() {
  const args = readArgs('node og.mjs --data <demo-data.json> --out <file.png>');
  const data = await loadData(args.data);
  const target = path.resolve(args.out);
  await mkdir(path.dirname(target), { recursive: true });
  const { chromium } = loadPlaywright();
  const server = await startServer(data);
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
    await openAndWait(page, `${server.origin}/og.html`, '__ogReady', 15_000);
    await page.screenshot({ path: target });
  } finally {
    await browser?.close();
    server.close();
  }
  const { size } = await stat(target);
  console.log(`${path.basename(target)}: 1280x640, ${Math.round(size / 1000)} kB`);
}

main().catch((error) => {
  console.error(`og: ${error.message}`);
  process.exitCode = 1;
});
