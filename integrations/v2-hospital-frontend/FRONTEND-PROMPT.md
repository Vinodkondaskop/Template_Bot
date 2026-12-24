Add a "Template Agent bridge" to V2-Hospital-Frontend (branch: dev).

## Context

The Chikitsa Template Agent is a desktop app. It builds PDF templates from a hospital's sample bill and saves them to Chikitsa.

It opens the Chikitsa site in its own browser window, and the operator signs in there normally (password + MFA). The app never sees credentials, cookies or tokens.

To read and save templates, it needs a small API inside the signed-in page, the "bridge". The bridge uses the page's own `apiClient`, so login, CSRF and request encryption stay exactly as they are. No backend change is needed.

A ready patch is attached: `template-agent-bridge.patch`, made against origin/dev @ 7d4b73fe.

- First try: `git apply --check template-agent-bridge.patch`, then `git apply template-agent-bridge.patch`.
- If it does not apply (the code has moved on), implement it from the spec below. The patch is the reference implementation.

## Changes

1. **New file:** `src/app/dashboard/masters/printables/templates/agent-bridge/template-agent-bridge.tsx`
   - A `"use client"` component `TemplateAgentBridge` that renders nothing.
   - In a `useEffect`, it installs a frozen object on `window.__chikitsaTemplateAgent` and removes it on unmount.
2. **`src/app/dashboard/layout.tsx`:** import it and render `<TemplateAgentBridge />` next to `<ReportDownloadsRunner />`, inside the authenticated layout.
3. **Feature flag:** do nothing unless `getEnvValue("NEXT_PUBLIC_TEMPLATE_AGENT_BRIDGE") === "true"`.

## Bridge contract (version 1; must match exactly)

```ts
window.__chikitsaTemplateAgent = {
  version: 1,
  session(): Promise<{
    user: { displayName: string };                       // first + last name, else username
    facility: { id: string; name: string };              // useAuth().hospital.id / hospital_name
    environment: 'development' | 'staging' | 'production'; // from NEXT_PUBLIC_FRONTEND_DEPLOYMENT_ENV
    permissions: { view: boolean; create: boolean; update: boolean; status: boolean; preview: boolean };
    previewEngine: 'pdf-service';
  }>,
  facilityProfile(): Promise<{
    name: string;                                        // hospital_name
    addressLines: string[];                              // address_line_1, address_line_2, "City, State Pincode"
    contactLine: string | null;                          // "Ph: <primary phone> · <primary email>"
    logo: string | null;                                 // logo as data:image URL (logo_base64, or logo_url fetched in-page), else null
    accreditations: { name: string; logo: string | null; validTill: string | null }[]; // only valid today, max 4
  }>,
  listTemplates(type: string): Promise<BridgeRecord[]>,  // GET master/pdf-templates?type=&page=&limit=100, all pages
  getTemplate(id: string): Promise<{ record: BridgeRecord; template: unknown }>, // GET master/pdf-templates/:id, template = extractTemplateFromHtml(htmlTemplate) (+ id, service_id), else the raw row
  renderPreview(template: Template, data: Record<string, any>): Promise<string>, // base64 PDF; never saves
  save(req: { id: string | null; template: Template; expectedUpdatedAt: string | null; idempotencyKey: string }): Promise<{ id: string }>,
  setActive(id: string, active: boolean): Promise<void>, // PATCH master/pdf-templates/:id/toggle-active { is_active }
};
type BridgeRecord = { id: string; name: string; type: string; bill_type: string | null; service_id: string | null; is_active: boolean; updated_at: string };
```

Errors are thrown as plain objects `{ code, message }`. Codes:

| HTTP status | code |
|---|---|
| 401 | `AUTH` |
| 403 | `PERMISSION` |
| 404 | `NOT_FOUND` |
| 409 | `DUPLICATE_NAME` |
| 400 / 422 | `INVALID` |
| other | `FAILED` |

`CONFLICT` is used for the concurrency check below. Never put request data in error messages.

## Required behaviour

- **Session:** facility sessions only. Use `useAuth()` through a ref so methods always see the current session.
  - Not authenticated: `AUTH`.
  - `principal !== "facility"` or no hospital: `PERMISSION`.
- **Permissions:** `hasAction("/dashboard/masters/printables/templates", action, sections, ENABLE_RBAC)` for `create` / `update` / `status`.
  - `view` = `read` or `view`, or any write action. Please confirm these action names against the backend RBAC config.
  - `save` needs `update` (id given) or `create` (id null). `setActive` needs `status`.
- **Migrations:** before preview and save, run the editor's migration chain on the incoming template, on a deep copy:
  `migrateToV3(ensureHeaderTaxFields(ensurePatientInfoAddressField(normalizeBlockIds(t))))`
- **renderPreview:**
  - Merge facility identity into `data.hospital` exactly like `components/print-preview.tsx`: name, logo_url, address lines 1–2.
  - POST `buildPdfRenderRequest(migrated, merged, "render")` to `master/pdf-templates/render-preview` with `responseType: "arraybuffer"`.
  - Return base64.
- **save:**
  - If the `idempotencyKey` was already saved in this tab (`sessionStorage` key `chikitsa_template_agent_saves`), return the stored id and do not save again.
  - For an update, first GET the row and throw `CONFLICT` if `updated_at !== expectedUpdatedAt`.
  - Build the payload exactly like `buildSavePayload` in `components/template-editor.tsx`:
    - `{ name, type, mode, htmlTemplate: templateToHtml(t), dynamic_fields: extractDynamicFields(t) }`
    - plus `service_id` for investigation_report
    - plus `bill_type` (including null) for invoice / receipt.
  - PATCH `master/pdf-templates/:id` or POST `master/pdf-templates`.
  - Return the id (POST: `resp.data.data.id` or `resp.data.id`) and record the idempotency key.
- **Logos:** fetch logos in-page (`credentials: "omit"`), accept only `image/*` under 2 MB, and convert to a data URL. On any failure return null; do not throw.
- **Do not:** expose `apiClient` itself, add new endpoints, log template contents, or install the bridge outside the authenticated dashboard.

## Done when

- `tsc` and lint pass. With the flag off, nothing changes.
- With `NEXT_PUBLIC_TEMPLATE_AGENT_BRIDGE=true` on a dev/test deployment:
  - In the browser console of a signed-in facility user, `await window.__chikitsaTemplateAgent.session()` returns the user, facility and permissions.
  - `await window.__chikitsaTemplateAgent.listTemplates("invoice")` lists invoice templates.
- Deploy to development **and** production with the flag on, and tell us one development facility address and one live facility address for testing.
- Development first: if anything is wrong there, it should be fixed before the production flag is switched on.
