import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeLetterhead } from '../../packages/assets/src/letterhead.ts';
import { inspectPdf, rasterizePage, type PdfPageInfo } from '../../packages/assets/src/pdf.ts';
import { compile } from '../../packages/compiler/src/compile.ts';
import { defaultTemplate, type Template } from '../../packages/native/src/index.ts';
import { crossFixtureLeaks, runChecks, type CheckResult } from '../../packages/preview/src/checks.ts';
import { LocalRenderer } from '../../packages/preview/src/local-render.ts';
import { OPD_BILL_PLAN } from '../../fixtures/plans/opd-bill-plan.ts';
import { syntheticInvoice } from '../../fixtures/synthetic/invoice-data.ts';

const renderer = new LocalRenderer();
const status = (r: CheckResult[]) => Object.fromEntries(r.map((x) => [x.id, x.status]));
let candidate: Template;
const print = async (t: Template, data: Record<string, any>) => {
  const { pdf } = await renderer.render(t, data);
  return { pdf, pages: await inspectPdf(pdf), firstPage: { png: (await rasterizePage(pdf, 0, 100)).png, dpi: 100 } };
};

beforeAll(async () => {
  const logo = (c: string) => sharp({ create: { width: 200, height: 200, channels: 4, background: '#fff' } })
    .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect x="20" y="20" width="160" height="160" fill="${c}"/></svg>`) }]).png().toBuffer();
  const lh = await composeLetterhead({
    pageMm: { width: 210, height: 148 }, marginsMm: { top: 5, right: 5, bottom: 5, left: 5 }, bandHeightMm: 26,
    leftLogo: await logo('#1b78b8'), rightLogo: await logo('#0b7a3b'), name: 'Sample Test Hospital', lines: ['1 Example Road, Testville'],
  });
  candidate = compile(defaultTemplate('invoice'), OPD_BILL_PLAN, { letterhead: lh }).candidate;
}, 60_000);
afterAll(() => renderer.close());

describe('local preview and print checks', () => {
  it('passes every check for the §10 OPD bill with invoice A', async () => {
    const { data } = syntheticInvoice('A');
    const p = await print(candidate, data);
    const r = await runChecks({ template: candidate, data, pages: p.pages, firstPage: p.firstPage, letterheadHeightMm: 26, compact: true });
    expect(r.filter((x) => x.status !== 'pass')).toEqual([]);
    expect(status(r)).toMatchObject({ 'page-size': 'pass', 'bound-values': 'pass', 'rows:billing_table': 'pass', 'letterhead-printed': 'pass' });
  }, 60_000);

  it('proves values are dynamic: invoice B shows none of invoice A', async () => {
    const a = syntheticInvoice('A').data;
    const b = syntheticInvoice('B').data;
    const p = await print(candidate, b);
    expect(crossFixtureLeaks(p.pages, a, b).status).toBe('pass');
    // And the check really detects a value baked into the template:
    const baked = structuredClone(candidate);
    const title = baked.blocks.header!.children!.flatMap((c) => c.children ?? []).find((c) => c.id.endsWith('__doc-type'))!;
    title.content = 'OPD Bill TEST PATIENT ALPHA';
    expect(crossFixtureLeaks((await print(baked, b)).pages, a, b)).toMatchObject({ status: 'fail', evidence: ['TEST PATIENT ALPHA'] });
  }, 60_000);

  it('catches lost rows and collisions on a long invoice the local preview cannot paginate', async () => {
    const { data } = syntheticInvoice('LONG');
    const p = await print(candidate, data);
    const r = status(await runChecks({ template: candidate, data, pages: p.pages }));
    expect(r['rows:billing_table']).toBe('fail');
  }, 60_000);

  it('catches a missing letterhead, a wrong page size and raw placeholders', async () => {
    const { data } = syntheticInvoice('A');
    const noBg = { ...structuredClone(candidate), backgroundUrl: '' };
    const p = await print(noBg, data);
    expect(status(await runChecks({ template: candidate, data, pages: p.pages, firstPage: p.firstPage, letterheadHeightMm: 26 }))['letterhead-printed']).toBe('fail');
    const a4 = { ...structuredClone(candidate), pageLayout: { ...candidate.pageLayout, size: 'A4' as const } };
    expect(status(await runChecks({ template: a4, data, pages: p.pages }))['page-size']).toBe('fail');
    const broken: PdfPageInfo[] = [{ ...p.pages[0]!, text: [...p.pages[0]!.text, { str: '{{patient.uhid}}', xMm: 10, yMm: 60, wMm: 20, hMm: 3 }] }];
    expect(status(await runChecks({ template: candidate, data, pages: broken }))['no-raw-values']).toBe('fail');
  }, 60_000);
});
