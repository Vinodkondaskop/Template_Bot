# Chikitsa Template Agent

## Implementation specification for Antigravity

**Version 1.0 · 23 December 2026 · Vigorus AI / Chikitsa HIMS · Windows-first**

**Purpose:** Build a local, installable agent that uses the operator’s own authenticated ChatGPT subscription to understand a reference document and configure the corresponding native Chikitsa PDF template. This is a specification, not an implemented bot or authorization to publish live changes.

## 1. Master instruction for Antigravity

You are the engineering agent responsible for implementing, testing, packaging and documenting the Chikitsa Template Agent. Treat this entire document as the product requirements, architecture, security boundary, test plan and delivery checklist. Do not merely produce a prototype UI or a static PDF generator. The result must actually configure a native Chikitsa template that the application subsequently uses when printing real documents. Start on the product manager’s Windows machine and a permitted development facility. No production deployment until acceptance is complete.

Implement the solution in incremental working milestones. Before coding, inspect the existing repository if supplied, the actual PDF Templates Guide.docx, the installed Windows environment, the authorized Chikitsa template editor and official OpenAI integration documentation. Record verified versions, native template properties, permissions and limitations in a discovery report. Ask only for genuinely missing access, data bindings or business decisions; do not make up endpoints, template schemas, selectors, model identifiers or financial field semantics. If a requirement is blocked by an unavailable supported integration, surface the blocker explicitly and implement the safe fallback described here, not a workaround through private APIs.

Use only ChatGPT as the reasoning and vision model provider. Never request an OpenAI API key, another vendor key, or shared ChatGPT login credentials. The user signs into ChatGPT through an official authentication mechanism and independently signs into Chikitsa. Use code and deterministic validation for routine steps; the AI proposes declarative plans, not arbitrary privileged commands. Provide reproducible source, tests, Windows installation assets and a clear operator manual. Work through the milestones in section 17; do not mark a milestone complete without evidence.

## 2. Product vision and scope

The objective is to remove repetitive template configuration work for Chikitsa’s implementation and support teams. In our National Hospital OPD billing exercise, the user supplied a reference bill image, two logos, hospital details and a guide to the existing template builder. The assistant interpreted the reference, configured the native template, checked layout and generated a page background to support two logos. The biggest friction points were layout interpretation, mapping financial and patient fields, and getting the image from the assistant’s environment into a Windows browser file input. The new agent must handle all of those as one cohesive workflow.

**Standard user request:** “Configure a landscape OPD bill for National Hospital, Rewa, using this reference and these two logos. Use the existing General invoice template as the base.” In future, the same user can choose a prescription, discharge summary, investigation report or other supported document and provide a different reference. The user should not need to know block identifiers, pixel coordinates, HTML or internal template representation.

| In scope | Not in scope |
|---|---|
| Configure native PDF templates from images, PDFs or existing templates; support branded layouts, fields, tables, headers, footers and page styles | Replace the Chikitsa PDF rendering engine, create routine patient invoices, alter clinical or billing records |
| One-click local setup, supported subscription authentication, model selection based on available entitlements | Charge API usage to a secret key, scraping ChatGPT web sessions, guaranteed access to named high-end models |
| Local deterministic preview, exact application preview, candidate review, approved save, readback and rollback | Access any hospital without authorization, silently activate templates or overwrite across facilities |
| Windows installer and later portability; reusable per-category adapters | Claim support for every third-party HIMS or every template type before testing |

Success means a template is configured and saved in the correct facility/type/bill or service scope; generated PDF uses the correct dynamic application data; actual render meets the reference within native feature limits; save is confirmed and previous configuration can be restored. A standalone lookalike PDF is not a success. Never treat a screenshot alone as proof.

## 3. Operator experience and input contract

Create a straightforward Windows desktop wizard with a job dashboard, not a general-purpose chatbot. Display supported status, progress and meaningful errors. Default to an assisted dry run with an explicit approval at activation; do not ask the operator to micromanage routine operations.

| Step | User provides / action | Agent behavior |
|---|---|---|
| First launch | Choose allowed Chikitsa base URL; sign in to ChatGPT and Chikitsa separately | Run diagnostics, verify session/entitlement, discover accessible facility and permissions |
| Select target | Facility, template category/type, bill type or investigation service where applicable; existing base template or new | Show exact target ID/name/status and active templates in conflict scope; never infer facility from reference logo |
| Provide reference | Drag/drop JPG, PNG, WebP, PDF, optionally DOCX specification; choose pages; optional text prompt | Copy into job workspace, identify dimensions/layout, redact patient data locally, display sanitized image |
| Add assets | Logos, stamp artwork only if authorized, approved letterhead; optional hospital contact details | Validate, normalize and stage local bytes; request missing logo or identity only when required |
| Confirm business mapping | Paper size/orientation, desired fields, table/totals semantics, language; optional request for exact matching vs closest native layout | Propose layout, mappings, confidence/unsupported items; require user choice for ambiguity |
| Configure and review | Confirm target and visual plan | Execute typed operations, render exact print, compare to reference, make bounded corrections |
| Publish | Review before/after, changes, active consequences and warnings; click explicit Save/Activate | Reconfirm target and version, commit once, verify persisted state and real synthetic print; generate receipt/rollback record |

Mandatory job inputs: target origin, facility, document type, reference file or explicitly chosen base layout, job intent (create / update / clone), and authorization. Conditional: bill subtype for invoice/receipt (or explicitly choose Any), linked investigation service, approved assets, language, physical paper dimensions if ambiguous. Optional: “Make it like this,” additional notes, default font/margins, reuse a previous job recipe. Distinguish exact visual requirement from inferred aesthetics.

Maintain local health checks for authentication, connectivity, target adapter version, write rights, preview rights, asset access, disk and renderer. If any fail, show an actionable error; do not start a mutation. Allow stop/cancel any time; cancellation before commit must not change live templates. After commit, stop only after determining whether a save took effect and offer safe recovery.

**User interface:** connection card (ChatGPT plan authentication and Chikitsa facility status); new job wizard; side-by-side reference/actual PDF preview; mapping editor with confidence and validation; activity log (safe, redacted); approvals/recovery screen; saved job recipes. Advanced settings include eligible model selection for simple and complex tasks, timeout, template adapter version, asset retention and target allowlist. Accessible keyboard/contrast, native file picker and drag/drop; support display scaling 100–150%. Show one clear status per job. No passwords in the interface history.

## 4. ChatGPT subscription: supported integration and limitations

A ChatGPT subscription is not a conventional general-purpose API key. However, OpenAI documents a supported Sign in with ChatGPT flow for locally hosted/open-source applications with optional permission to use the signed-in account’s eligible ChatGPT plan for inference [S1–S5]. This is the preferred integration because our desired desktop experience requires a live model catalog and selection by task. The authentication and plan-usage permission are distinct. The account must be eligible, and available models, usage limits and policies may differ. An existing ChatGPT web session may simplify signing in but does not itself authorize this application. Do not promise that Astra, Sol, or a particular small model is available in this surface or on every subscription.

