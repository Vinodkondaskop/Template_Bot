# Template Agent bridge for V2-Hospital-Frontend

The Chikitsa Template Agent desktop app reads and saves PDF templates through the signed-in Chikitsa page.
It does not use its own API client. This patch adds that page-side piece.

## What it changes

| File | Change |
|---|---|
| `src/app/dashboard/masters/printables/templates/agent-bridge/template-agent-bridge.tsx` | New. A component that installs `window.__chikitsaTemplateAgent` (contract version 1). |
| `src/app/dashboard/layout.tsx` | Mounts `<TemplateAgentBridge />` next to `<ReportDownloadsRunner />`. |

Nothing changes in the backend. The bridge calls only existing endpoints through the existing `apiClient`:

- `master/pdf-templates` (list, create)
- `master/pdf-templates/:id` (read, update)
- `master/pdf-templates/:id/toggle-active`
- `master/pdf-templates/render-preview`

Login, MFA, cookies, CSRF and request encryption stay exactly as they are.

## Turning it on

The bridge is **off by default**. Set this in the runtime `__ENV__` or the build environment:

```
NEXT_PUBLIC_TEMPLATE_AGENT_BRIDGE=true
```

Enable it on a development deployment first, then on production. The desktop app supports both. On live (production) sites it asks the operator for an extra live-hospital confirmation before every save.

## Applying the patch

Run this from the repository root, on a branch:

```
git apply --check template-agent-bridge.patch
git apply template-agent-bridge.patch
```

The patch was made against GitHub `origin/dev` @ `7d4b73fe` (24 Dec 2026). It applies cleanly there and type-checks with no errors in the changed files. On save and preview, the bridge runs the same template migrations as the editor (`normalizeBlockIds → ensurePatientInfoAddressField → ensureHeaderTaxFields → migrateToV3`), so designs from the desktop app are saved in the current schema.

## Behaviour and safety

- **Sessions:** works only for facility sessions, not chain sessions. The facility comes from the session (`useAuth().hospital`), never from the desktop app.
- **RBAC:** uses the same actions as the PDF Templates screen (`create`, `update`, `status`) on `/dashboard/masters/printables/templates`.
  - The `view` permission is `read` or `view`, or any write action. Please confirm these action names with the backend RBAC config.
- **Saving:**
  - Saves the same payload as the editor's `buildSavePayload`: `templateToHtml` + `extractDynamicFields` from this codebase, plus `bill_type` / `service_id`.
  - Before an update, it re-reads the row and refuses with `CONFLICT` if `updated_at` changed since the operator approved.
  - An idempotency key (kept in `sessionStorage`) makes sure a repeated call never saves twice.
- **Preview:**
  - Merges facility name, logo and address from the session, the same way `print-preview.tsx` does.
  - Then posts `buildPdfRenderRequest(...)` to `render-preview` and returns the PDF as base64.
- **Facility details:** `facilityProfile()` returns the name, address, primary phone/email, logo and valid accreditations. Logos are fetched in the page and returned as data URLs.
  - If the logo URLs do not allow cross-origin reads, logos come back as `null`. The operator then uploads them by hand.
- **Errors:** returned as `{ code, message }`, with code `AUTH`, `PERMISSION`, `NOT_FOUND`, `CONFLICT`, `DUPLICATE_NAME`, `INVALID` or `FAILED`.

The contract the bridge must follow is in `packages/contracts/src/bridge.ts` of the Template Agent repository.
The mock Chikitsa site (`apps/mock-chikitsa`) implements the same contract for local testing.
