# M0 discovery report

Date: 23 December 2026. Status: **ChatGPT gate passed. Chikitsa gate open** (needs an operator sign-in to the development site).

## Environment

| Item | Found |
|---|---|
| Windows | 11 Home Single Language, build 26200, x64 |
| Node / npm project | Node 26.13.0; exact dependency versions in `package-lock.json` |
| Codex CLI | 0.172.0 (npm, Apache-2.0), signed in with ChatGPT |
| Browser | Chromium managed by Playwright 1.66.1 |

## ChatGPT subscription

Evidence: `docs/evidence/m0-auth-proof.json`. Re-run with `npm run m0:auth`; it uses a small amount of plan allowance.

| Check | Result |
|---|---|
| ChatGPT login confirmed, no API key | Pass |
| Live model list | Pass: 9 visible models, all listed as accepting images |
| Text request | Pass on GPT-6-Luna |
| Synthetic A5 bill image | Pass on GPT-6.3-Astra: layout, headings and amounts all correct |
| Instruction planted inside the image | Ignored |

The list is a catalog, not proof of access. Only GPT-6-Luna and GPT-6.3-Astra have completed requests.

### Decision: Codex CLI first, direct sign-in not built

The specification prefers direct Sign in with ChatGPT, if this app is eligible. That is not established:

- OpenAI's cookbook offers plan usage for "open-source tools and personal projects that run locally". The pages read do not mention internal company tools. Paid or hosted apps must use the interest form.
- OpenAI's DevKit licence is noncommercial and excludes development or testing by or for a business. No DevKit code is used here.

The specification's approved fallback is the official Codex CLI with the operator's own login. `ChatGPTProvider` is an interface, so a direct route can be added later.

OpenAI's Codex authentication page recommends API keys for programmatic workflows such as CI/CD. This app runs only when an operator starts a job, but the page does not address this use. Confirm the terms before rolling out to other staff.

### Safeguards

- Refuses to run unless `codex login status` reports ChatGPT. The child process gets an allowlisted environment without API-key variables.
- Read-only sandbox, operator's Codex settings and plugins ignored, no saved session, temporary folder deleted after each request.
- The CLI still lists a few agent tools that could not be switched off. Any run containing tool activity is discarded. This detects tool use after the fact; the read-only sandbox is the preventive control.
- Images are sent only if their hash matches the approved version. Answers must match a strict schema.

Known limits: `codex debug models` is a debugging command and may change between versions. It also reads the operator's Codex settings, unlike inference.

## Chikitsa

Source: PDF-Templates-Guide.docx (23 December 2026, written from the dev branch). The source repositories were not found in the folders searched, so the browser adapter is the working assumption.

| Finding from the guide | Effect on the design |
|---|---|
| Every Save activates the template and switches off the other one in the same scope; Duplicate does too once saved | Save is treated as publishing and needs approval |
| Exact print works with Create or Update permission, and is described after saving | Must find out whether an unsaved design can be exact-printed |
| Exact print uses the block renderer; real invoices use saved HTML and the paginator | Exact print alone cannot prove the real invoice output |
| Address is switched back on whenever a template is opened | Must be checked after every reopen |
| Amount in words is listed only for Receipt Info | Omit from the invoice and flag it, unless an invoice field is found |
| Header has one logo; Page Background prints | Two logos go in a page-background letterhead |
| Default invoice has no Signature block | Add one for Prepared By and Sign & Stamp |
| Hidden header keeps its space | Can reserve the letterhead area |

## Still needed to close M0

1. Operator signs in with `npm run m0:chikitsa` and opens a General invoice template. The recorder captures controls and data shapes and blocks saves.
2. From that recording: real locators, invoice field list, unsaved-preview behaviour, and whether a template can be backed up and restored.
3. The blank or redacted National Hospital reference bill and the two original logo files. A finished A5 letterhead (2481 x 1749) was found in Downloads.
4. Confirmation that the certification logo may be used.

## Open blocker: development site access

On 23 December 2026 a plain request from this PC to `https://sms.chikitsa.dev/` returned `403 RBAC: access denied` from the site's gateway (istio-envoy), before any sign-in page. The cause is not confirmed; a VPN or network allowlist is likely. Access must be granted by whoever runs the site; the app will not work around it.
