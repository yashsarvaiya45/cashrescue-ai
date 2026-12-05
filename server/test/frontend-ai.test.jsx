// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiContext } from '../../client/src/auth/ApiContext.jsx';
import { LedgerWorkspace } from '../../client/src/components/LedgerWorkspace.jsx';
import { CrisisAdvisor, InvoiceUpload, ReminderDialog } from '../../client/src/components/AiTools.jsx';
import { createLedgerService } from '../src/ledger/service.js';
import { createMemoryRepository } from '../src/ledger/repository.js';

let root, host, showDescriptor, closeDescriptor;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  showDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  closeDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value() { this.setAttribute('open', ''); } },
    close: { configurable: true, value() { this.removeAttribute('open'); } },
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const [name, descriptor] of [['showModal', showDescriptor], ['close', closeDescriptor]]) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else delete HTMLDialogElement.prototype[name];
  }
  delete globalThis.IS_REACT_ACT_ENVIRONMENT;
});
async function render(element, api) { await act(async () => root.render(<ApiContext.Provider value={api}>{element}</ApiContext.Provider>)); }
async function click(text) {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent.trim() === text);
  expect(button).toBeTruthy(); await act(async () => button.click());
}
async function fill(selector, value, type = 'input') {
  const input = host.querySelector(selector), prototype = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(() => { Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value); input.dispatchEvent(new Event(type, { bubbles: true })); });
}
async function submit() { await act(async () => host.querySelector('dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }
async function attach(file) {
  const input = host.querySelector('input[type="file"]');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(() => input.dispatchEvent(new Event('change', { bubbles: true })));
}
const extracted = {
  source: 'gemini', model: 'gemini-fictional-test', warnings: ['Check the fictional source invoice.'],
  draft: { invoiceNumber: 'FICTIONAL-SCAN-7', customerName: null, amountPaise: 125_025,
    currency: 'INR', issueDate: '2026-11-13', dueDate: '2026-11-25' },
};

describe('AI React workflows with synthetic data and mocked API only', () => {
  it('allows editing missing extraction fields and requires explicit confirmation before saving', async () => {
    const analysis = await createLedgerService(createMemoryRepository(), 'demo').analysis();
    const requestApi = vi.fn(async path => path === 'ai/status' ? { configured: true } : structuredClone(extracted));
    const sendApi = vi.fn().mockResolvedValue({}), onSaved = vi.fn();
    await render(<LedgerWorkspace kind="invoices" analysis={analysis} onSaved={onSaved} onStale={vi.fn()} modeLabel="Fictional test" />, { requestApi, sendApi });
    await click('AI invoice scanner');
    await attach(new File(['%PDF-1.7 fictional only'], 'fictional.pdf', { type: 'application/pdf' }));
    await click('Extract fields');
    expect(host.querySelector('dialog h2').textContent).toBe('Review extracted invoice');
    expect(sendApi).not.toHaveBeenCalled();
    expect(host.querySelector('#ledger-customerName').value).toBe('');
    expect(host.textContent).toContain(extracted.warnings[0]);
    const save = host.querySelector('dialog button[type="submit"]'); expect(save.disabled).toBe(true);
    await fill('#ledger-customerName', 'Fictional corrected customer');
    await fill('#ledger-expectedCollectionDate', '2026-11-27');
    await submit(); expect(sendApi).not.toHaveBeenCalled();
    await act(() => host.querySelector('.confirm-extraction input').click());
    await click('Save invoice');
    expect(sendApi).toHaveBeenCalledOnce();
    expect(sendApi).toHaveBeenCalledWith('invoices', 'POST', analysis.revision, expect.objectContaining({
      invoiceNumber: 'FICTIONAL-SCAN-7', customerName: 'Fictional corrected customer', amountPaise: 125_025,
      receivedPaise: 0, expectedCollectionDate: '2026-11-27', status: 'open',
    }));
    expect(sendApi.mock.calls[0][3]).not.toHaveProperty('currency'); expect(onSaved).toHaveBeenCalledOnce();
  });

  it('shows scanner failure, performs no save and leaves manual entry available', async () => {
    const requestApi = vi.fn(async path => {
      if (path === 'ai/status') return { configured: true };
      throw new Error('Gemini took too long to respond.');
    });
    const onReview = vi.fn(), onManual = vi.fn();
    await render(<InvoiceUpload onClose={vi.fn()} onReview={onReview} onManual={onManual} />, { requestApi });
    await attach(new File(['fictional'], 'fictional.png', { type: 'image/png' })); await click('Extract fields');
    expect(host.querySelector('[role="alert"]').textContent).toContain('too long');
    expect(onReview).not.toHaveBeenCalled(); await click('Enter manually'); expect(onManual).toHaveBeenCalledOnce();
  });

  it('rejects an oversized file in the client before an extraction request', async () => {
    const requestApi = vi.fn().mockResolvedValue({ configured: true });
    await render(<InvoiceUpload onClose={vi.fn()} onReview={vi.fn()} onManual={vi.fn()} />, { requestApi });
    const file = new File(['fictional'], 'fictional.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: 5 * 1024 * 1024 + 1 });
    await attach(file); await click('Extract fields');
    expect(host.querySelector('[role="alert"]').textContent).toContain('5 MiB');
    expect(requestApi).toHaveBeenCalledOnce(); expect(requestApi.mock.calls[0][0]).toBe('ai/status');
  });

  it('keeps a grounded reminder editable and copies only after an explicit click', async () => {
    const sendApi = vi.fn().mockResolvedValue({ source: 'gemini', language: 'en', subject: 'Fictional reminder', body: 'Fictional invoice: ₹1,000 due 25 November 2026.' });
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
    try {
      await render(<ReminderDialog invoice={{ id: 'fictional-7', invoiceNumber: 'FICTIONAL-7', customerName: 'Fictional Customer' }} revision="fictional-revision" onClose={vi.fn()} onStale={vi.fn()} />, { sendApi });
      expect(sendApi).not.toHaveBeenCalled(); await click('Generate draft'); expect(copy).not.toHaveBeenCalled();
      await fill('#reminder-draft', 'Edited fictional draft'); await click('Copy draft');
      expect(copy).toHaveBeenCalledWith('Edited fictional draft'); expect(sendApi).toHaveBeenCalledOnce();
      expect(host.querySelector('button[type="submit"]').textContent).toBe('Generate draft');
      expect(host.querySelector('button[type="submit"]').textContent).not.toContain('Send');
    } finally { delete navigator.clipboard; }
  });

  it('passes the selected scenario and language to the advisor and renders generated text safely', async () => {
    const requestApi = vi.fn().mockResolvedValue({ source: 'template', language: 'hi', reason: 'Gemini is unavailable.', paragraphs: ['नकदी की कमी ₹600 है।', '<img src=x onerror=alert(1)>'] });
    await render(<CrisisAdvisor revision="fictional-revision" scenario={{ actions: [{ invoiceId: 'fictional-7', amountPaise: 60_000, earlyDate: '2026-11-15' }] }} onStale={vi.fn()} />, { requestApi });
    const select = host.querySelector('select');
    await act(() => { select.value = 'hi'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await click('Explain My Cash Crisis');
    expect(JSON.parse(requestApi.mock.calls[0][1].body)).toEqual({ language: 'hi', revision: 'fictional-revision', actions: [{ invoiceId: 'fictional-7', amountPaise: 60_000 }] });
    expect(host.textContent).toContain('Demonstration template'); expect(host.textContent).toContain('₹600');
    expect(host.querySelector('[lang="hi"]').textContent).toContain('<img'); expect(host.querySelector('img')).toBeNull();
  });
});
