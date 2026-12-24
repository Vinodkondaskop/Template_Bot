# Chikitsa Template Agent

Configures native Chikitsa PDF templates from a reference document, using the operator's own ChatGPT subscription. In development: milestone M0. There is no desktop app yet, and nothing here can save to Chikitsa.

Needs Windows x64, Node 22.18 or later, and the official Codex CLI signed in with ChatGPT (`codex login`). No API key is used.

```powershell
npm ci
npx playwright install chromium
npm run typecheck
npm test
npm run m0:auth       # live ChatGPT check; uses a little plan allowance
npm run m0:chikitsa   # opens Chikitsa for a read-only recording; saves are blocked
```

Recordings and the Chikitsa browser profile stay in `%LOCALAPPDATA%\VigorusAI\ChikitsaTemplateAgent`, outside this folder. Recordings include screenshots of the template screens, so do not share them unchecked.

See [the discovery report](docs/M0-discovery-report.md) for findings and open items.
