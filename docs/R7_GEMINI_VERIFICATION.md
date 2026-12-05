# R7 — Gemini integration verification

Verified 5 December 2026. This phase made **zero live Gemini requests** and did not connect to Atlas. All financial inputs, documents, API keys used in tests, and businesses were fictional. The local environment file, credentials, public-demo isolation, financial algorithms and deployment settings were not changed.

## Verified boundaries

| Feature | Evidence | Scope / limit |
| --- | --- | --- |
| PDF, PNG and JPEG extraction | Existing multipart tests accept each matching MIME/signature and reject wrong type/signature, missing file and files larger than 5 MiB | Provider is mocked; signature fixtures do not establish real document decoding or OCR accuracy |
| Structured extraction | Zod rejects malformed JSON/fields; missing/invalid dates and unsupported/unsafe amounts become reviewable nulls/warnings | Extraction itself does not save, change revision or infer an expected payment date |
| Editable confirmation | New React test corrects a missing customer field, edits collection date, verifies save is blocked until confirmation, then verifies the explicit validated save | jsdom exercises real React components; no new live-model browser claim |
| Explanation | Existing English/Hindi tests reconcile baseline and selected scenario against deterministic facts; unapproved fields/figures trigger labeled templates | Gemini selects approved focus/next-step enums; application code supplies all amounts, dates and transaction labels |
| Reminder | English/Hindi tests preserve invoice identity, outstanding amount including paise and original due date after partial payment | Provider receives only language and a partly-paid flag; server renders financial facts |
| Editable / copy-only draft | New React test edits the draft and copies only after a click | No messaging transport or automatic send exists in this workflow |
| Authentication / CSRF / ownership | Existing account HTTP tests reject missing sessions and CSRF before parsing uploads or invoking provider; foreign/missing invoice IDs return identical 404s without provider calls | Injected in-memory account storage; no existing application data accessed |
| Timeouts / failures | New tests exercise the installed Google SDK with intercepted fetch, HTTP error mapping, one-attempt behavior, 35-second SDK abort and fixed destination | No network request can leave these SDK tests |
| Public demo | Existing sandbox and production tests verify template-only results and blocked uploads with no injected provider invocation | Public behavior unchanged |
| Secret handling | Provider error payloads are replaced with fixed errors, tested with private-detail markers and console spies; no raw API error logging; local key absent from all three built JS/CSS assets | Literal bundle scan and reviewed paths are evidence, not a comprehensive deployment logging audit |

Upload bytes stay in memory. There are no file persistence or provider tools that can save records or send messages. MIME and magic-byte checks are basic admission checks, not malware scanning or proof that an entire document is valid. Extraction still requires a human to verify the original invoice.

## Small reliability fix

The installed SDK maintains its own timeout controller in addition to the adapter's outer `AbortSignal.timeout(35_000)`. An SDK-first abort raised native `AbortError` while the outer signal was not yet aborted. The adapter incorrectly classified that case as `502 AI_PROVIDER` rather than `504 AI_TIMEOUT`.

An offline installed-SDK test reproduced the incorrect result before the fix. `server/src/ai/gemini.js` now classifies that native abort as a timeout. Deadlines, retries, credentials, authorization, CSRF, financial calculations and provider payloads are unchanged. Explanations/reminders retain labeled template fallback; extraction reports failure and leaves manual entry available.

## Security-sensitive finding left unchanged

`server/src/routes/ai.js` releases its active counter on response `close`. A disconnected HTTP client can therefore free a slot while the provider request continues until its own deadline. A loopback-only diagnostic configured one concurrent slot, left the first mocked provider call unresolved, aborted its client, and observed a second unresolved provider call start: **two provider operations remained active with an HTTP concurrency limit of one**.

The existing request budget still applies (default 12 admissions per minute per router/process); this is not evidence of unlimited requests. However, the default two concurrent slots do not reliably cap in-flight provider operations after disconnects, and process-local budgets reset on restart and do not coordinate multiple instances. This matters for resource usage and potentially billable calls.