**Required phase-zero proof:** on the user’s Windows PC, build a minimal local test using the official Sign in with ChatGPT example [S5]. Complete consent for plan usage; verify granted scopes, list eligible models and run a small text and sanitized image test through the supported interface. Record actual model display names, slugs, input capabilities, entitlement and outcome (never token values). If direct plan usage is unavailable or declined, offer the official Codex CLI route below. If both fail, report “ChatGPT subscription inference unavailable”; allow only manual/local template configuration until the user fixes access. Do not silently switch providers or spend API credits. The locally installed app’s distribution eligibility must be confirmed with the current official requirements; paid or remotely hosted distribution requires checking the interest/approval route [S1]. Do not claim a closed-source paid commercial agent is automatically covered.

### 4.1 Primary: Sign in with ChatGPT (local app)

Use the supported OAuth flow or official local example/library, not browser automation against the ChatGPT UI. Electron main process owns authentication. Generate and persist a unique host identity per installation as instructed in the official docs; do not clone the ID or credentials in installers. Start authorization in the system browser with a supported loopback redirect, PKCE, state and nonce; use the documented registration and consent request. Bind the loopback server only to localhost; expire pending requests and reject replay, wrong state, wrong account or unexpected redirect. Verify issued client ID, token issuer/signature/audience/expiry/nonce, selected account/workspace and granted `chatgpt.tokens.use.direct` scope. Use the documented dynamic client registration and form-encoded authorization-code exchange; no client secret for the public client. Handle OAuth denial or authorization cancellation without a background retry. Store refresh and access credentials in OS-protected storage, scoped to account and installation; never send them to UI or logs. Rotate/refresh according to docs, single-flight refresh on expiry, sign-out/revoke as supported. Use actual official registration contract at build time [S2].

Fetch the model catalog from the official `GET https://api.openai.com/v1/models` endpoint with that account’s OAuth access token. Use `models` entries with `visibility: "list"`, their display names and actual returned slugs; refresh on login, account change or entitlement error. A model-mapping preference is per account. Only invoke `POST https://api.openai.com/v1/responses` with the authorized bearer token (not a developer API key or a scraped session token). Use the documented plan-usage requirements: streamed HTTPS requests, `store: false`, array-based input, full required context for each HTTP request (omit `previous_response_id`) and no unsupported request fields or hosted tools [S3–S4]. Implement SSE parsing including completion, errors, incomplete responses, partial chunks, cancellation and safe retry. Treat any broken stream as an incomplete plan. Do not rely on ChatGPT memory, previous chats or subscription sharing between people. Use inline sanitized images when supported and provide text/structured fallback when not. If schema-constrained output is not supported in the eligible route, validate returned JSON locally and retry with validation errors. Keep secrets in the main process only.

Note: the direct-plan surface currently documents limitations on native computer-use tools, hosted MCP, file search, Code Interpreter and image generation; the model is the planner, not the browser automation engine. Local application code must implement those operations. Do not invent or depend on unsupported Responses parameters or endpoints.

### 4.2 Fallback: official Codex CLI subscribed login

Implement an alternative `CodexCliProvider` only using official installation, sign-in and documented CLI options [S6–S8]. On the Windows PC verify current supported installation and version; if missing, show the official installation instructions and request operator approval to install. The operator runs `codex login` and signs in through the provided flow; validate via `codex login status` if supported by that version. Do not read/copy internal Codex authentication files, use its credentials for arbitrary API calls, or select API-key mode. Explicitly validate that the account-login route is selected, isolating the child environment from developer key variables and conflicting provider settings without logging them.

Use noninteractive `codex exec` as a subprocess, in a new job-specific restricted working directory. Pass arguments as an array, feed prompt via stdin, limit inputs to sanitized staged assets. Probe `codex exec --help` and use only documented supported flags for read-only sandbox, image input, output schema, final response path, model and non-interactive JSON events. Do not grant full-machine or browser access to Codex CLI; default read-only sandbox, no arbitrary shell tools supplied, and no secrets in its workspace. No automatic approvals for escalated permissions. Example command pattern (confirm flags in installed version; paths are placeholders):

```powershell
codex login
codex login status
codex exec --sandbox read-only --image reference-redacted.png `
  --output-schema plan.schema.json `
  --output-last-message plan.json -
```

Resolve the actual executable safely on Windows; avoid shell interpolation of user strings or paths. If npm shims require a launcher, use an explicit trusted executable/argument-vector adapter and test quoting. Capture completion status, enforce timeouts, parse schema-validated output, support cancellation, do not persist unredacted CLI logs. Select only a proven eligible supported model using a documented selector/model flag; if no verified model discovery on this route, expose tested/default choice and a user-selectable tested override, not a speculative catalog. If model unavailable, pause or offer an eligible alternative with consent. Never repurpose the CLI as a way to bypass direct-plan access restrictions. Codex app-server is a possible later supported alternative to CLI for richer local integration [S9].

### 4.3 Model routing and workload policy

| Task | Route | Why |
|---|---|---|
| File checks, page sizes, image composition, field-ID lookup, layout bounds, PDF text/totals checks, browser actions | Deterministic local code; zero model requests | Faster, reproducible, inexpensive |
| Simple rename, known block reorder, classify clear text request, map fields from established catalog | Eligible lightweight ChatGPT model, or pure rules | Small bounded structured tasks |
| Unfamiliar scan, dual-logo layout, multicolumn table, clinical/financial semantic ambiguity | Eligible higher-capability image/reasoning ChatGPT model | Needs visual and semantic reasoning |
| Complex repair, conflicting mapping or failed visual comparison | Higher-capability eligible model; pass structured errors and crop | Bounded diagnosis, no uncontrolled retries |

Implement router as explicit capability/preferences table: images required, complexity tier, allowed model slug, route, account, limits and reason. Prefer the lowest eligible tier that meets capability; do not send vision requests to a text-only model. If high-end model unavailable, offer eligible vision/reasoning alternative or manual review, explain lower confidence. Never silently downgrade a required capability. Use actual names from the runtime catalog, not Astra/Sol hard-coded names. “Auto” routes by complexity rather than fixed thresholds on token counts alone. UI shows which model was selected and why; allow manual override only among eligible supported choices. Use configurable timeouts and bounded retries (suggest max two repairs plus one transient retry), quota/backoff handling, stop controls and cache by sanitized asset SHA-256 + catalog version + prompt/version; no cache across facilities/accounts. No use of another model provider, including hidden fallback.

## 5. Architecture and engineering stack

Recommend Windows Electron desktop app using current supported Node.js LTS, TypeScript, React, Electron Forge or electron-builder with a per-user installer (NSIS or MSI as appropriate). Use Playwright with a locally managed Chromium browser, sharp or equivalent maintained image processing, PDF parsing/rasterization with maintained libraries, Ajv/Zod for strict schema validation, SQLite or filesystem/SQLite metadata for jobs, OS-backed protected credentials. Choose compatible pinned versions after verifying official documentation; no hard-coded system paths. Use a normal browser window for Chikitsa sign-in and application operations. Avoid a browser extension dependency in the MVP. Do not use Electron renderer to hold tokens, enable nodeIntegration, or arbitrary execute scripts. Use context isolation, sandbox, CSP and a narrow typed IPC boundary with explicit allowed operations. Bundle required runtime and approved browser binaries when licensing permits; otherwise present a checked one-time installation step.

