# R7.1 — AI concurrency lifecycle and cancellation

Completed offline on 5 December 2026. This phase resolves the disconnect/concurrency finding recorded in `R7_GEMINI_VERIFICATION.md`. No Gemini request, Atlas access, environment-file change, dependency installation, financial calculation change, commit, push or deployment occurred.

## Root cause

The AI middleware incremented its active counter when admitting an HTTP request and decremented it on response `close`. A browser disconnect closed the response while the provider promise continued running. Subsequent requests could use the released slot before the earlier work settled.

## Correction and lifecycle

The limiter remains private to one AI router instance. Its closure holds the shared admission counters and a WeakMap of request leases. There is no module-level mutable limiter, owner context or shared cancellation signal.

1. Admission reserves a slot before parsing an upload or JSON, preserving the existing memory and rate limits.
2. Parser errors or abandoned uploads can release their slot before a handler starts, because no provider operation has begun.
3. Once the handler starts, a disconnect aborts only its request-local cancellation signal. It does **not** release the slot.
4. The handler awaits the entire operation, including provider settlement. Its `finally` releases the slot through an idempotent function and removes request/response listeners.
5. An abort notification alone is never treated as confirmation of settlement. A provider that ignores cancellation retains its slot until its promise resolves or rejects. There is no early-release `Promise.race` and no queue of deferred provider work.
6. After disconnect, the handler suppresses response writes/errors to the unavailable client. Connected requests retain the existing response/error paths.

The reservation conservatively also covers upload parsing, owner-ledger reads, validation, structured output validation and text rendering around the provider call. It may remain occupied slightly longer than transport work, but never becomes available while that request's awaited provider operation is pending.

A request-local provider wrapper checks cancellation before initiating a provider operation. The Gemini adapter accepts that signal and combines it with its existing 35-second deadline using `AbortSignal.any`. The SDK receives the combined signal. An already-cancelled request does not start transport. The SDK promise is still awaited before the slot can be released.

Defaults remain **two concurrent slots**, **12 admissions per 60 seconds**, **35-second provider deadlines**, and **one SDK attempt**. `AI_RATE_LIMIT`/429 with Retry-After, `AI_TIMEOUT`/504 and the remaining provider errors are preserved. Explanation/reminder fallbacks remain labeled templates. Public mode still disables the provider and uploads. Authentication, CSRF, origin checks, owner selection, input schemas and financial algorithms were not changed.

## Files changed in R7.1

| File | Change |
| --- | --- |
| `server/src/routes/ai.js` | Request leases, settlement-owned release, disconnect cancellation and request-local provider wrapper |
| `server/src/ai/gemini.js` | Combine caller cancellation with the unchanged deadline; reject already-aborted calls before SDK transport |
| `server/test/ai-lifecycle.integration.test.js` | Twelve controlled-promise HTTP lifecycle/security tests |
| `server/test/gemini-adapter.test.js` | Two additional installed-SDK tests with intercepted transport |
| `docs/R7_1_AI_LIFECYCLE.md` | Lifecycle contract, evidence and limitations |

## Tests and evidence

The first targeted regression failed against the previous implementation because disconnect cancellation was not propagated. After the fix, all of the following pass with fictional inputs and controlled provider promises:

| Lifecycle case | Result |
| --- | --- |
| Successful pending call blocks another request until settlement | Passed |
| Provider rejection preserves 502 and restores capacity | Passed |
| Provider timeout preserves 504 and restores capacity | Passed |
| Client disconnect with provider ignoring cancellation retains the slot, even across rate-window rollover and repeated new requests | Passed |
| Abort signal arrives but cancellation rejection is delayed: slot remains occupied until rejection | Passed |
| Abort-first and completion-first lifecycle orders: no double release and no cancellation leakage into later requests | Both passed |
| Abort-first and completion-first in the same event-loop turn: exactly two later operations can run; the third is rejected | Both passed |
| Abandoned partial multipart upload never invokes a provider and restores capacity | Passed |
| Invalid JSON input / missing upload restores capacity without invoking a provider | Passed |
| Authenticated owners share capacity while retaining their own invoice data and cancellation state | Passed |

The SDK tests separately show that a pre-aborted caller signal causes zero transport calls, and that caller cancellation reaches SDK transport without settling the adapter promise until transport actually rejects. Existing deadline/error mapping tests remain passing.

The focused set also reruns public sandbox isolation, production-origin protections, existing AI API behavior, React AI workflows and authenticated financial API security.

- Focused AI/security set: **84 passed, 0 failed, 0 skipped**, seven files.
- Full regression: **389 passed, 0 failed, 22 skipped**, 27 passing files and two skipped files. The skipped cases are the separately opt-in Atlas integration suites; none were run in R7.1.
- Production build: **passed**.
- `git diff --check`: **passed**.

Tests use loopback servers, in-memory storage and mocked provider operations/transport. No real customer documents or financial data were used. Test servers close during teardown.

## Remaining limits and live-test readiness

The identified local concurrency bypass is fixed and offline-verified. A provider that never settles, including one that ignores both cancellation and its own deadline, will retain a slot rather than permit additional work. The concrete Gemini adapter retains both its deadline and SDK timeout; do not substitute providers that resolve early while continuing untracked background work.

Cancellation confirms the application's transport/promise lifecycle, not that Google's remote computation has stopped or that a request cannot incur a charge. That provider-side behavior was not tested. Budgets remain local to each router/process and reset on restart; separate processes need coordinated limits before broader deployment. No persistent billing cap or distributed admission system was added.

The code is ready for the **separately approved seven-call synthetic live verification plan** recorded in R7. Key/model access, quota, real document decoding/extraction, latency and provider-side cancellation/billing remain unverified. R7.1 does not authorize or execute those calls, enable account mode publicly, or establish production readiness.

Simple Hinglish: browser band hona aur Gemini ka kaam khatam hona alag events hain. Ab disconnect par cancellation signal jaata hai, lekin slot tabhi free hota hai jab pending kaam resolve ya reject hota hai. Agar provider signal ignore kare, doosra request us slot ko use nahi kar sakta. Har slot ek hi baar release hota hai, aur har request ka cancellation signal alag rehta hai.
