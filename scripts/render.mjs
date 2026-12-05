import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { chromiumLaunchOptions } from './chromium-launch.mjs';

const defaultOutput = fileURLToPath(new URL('../../exports/', import.meta.url));
let running = false;

export async function renderRevision(origin, args, output = defaultOutput) {
  if (running) throw Error('An export is already running in this client');
  running = true;
  let browser, dest, complete = false, timer;
  try {
    try { browser = await chromium.launch({ ...chromiumLaunchOptions(), headless: true, timeout: 15_000 }); }
    catch (error) { throw Error('Could not launch Chromium for offline export. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH or CHROME_PATH, configure CINESCORE_BROWSER_CHANNEL, or install the Playwright Chromium browser.', { cause: error }); }
    const page = await browser.newPage({ acceptDownloads: true });
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(`${origin}/render.html`, { timeout: 15_000 });
    timer = setTimeout(() => void browser.close().catch(() => {}), 180_000);
    timer.unref();
    const download = page.waitForEvent('download', { timeout: 185_000 });
    const [file, filename] = await Promise.all([download, page.evaluate(async options => {
      const [{ Engine }, { renderProject }] = await Promise.all([import('/engine.js'), import('/render-project.js')]);
      const response = await fetch('/api/project');
      if (!response.ok) throw Error('Could not read the project');
      const { revision, project } = await response.json();
      if (revision !== options.revision) throw Error(`Revision conflict (current r${revision}). Read the project before retrying.`);
      const session = await fetch('/api/session');
      if (!session.ok) throw Error('Could not open a render session');
      const { token } = await session.json();
      const { blob, filename } = await renderProject({ ...options, project, engine: new Engine(), token });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      document.body.append(link);
      link.click();
      return filename;
    }, args)]);
    await mkdir(output, { recursive: true, mode: 0o700 });
    dest = await mkdtemp(join(output, `r${args.revision}-`));
    const path = join(dest, filename);
    await file.saveAs(path);
    complete = true;
    return { revision: args.revision, format: args.format, path };
  } finally {
    clearTimeout(timer);
    try { await browser?.close(); }
    finally {
      running = false;
      if (dest && !complete) await rm(dest, { recursive: true, force: true });
    }
  }
}
