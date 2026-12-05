export async function readApiResponse(response) {
  if (response.status === 204 && response.ok) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const problem = data?.error;
    throw Object.assign(new Error(problem?.fields?.[0]?.message ?? problem?.message ?? 'The request failed.'), {
      code: problem?.code, fields: problem?.fields, status: response.status,
      retryAfter: Math.min(3600, Math.max(0, Number(response.headers.get('Retry-After')) || 0)),
    });
  }
  if (!data) throw new Error('The server returned an invalid response.');
  return data;
}

export async function requestApi(path, options) {
  return readApiResponse(await fetch('/api/v1/' + path, options));
}

// Both modes retain the same financial request contracts. Account mode injects
// its own transport; legacy/public calls keep their original behavior.
export function createWorkspaceApi(request) {
  return {
    requestApi: request,
    async loadWorkspace(signal) {
      const analysis = await request('analysis', { signal });
      if (analysis.mode !== 'public-demo') return { analysis, ledger: null };
      signal.throwIfAborted();
      try { return await request('sandbox', { signal }); }
      catch (error) {
        signal.throwIfAborted();
        const message = error.code === 'SANDBOX_RATE_LIMIT' || error.code === 'SANDBOX_ORIGIN'
          ? error.message : 'The public demo could not load. Try again.';
        throw Object.assign(new Error(message, { cause: error }), { code: 'SANDBOX_LOAD_FAILED' });
      }
    },
    sendApi(path, method, revision, body) {
      return request(path, { method, headers: { 'X-Ledger-Revision': revision, ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body) });
    },
    calculateSandbox(ledger, operation, signal) {
      return request('sandbox', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ synthetic: true, ledger, operation }) });
    },
  };
}

export const legacyApi = createWorkspaceApi(requestApi);

export async function loadWorkspace(signal) {
  return legacyApi.loadWorkspace(signal);
}

export function sendApi(path, method, revision, body) {
  return legacyApi.sendApi(path, method, revision, body);
}

export function calculateSandbox(ledger, operation, signal) {
  return legacyApi.calculateSandbox(ledger, operation, signal);
}