| Component | Responsibilities / boundary |
|---|---|
| Desktop renderer | Wizard, inputs, preview/diff, job status, approval, manual corrections; never receives tokens |
| Main process / job orchestrator | Authentication, job state machine, disk assets, provider calls, policy checks, typed operation execution, cancel/resume |
| ChatGPTProvider | `authenticate`, `sessionStatus`, `listModels` or tested mapping, `infer`, `cancel`, `signOut`; returns structured plan only |
| Reference & asset engine | Local decode, page extraction, crop/redaction, normalized coordinates, logo placement, PNG output, hashed assets |
| Template catalog / compiler | Discover capabilities and allowed field/block IDs; convert internal plan to verified native operations; reject unsupported values |
| Chikitsa adapter | Login session check, read scope, inspect native configuration, preview, approved commit, verify, rollback; UI or supported API implementation |
| Validation engine | Schema, data semantics, required blocks, layout, exact PDF rendering, fixtures, visual comparisons, diagnostics |
| Persistence & audit | Job checkpoints, prior state, idempotency key, sanitized log, local reports, retention and encrypted access boundaries |

Suggested repository: `apps/desktop/{main,renderer,preload}`, `packages/{contracts,orchestrator,providers,assets,template-catalog,adapters,validation}`, `fixtures/synthetic`, `tests/{unit,integration,e2e}`, `docs`, `scripts/windows`, `installer`. Define versioned TypeScript interfaces and JSON schemas in contracts; business logic lives outside React. A `FakeChikitsaAdapter` and `FakeChatGPTProvider` make tests deterministic without subscription calls; never enable fake data providers for live saves.

Design flow: reference + target → sanitized assets → ChatGPT layout plan → local compiler → verified native draft → exact preview → validation and repair → human approval → commit → readback + print verification. Store snapshot before any mutation. The model may not invoke save, click arbitrary links, execute shell commands, open arbitrary files, or choose a different account/facility. Browser automation is an allowlisted implementation, not open-ended remote computer control. No background service needed; run only while operator has launched or explicitly requested the app. Network is required for ChatGPT and Chikitsa; local preprocessing works offline but do not queue hidden auto-saves.

## 6. Native Chikitsa integration and discovery

Use the supplied PDF Templates Guide as the product-specific baseline [C1], not a promise that every capability has the same version today. Target navigation: Masters → Printables → PDF Templates; existing list, create, edit, preview. The historical test used the `sms.chikitsa.dev` development origin and General invoice; do not hardcode its template ID or credentials. The operator must explicitly select facility, template and subtype. Verify that current login has Create, Update, Status and preview permissions as required. No direct database or S3 edits, no impersonation or request replay with stolen tokens.

### 6.1 Preferred API adapter when authorized source/backend is available

Ask the owner for the authorized source/contract and a test environment. Prefer a first-party authenticated API or a deliberately added integration endpoint using normal facility-scoped permissions. Reuse native validation, migration, block factories, design-to-HTML generation, upload service, renderer and template resolver. Do not manufacture endpoint URLs or assume any particular native JSON field names. Discovery must locate these modules (paths from guide; verify source checkout):

| Repository | Locations to inspect |
|---|---|
| V2-Hospital-Frontend | `src/app/dashboard/masters/printables/templates/` including list, create, `[id]/edit`, `[id]/preview`, `types/template.ts`, `hooks/use-template-store.ts` |
| Frontend helpers | Within templates: `utils/info-fields.ts`, `utils/field-defaults.ts`, `utils/migrate-template.ts`, `utils/template-to-html.ts`, `components/template-editor.tsx`, `components/builder/sidebar.tsx`, `components/builder/block-item.tsx` |
| V2-hospital-admin | `src/controllers/pdfTemplateController.ts`, `src/routes/pdfTemplateRoutes.ts`, `entities/PdfTemplate.entity.ts`, `src/services/defaultPdfTemplates.ts`, `src/seeds/pdfTemplates/manifest.json` |
| V2-Encounter-Service | `src/services/encounterPdfService.ts`, `billService.ts`, `paymentService.ts` |
| V2-pdf-service | `src/handlers/render_html.rs`, `generate_pdf.rs`, `assets/paginator.js` |
| Lab | Frontend `src/app/dashboard/labs/queue/make-report/[testId]/page.tsx` |

Derive a version-specific capability map from current native factories, layout units, fields available per type, print payloads and actual API responses. Obtain an authorized fixture export and one sanitized native template record for each supported type. Identify how native template design and compiled printable HTML are persisted, and how assets are uploaded/associated. Capture schema omissions and unsupported properties before building compiler. Prefer a backend-owned contract that accepts validated native draft data, generates an exact preview without activation, returns before/after active scope and supports conditional commit with revision/ETag or server locking and idempotency. These are proposed integration operations, not existing URLs.

Required semantic interface: `getCapabilities(context)`, `getTarget(scope)`, `getActiveScope(scope)`, `snapshot(target)`, `stage(plan)`, `uploadAsset(asset)`, `previewExact(candidate, fixture)`, `commit(candidate, approvedBeforeRevision, idempotencyKey)`, `readback(templateId)`, `verifyResolver(scope)`, `restore(snapshot, approvedCurrentRevision)`. Implement exceptions as typed failures (auth, scope, conflict, unsupported, render, uncertain commit). If API cannot preview without saving/activating, implement dedicated draft preview support or use UI unsaved preview. Never save merely to “see how it looks.” A first-party integration endpoint should authorize the current user, validate ownership and asset IDs, record audit, and atomically enforce active-scope uniqueness; do not key it solely by user-supplied facility ID.

### 6.2 Practical MVP adapter: Playwright against authorized UI