No security-sensitive change was applied. Minimal follow-up for separate review: retain a provider-work slot until the operation settles, propagate disconnect cancellation where supported, and test abort races, error paths and exactly-once slot release. Keep authentication and CSRF ahead of processing. Do not add automatic provider retries.

## Model configuration, checked without using the key

- `server/.env` contains a nonempty key and selects `gemini-3.1-flash-lite`; no conflicting inherited model/key override was present during the check. Key validity, billing tier, access and quota were **not** tested.
- The code fallback is `gemini-3.8-flash`. Both identifiers are present in current official documentation. No configuration correction is justified by the offline check.
- The official schedule lists 7 May 2027 as the earliest shutdown date for `gemini-3.1-flash-lite`; recheck before a future release. The default 3.8 Flash has no announced shutdown on that schedule.
- The installed SDK's serialized structured-output request was tested offline for both identifiers. This does not establish that this particular key can call either model.

Official references checked on 5 December 2026:

- [Gemini 3.1 Flash-Lite: model and inputs](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite)
- [Gemini 3.8 Flash](https://aistudio.google.com/docs/models/gemini-3.8-flash)
- [Deprecation schedule](https://aistudio.google.com/docs/deprecations)
- [Pricing for 3.1 Flash-Lite](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite)

## Verification results

- Existing focused mocked AI/API tests: **51 passed** before adding new coverage.
- Final focused set: **70 passed, 0 failed, 0 skipped**, across six files.
- Full regression: **375 passed, 0 failed, 22 skipped**. The 22 skipped tests belong to separately opt-in Atlas suites; R7 did not run them.
- Production build: passed after the adapter fix. Later changes added tests and documentation only.
- `git diff --check`: passed.

The first restricted focused run could not connect to its own localhost test servers (`EACCES`). It was rerun successfully with loopback networking permitted. This was a test-environment restriction, not an AI application failure.

## Files changed in R7

- `server/src/ai/gemini.js`: classify SDK-owned deadline aborts correctly.
- `server/test/gemini-adapter.test.js`: 12 offline installed-SDK transport/configuration/error/deadline tests.
- `server/test/frontend-ai.test.jsx`: five React extraction, manual fallback, size-limit, editable-copy and safe-rendering tests.
- `server/test/ai.integration.test.js`: two partial-payment reminder tests preserving paise, dates and ledger revision.
- `docs/R7_GEMINI_VERIFICATION.md`: evidence, limitations, finding and approval-gated live test plan.

No dependency was installed or changed. Pre-existing workspace changes from prior phases remain separate from these R7 changes.

## Pending live gate — not executed

If separately approved, use the configured **`gemini-3.1-flash-lite`** for exactly seven initially planned generation calls: one fictional PDF extraction, one fictional PNG extraction, one fictional JPEG extraction, English/Hindi shortage explanations, and English/Hindi part-paid reminder drafts. Reuse the fictional PDF in `output/pdf/synthetic-invoice.pdf` and prepare matching synthetic image fixtures before sending. Use in-memory test storage with real authorization/CSRF entry points; Atlas is unnecessary. No automatic retry, alternate model, real customer data or messaging is authorized by this plan.

Current standard paid rates are USD 0.25 per million text/image/video input tokens and USD 1.50 per million output tokens including thinking. **Assuming** 4,000 input tokens and up to the existing 1,500-output-token setting per request, seven calls estimate USD 0.02275 (about USD 0.023). This is a planning estimate, not a measured charge or enforced spending cap; document tokenization, actual usage, quota and billing status require live verification. Free-tier availability must not be assumed for this key. Recheck prices before requesting approval for execution.

Remaining release blockers are current key/model/quota access, real PDF/image extraction accuracy and structured-output compatibility, real latency/outage behavior, and resolution of the disconnect concurrency finding before any broader exposure. Earlier live claims in `FINAL_QA.md` are historical and were not repeated in R7.
