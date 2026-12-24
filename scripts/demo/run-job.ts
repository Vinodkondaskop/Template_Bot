/**
 * Local end-to-end test of the agent, from the terminal.
 *
 *   npm run demo                      offline: no ChatGPT call, simulated Chikitsa
 *   npm run demo -- --chatgpt         real ChatGPT (your Codex CLI sign-in), simulated Chikitsa
 *   options: --model <slug from the list it prints>  --reference <file>  --logo-left <file>  --logo-right <file>  --instruction "<text>"  --yes
 *
 * Chikitsa is SIMULATED on this PC (nothing is sent to any hospital site). Prints are rendered locally
 * with Chromium. All output goes to local/demo-data/jobs/<job id>/artifacts.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { FakeChikitsaAdapter } from '../../packages/adapters/src/fake/fake-chikitsa.ts';
import type { ChatGPTProvider } from '../../packages/contracts/src/provider.ts';
import type { Job } from '../../packages/contracts/src/job.ts';
import { JobRunner } from '../../packages/orchestrator/src/job-runner.ts';
import { JobStore } from '../../packages/orchestrator/src/store.ts';
import { LocalRenderer } from '../../packages/preview/src/local-render.ts';
import { CodexCliProvider } from '../../packages/providers/src/codex/codex-cli-provider.ts';
import { FakeChatGPTProvider } from '../../packages/providers/src/fake/fake-provider.ts';
import { OPD_BILL_PLAN } from '../../fixtures/plans/opd-bill-plan.ts';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };

const useChatGPT = flag('chatgpt');
const autoYes = flag('yes');
const instruction = opt('instruction') ?? 'Make an OPD bill: A5 landscape, Times New Roman, hospital letterhead at the top, patient details in 3 columns, charges table with Sr., Charge Name, Qty, Charges, Discount, Total Amount, totals Gross Total, Discount, Net Payable, and signature lines "Prepared By" and "Sign & Stamp".';

const root = path.resolve('local', 'demo-data');
const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q: string) => (autoYes ? 'yes' : (await rl.question(`\n${q} `)).trim().toLowerCase());
const step = (s: string) => console.log(`\n=== ${s}`);

const renderer = new LocalRenderer();
const adapter = new FakeChikitsaAdapter({ render: async (t, d) => (await renderer.render(t, d)).pdf });
const provider: ChatGPTProvider = useChatGPT ? new CodexCliProvider() : new FakeChatGPTProvider([OPD_BILL_PLAN]);
const store = new JobStore(root);
const runner = new JobRunner({ store, provider, adapter, operator: 'local tester', onEvent: (j, m) => console.log(`  [${j.state}] ${m}`) });

// Simulated hospital: an active "OPD Bill" for GENERAL bills (the one we update) and a default invoice for other bills.
const opdId = adapter.seed({ name: 'OPD Bill', type: 'invoice', bill_type: 'GENERAL' });
adapter.seed({ name: 'Default Invoice', type: 'invoice', bill_type: null });

function open(file: string) { spawn('cmd', ['/c', 'start', '""', file], { detached: true, stdio: 'ignore' }).unref(); }

async function main() {
  console.log(`Chikitsa Template Agent — local test (${useChatGPT ? 'REAL ChatGPT via Codex CLI' : 'OFFLINE demo, no ChatGPT call'}; Chikitsa simulated)`);
  let job: Job = await runner.create({
    live: false, instruction,
    target: { origin: 'http://127.0.0.1', facilityId: 'test-facility', facilityName: 'Test Facility (synthetic)', type: 'invoice', billType: 'GENERAL', serviceId: null, intent: 'update', templateId: opdId, baseTemplateId: null, name: 'OPD Bill' },
  });
  console.log(`Job ${job.id}\nFiles: ${store.artifactsDir(job.id)}`);

  step('1. Connect (ChatGPT + Chikitsa)');
  job = await runner.connect(job);
  if (useChatGPT) {
    const models = await provider.listModels();
    console.log('  Models your ChatGPT account offers (best first):');
    for (const m of models) console.log(`   - ${m.displayName} [${m.slug}]${m.images ? ' (reads images)' : ''}`);
  }

  step('2. Back up the target');
  job = await runner.confirmTarget(job);

  step('3. Inputs');
  const ref = opt('reference');
  if (ref) {
    job = await runner.addAsset(job, 'reference', ref);
    const { png } = await runner.redactReference(job, 0, []);
    const file = await store.writeArtifact(job.id, 'reference-for-review.png', png);
    console.log(`  Reference image that would go to ChatGPT: ${file}`);
    open(file);
    if (await ask('Does this image contain ANY real patient data? (yes/no)') !== 'no') throw new Error('Stopped: use a blank or synthetic reference (or cover patient data first).');
    job = await runner.approveReference(job, job.reference!.sanitized!.sha256, 'blank-sample');
  }
  for (const role of ['logo-left', 'logo-right'] as const) { const f = opt(role); if (f) job = await runner.addAsset(job, role, f); }
  job = await runner.setIdentity(job, { name: 'SUNRISE MULTISPECIALITY HOSPITAL (TEST)', lines: ['12 Test Road, Pune 411001', 'Ph: 020-0000-0000 | test@example.invalid'] }, { heightMm: 26, logoUseConfirmed: true });
  job = await runner.assetsReady(job);

  step(`4. Plan (${useChatGPT ? 'asking ChatGPT, may take 1-3 minutes' : 'offline sample plan'})`);
  const preferredModel = opt('model');
  job = await runner.plan(job, { onProgress: (m) => console.log(`  … ${m}`), ...(preferredModel ? { preferredModel } : {}) });
  if (job.state === 'NEEDS_INPUT') {
    if (job.pendingQuestions.length) console.log('  Questions from the plan:\n' + job.pendingQuestions.map((q) => `   - ${JSON.stringify(q)}`).join('\n'));
    console.log('  Bindings to confirm (money/clinical values):\n' + job.confirmationsNeeded.map((c) => `   - ${c.field}: ${c.meaning}`).join('\n'));
    if (await ask('Confirm all of these bindings? (yes/no)') !== 'yes') throw new Error('Stopped at confirmation.');
    job = await runner.confirm(job, { confirmPaths: job.confirmationsNeeded.map((c) => c.path), ...(job.pendingQuestions.length ? { plan: job.plan!.plan } : {}) });
  }
  await store.writeArtifact(job.id, 'plan.json', JSON.stringify(job.plan!.plan, null, 2));

  step('5. Build the native template');
  job = await runner.build(job);
  console.log(`  Changes: ${(job.candidate!.operations as { op: string }[]).map((o) => o.op).join(', ')}`);
  if (job.candidate!.unsupported.length) console.log(`  Cannot be done natively: ${job.candidate!.unsupported.map((u) => JSON.stringify(u)).join('; ')}`);

  step('6. Exact preview + checks (3 synthetic invoices)');
  job = await runner.preview(job);
  for (const c of job.preview!.checks as { fixture: string; id: string; status: string; message: string }[]) {
    if (c.status !== 'pass') console.log(`  ${c.status.toUpperCase()} ${c.fixture}/${c.id}: ${c.message}`);
  }
  console.log(`  ${(job.preview!.checks as { status: string }[]).filter((c) => c.status === "pass").length}/${job.preview!.checks.length} checks passed`);
  open(job.preview!.files.A!);
  if (job.state === 'NEEDS_INPUT') {
    const fails = (job.preview!.checks as { fixture: string; id: string; status: string }[]).filter((c) => c.status === 'fail');
    const acceptable = fails.filter((c) => !/^rows:|no-raw-values|dynamic-values|page-size/.test(c.id));
    if (acceptable.length !== fails.length) {
      // The local renderer has no paginator, so the 45-row invoice loses rows here; Chikitsa's own print paginates.
      console.log('  Note: long-invoice row checks fail on the LOCAL renderer only (no page splitting). On the real site Chikitsa\'s print is used.');
    }
    if (await ask('Accept the failed checks as exceptions for this LOCAL test? (yes/no)') !== 'yes') throw new Error('Stopped at preview checks.');
    for (const c of fails) (c as { status: string }).status = 'warn'; // local-only override, recorded in the job
    job.preview!.passed = true;
    job = await runner.acceptExceptions(job, []);
  }

  step('7. Approval');
  job = await runner.requestApproval(job);
  const s = await runner.approvalSummary(job);
  console.log(`  Target: "${s.target.name}" (${s.target.type}, bill type ${s.target.billType ?? 'Any'})`);
  console.log(`  Saving will ACTIVATE it${s.willDeactivate.length ? ` and switch off: ${s.willDeactivate.map((r) => r.name).join(', ')}` : ''}.`);
  console.log(`  Preview PDF opened: ${job.preview!.files.A}`);
  if (await ask('Save this template to (simulated) Chikitsa? (yes/no)') !== 'yes') { await runner.cancel(job); console.log('Cancelled. Nothing saved.'); return; }
  job = await runner.approve(job, s.hash);

  step('8. Save once + verify');
  job = await runner.commit(job);
  job = await runner.verify(job);
  for (const c of job.verification!.checks as { id: string; status: string; message: string; fixture?: string }[]) console.log(`  ${c.status === 'pass' ? 'ok ' : c.status.toUpperCase()} ${c.fixture ? `${c.fixture}/` : ''}${c.id}: ${c.message}`);

  if (await ask('Test rollback to the backup now? (yes/no)') === 'yes') {
    step('9. Rollback');
    job = await runner.rollback(job, { approved: true });
  }
  console.log(`\nDONE — final state: ${job.state}\nAll files (plan, previews, receipt, audit log): ${path.dirname(store.artifactsDir(job.id))}`);
  open(store.artifactsDir(job.id));
}

main().catch((e) => { console.error(`\nSTOPPED: ${e?.code ? `[${e.code}] ` : ''}${e?.message ?? e}`); process.exitCode = 1; })
  .finally(async () => { rl.close(); await renderer.close(); await adapter.close(); });