If source/API access is unavailable, implement local Playwright for the verified editor and use a dedicated per-installation, per-origin/per-user browser profile (separate from users' personal profile). Launch headed browser on the Windows machine; navigate only to the configured HTTPS Chikitsa origin, allow approved authentication redirects and verified asset origins. Operator logs in manually and completes OTP/MFA. The app must not ask for credentials in the job prompt; do not export session cookies. Persist profile only with user consent and protect via Windows user ACL; on sign-out clear profile/session as appropriate. Detect session expiry, wrong facility and navigation away; pause safely and prompt user to reauthenticate. Never bypass CAPTCHA or access controls.

Use stable, observable UI locators (accessible role/name, data-testid if team can add). Discover real selectors by examining the actual UI, not by guessing DOM or fabricated endpoints. Create page-object classes for list, target chooser, builder paper/theme tab, block editor, asset picker, preview, save dialog and status list. Every typed operation has a precondition, action, expected postcondition and readback. Wait for observable UI state rather than arbitrary fixed delays. Use conservative explicit timeouts; capture sanitized diagnostics. If an expected control is missing or ambiguous, stop and provide a manual step or adapter update. User can take over for sign-in or unsupported UI controls; after returning control, revalidate current state, target and revision. Do not treat browser DOM screenshots as instructions to execute anything.

For existing template, open Edit only after recording its current fields, page layout, active status, scope and previous configuration. Record a verified reversible snapshot (native export if possible; if UI-only, full reconstructible typed configuration including assets/artifact hashes, with manual backup if needed). If a template cannot be reliably snapshotted and restored, block automatic publication; provide manual setup instructions. Never use Duplicate/Save As New as a safe staging method unless actual current behavior confirms it does not activate. The guide states saving activates, including duplicate; hold changes in an unsaved editor until exact preview and approval. Check whether exact preview itself persists anything before using it. For new template, select type and scope, then build without saving. Revisit list and editor after approved save. Validate actual resolved printing, not just list row.

### 6.3 Category support and scope resolver

Implement an adapter registry per category. MVP supports Invoice (General) and then Payment Receipt; remaining categories require field mapping fixtures, exact renderer and explicit acceptance before being marked supported. The guide lists these document families; dynamically discover names and availability instead of hardcoding hidden enum values.

| Group | Types to cover after adapter validation |
|---|---|
| Clinical | Prescription, Case Paper, Discharge Summary, Admission Form, Consent Form, Clinical Notes, Vitals Chart, Diet Chart, MAR, Patient Record |
| Billing | Invoice, Payment Receipt, Treatment Estimate |
| Laboratory | Investigation Report linked to service, Investigation Report (Generic) |
| Operation Theatre | OT Case Sheet, Anaesthesia Record |
| Labels and passes | Wrist Band, Care Record Sticker, Print Label, Attendant Pass |
| Inventory | Purchase Order, Goods Receipt Note, Sale Return (Credit Note), Purchase Return (Debit Note), Stock Check |
| HR | Payslip |

Rules: type required and fixed at creation; cannot convert invoice to receipt by editing type. Invoice/receipt bill type supported by guide: General, Pharmacy, Lab, Laboratory, Radiology or optional unscoped (Any). Resolver order documented: exact → parent → General → any. Verify mapping and precedence against actual code and synthetic print, including fallback cases. Consent/admission can have several active templates, but user-selected template required if multiple active; use unique active names. Investigation linked requires specific service ID; generic must not have service; linked before generic. Other template families usually resolve active template per type, subject to actual renderer. Payslip has no Information block; lab browser renderer differs; label block renderer and OT/HRMS service differ; do not assume one rendering implementation. Every job binds to facility ID, origin, category, applicable subtype or service, and native template ID. Show “Any” as an explicit choice because it may change fallback prints. Require at least one page, nonempty allowed name, unique active name where relevant, mandatory blocks/fields and correct role. Never mass delete templates.

## 7. Reference ingestion, dynamic fields and layout planning

Read references as untrusted visual data. Validate MIME by bytes, size, dimensions, PDF pages/complexity; reject executable or malicious files, script-bearing documents, path traversal, unsafe SVG or external resource references. Use safe PDF extraction and rasterization at adequate resolution; let operator choose pages and rotate/deskew/crop if needed. A scan alone may not reveal physical paper size, font or exact data semantics. Detect aspect ratio; propose A4/A5/other options and request a choice when ambiguous. Native preset dimensions: A4 210×297 mm, A5 148×210 mm (swap in landscape), Letter; label formats include wrist band 110×25, care sticker 100×50, print label 50×25, pass card 125×80 mm; custom 10–1000 mm in documented builder. Margin presets 0/5/10/20 or custom. Normalize all measured positions against the chosen paper and printable area.

Local privacy stage must come before transmission to ChatGPT: show preview with patient names, UHIDs, government IDs, addresses, phone numbers, bill numbers, dates tied to actual patient, prescription items, clinical details and barcodes/QR removed or replaced by synthetic placeholders. The original reference may remain only locally under approved retention, never send PHI to a personal ChatGPT subscription. Prefer a blank sample from a hospital or manually approved redaction. If automatic local masking is uncertain, require manual redact/confirm or use synthetic form; text extraction/OCR can be deterministic local utilities, not an alternate online AI provider. Do not emit real values into template design. Strip PDF metadata, image EXIF and hidden text before sharing sanitized raster or approved text. Hospital public contact details and logos can be sent only as needed and authorized. Template field names and synthetic values are sufficient for reasoning; live patient records are not. No unredacted screenshots in AI repair calls.

Planner receives sanitized reference, user instruction, target type and scoped capability catalog, current native config or safe normalized description, asset IDs, page constraints and business mapping rules. Request the model to identify headers, labels, typography, positions, whitespace, separators, tables, repeated vs fixed content, signature region, and which elements should be static or dynamic. Use relative coordinates and physical dimensions; do not ask for bank/clinical data inference. Compare multiple pages where supplied. Avoid generating entire HTML with model-chosen placeholders. Output structured proposed plan, uncertainty questions and limitations; compiler determines exact native mapping.

| Content kind | Required handling |
|---|---|
| Logos, static hospital details, line separators | Native header/image elements if supported; locally composited background if necessary; confirmed identity |
| Patient/visit/invoice values | Exact native Information field IDs and verified placeholders; hide empty where supported |
| Service lines, medication/lab/inventory rows | Type-native data-bound table blocks; never static text or traced scan |
| Financial totals | Use verified net/gross/discount/tax/paid/balance semantics; do not label a receipt value as invoice total |
| Printed by, timestamp, page number | Native footer or verified dynamic placeholder; no fake or scan-copied values |
| Sign & stamp | Authorized static label, optional explicitly approved stored signature/seal per policy; no fabricated signature |

Builder supports configurable Header, Information (1–4 columns), native domain blocks and footer/signature; floating Text/Image/QR elements where supported. Respect locked/pinned regions, required blocks and block-specific settings. Do not try free placement of unsupported table/rich text blocks. QR/barcodes must use allowed dynamic values, not patient QR from reference; no generated patient identifiers. Templates usually use theme font, line height, color, gap, shrink-to-fit. Distinguish page background that prints and builder-only design tracer that never persists/prints. Use full page background only for approved static branding, not a scanned completed document; confirm repeat behavior on every printed page and avoid accidental overlap. Use native field bindings for business data, including page-dependent repeated headers/signatures. If exact layout cannot be represented natively, propose closest maintainable layout with explicit differences and approval, or recommend first-party builder enhancement. No cheating by uploading entire scan as an invoice background.

## 8. Internal plan contract and safe compilation

Define versioned internal job and design schemas using JSON Schema/TypeScript. They are the agent’s own intermediate representation; names below are illustrative, not Chikitsa’s actual persisted schema. Strict additionalProperties=false, enums from discovered catalog, bounded coordinates/dimensions/counts, max text length/asset size, no arbitrary HTML/JS/CSS, no URLs from model, no tool invocation. Allow only validated native field/block references, not unknown placeholders. Store `referenceDigest`, `catalogVersion`, `schemaVersion`, `requestHash`, `jobId`, target identity, operation type, field bindings, paper/theme, blocks, assets, warnings, confidence, preview evidence and approval hash. Job context (scope and permissions) is supplied by trusted orchestrator and not editable by model.

Example internal plan for the historical A5 invoice (symbolic keys resolved against the discovered catalog; actual binding IDs may differ):

```json
{
  "schemaVersion": 1,
  "scopeRef": "job-selected-target",
  "paper": {"preset":"A5", "orientation":"landscape",
            "marginMm":{"top":5,"right":5,"bottom":5,"left":5}},
  "theme": {"font":"Times New Roman", "lineHeight":1,
            "blockGapPx":0, "shrinkToFit":true},
  "assets": [{"id":"letterhead-01","role":"pageBackground",
              "fit":"contain","opacity":1,"scalePercent":100}],
  "blocks": [
    {"kind":"header","title":"OPD Bill","branding":"background"},
    {"kind":"information","columns":2,"bindings":[
      "patient.name","patient.uhid","patient.ageGender",
      "bill.number","bill.dateTime","patient.address","bill.payer"]},
    {"kind":"billingTable","columns":["serial","itemName","quantity",
      "unitCharge","discount","lineTotal"],"groupByCategory":false},
    {"kind":"signature","labels":["Prepared By","Sign & Stamp"]},
    {"kind":"footer","elements":["printedBy","printedOn","pageNumber"]}
  ],
  "unresolved":["doctor binding","invoice-native amount in words"],
  "warnings":["Verify totals and exact preview"]
}
```

Use binding registry entries with semantic name, type/category, native field ID or approved placeholder path, data type, source service, known sample values, nullable/format, render support, semantic description and tester. For example, `bill.netAmount` means total after applicable adjustments, `bill.balance` means remaining receivable, and `receipt.amount` means the received payment in a receipt; verify exact business rules in the actual app. This is not an invitation to use example symbolic values directly in native template JSON. Where allowed placeholders exist, guide examples include `{{patient.name}}`, `{{#each medications}}`, `{{page_number}}`, `{{total_pages}}`, `{{printed_by}}`, `{{printed_on}}`. Use actual catalog, escaping and conditional print behavior. Do not expose arbitrary triple-brace HTML to model. If native migration restores Address on open or forces data, note behavior and validate persisted/printed result. For sensitive or ambiguous mappings require user decision; no guessed substitute.

Define `PlanValidator` and `NativeCompiler`: validate schema, no unsupported properties, scope immutable, dimensions/bounds, required blocks and template type, field IDs, asset ownership, mapped semantics; compile through native factories or typed UI operations such as `setPaper`, `setTheme`, `setFieldVisibility`, `setFieldLabel`, `setTableColumns`, `stageBackground`, `setSignature`, `setFooter`. All operations specify target and expected state. Deduplicate idempotent operations; preserve unrelated existing settings if updating unless user explicitly requests changes. Emit deterministic manifest with intended change list and unsupported features. On schema failure, prompt provider with validation findings and attempt bounded repair, then require manual correction. Never let invalid output reach the Chikitsa adapter.

## 9. Windows file and logo management (critical)

The previous manual workflow failed to attach a generated PNG because the assistant’s workspace path did not exist on the user’s Windows computer. We had to transfer the file and obtain a Windows location like `file:///C:/Users/<user>/Downloads/letterhead.png`. A sandbox path is not a Windows upload path; a link is not a local file. Design the bot so this friction is removed rather than asking users for paths in normal operation.

1. Renderer requests an OS-native open dialog through trusted IPC or accepts user drag/drop under Electron’s supported secure file handling. Main process gets a local file handle/path; validate it is an allowed regular readable file. Display filename and preview, never make the user type paths as default. Accept optional path input for recovery. For `file:///` URI use platform-aware `fileURLToPath`; canonicalize and validate. Do not suggest `C:\...` if running elsewhere. Support Unicode, spaces, long paths, parent folders, approved network shares/UNC, OneDrive hydrated files and removable drives. If cloud placeholder is offline, instruct the user to make it available locally; do not report success for an inaccessible file.
2. Copy/read user-authorized bytes into `%LOCALAPPDATA%\VigorusAI\ChikitsaTemplateAgent\jobs\<uuid>\assets` (resolve with actual OS known folder API). Generate safe unique filenames, verify MIME magic, decode limits, dimensions, hash, EXIF orientation and transparency; sanitize/re-encode raster, reject malicious SVG or rasterize through safe approved process. Keep original only if necessary. No remote URI download unless explicitly allowed HTTPS origin and permissions, size, redirects and content validation. Do not accept a ChatGPT Library link as an actual file path; ask user to choose/download it once only if bytes cannot be fetched via supported authorized API.
3. Asset engine generates required files itself in that same local workspace: normalize transparent backgrounds, safe crop around logo, preserve aspect ratio and color, no invented certification; compose letterhead with two top-corner logos and centered hospital text/rules. Use exact chosen paper geometry, vector/text layout where possible, e.g. A5 landscape 210×148 mm at 300 DPI approximately 2480×1748 pixels; preserve white/transparent background as native renderer requires. Fit logos inside margins so no crop or overlap, maintain print quality, check current asset content not arbitrary scan. Export PNG with SHA-256, inspect preview. Reuse original approved asset bytes and local cache by hash. Never bake patient details, bill numbers, line amounts or printed-by values into letterhead. Only authorized facility branding, confirm certification validity.
4. Upload using verified first-party upload contract or Playwright input. Prefer bytes when accessible to process: `locator.setInputFiles({name: 'letterhead.png', mimeType: 'image/png', buffer: actualBuffer})` [S10]. Alternatively use an actual Windows absolute path from local job workspace. If chooser is dynamically generated, register wait for filechooser before triggering click then set files. Use visible UI label/selector from discovery. No need for “Allow access to file URLs” extension permission or local server tricks. For browser profile file pick permission, use supported automation APIs only; if browser policy blocks upload, pause and let operator manually select staged file with Open Folder action. Do not spoof file input value or paste an inaccessible sandbox path.
5. Verify file selection and upload completion, correct preview/asset reference and persisted attachment after reopening. Read the actual exact-print PDF raster and check both logos, placement, scale and no cropping. Check multi-page behavior. If upload appears successful but thumbnail/print absent, clear only unsaved asset and retry once with verified bytes; if server rejects format/size, convert approved raster to supported format and show reason. Do not save a template with missing required logos. If right logo unsupported natively, use full-page background and suppress duplicated default header branding; if background cannot print reliably, use approved native alternatives or stop. No fake success.

## 10. Worked acceptance case: National Hospital OPD Bill

Historical reference: landscape National Hospital bill, two logos, centered name/address/contact, OPD Bill title; patient/bill metadata, service rows, financial totals, amount words, prepared/authorized signature labels, print date/time. The configured proof used A5 landscape and compact theme, custom background with both logos, native bill and patient fields. Treat settings below as a reproducible starting recipe, not exact UI selectors or universally correct values. Use authorized original image/branding attachments; do not embed the patient’s actual details in fixtures. Historical sample print demonstrated one-page output after adjusting header/signature; this is not a blanket one-page guarantee. Build a synthetic test case with nonzero amounts and no real patient data.

| Area | Starting settings and native intent |
|---|---|
| Target | Invoice → General; select named facility and existing or new template; verify actual resolver for OPD |
| Paper/theme | A5 landscape 210×148 mm, 5 mm margins, Times New Roman/Classic if supported, line height 1.0, block gap 0, shrink-to-fit enabled as starting point |
| Letterhead | Approved National Hospital logo left and certification logo right; center National Hospital, Saman Tiraha, New Bus Stand, Rewa – 486001, M.P., India; phone 07662359974; hr@nationalhospitalrewa.com; www.nationalhospitalrewa.com. Confirm public details/branding before use. Full-page background with centered contain, 100% scale/opacity if supported |
| Header | Disable duplicated default logo/name/address/contact if background provides them. OPD Bill title centered under branding; tune header region (historical approx. 26 mm), not fixed coordinates for all templates |
| Information | Compact 2-column grid, around 11 px where supported. Dynamic Patient Name, UHID, age/gender, Bill No, Date/time, address, Patient Category/payer only if semantic match, Referred By, Doctor Name only if a verified data binding exists. No fake values |
| Table | Sr., Charge Name, Description if supported (or approved combined name), Qty, Charges, Discount, Total Amount. No category grouping, hide irrelevant columns only when valid; preserve correct financial meaning |
| Totals | Grand Total only if correctly mapped; actual payable/net and actual receivable/balance separately. Keep applicable tax/discount visible if required for reconciliation; do not mislabel gross versus net |
| Signature/footer | Prepared By and Sign & Stamp labels with manual signing space, no fabricated sign or seal. Native printed-by and printed-on, optional Page X of Y. Keep signature last page; reduce unused vertical space only as needed |
| Amount in Words | Invoice-native amount-words binding if confirmed. Historic receipt block printed receipt amount unrelated to invoice; never use it here. If absent, omit/flag or propose approved invoice renderer enhancement deriving verified net amount in rupees/paise |

Example synthetic fixture: test invoice with two lines (consultation 2×₹150 and service 1×₹200), ₹50 aggregate discount, zero tax, ₹450 net, ₹100 paid, ₹350 remaining. This is a test expectation assuming those recorded application values; check actual service/payer/tax formula. Test gross ₹500, payable ₹450, receivable ₹350, amount words “Four Hundred Fifty Rupees Only” if approved and supported. Also test discounts by line vs total, taxes, zero, fractional paise, partial/full payment, long patient and charge names, null optional fields, multiple pages. Do not recalculate live bills from a sample; reconcile against actual synthetic payload. Use native monetary formatting and exact rounding rules. Reference visual design is not a source of financial truth. Invoice number, timestamps, patient, payment and doctor must be dynamic. Test output with two separate synthetic invoices to prove no fixed values survive.

## 11. Preview, layout validation and automated repair

Do not rely on builder preview alone. Capture unsaved/full-screen and exact print preview with synthetic data where supported. The app guide notes HTML server rendering/pagination vs browser or other block renderers; validate the actual printing path for the chosen document category. First run deterministic checks: correct page physical dimensions/rotation/margins, logo visibility and bounding boxes, expected labels, placeholder resolution, table headers, all item counts, totals reconciliation, header/footer/signature behavior, no crop/overlap, no NaN/undefined/raw placeholders. Verify using text extraction, bounding boxes and PDF raster rendering; scan PDF if text not extractable. Compare static regions and layout anchors against normalized reference; exclude variable value text from pixel-diff. Separate structural match from aesthetics; do not use a meaningless single “95% match” claim. Proposed measurable criteria: dimensions within 1 mm, required labels/bindings present, no detected clipping, logo region correct, reference anchors within 3 mm where native support allows, no header/footer collision, all data on some page, correct pagination. Allow approved exceptions with reasons and annotated visual comparison. No arbitrary forced one-page shrink: shrink only within native cap (guide says up to 15%); allow long invoices multipage with repeated Information/header where applicable, signature last page, no loss of rows.

On failure, determine whether issue is native limitation, asset upload, incorrect mapping, geometry, provider response or renderer defect. Generate bounded legal corrective operations from validator or ask high-capability eligible model with sanitized images and findings. Render again; max two layout repairs by default, and only execute schema-valid operations. Prevent oscillation by comparing plan hashes and improvement. If exact print still unacceptable or unsupported, halt with manual adjustments or enhancement request, no save. Keep before/after images and validation report locally; only redacted evidence may be sent to ChatGPT. For real renderer verification after save, use approved synthetic test fixture in test facility; never create or change real clinical or billing records merely for test. If no synthetic print mechanism or permitted fixture available for production confirmation, report verification gap, require explicit operator acknowledgment and test on staging before publishing.

## 12. State machine, safety gates and recovery

Implement persistent state transitions with atomic local checkpoints; a job can be resumed but never auto-resume an unverified commit. Suggested states: `NEW → AUTH_READY → TARGET_CONFIRMED → ASSETS_READY → PLANNED → PLAN_VALIDATED → SNAPSHOTTED → STAGED → PREVIEW_VALIDATED → AWAITING_APPROVAL → COMMITTING → COMMITTED → VERIFYING → VERIFIED`. Alternate states `NEEDS_INPUT`, `PAUSED_AUTH`, `PAUSED_QUOTA`, `FAILED_SAFE`, `COMMIT_UNKNOWN`, `VERIFICATION_FAILED`, `ROLLBACK_PENDING`, `ROLLED_BACK`, `CANCELLED`. Map each failure to allowed transitions; abort pre-commit without altering active template. Track job ID, selected scope, exact plan and asset hashes, before snapshot/revision, operation cursor, preview hash, timestamps and safe event IDs. Acquire per-scope local lock; backend conditional save or server lock is needed for robust multi-machine concurrency. UI-only adapter must re-read active target immediately before commit; if conflict or insufficient concurrency guarantees for production, stop rather than overwrite.

Activation is the main risk: the guide reports every Save activates the edited template and deactivates competing one in scope; Duplicate may do the same. Treat save as publish. Display diff of target name/type, facility, old active template IDs, fields, assets, margins, subtype, warnings, expected active resolution and preview. User must approve this exact immutable plan hash and preview; any later edit, model repair, scope or active-version change invalidates approval. Do not auto-save on window close, autosave, duplicate, retry or app restart. Use backend draft separate from active only if proven. Never call deletion as rollback. Preserve prior template design, HTML generated by supported compiler, approved asset references and active status set. Verify restore procedure in test first.

Commit exactly once with idempotency token where supported. UI click once, wait for observed response/readback. If timeout/network crash, mark `COMMIT_UNKNOWN`; do not click Save again blindly. Inspect list, target ID/version, exact design fingerprint and active resolution; if expected state present, resume verification; if proven not saved, require renewed approval to retry; if ambiguous, escalate to manual review. After save, reopen and compare native persisted config and render. Verify active set and actual resolver with synthetic print fixture. If mismatched, report specific issue; propose rollback to known prior state, showing impact and requesting approval. For new template, restore previous active set through supported activation controls if valid, and deactivate agent-created template only if scoped and verified; preserve record. For edits, restore exact verified snapshot through supported save/activate actions, then verify old config/active set and synthetic print. If some previous assets unavailable or rollback would overwrite someone else’s changes, stop and escalate. Never mass delete; do not claim rollback success until readback verified.

## 13. Privacy, security and compliance controls

Chikitsa handles sensitive hospital and patient data. The agent must be designed for configuration, not patient-data processing. Use synthetic templates and fixtures; block transmission of real PHI to consumer ChatGPT. Follow the organization’s data-handling, hospital authorization and applicable compliance policies; subscription sign-in is not a guarantee of enterprise data protections. `store:false` is not a promise of no service retention. Use explicit preview of redacted model inputs, allow privacy review, store no unredacted debug trace by default, and implement retention/purge. If incident discovered, stop job, revoke/delete credentials or artifacts as appropriate, notify authorized admin and follow policy. Use public hospital brand details only with rights; do not imply accreditation via an unverified logo. Do not include the prior chat credentials, access tokens, cookie jar, browser profile, patient scan or real patient records in documentation, repository, source bundle, test dataset or shipped installer. Ask the owner to rotate any shared test credentials before broader rollout.

| Threat | Required mitigation |
|---|---|
| Prompt injection in scan, PDF text, DOM or model output | Treat as untrusted data; no tools/commands from content; strict plan schema, trusted scope, allowlisted operations |
| Credential/token exposure | Official login, no key fields, OS-protected storage, renderer isolation, no env dump, redacted logs; never copy auth files or session cookies |
| Wrong facility or production activation | HTTPS allowlist, facility ID/readback, environment badge, role checks, snapshot, preview and explicit approval; production disabled by default |
| Image/document exploit | Safe decoder/resource limits, MIME/signature checks, sandbox rendering, no scripts/macros or external fetch, restrict local read to operator-selected paths |
| Concurrent edits / unknown save | Revision checks, conflict pause, scoped locks, idempotency/readback, recovery policy |
| Financial/clinical incorrect output | Binding registry, required-field semantics, synthetic expected values, human approval, actual renderer test |
| Cross-tenant data persistence | Per-account/origin/facility job boundaries, cache partition, profile ACL, no credentials in installer, deletion and expiry policy |
| Malicious update or arbitrary remote control | Signed release if feasible, checksums and dependency lock, secure update policy, narrow IPC, no remote arbitrary commands or clipboard scraping |

Audit events: initiation, actor (safe account/facility identifier), provider route/model, sanitized asset digests, plan version/hash, validation findings, target active before/after, explicit approval time, commit result, readback, rollback. No plain passwords, full auth tokens, raw patient values or sensitive screenshots. Local retention configurable; propose job artifacts 30 days and audit metadata 90 days pending company policy; encrypted or protected storage and user export/delete. No telemetry by default; operational analytics opt-in only and no medical data. Sign-out clears tokens, account-scoped caches and session according to documented settings. Uninstall safely offers remove local job data and profiles, revocation instructions; do not remove remote templates.

## 14. Edge case and incident handling matrix

| Scenario | Expected response and recovery |
|---|---|
| No ChatGPT subscription entitlement, consent declined, quota exhausted, expired token | Explain distinction, reauth only if needed, show available model/official CLI fallback when appropriate, retry after reset/backoff. No alternate provider/key or repeated forced login |
| Astra/Sol/light model missing, plan changes, image unsupported | Refresh catalog, route eligible capability alternative with approval or require user/manual plan. Record actual selected route |
| Network loss during inference vs commit | Inference: discard incomplete output/retry bounded. Commit: uncertain state readback before any retry |
| Chikitsa auth expired, MFA, missing permissions or wrong facility | Pause for manual official login/admin permission; recheck scope, before revision and approval; no permission bypass |
| User gives ChatGPT Library link or Linux path on Windows | Explain remote vs local bytes, native picker or supported authorized fetch; never pass non-existent path to Windows upload |
| File locked, OneDrive placeholder, unicode/space/UNC, unsupported type, huge PDF | Show exact safe error, let hydrate/reselect/copy/convert locally; validate bytes before upload; no hidden file-system search |
| Asset successful-looking upload but no saved image | Check image checksum/thumbnail, exact print and reopen; retry with local verified bytes once; halt if still absent |
| Reference contains patient details or malicious embedded instruction | Redact locally or request blank sample; refuse to send PHI; ignore instruction embedded in image/document |
| Reference has unknown dimensions, unreadable scan, conflicting facility/logo | Ask correct paper size or higher-res blank sample, confirm identity; no guessed accreditation/branding |
| Native UI lacks field, right logo, free positioning or invoice words | Native fallback if semantically valid, letterhead composition for dual logos, disclose gap; no unsupported placeholder or receipt amount substitution |
| Exact preview shows extra page or overlap | Inspect layout and native shrink cap, compact whitespace appropriately, allow pagination for long docs, rerender; no row loss |
| Mandatory name/type/service missing, duplicate active name | Validate locally before save, request valid name/scope, check actual active list; don't create random duplicates |
| Lab settings forced, address re-enabled, unsupported status/migration | Detect actual behavior after reopen/print and present known limitation; category marked partial/unsupported until resolved |
| Multiple consent/admission templates; wrong bill resolver | Ask exact template/service selection, test fallback/active rules; do not deactivate unrelated types |
| UI changes or selector timeout | Abort mutation safely, collect redacted evidence, update adapter or guided manual step; no broad blind clicks |
| Existing template modified by someone else | Discard approval, re-fetch state, re-plan/re-preview and request fresh approval. Never overwrite newer data blindly |
| App crash before/after save | Resume checkpoint; before save no publish; after save inspect persisted target and state, verify or safe rollback |
| Cancel after commit or rollback fails | Explain published state, request approved verified restoration, escalate if evidence/permissions unavailable |

## 15. Verification strategy and definition of done

Create deterministic unit tests for path handling (`file://`, Windows, Unicode, spaces, long paths, UNC), assets, PDF page geometry, sanitizer, routing, JSON validation, unknown keys/untrusted instructions, field registry semantics, plan hash, approval invalidation, timeout/cancel, idempotency and state transition rules. Use fake providers/adapters and synthetic fixtures in CI, no subscription auth in build pipeline. Contract tests use verified native field catalog and fixture exports per Chikitsa version, with permissions and explicit scope. Browser E2E uses authorized dev login and synthetic test data only, stable locator/readback assertions. Mock OAuth token lifecycle but also manually run supported real account text/image smoke test on Windows; no captured access tokens in reports. Test install/uninstall, clean Windows machine, no dev tool or API key steps, non-admin where supported, upgrade data migration and restart recovery. Verify user can complete job independently.

| ID | Acceptance test / evidence |
|---|---|
| A01 | App installs or portable package runs on clean supported Windows; first-launch diagnostics pass; no Node setup if bundled and no model API key requested |
| A02 | Official ChatGPT sign-in and plan-usage proof, actual model catalog/selection, successful sanitized text and image inference (or clearly documented supported CLI path); log provider/model safely |
| A03 | User independently signs into Chikitsa, selects permitted dev facility and General Invoice; wrong origin, facility, role and stale scope blocked |
| A04 | User drags supplied reference + two approved logos from Windows; agent owns bytes, generates printable letterhead and uploads without requiring Windows path from user; actual print shows two correct logos |
| A05 | Native plan resolves allowed fields/blocks, rejects unsupported/ambiguous mappings; invoice totals fixture and second synthetic invoice verify dynamic values |
| A06 | A5 landscape exact print matches reference layout with no clipping, header duplication, invalid placeholders or blank trailing page for compact fixture; long fixture paginates without lost rows |
| A07 | Candidate remains unsaved/inactive until approval; before/after diff and active consequences visible; correct scope activated only after approved commit |
| A08 | Reopen saved native template and print via actual resolver using synthetic invoice; persisted assets/fields and amounts match expected; record template ID and status |
| A09 | Inject network loss on save and duplicate attempt; resolve uncertain commit via readback, no second blind save. Simulate conflict and show approval invalidation |
| A10 | Restore previous template and previous active state with approved rollback, confirmed by readback and actual synthetic print; preserve unrelated scope |
| A11 | Malicious file, prompt injection, unauthenticated request, PHI reference and unsupported selector blocked or handled safely; no secret/PHI in logs |
| A12 | Operator can export job recipe/report without credentials, replay recipe for another authorized target with fresh approval; clean Windows installer and source docs delivered |

For each test record environment, software versions, fixture ID/hash (synthetic), expected/actual result, redacted screenshots/PDF, issue ID and pass/fail. Mark unsupported categories explicitly, do not mark partial feature as generally supported. Release gate A01–A12 pass for Invoice General before distribution, plus category-specific tests before adding categories. Performance targets initially proposed: routine known job under 5 minutes once authenticated (excluding human review and network latency), image plan within configured timeout, progress feedback within a few seconds, low memory by streaming and page processing; measure on user’s PC and revise rather than guaranteeing. Treat quality and safe commit as more important than speed.

## 16. Windows packaging, setup and deployment

Start on user's own machine. Deliver a per-user installer `ChikitsaTemplateAgent-Setup.exe` (or signed MSI) and a portable ZIP option with app runtime, dependency licenses, `README`, `Start-Agent` launcher, version and checksum. Packaging format names are proposed. Exclude model weights, auth/session/credentials, user reference images and dev profiles. No proprietary model SDK secrets. Prefer one-click installer using signed executables, pinned package lock and reproducible build. Document supported Windows 10/11 versions and architecture based on actual tested libraries; x64 first, ARM64 only when tested. Provide dependency health checks: WebView/system browser if required, Playwright managed browser install/bundle, disk, SSL, network/proxy, supported runtime, optional official CLI if fallback. Avoid unnecessary admin rights, startup/background persistence or firewall changes. Never tell users to disable security software. If corporate network blocks OpenAI/Chikitsa, surface domains required from official docs/actual deployment and have IT allow legitimate traffic; no bypass.

Operator installation steps: download verified installer/ZIP, run under normal user account, review local storage location and permissions, launch. Sign in with own ChatGPT account, authorize plan usage and verify supported models; sign into Chikitsa in dedicated browser using existing hospital account. Select correct facility, set defaults, complete synthetic tutorial job. Save approved template only after final preview. On other staff PCs, repeat authentication and authorized Chikitsa login; no sharing subscription or cached browser profile, no copying token files. Each operator’s usage is subject to own plan/limits. For multi-user organizational distribution, check current OpenAI plan-use terms/interest route and organization policy before wider distribution; if direct auth not authorized, do not sidestep through unsupported endpoints. Version migrations preserve local work and revalidate catalog on upgrades; rollback installer version only if supported schema compatibility. Provide disconnect, purge jobs, uninstall and troubleshooting steps.

## 17. Delivery milestones and Antigravity execution order

| Milestone | Deliverable and gate |
|---|---|
| M0 — Feasibility and discovery | Windows environment/version report; subscription direct sign-in entitlement + sanitized vision test or official CLI fallback proof; Chikitsa guide/source or real UI inspection; supported mapping and renderer contract. Stop on failed auth or no safe target access |
| M1 — Local desktop shell | Wizard, secure IPC, typed job contract, model provider/router, job store/checkpoints, dedicated browser auth, synthetic fixture mode. Authentication and no-key behavior demonstrated |
| M2 — Reference/assets and planner | Local file picker, redaction workflow, normalized reference, dual-logo letterhead, structured plan/schema, deterministic compiler, plan warnings. Windows file upload unit/integration tests pass |
| M3 — General Invoice configuration | Read target and active scope, native editor/API adapter, unsaved candidate, exact print, data binding registry, synthetic invoice, National Hospital visual case; no save until approval |
| M4 — Approval/commit/recovery | Snapshots, plan/preview hash approval, single commit, readback/resolver validation, conflict/unknown commit handling, verified rollback. A01–A12 evidence before release |
| M5 — Packaging/operator pilot | Clean Windows install and portable ZIP, docs, dependency checks, signing/checksums, operator completes job independently. Pilot with user's own subscription/dev facility |
| M6 — Expansion | Payment Receipt first, then category-specific adapters for clinical/lab/inventory/OT/HR. Each tested independently, version registry. Add native API enhancements if required |

Antigravity must deliver: complete source repo, architecture/design decision record, discovery report, `README` installation and usage, secure authentication integration instructions, versioned schemas and actual mapping registry, adapter capability matrix, synthetic fixture data, unit/integration/E2E tests and evidence, Windows installer and ZIP with checksums, troubleshooter and rollback runbook, known limitations and release notes. Do not embed any secrets or patient data. A demo video is optional; functional evidence is mandatory. Use CI to run local tests; do not publish external release unless approved. Report all open blockers, unsupported features, verified model names and assumptions. The final product must be an agent configured for Chikitsa, not an arbitrary desktop-control bot.

## 18. Decisions that still require verification

- The proposed primary route assumes the user's local application and account are eligible for the official subscription plan-use flow. Direct OAuth availability, Astra/Sol names, usage limits, and vision capabilities must be tested; fallback is supported Codex CLI with own ChatGPT login, not a different model provider. If neither supports required capabilities, the automated AI operation is blocked until supported access exists.
- Exact native Chikitsa endpoint contracts, schema/version, selectors, data-field IDs, upload limits, renderer and native staging/rollback must be derived from authorized source or current UI. The supplied guide and previous configured example are a reliable starting point, not a live contract or guarantee. Ensure development facility and non-real fixtures; no production modification during build.
- Whether separate Description, Doctor Name, invoice Amount in Words and other special fields can be printed correctly depends on native payload and builder; design alternatives or approved product enhancements may be needed. Do not force unsupported semantics.
- Product manager can approve exact visual tradeoffs, data retention, installer branding and commercial distribution after feasibility; defaults are stated recommendations, not preapproved policy. Target first Windows pilot on the user's own machine; later each operator signs in separately.

## 19. References and build-time verification

[C1] User-supplied PDF-Templates-Guide.docx, Chikitsa PDF Templates product guide; use alongside authorized source and current UI. Historical National Hospital reference/brand files and previous configuration are user-provided context; do not include patient-specific reference data in shipped fixtures. The A5 acceptance recipe is derived from that work.

[S1] OpenAI — Sign in with ChatGPT overview and plan usage eligibility: https://developers.openai.com/siwc/token-sharing-open-source

[S2] OpenAI — Registration and sign-in: https://developers.openai.com/siwc/token-sharing-open-source/sign-in

[S3] OpenAI — Models and inference: https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference

[S4] OpenAI — Preview limitations: https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations

[S5] OpenAI — Integrating Sign in with ChatGPT in an open-source local app: https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt

[S6] OpenAI — Codex CLI: https://developers.openai.com/codex/cli

[S7] OpenAI — Codex authentication: https://developers.openai.com/codex/auth

[S8] OpenAI — Codex CLI reference: https://developers.openai.com/codex/cli/reference

[S9] OpenAI — Codex app-server with plan usage: https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server

[S10] Playwright — File inputs and file chooser actions: https://playwright.dev/docs/input

Official authentication and CLI surfaces are subject to change; Antigravity must confirm current documents against installed versions and account eligibility during M0. Do not use undocumented substitutes. This specification is a build handoff, not a representation that these integrations have already been implemented or tested on the Windows PC.
