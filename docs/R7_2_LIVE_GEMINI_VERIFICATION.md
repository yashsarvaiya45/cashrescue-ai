# R7.2 — Approved seven-call live Gemini verification

Verified on 5 December 2026 using the owner's explicit maximum-seven-request approval and existing Free Tier project. **Seven live Gemini HTTP requests were attempted, seven completed with HTTP 200, and all seven functional cases passed. Zero cases failed or were skipped.** No retries, alternate models, health-check generations, grounding, tools or external actions were used. No paid billing/service activation was performed.

## Configuration and Free Tier evidence

- Key presence was verified locally without printing it. No conflicting inherited key/model override was present.
- Configured model: `gemini-3.1-flash-lite`. All seven response `modelVersion` values were also `gemini-3.1-flash-lite`.
- Node 24.16.0, installed `@google/genai` 3.3.0, SDK-selected `v1` generateContent endpoint. The unmodified application adapter was exercised through real authenticated, CSRF-protected Express endpoints.
- Google currently documents this model's PDF/image input, structured output and Free Tier availability: [model documentation](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite), [pricing](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite).
- Project billing tier was confirmed by the owner before execution. The runner did not independently inspect or administer the Cloud billing account. The API required no upgrade and returned no quota/billing/access failure. No billing charge measurement is claimed.

## Results and measured API usage

Latency measures the intercepted SDK HTTP dispatch through receipt of the response body. It excludes intentional 15-second inter-case spacing, local authentication, document rendering and UI checks.

| # | Live case | Result | HTTP | Latency | Input tokens | Output tokens | Total tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PDF invoice extraction | PASS | 200 | 2.737 s | 683 | 95 | 778 |
| 2 | PNG invoice extraction | PASS | 200 | 3.082 s | 1,243 | 94 | 1,337 |
| 3 | JPEG invoice extraction; due date omitted | PASS | 200 | 2.251 s | 1,243 | 84 | 1,327 |
| 4 | English shortage/rescue explanation | PASS | 200 | 1.093 s | 105 | 15 | 120 |
| 5 | Hindi shortage/rescue explanation | PASS | 200 | 1.263 s | 105 | 15 | 120 |
| 6 | English part-paid reminder | PASS | 200 | 0.829 s | 51 | 15 | 66 |
| 7 | Hindi part-paid reminder | PASS | 200 | 1.045 s | 51 | 15 | 66 |
| | **Totals** | **7/7 PASS** | | | **3,481** | **333** | **3,814** |

Counts come from response `usageMetadata.promptTokenCount`, `candidatesTokenCount` and `totalTokenCount`. Separate thinking/cached token counts were not supplied; they are not invented. No request exceeded the existing 35-second provider deadline. No live error or timeout occurred, so this phase does not independently exercise live outage/timeout behavior; those paths were verified with controlled mocks in R7/R7.1.

## Extraction accuracy and confirmation

Three one-page fictional invoices were generated with ReportLab. PDF rendering and image conversion used installed Poppler; every final PDF preview, PNG and JPEG was visually inspected before transmission. There were no customer documents, bank details, real customer names or payment actions.

| Format | Invoice | Fictional customer | Expected and extracted total | Issue date | Expected and extracted due date |
| --- | --- | --- | --- | --- | --- |
| PDF | FICTIONAL-R72-PDF-001 | Fictional Lotus Stationery | INR 12,500.50 / 1,250,050 paise | 2026-12-05 | 2026-12-20 |
| PNG | FICTIONAL-R72-PNG-002 | Fictional Meadow Supplies | INR 8,750.25 / 875,025 paise | 2026-12-05 | 2026-12-22 |
| JPEG | FICTIONAL-R72-JPEG-003 | Fictional River Paper | INR 12,500.50 / 1,250,050 paise | 2026-12-05 | null, correctly left missing |

All six returned draft fields matched each fixture. The omitted JPEG due date produced null and a manual-review warning rather than an inferred date. Each live result passed the application's structured-response validation. Analysis revision and invoice count remained unchanged after every extraction. **None of the extracted invoices was automatically saved.** Human confirmation/editability was verified in R7; no new live scanner browser E2E claim is made here.

## Explanation and reminder quality

