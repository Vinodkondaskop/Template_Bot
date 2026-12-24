import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';
import { safeUrl, shapeOf, shouldBlock } from '../../packages/adapters/src/discovery/guard.ts';
import { attachRecorder } from '../../packages/adapters/src/discovery/recorder.ts';

const area = 'https://x.dev/dashboard/masters/printables/templates/7/edit';

it('blocks writes in the template area and template writes anywhere', () => {
  const block = (method: string, url: string, pageUrl: string) => shouldBlock({ method, url, pageUrl });
  expect(block('PUT', 'https://api.x.dev/pdf-templates/7', 'https://x.dev/home')).toBe(true);
  expect(block('POST', 'https://api.x.dev/upload', area)).toBe(true);
  expect(block('GET', 'https://api.x.dev/pdf-templates/7', area)).toBe(false);
  expect(block('POST', 'https://api.x.dev/auth/refresh', area)).toBe(false);
  expect(block('POST', 'https://api.x.dev/login', 'https://x.dev/login')).toBe(false);
});

it('keeps no values', () => {
  expect(shapeOf({ name: 'Asha', rows: [{ n: 1 }, { n: 2 }] })).toEqual({ name: 'string', rows: [{ n: 'number' }] });
  expect(safeUrl('https://x.dev/t/123/edit?token=abc')).toBe('https://x.dev/t/:id/edit?token');
});

it('stops a real save from a real browser, and still records the screen', async () => {
  const writes: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET') writes.push(`${req.method} ${req.url}`);
    if (req.url?.startsWith('/api')) { res.setHeader('content-type', 'application/json'); return res.end('{"name":"PRIVATE-VALUE"}'); }
    res.setHeader('content-type', 'text/html');
    res.end(`<button onclick="for (const u of ['/api/pdf-templates/1','/api/upload']) fetch(u,{method:'POST',body:'{}'}).catch(()=>{})">Save Template</button>
      <script>fetch('/api/pdf-templates/1')</script>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'cta-rec-'));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const recorder = await attachRecorder(context, { origin, outDir });
    const page = await context.newPage();
    await page.goto(`${origin}/dashboard/masters/printables/templates/1/edit`);
    await page.getByRole('button', { name: 'Save Template' }).click();
    await expect.poll(() => recorder.summary.blocked).toBe(2);
    await expect.poll(() => recorder.summary.captures, { timeout: 8000 }).toBeGreaterThan(0);
    await expect.poll(() => recorder.summary.responses).toBeGreaterThan(0);
    await recorder.stop();
    expect(writes).toEqual([]);
    expect(readdirSync(outDir)).toContain('001.controls.json');
    expect(readFileSync(path.join(outDir, 'network.jsonl'), 'utf8')).not.toContain('PRIVATE-VALUE');
  } finally {
    await browser.close();
    server.close();
  }
}, 30_000);
