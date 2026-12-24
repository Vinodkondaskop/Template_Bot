/** M0: the operator signs in and browses; this records the template editor and blocks every save. */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { attachRecorder } from '../../packages/adapters/src/discovery/recorder.ts';

const ALLOWED_ORIGINS = ['https://sms.chikitsa.dev']; // development only
const origin = process.argv[2] ?? ALLOWED_ORIGINS[0]!;
if (!ALLOWED_ORIGINS.includes(origin)) {
  console.error(`${origin} is not an approved development address.`);
  process.exit(1);
}
const base = path.join(process.env.LOCALAPPDATA!, 'VigorusAI', 'ChikitsaTemplateAgent');
const outDir = path.join(base, 'discovery', new Date().toISOString().replace(/[:.]/g, '-'));
const context = await chromium.launchPersistentContext(path.join(base, 'profiles', 'sms.chikitsa.dev'), {
  headless: false, viewport: null, serviceWorkers: 'block', acceptDownloads: false,
});
const recorder = await attachRecorder(context, { origin, outDir, onEvent: (m) => console.log(m) });
const closed = new Promise<void>((resolve) => context.on('close', () => resolve()));
await (context.pages()[0] ?? await context.newPage()).goto(origin).catch((e) => console.error('Could not open Chikitsa:', e.message));
console.log(`
1. Sign in to Chikitsa in the window that opened, and choose your TEST facility.
2. Open Masters > Printables > PDF Templates.
3. Open Edit on a General invoice template. Click through the Pages, Paper and Theme tabs.
4. Click the Header, Information, Billing Table and Footer blocks and their Content, Style and Layout tabs.
5. Close the browser window when finished.

Saving is blocked while this is running. If a save error appears, that is expected.`);
await closed;
await recorder.stop();
await writeFile(path.join(outDir, 'summary.json'), JSON.stringify({ origin, ...recorder.summary }, null, 2));
console.log(`\nRecorded ${recorder.summary.captures} screens, blocked ${recorder.summary.blocked} write requests.\nSaved to ${outDir}`);
