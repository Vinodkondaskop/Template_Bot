import { createHash } from 'node:crypto';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { inTemplateArea, safeUrl, shapeOf, shouldBlock } from './guard.ts';

export interface RecorderOptions { origin: string; outDir: string; maxCaptures?: number; onEvent?: (message: string) => void }

const isHttp = (url: string) => /^https?:/.test(url);

/** Lists controls so that real locators can be chosen from evidence instead of guessed. Input values are not read. */
const CONTROLS = `[...document.querySelectorAll('button,a[href],input,select,textarea,[role],[contenteditable=true]')]
  .filter(e => e.getClientRects().length).slice(0, 800).map(e => ({
    tag: e.tagName.toLowerCase(), role: e.getAttribute('role'), type: e.getAttribute('type'), id: e.id || null, name: e.getAttribute('name'),
    testid: e.getAttribute('data-testid'), aria: e.getAttribute('aria-label'), placeholder: e.getAttribute('placeholder'),
    accept: e.getAttribute('accept'), text: ['BUTTON', 'A'].includes(e.tagName) ? (e.textContent || '').trim().slice(0, 80) : null }))`;

/** Watches the operator browse the template area. It never clicks, types or navigates. */
export async function attachRecorder(context: BrowserContext, options: RecorderOptions) {
  const { origin, outDir, maxCaptures = 60, onEvent = () => {} } = options;
  await mkdir(outDir, { recursive: true });
  const seen = new Set<string>();
  const summary = { captures: 0, blocked: 0, responses: 0 };
  const log = (entry: object) => appendFile(path.join(outDir, 'network.jsonl'), `${JSON.stringify(entry)}\n`);

  await context.route('**/*', async (route) => {
    const request = route.request();
    let frameUrl = '';
    try { frameUrl = request.frame().page().url(); } catch { /* request without a page */ }
    // Without a known page, fall back to any open template page so the stricter rule applies.
    const pageUrl = frameUrl || context.pages().map((p) => p.url()).find(inTemplateArea) || '';
    if (isHttp(request.url()) && shouldBlock({ method: request.method(), url: request.url(), pageUrl })) {
      summary.blocked++;
      onEvent(`Blocked ${request.method()} ${safeUrl(request.url())} (read-only discovery)`);
      let body: unknown = null;
      try { body = shapeOf(request.postDataJSON()); } catch { /* not JSON */ }
      await log({ kind: 'blocked', method: request.method(), url: safeUrl(request.url()), body });
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });

  context.on('response', async (response) => {
    const request = response.request();
    if (!['xhr', 'fetch'].includes(request.resourceType()) || !/template/i.test(new URL(response.url()).pathname)) return;
    try {
      const body = /json/.test(response.headers()['content-type'] ?? '') ? shapeOf(await response.json()) : null;
      summary.responses++;
      await log({ kind: 'response', method: request.method(), status: response.status(), url: safeUrl(response.url()), body });
    } catch { /* page navigated away before the body was read */ }
  });

  const capture = async (page: Page) => {
    if (page.isClosed() || !inTemplateArea(page.url()) || new URL(page.url()).origin !== origin || summary.captures >= maxCaptures) return;
    try {
      const aria = await page.locator('body').ariaSnapshot();
      const hash = createHash('sha256').update(aria).digest('hex');
      if (seen.has(hash)) return;
      seen.add(hash);
      const name = String(++summary.captures).padStart(3, '0');
      await writeFile(path.join(outDir, `${name}.aria.yml`), `# ${safeUrl(page.url())}\n${aria}`);
      await writeFile(path.join(outDir, `${name}.controls.json`), JSON.stringify(await page.evaluate(CONTROLS), null, 1));
      await page.screenshot({ path: path.join(outDir, `${name}.png`) });
      onEvent(`Recorded screen ${name}`);
    } catch { /* page changed mid-capture; the next pass retries */ }
  };

  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      for (const page of context.pages()) await capture(page);
      await new Promise((r) => setTimeout(r, 1500));
    }
  })();
  return { summary, stop: async () => { stopped = true; await loop; } };
}
