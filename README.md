# Chikitsa Template Agent

A Windows desktop app that turns a hospital's sample bill into a native Chikitsa PDF template in the same format. It uses the operator's own ChatGPT subscription (GPT Astra) through OpenAI's official Codex CLI. No API key is used, and no hospital password is ever seen by the app.

The flow: choose site, document and template → upload the sample (patient data covered) → header and paper → ChatGPT plan (with a self-check) → exact preview → approve → save once, verify, roll back if needed.

- Operator and tester guide: [TESTING-GUIDE.md](TESTING-GUIDE.md)
- Chikitsa frontend change it needs: [integrations/v2-hospital-frontend](integrations/v2-hospital-frontend/README.md)
- Full specification: [Chikitsa-Template-Agent-Build-Specification.md](Chikitsa-Template-Agent-Build-Specification.md)

## Requirements

- Windows 10/11 x64
- Node.js **22.18 or later** (developed on Node 24)
- Microsoft Edge (preinstalled on Windows) or Playwright's Chromium
- For ChatGPT mode: the Codex CLI, signed in with ChatGPT
  ```powershell
  npm install -g @openai/codex
  ```
  Then sign in once. You can also use the **Sign in** button in the app's Settings.
  ```powershell
  codex login
  ```

## Start the project

```powershell
git clone https://github.com/Vinodkondaskop/Template_Bot.git
cd Template_Bot
npm ci
npx playwright install chromium   # optional: without it, the app uses Microsoft Edge
npm run native:sync -- C:\path\to\V2-Hospital-Frontend   # once, see below
npm run app                       # builds the app and opens it
```

`packages/native/generated` holds Chikitsa's own template code, bundled from the private V2-Hospital-Frontend repo, so it is **not in this repository**. Generate it once from a local checkout of that repo, with its packages installed (`npm ci` or `pnpm install` there). The app and the typecheck need it.

The app opens in **Offline demo + Built-in simulation** mode. This runs the whole flow with no ChatGPT and no Chikitsa account. Switch modes in **Settings** (gear icon, top right):

| Setting | Options |
|---|---|
| AI planning | **Offline demo** (fixed sample plan) · **ChatGPT** (real planning; needs Codex signed in) |
| Chikitsa | **Built-in simulation** · **Chikitsa website**: the mock sites, or a real site you add (development, staging or live) |

### Mock Chikitsa website (login + MFA)

Choose **Chikitsa website → Sunrise Multispeciality Hospital · mock site** and press **Connect**. A Chikitsa window opens. Sign in with:

- username `tester`
- password `Test@1234`
- the 6-digit MFA code shown on the page

The mock site starts automatically on port 4600. To run it on its own:

```powershell
node apps/mock-chikitsa/server.ts
```

### Real Chikitsa

A real site works only after the frontend team deploys the bridge (the patch file is shared privately, not kept in this repository) with `NEXT_PUBLIC_TEMPLATE_AGENT_BRIDGE=true`. See [integrations/v2-hospital-frontend](integrations/v2-hospital-frontend/README.md).

Add the site in **Settings → Add site**. Live (production) sites need an extra confirmation when added and before every save.

## Scripts

| Command | What it does |
|---|---|
| `npm run app` | Build and start the desktop app |
| `npm run app:build` | Build only, into `apps/desktop/dist` |
| `npm run dist` | Build the Windows installer and portable ZIP into `release/` |
| `npm run typecheck` | TypeScript check of the whole project |
| `npm test` | Unit and integration tests (vitest) |
| `npm run demo -- --yes` | Whole flow in the terminal (offline). Add `--chatgpt` to use ChatGPT |
| `npm run native:sync -- <path-to-V2-Hospital-Frontend>` | Regenerate `packages/native/generated` from the Chikitsa frontend |

## Project layout

```
apps/
  desktop/          Electron app: main (service, IPC), preload, renderer (React UI)
  mock-chikitsa/    Local mock Chikitsa site (login + MFA + bridge) for testing
packages/
  contracts/        Shared types: plan, job states, adapter, bridge contract
  native/           Chikitsa's own template code, bundled (generated/) + typed wrapper
  template-catalog/ What each document type supports
  planner/          ChatGPT prompt, plan validation/repair, self-check round
  providers/        Codex CLI provider, model routing (newest Astra first), offline fake
  compiler/         Plan → native template JSON
  assets/           PDF/image intake, patient-data covers, letterhead, auto-suggestions
  preview/          Local print and layout checks
  adapters/         Chikitsa access: browser window + bridge, and the simulation
  orchestrator/     Job state machine: backup, approve, save, verify, rollback
integrations/
  v2-hospital-frontend/  Bridge patch for the Chikitsa frontend
scripts/            Desktop build, native sync, terminal demo
tests/              vitest suites
```

## Where data is kept

App data (settings, jobs, backups, the Chikitsa window profile) is kept in `%LOCALAPPDATA%\VigorusAI\ChikitsaTemplateAgent`. Override it with the `CHIKITSA_AGENT_DATA` environment variable. Nothing from there is committed.

## Safety rules (short)

- No hospital password, cookie or token is read or stored. The operator signs in inside the Chikitsa window.
- Only the covered sample image and invented test prints are sent to ChatGPT.
- Nothing is saved without approval. Every save backs up the previous version and is then verified. Rollback is always available.
- A save that may or may not have happened is never retried blindly. It is resolved by reading the template back.
