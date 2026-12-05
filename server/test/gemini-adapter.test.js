import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeminiProvider, DEFAULT_GEMINI_MODEL } from '../src/ai/gemini.js';

// Exercise the installed SDK, intercepting every transport request before it
// can leave this process. No environment loading, live key or billable call.
const input = {
  instruction: 'Choose wording using fictional facts only.',
  parts: [{ text: 'Fictional test context' }],
  jsonSchema: { type: 'object', properties: { focus: { type: 'string' } }, required: ['focus'] },
};
function provider(model = 'gemini-3.1-flash-lite') {
  return createGeminiProvider({ apiKey: 'fictional-offline-test-key', model });
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Gemini adapter through the installed SDK, offline transport', () => {
  it('does not configure a provider without a key', () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    expect(createGeminiProvider({})).toBeNull(); expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['gemini-3.1-flash-lite', DEFAULT_GEMINI_MODEL])('serializes structured output for %s to the fixed Google origin', async (model) => {
    const fetcher = vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ text: '{"focus":"cash"}' }] } }] }));
    vi.stubGlobal('fetch', fetcher);
    // A process-level base URL must not redirect this adapter's credentials.
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://fictional-untrusted.example');
    try {
      expect(await provider(model).generate(input)).toBe('{"focus":"cash"}');
      expect(fetcher).toHaveBeenCalledOnce();
      const [url, options] = fetcher.mock.calls[0], parsed = new URL(url);
      expect(parsed.origin).toBe('https://generativelanguage.googleapis.com');
      expect(parsed.pathname).toContain(`/models/${model}:generateContent`);
      expect(parsed.searchParams.has('key')).toBe(false);
      expect(new Headers(options.headers).get('x-goog-api-key')).toBe('fictional-offline-test-key');
      const body = JSON.parse(options.body);
      expect(body.contents[0].parts).toEqual(input.parts);
      expect(body.systemInstruction.parts[0].text).toBe(input.instruction);
      expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: input.jsonSchema, maxOutputTokens: 1500 });
      expect(body.tools).toBeUndefined();
      if (model === DEFAULT_GEMINI_MODEL) expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
      else expect(body.generationConfig.thinkingConfig).toBeUndefined();
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([
    [401, 503, 'AI_ACCESS'], [403, 503, 'AI_ACCESS'], [404, 503, 'AI_MODEL'],
    [429, 503, 'AI_QUOTA'], [503, 503, 'AI_BUSY'], [504, 504, 'AI_TIMEOUT'], [500, 502, 'AI_PROVIDER'],
  ])('sanitizes provider HTTP %i without retries or raw error logging', async (remoteStatus, status, code) => {
    const marker = 'FICTIONAL_PRIVATE_PROVIDER_DETAIL';
    const fetcher = vi.fn(async () => Response.json({ error: { code: remoteStatus, message: marker } }, { status: remoteStatus }));
    vi.stubGlobal('fetch', fetcher);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warningLog = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failure = await provider().generate(input).catch(error => error);
    expect(failure).toMatchObject({ status, code }); expect(failure.message).not.toContain(marker);
    expect(fetcher).toHaveBeenCalledOnce(); expect(errorLog).not.toHaveBeenCalled(); expect(warningLog).not.toHaveBeenCalled();
  });

  it('maps network failures to a safe provider error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fictional network detail')));
    await expect(provider().generate(input)).rejects.toMatchObject({ status: 502, code: 'AI_PROVIDER' });
  });

  it('does not start SDK transport for an already cancelled request', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController(); controller.abort();
    await expect(provider().generate({ ...input, signal: controller.signal })).rejects.toMatchObject({ status: 504, code: 'AI_TIMEOUT' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('passes request cancellation to SDK transport and waits for its rejection', async () => {
    let transportReject;
    const fetcher = vi.fn(() => new Promise((_resolve, reject) => { transportReject = reject; }));
    vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController(); let settled = false;
    const result = provider().generate({ ...input, signal: controller.signal }).catch(error => error).finally(() => { settled = true; });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const transportSignal = fetcher.mock.calls[0][1].signal;
    expect(transportSignal.aborted).toBe(false); controller.abort();
    expect(transportSignal.aborted).toBe(true); await Promise.resolve(); expect(settled).toBe(false);
    transportReject(transportSignal.reason);
    expect(await result).toMatchObject({ status: 504, code: 'AI_TIMEOUT' }); expect(fetcher).toHaveBeenCalledOnce();
  });

  it('maps the SDK-owned 35-second abort to timeout even before the outer signal fires', async () => {
    vi.useFakeTimers();
    const outer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(outer.signal);
    const fetcher = vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    }));
    vi.stubGlobal('fetch', fetcher);
    const result = provider().generate(input).catch(error => error);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(35_000);
    expect(timeout).toHaveBeenCalledWith(35_000); expect(outer.signal.aborted).toBe(false);
    expect(await result).toMatchObject({ status: 504, code: 'AI_TIMEOUT' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