The synthetic forecast used opening cash of INR 25,000, fictional wages of INR 45,000 on 17 November 2026 and a fictional INR 30,000 invoice due on 21 November. The existing deterministic engine verified a maximum shortfall of INR 20,000 and a scenario collecting INR 20,000 on 15 November that reduced the maximum shortfall to zero.

Both live-assisted explanations accurately described those figures, the fictional expense/customer and the conditional nature of early collection. Hindi prose was readable; fictional names and record labels remained as entered. Gemini selected validated wording enums, while the application rendered all financial facts and English/Hindi text. This validates the actual integration design, not unrestricted model-written financial advice. The selected next-step advice was safe but fairly general (reconciliation).

The separate fictional reminder invoice was INR 12,500.50 with INR 2,500.25 received. Both live-assisted drafts correctly used **INR 10,000.25 outstanding**, invoice `FICTIONAL-REMINDER-001`, Fictional Lotus Customer, and the original due date, 20 December 2026. Both were polite and requested a payment update without promising payment, imposing fees or initiating contact.

After the live run, two local jsdom tests loaded the saved English/Hindi results into the real `ReminderDialog`. Both drafts remained editable and copied only on explicit action. Networking was disabled during these UI checks; they made **zero additional Gemini requests**. There was no email/WhatsApp transport or automatic sending. This is a React component check, not a new full-browser E2E run.

## Budget and isolation safeguards

The temporary runner intercepted SDK transport, admitted only POST requests to the configured model's exact Google generateContent endpoint, and denied other external targets. It rejected tools/grounding/caching, disabled redirect following, permitted only one dispatch per case and enforced seven total. The existing SDK remained at one attempt; no application retry was added. Each actual dispatch was recorded durably before sending. A claim file prevents accidental rerunning of the approval.

Before live execution, an entirely offline seven-case dry run passed. A separate simulated quota failure verified that the runner stops after the first attempt and marks the other six not run. Those simulations used fake transport responses and contributed **zero** real Gemini requests.

All local users, sessions, counters and financial ledgers used existing injected in-memory test doubles. No Atlas connection or application database access occurred. Synthetic financial entries for explanations/reminders were manually created in that memory fixture; extracted drafts were not used for provisioning. Local servers closed after verification and memory-only data ended with the test process.

Hash checks verified application source files and `server/.env` were unchanged during the live run. Application code, keys, model configuration, financial algorithms, authentication, public-demo behavior and deployment settings were not edited in this phase. Only ignored verification artifacts and this report were created. No dependencies were installed. `git diff --check` passed.

## Evidence and limits

Ignored artifacts are under `tmp/r72-live-2026-12-05/`:

- `live-report.json`: sanitized per-case field checks, actual call counts, returned model version, latency, usage and server-rendered fictional text for review. No API key, raw model response or provider prompt is stored in the report.
- `pdf-source.pdf`, `invoice.png`, `invoice.jpg`, `expected.json`: fictional input fixtures and expected fields.
- `r72.live.test.js`, `vitest.config.mjs`: guarded verification harness; **do not rerun** under this exhausted approval.
- `ui-review.test.jsx`, `ui-review.config.mjs`: offline rendering/edit/copy verification of the saved results.
- `dry-run-report.json`, `dry-quota-report.json`, `live-run.claim`: offline safety checks and exhausted approval marker.

The live harness completed successfully as one orchestrated test containing seven separately reported cases. Local saved-result UI verification passed two tests. The full regression/build were not rerun in R7.2 because application code was unchanged; the last verified R7.1 results remain 389 passed, 22 opt-in Atlas cases skipped, and production build passed.

This sample covers three clean, generated single-page invoices and one missing-date case. It does not establish general OCR accuracy for scans, handwriting, damaged files, multilingual documents or multiple invoices. Free Tier quotas can change and no durable/distributed cost cap was added. Live cancellation, outage behavior and provider-side billing effects were not intentionally provoked because the approved budget was reserved for the seven functional cases.

**AI functional verification is ready for deployment review.** Account mode remains local-only, and this result does not approve hosting private workspaces or establish full production readiness. Release/security review and explicit deployment approval remain separate. No more live Gemini calls are authorized by this exhausted seven-call run.
