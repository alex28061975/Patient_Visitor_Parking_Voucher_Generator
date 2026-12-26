import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import {
  setSupabaseClientOverride,
  updatePermitInSupabase,
  syncPermitsToSupabase,
  fetchPermitsFromSupabase,
  getLastCloudSyncError,
  NO_EMAIL_MISSING_COLUMN_ERROR_MESSAGE,
  type CloudSyncErrorDetail
} from '../lib/supabase';
import {
  areSupabasePermitSnapshotsEqual,
  areReconciledPermitsEquivalent,
  getRecordPrimaryKey,
  getRecordKeys
} from '../utils/dispatchUtils';
import { autoCancelDuplicates } from '../App';
import type { CsvPermitRecord } from '../utils/csvParser';

const require = createRequire(import.meta.url);
let jsdomAvailable = false;
let JSDOMClass: any = null;
try {
  const jsdomPkg = require('jsdom');
  JSDOMClass = jsdomPkg.JSDOM;
  jsdomAvailable = true;
} catch {
  jsdomAvailable = false;
}

function setupJsdom(clipboardWriteCalls?: unknown[]) {
  const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/'
  });
  const win = dom.window;
  globalThis.window = win as any;
  globalThis.document = win.document;
  if (clipboardWriteCalls) {
    Object.defineProperty(win.navigator, 'clipboard', {
      value: {
        write: async (items: any) => {
          clipboardWriteCalls.push(items);
        }
      },
      configurable: true
    });
    (globalThis as any).ClipboardItem = class {
      constructor(public data: any) {}
    };
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {}
  } as any;
  globalThis.matchMedia = win.matchMedia || ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false
  }) as any);
  globalThis.ResizeObserver = win.ResizeObserver || class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.MutationObserver = win.MutationObserver || class {
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  };
  globalThis.MouseEvent = win.MouseEvent;
  globalThis.getComputedStyle = win.getComputedStyle;
  globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));
  return dom;
}

describe('Cancel – no email Test Suite (cancel_no_email.test.ts)', () => {
  const permitBase: Omit<CsvPermitRecord, 'id' | 'formId' | 'vrm' | 'driverName'> = {
    dateRequired: '2026-12-11',
    validFrom: '2026-12-11',
    validTo: '2026-12-17',
    hospital: 'Whipps Cross Hospital',
    ward: 'Acorn Ward',
    email: 'driver@example.com'
  };

  it('renders DUPLICATE_VRM noEmailResolvedAt with sent original as REPLACED + arrow + enabled Unsend, while non-duplicate / unsent-original keeps No email + Undo', { skip: !jsdomAvailable }, async () => {
    const clipboardWrites: unknown[] = [];
    const dom = setupJsdom(clipboardWrites);
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const originalSent: CsvPermitRecord = {
      ...permitBase,
      id: '9100',
      formId: '9100',
      vrm: 'AB12XYZ',
      driverName: 'Alice Original',
      submissionTime: '2026-12-11T08:00:00Z',
      voucherCode: 'VCH_ORIG_9100',
      prePaidCode: 'VCH_ORIG_9100',
      status: 'SENT',
      isDispatched: true,
      dispatchedAt: '2026-12-11T08:15:00Z'
    } as any;

    const reappliedDup: CsvPermitRecord = {
      ...permitBase,
      id: '9101',
      formId: '9101',
      vrm: 'AB12XYZ',
      driverName: 'Alice Reapplied',
      submissionTime: '2026-12-11T10:00:00Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    } as any;

    const standaloneCancelled: CsvPermitRecord = {
      ...permitBase,
      id: '9102',
      formId: '9102',
      vrm: 'CD34EFG',
      driverName: 'Charlie Manual Cancel',
      submissionTime: '2026-12-11T10:30:00Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    } as any;

    const dispatchedCancelled: CsvPermitRecord = {
      ...permitBase,
      id: '9103',
      formId: '9103',
      vrm: 'AB12XYZ',
      driverName: 'Alice Dispatched Cancel',
      submissionTime: '2026-12-11T11:00:00Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    } as any;

    const unsentOriginal: CsvPermitRecord = {
      ...permitBase,
      id: '9104',
      formId: '9104',
      vrm: 'EF56HIJ',
      driverName: 'Eve Unsent Original',
      submissionTime: '2026-12-11T07:00:00Z',
      voucherCode: 'VCH_UNSENT_9104',
      status: 'PENDING',
      isDispatched: false
    } as any;

    const dupWithUnsentOrig: CsvPermitRecord = {
      ...permitBase,
      id: '9105',
      formId: '9105',
      vrm: 'EF56HIJ',
      driverName: 'Eve Dup Unsent',
      submissionTime: '2026-12-11T09:00:00Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    } as any;

    const expiredCancelled: CsvPermitRecord = {
      ...permitBase,
      id: '9106',
      formId: '9106',
      vrm: 'GH78KLM',
      driverName: 'Grace Expired Cancel',
      submissionTime: '2026-12-11T09:30:00Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'EXPIRED',
      noEmailResolvedAt: '2026-12-11T09:40:00.000Z'
    } as any;

    const realOrigSent: CsvPermitRecord = {
      ...permitBase,
      id: '9107',
      formId: '9107',
      vrm: 'JK90NOP',
      driverName: 'Henry Real Orig',
      submissionTime: '2026-12-11T07:00:00Z',
      voucherCode: 'VCH_REAL_9107',
      status: 'SENT',
      isDispatched: true,
      dispatchedAt: '2026-12-11T08:00:00Z',
      replacementSentAt: '2026-12-11T10:30:00Z'
    } as any;

    const realReplacedDup: CsvPermitRecord = {
      ...permitBase,
      id: '9108',
      formId: '9108',
      vrm: 'JK90NOP',
      driverName: 'Henry Real Replaced',
      submissionTime: '2026-12-11T09:30:00Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    } as any;

    const dispatchedKeys = [
      getRecordPrimaryKey(originalSent),
      ...getRecordKeys(originalSent),
      getRecordPrimaryKey(dispatchedCancelled),
      ...getRecordKeys(dispatchedCancelled),
      getRecordPrimaryKey(realOrigSent),
      ...getRecordKeys(realOrigSent)
    ].filter(Boolean) as string[];

    let dbState: CsvPermitRecord[] = [
      originalSent,
      reappliedDup,
      standaloneCancelled,
      dispatchedCancelled,
      unsentOriginal,
      dupWithUnsentOrig,
      expiredCancelled,
      realOrigSent,
      realReplacedDup
    ];
    const initialReappliedDupSnapshot = JSON.parse(JSON.stringify(reappliedDup));
    const initialEmailTracking: Record<string, any> = {};
    const sendCalls: CsvPermitRecord[] = [];
    const resendCalls: CsvPermitRecord[] = [];
    const unsendCalls: CsvPermitRecord[] = [];
    const saveCalls: CsvPermitRecord[] = [];

    const renderCentre = async () => {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: dbState,
            vouchersDatabase: [
              { code: 'VCH_NEW_9100', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active' }
            ] as any,
            dispatchedKeys,
            unsentKeys: [],
            emailTracking: initialEmailTracking,
            dateRangeFilter: 'all',
            processingDate: '2026-12-11',
            onSelectRecord: () => {},
            onSendRecord: (r) => { sendCalls.push(r); },
            onResendRecord: async (r) => { resendCalls.push(r); return true; },
            onUnsendRecord: (r) => { unsendCalls.push(r); },
            onSaveRecord: async (updated) => {
              saveCalls.push(updated);
              dbState = dbState.map((item) => (item.id === updated.id ? { ...item, ...updated } : item));
              await renderCentre();
            }
          })
        );
      });
    };

    await renderCentre();

    const getRowByDriver = (name: string) =>
      Array.from(container.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes(name));

    // Initial state: 2 re-applied notices (reappliedDup + dispatchedCancelled)
    assert.ok(container.textContent?.includes('Re-applied (2)'));

    // Real replaced duplicate row keeps disabled red Unsend and replacement tooltip
    const realReplacedRow = getRowByDriver('Henry Real Replaced')!;
    const realReplacedUnsendBtn = Array.from(realReplacedRow.querySelectorAll('td')[12].querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Unsend'
    ) as HTMLButtonElement;
    assert.ok(realReplacedUnsendBtn, 'Real replaced row must show Unsend');
    assert.equal(realReplacedUnsendBtn.disabled, true, 'Real replaced row Unsend must stay disabled');

    // 1. Send replacement row chevron menu exposes both "Send cancellation" and "Cancel – no email"
    const reappliedRow = getRowByDriver('Alice Reapplied')!;
    assert.ok(reappliedRow);
    const repChevron = reappliedRow.querySelectorAll('td')[12].querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement;
    assert.ok(repChevron, 'Send replacement row must have dropdown trigger');

    await act(async () => {
      repChevron.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    const repMenuItems = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent?.trim());
    assert.ok(repMenuItems.includes('Send cancellation'), 'Send replacement dropdown must include Send cancellation');
    assert.ok(repMenuItems.includes('Cancel – no email'), 'Send replacement dropdown must include Cancel – no email');

    // Click "Cancel – no email" on reappliedDup (#9101)
    const cancelNoEmailItem1 = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === 'Cancel – no email'
    ) as HTMLButtonElement;
    await act(async () => {
      cancelNoEmailItem1.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });

    assert.equal(sendCalls.length, 0, 'Cancel – no email must NOT trigger onSendRecord');
    assert.equal(resendCalls.length, 0, 'Cancel – no email must NOT trigger onResendRecord');
    assert.equal(unsendCalls.length, 0, 'Cancel – no email must NOT trigger onUnsendRecord');
    assert.equal(clipboardWrites.length, 0, 'Cancel – no email must NOT touch clipboard');
    assert.equal(saveCalls.length, 1);

    const savedDup = saveCalls[0];
    assert.ok(savedDup.noEmailResolvedAt && !isNaN(Date.parse(savedDup.noEmailResolvedAt)), 'noEmailResolvedAt must be a valid ISO timestamp');
    assert.equal(savedDup.cancellationReason, 'DUPLICATE_VRM', 'cancellationReason must remain DUPLICATE_VRM');
    assert.equal(savedDup.status, 'CANCELLED', 'status must remain CANCELLED');
    assert.equal(savedDup.isCancelled, true);
    assert.equal(savedDup.isDispatched, undefined, 'isDispatched must NOT be set');
    assert.equal(savedDup.dispatchedAt, undefined, 'dispatchedAt must NOT be set');
    assert.equal(savedDup.replacementSentAt, undefined, 'replacementSentAt must NOT be set');

    // Verify duplicate with sent original renders as REPLACED:
    // - Voucher code cell: clickable "→ #9100"
    // - Status cell: amber "REPLACED" chip with exact tooltip, NO "No email" label
    // - Dates / ward / hospital unchanged
    // - Actions cell: Edit button + ENABLED red "Unsend" button (NO "Undo")
    const reappliedRowAfter = getRowByDriver('Alice Reapplied')!;
    const reappliedCells = reappliedRowAfter.querySelectorAll('td');
    const voucherCell = reappliedCells[5];
    const reappliedStatusCell = reappliedCells[11];
    const reappliedActionsCell = reappliedCells[12];

    const arrowSpan = voucherCell.querySelector('[role="button"]') as HTMLElement;
    assert.ok(arrowSpan, 'Duplicate with sent original must render clickable arrow');
    assert.equal(arrowSpan.textContent?.trim(), '→ #9100');

    assert.equal(reappliedStatusCell.querySelectorAll('button').length, 0, 'Status cell must stay strictly read-only');
    assert.equal(reappliedStatusCell.textContent?.trim(), 'REPLACED', 'Status chip must show REPLACED');
    assert.equal(reappliedStatusCell.querySelector('[data-testid="no-email-label"]'), null, 'REPLACED duplicate must not show No email label');
    const replacedChip = reappliedStatusCell.querySelector('span') as HTMLSpanElement;
    assert.equal(
      replacedChip.title,
      'Cancelled as a duplicate. No email sent; original #9100 already sent.',
      'REPLACED chip must use no-email duplicate tooltip'
    );

    assert.ok(reappliedRowAfter.textContent?.includes('Acorn Ward'));
    assert.ok(reappliedRowAfter.textContent?.includes('Whipps Cross Hospital'));
    assert.ok(reappliedRowAfter.textContent?.includes('11/12/2026'));

    const editBtn = Array.from(reappliedActionsCell.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Edit');
    const unsendBtn = Array.from(reappliedActionsCell.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Unsend') as HTMLButtonElement;
    assert.ok(editBtn, 'Row must keep Edit button');
    assert.ok(unsendBtn, 'Duplicate REPLACED row must show Unsend button');
    assert.equal(unsendBtn.disabled, false, 'Unsend button on no-email REPLACED duplicate must be ENABLED');
    assert.ok(unsendBtn.className.includes('bg-[#dc2626]'), 'Unsend button must use red style');
    assert.equal(unsendBtn.title, 'Unsend – restores this row to how it was before Cancel – no email');
    assert.equal(reappliedActionsCell.textContent?.includes('Undo'), false, 'Duplicate REPLACED row must not show Undo label');
    assert.equal(reappliedActionsCell.querySelector('button[data-action-dropdown-trigger]'), null, 'REPLACED row must not expose dropdown trigger');
    assert.ok(container.textContent?.includes('Re-applied (1)'), 'Resolved row must be excluded from Re-applied count');

    // Clicking "→ #9100" filters by VRM (AB12XYZ)
    const searchInput = container.querySelector('input[placeholder*="Search"]') as HTMLInputElement;
    await act(async () => {
      arrowSpan.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(searchInput.value, 'AB12XYZ', 'Clicking arrow must filter search by VRM');
    assert.ok(getRowByDriver('Alice Original'));
    assert.ok(getRowByDriver('Alice Reapplied'));
    assert.equal(Boolean(getRowByDriver('Charlie Manual Cancel')), false);

    // Clear search
    const clearSearchBtn = container.querySelector('button[title="Clear search"]') as HTMLButtonElement;
    await act(async () => {
      clearSearchBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });

    // Verify REPLACED filter includes Alice Reapplied, while REAPPLIED, PENDING, and CANCELLED filters exclude it
    const statusSelect = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      statusSelect.value = 'REPLACED';
      statusSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    assert.ok(getRowByDriver('Alice Reapplied'), 'REPLACED filter must include DUPLICATE_VRM noEmailResolvedAt row with sent original');
    assert.ok(getRowByDriver('Henry Real Replaced'), 'REPLACED filter still includes real replaced rows');
    assert.equal(Boolean(getRowByDriver('Grace Expired Cancel')), false, 'REPLACED filter must exclude EXPIRED no-email rows');

    await act(async () => {
      statusSelect.value = 'REAPPLIED';
      statusSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    assert.equal(Boolean(getRowByDriver('Alice Reapplied')), false, 'REAPPLIED filter must exclude noEmailResolvedAt row');

    await act(async () => {
      statusSelect.value = 'PENDING';
      statusSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    assert.equal(Boolean(getRowByDriver('Alice Reapplied')), false, 'PENDING filter must exclude noEmailResolvedAt row');

    await act(async () => {
      statusSelect.value = 'CANCELLED';
      statusSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    assert.equal(Boolean(getRowByDriver('Alice Reapplied')), false, 'CANCELLED filter excludes REPLACED rows');
    assert.ok(getRowByDriver('Grace Expired Cancel'), 'CANCELLED filter keeps non-duplicate No email row');

    await act(async () => {
      statusSelect.value = 'ALL';
      statusSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });

    // Verify EXPIRED non-duplicate shows CANCELLED badge only (no "No email" label) and red "Unsend" button
    const expiredRow = getRowByDriver('Grace Expired Cancel')!;
    assert.equal(expiredRow.querySelector('[data-testid="no-email-label"]'), null, 'EXPIRED row must not show No email label');
    assert.equal(expiredRow.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED', 'EXPIRED row shows only CANCELLED badge');
    assert.ok(expiredRow.querySelectorAll('td')[12].textContent?.includes('Unsend'), 'EXPIRED row shows Unsend button');
    assert.equal(expiredRow.querySelectorAll('td')[12].textContent?.includes('Undo'), false, 'EXPIRED row must not show Undo button');

    // 2. Dispatched cancelled row must NOT expose "Cancel – no email" in its dropdown
    const dispCancelRow = getRowByDriver('Alice Dispatched Cancel')!;
    const dispChevron = dispCancelRow.querySelectorAll('td')[12].querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement;
    await act(async () => {
      dispChevron.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    const dispMenuItems = Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent?.trim());
    assert.ok(dispMenuItems.includes('Unsend'));
    assert.equal(dispMenuItems.includes('Cancel – no email'), false, 'Dispatched row must not show Cancel – no email');

    // 3. Normal "Send" (Send cancellation fallback) rows: MANUAL and DUPLICATE_VRM with UNSENT original show CANCELLED badge only + red "Unsend"
    const standaloneRow = getRowByDriver('Charlie Manual Cancel')!;
    assert.equal(standaloneRow.querySelectorAll('td')[12].querySelectorAll('button')[1].textContent?.trim(), 'Send');
    const standaloneChevron = standaloneRow.querySelectorAll('td')[12].querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement;
    await act(async () => {
      standaloneChevron.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    const cancelNoEmailItem2 = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === 'Cancel – no email'
    ) as HTMLButtonElement;
    await act(async () => {
      cancelNoEmailItem2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(saveCalls.length, 2);
    assert.equal(saveCalls[1].cancellationReason, 'MANUAL');
    assert.equal(getRowByDriver('Charlie Manual Cancel')?.querySelector('[data-testid="no-email-label"]'), null);
    assert.equal(getRowByDriver('Charlie Manual Cancel')?.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');
    assert.ok(getRowByDriver('Charlie Manual Cancel')?.querySelectorAll('td')[12].textContent?.includes('Unsend'));
    assert.equal(getRowByDriver('Charlie Manual Cancel')?.querySelectorAll('td')[12].textContent?.includes('Undo'), false);

    const unsentDupRow = getRowByDriver('Eve Dup Unsent')!;
    const unsentDupChevron = unsentDupRow.querySelectorAll('td')[12].querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement;
    await act(async () => {
      unsentDupChevron.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    const cancelNoEmailItem3 = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (el) => el.textContent?.trim() === 'Cancel – no email'
    ) as HTMLButtonElement;
    await act(async () => {
      cancelNoEmailItem3.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(saveCalls.length, 3);
    const unsentDupAfter = getRowByDriver('Eve Dup Unsent')!;
    assert.equal(unsentDupAfter.querySelector('[data-testid="no-email-label"]'), null, 'DUPLICATE_VRM with unsent original must not show No email label');
    assert.equal(unsentDupAfter.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');
    assert.ok(unsentDupAfter.querySelectorAll('td')[12].textContent?.includes('Unsend'), 'DUPLICATE_VRM with unsent original shows Unsend button');
    assert.equal(unsentDupAfter.querySelectorAll('td')[12].textContent?.includes('Undo'), false);

    // 4. Click enabled red "Unsend" on REPLACED Alice Reapplied -> opens red REPLACED popup and changes nothing
    const unsendDuplicateBtn = Array.from(getRowByDriver('Alice Reapplied')!.querySelectorAll('td')[12].querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Unsend'
    ) as HTMLButtonElement;
    assert.ok(unsendDuplicateBtn);
    assert.equal(unsendDuplicateBtn.disabled, false);
    await act(async () => {
      unsendDuplicateBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });

    const replacedDialog = dom.window.document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    assert.ok(replacedDialog, 'Clicking Unsend on REPLACED row must open the red replaced warning popup');
    assert.ok(
      replacedDialog.textContent?.includes('#9101 was replaced by #9100. A new code here will not work and will be wasted. Change the code on #9100 instead.'),
      'Popup must show exact REPLACED warning message with row numbers from data'
    );
    const replacedCancelBtn = Array.from(replacedDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Cancel'
    ) as HTMLButtonElement;
    await act(async () => {
      replacedCancelBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });

    assert.equal(dom.window.document.body.querySelector('[role="dialog"]'), null, 'Cancel must close popup');
    assert.equal(unsendCalls.length, 0, 'Unsend on REPLACED duplicate must NOT call onUnsendRecord / unmarkAsDispatched');
    assert.equal(saveCalls.length, 3, 'Unsend on REPLACED duplicate must NOT save or mutate any row');

    // Original permit #9100 and duplicate #9101 remain completely untouched & emailTracking untouched
    const origAfter = dbState.find((r) => r.id === '9100')!;
    assert.equal(origAfter.status, 'SENT');
    assert.equal(origAfter.isDispatched, true);
    assert.equal(origAfter.replacementSentAt, undefined);
    assert.deepEqual(initialEmailTracking, {}, 'emailTracking must remain completely untouched');
    assert.ok(getRowByDriver('Alice Reapplied')!.textContent?.includes('REPLACED'), 'REPLACED chip must remain unchanged');
    assert.ok(getRowByDriver('Alice Reapplied')!.textContent?.includes('→ #9100'), 'Arrow must remain unchanged');
    assert.equal(dbState.find((r) => r.id === '9101')!.noEmailResolvedAt !== undefined, true, 'noEmailResolvedAt must stay set');

    // 5. Red "Unsend" on non-duplicate MANUAL row opens new popup, and clicking Yes clears noEmailResolvedAt and returns to Send
    const manualUnsendBtn = Array.from(getRowByDriver('Charlie Manual Cancel')!.querySelectorAll('td')[12].querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Unsend'
    ) as HTMLButtonElement;
    assert.ok(manualUnsendBtn);
    assert.ok(manualUnsendBtn.className.includes('bg-[#dc2626]'), 'Unsend button must be red');
    await act(async () => {
      manualUnsendBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    const undoDialog = dom.window.document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    assert.ok(undoDialog, 'Unsend on non-REPLACED Cancel - no email row must open confirmation popup');
    assert.ok(
      undoDialog.textContent?.includes('Unsend #9102? No email was sent. The permit will return to pending.'),
      'Popup must show exact new no-email Unsend message'
    );
    const undoYesBtn = Array.from(undoDialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Yes'
    ) as HTMLButtonElement;
    await act(async () => {
      undoYesBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    assert.equal(saveCalls.length, 4);
    assert.equal(saveCalls[3].noEmailResolvedAt, undefined);
    assert.equal(saveCalls[3].cancellationReason, 'MANUAL');
    assert.equal(getRowByDriver('Charlie Manual Cancel')?.querySelector('[data-testid="no-email-label"]'), null);
    assert.equal(getRowByDriver('Charlie Manual Cancel')?.querySelectorAll('td')[12].querySelectorAll('button')[1].textContent?.trim(), 'Send');

    await act(async () => root.unmount());
    container.remove();
  });

  it('prioritizes noEmailResolution / isReplacedRow over showSendReplacementAction when noEmailResolvedAt is set on a Send replacement row', { skip: !jsdomAvailable }, async () => {
    const dom = setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const orig: CsvPermitRecord = {
      ...permitBase,
      id: '9400',
      formId: '9400',
      vrm: 'PR10ABC',
      driverName: 'Priya Original',
      submissionTime: '2026-12-11T08:00:00Z',
      voucherCode: 'VCH_9400',
      status: 'SENT',
      isDispatched: true,
      dispatchedAt: '2026-12-11T08:10:00Z'
    } as any;

    const dupRowBase: CsvPermitRecord = {
      ...permitBase,
      id: '9401',
      formId: '9401',
      vrm: 'PR10ABC',
      driverName: 'Priya Duplicate',
      submissionTime: '2026-12-11T09:30:00Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    } as any;

    const dispatchedKeys = [getRecordPrimaryKey(orig), ...getRecordKeys(orig)].filter(Boolean) as string[];

    const renderWithRecords = async (dupRecord: CsvPermitRecord) => {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [orig, dupRecord],
            vouchersDatabase: [
              { code: 'VCH_9400', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'used' }
            ] as any,
            dispatchedKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-11',
            onSelectRecord: () => {},
            onSendRecord: () => {}
          })
        );
      });
    };

    const getDupRow = () =>
      Array.from(container.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes('Priya Duplicate'))!;

    // 1. Initially, without noEmailResolvedAt, row normally shows "Send replacement"
    await renderWithRecords(dupRowBase);
    const beforeRow = getDupRow();
    assert.ok(beforeRow.querySelectorAll('td')[12].textContent?.includes('Send replacement'), 'Row must initially show Send replacement');
    assert.equal(beforeRow.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');

    // 2. With noEmailResolvedAt set, isReplacedRow takes priority over showSendReplacementAction -> REPLACED / "→ #9400" / enabled Unsend
    await renderWithRecords({
      ...dupRowBase,
      noEmailResolvedAt: '2026-12-11T10:00:00.000Z'
    });
    const afterRow = getDupRow();
    assert.equal(afterRow.querySelectorAll('td')[5].textContent?.trim(), '→ #9400');
    assert.equal(afterRow.querySelectorAll('td')[11].textContent?.trim(), 'REPLACED');
    assert.equal(afterRow.querySelectorAll('td')[12].textContent?.includes('Send replacement'), false, 'Send replacement must NOT appear');
    const unsendBtn = Array.from(afterRow.querySelectorAll('td')[12].querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Unsend'
    ) as HTMLButtonElement;
    assert.ok(unsendBtn, 'Row must render Unsend');
    assert.equal(unsendBtn.disabled, false);

    await act(async () => root.unmount());
    container.remove();
  });

  it('autoCancelDuplicates keeps CANCELLED/DUPLICATE_VRM/EXPIRED/MANUAL and not dispatched when noEmailResolvedAt is set', () => {
    const records: CsvPermitRecord[] = [
      {
        ...permitBase,
        id: '9200',
        formId: '9200',
        vrm: 'DU99AAA',
        driverName: 'Winner Driver',
        completionTime: '2026-12-11T08:00:00Z',
        voucherCode: 'VCH_9200',
        status: 'SENT',
        isDispatched: true
      },
      {
        ...permitBase,
        id: '9201',
        formId: '9201',
        vrm: 'DU99AAA',
        driverName: 'Dup No Email',
        completionTime: '2026-12-11T09:00:00Z',
        voucherCode: 'CANCELLED',
        status: 'CANCELLED',
        isCancelled: true,
        cancellationReason: 'DUPLICATE_VRM',
        noEmailResolvedAt: '2026-12-11T09:15:00.000Z'
      },
      {
        ...permitBase,
        id: '9202',
        formId: '9202',
        vrm: 'MA99BBB',
        driverName: 'Manual No Email',
        completionTime: '2026-12-11T09:00:00Z',
        voucherCode: 'CANCELLED',
        status: 'CANCELLED',
        isCancelled: true,
        cancellationReason: 'MANUAL',
        noEmailResolvedAt: '2026-12-11T09:20:00.000Z'
      }
    ];

    const reconciled = autoCancelDuplicates(records, {
      dispatchedKeys: ['9200'],
      unsentKeys: [],
      dispatchHistoryLoaded: true
    });

    const dup = reconciled.find((r) => r.id === '9201')!;
    assert.equal(dup.status, 'CANCELLED');
    assert.equal(dup.isCancelled, true);
    assert.equal(dup.cancellationReason, 'DUPLICATE_VRM');
    assert.equal(dup.noEmailResolvedAt, '2026-12-11T09:15:00.000Z');
    assert.equal(dup.isDispatched, undefined);
    assert.equal(dup.dispatchedAt, undefined);
    assert.equal(dup.replacementSentAt, undefined);

    const manual = reconciled.find((r) => r.id === '9202')!;
    assert.equal(manual.status, 'CANCELLED');
    assert.equal(manual.isCancelled, true);
    assert.equal(manual.cancellationReason, 'MANUAL');
    assert.equal(manual.noEmailResolvedAt, '2026-12-11T09:20:00.000Z');
    assert.equal(manual.isDispatched, undefined);
  });

  it('syncs noEmailResolvedAt across devices via Supabase, triggers snapshot/reconciled equality diffs, and falls back gracefully if column is missing', async () => {
    const recBase: CsvPermitRecord = {
      ...permitBase,
      id: '9301',
      formId: '9301',
      vrm: 'SY99CCC',
      driverName: 'Sync Driver',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    };

    const recResolved: CsvPermitRecord = {
      ...recBase,
      noEmailResolvedAt: '2026-12-11T12:00:00.000Z'
    };

    assert.equal(areSupabasePermitSnapshotsEqual([recBase], [recResolved]), false, 'Snapshot check must detect set noEmailResolvedAt');
    assert.equal(areSupabasePermitSnapshotsEqual([recResolved], [recBase]), false, 'Snapshot check must detect Undo');
    assert.equal(areReconciledPermitsEquivalent([recBase], [recResolved]), false, 'Reconciled check must detect set noEmailResolvedAt');
    assert.equal(areReconciledPermitsEquivalent([recResolved], [recBase]), false, 'Reconciled check must detect Undo');
    assert.equal(areSupabasePermitSnapshotsEqual([recResolved], [{ ...recResolved }]), true);

    // Part A: Cross-device Supabase mock WITH no_email_resolved_at column
    const permitsTable = new Map<string, Record<string, any>>([
      [
        '9301',
        {
          id: '9301',
          hospital: 'Whipps Cross Hospital',
          ward: 'Acorn Ward',
          date_required: '2026-12-11',
          date_expiry: '2026-12-17',
          vrm: 'SY99CCC',
          driver_name: 'Sync Driver',
          email: 'driver@example.com',
          voucher_code: 'CANCELLED',
          cancellation_reason: 'DUPLICATE_VRM',
          no_email_resolved_at: null,
          created_at: '2026-12-11T08:00:00.000Z'
        }
      ]
    ]);

    const dispatchedHistoryMutations: any[] = [];
    const makeMockClient = (missingColumns: Set<string>) => ({
      from: (table: string) => ({
        select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
          const rows = Array.from(permitsTable.values()).map((r) => ({ ...r }));
          if (opts?.head) {
            return Promise.resolve({ data: null, count: rows.length, error: null });
          }
          return {
            range: () => ({
              order: () => ({
                gte: async () => ({ data: rows, error: null }),
                then: (resolve: any) => resolve({ data: rows, error: null })
              }),
              then: (resolve: any) => resolve({ data: rows, error: null })
            }),
            then: (resolve: any) => resolve({ data: rows, error: null })
          };
        },
        upsert: async (payload: any) => {
          if (table === 'dispatched_history') {
            dispatchedHistoryMutations.push({ op: 'upsert', payload });
          }
          const list = Array.isArray(payload) ? payload : [payload];
          for (const item of list) {
            for (const key of Object.keys(item)) {
              if (missingColumns.has(key.toLowerCase())) {
                return {
                  data: null,
                  error: {
                    code: 'PGRST204',
                    message: `Could not find the '${key}' column of 'permits' in the schema cache`
                  }
                };
              }
            }
          }
          for (const item of list) {
            permitsTable.set(String(item.id), { ...permitsTable.get(String(item.id)), ...item });
          }
          return { data: list, error: null };
        },
        delete: () => {
          dispatchedHistoryMutations.push({ op: 'delete', table });
          return { eq: async () => ({ data: null, error: null }), in: async () => ({ data: null, error: null }) };
        }
      })
    });

    setSupabaseClientOverride(makeMockClient(new Set()));
    try {
      const okSet = await updatePermitInSupabase(recResolved);
      assert.equal(okSet, true);
      assert.equal(permitsTable.get('9301')?.no_email_resolved_at, '2026-12-11T12:00:00.000Z');
      assert.equal(dispatchedHistoryMutations.length, 0, 'Setting noEmailResolvedAt must not touch dispatched_history');

      const fetched1 = await fetchPermitsFromSupabase({ daysLimit: null });
      assert.equal(fetched1?.find((r) => r.id === '9301')?.noEmailResolvedAt, '2026-12-11T12:00:00.000Z');

      // Undo clears it on Supabase and propagates null/undefined to Device B
      const okUndo = await updatePermitInSupabase({ ...recResolved, noEmailResolvedAt: undefined });
      assert.equal(okUndo, true);
      assert.equal(permitsTable.get('9301')?.no_email_resolved_at, null);
      assert.equal(dispatchedHistoryMutations.length, 0, 'Unsend/Undo must not touch dispatched_history');

      const fetched2 = await fetchPermitsFromSupabase({ daysLimit: null });
      assert.equal(fetched2?.find((r) => r.id === '9301')?.noEmailResolvedAt, undefined);

      // Part B: Missing no_email_resolved_at column (alongside missing replacement_sent_at)
      const prevWindow = (globalThis as any).window;
      const prevCustomEvent = (globalThis as any).CustomEvent;
      const syncEvents: Array<{ type: string; detail?: CloudSyncErrorDetail }> = [];
      (globalThis as any).CustomEvent = class {
        type: string;
        detail: any;
        constructor(type: string, init?: { detail?: any }) {
          this.type = type;
          this.detail = init?.detail;
        }
      };
      (globalThis as any).window = {
        dispatchEvent: (ev: any) => {
          syncEvents.push({ type: ev?.type, detail: ev?.detail });
          return true;
        }
      };

      try {
        setSupabaseClientOverride(makeMockClient(new Set(['no_email_resolved_at', 'replacement_sent_at'])));

        // Setting noEmailResolvedAt must fail (return false) and report actionable cloud sync error
        const okMissingColUpdate = await updatePermitInSupabase(recResolved);
        assert.equal(okMissingColUpdate, false, 'updatePermitInSupabase must return false when no_email_resolved_at is missing and noEmailResolvedAt is set');
        assert.equal(getLastCloudSyncError()?.message, NO_EMAIL_MISSING_COLUMN_ERROR_MESSAGE);
        assert.equal(permitsTable.get('9301')?.no_email_resolved_at, null, 'permits table must remain unchanged on failure');
        assert.ok(
          syncEvents.some((e) => e.type === 'supabase-sync-error' && e.detail?.message === NO_EMAIL_MISSING_COLUMN_ERROR_MESSAGE),
          'updatePermitInSupabase must emit supabase-sync-error with the actionable SQL message'
        );

        syncEvents.length = 0;
        const okMissingColBatch = await syncPermitsToSupabase([recResolved], false);
        assert.equal(okMissingColBatch, false, 'syncPermitsToSupabase must return false when no_email_resolved_at is missing and a record has noEmailResolvedAt set');
        assert.equal(getLastCloudSyncError()?.message, NO_EMAIL_MISSING_COLUMN_ERROR_MESSAGE);
        assert.equal(permitsTable.get('9301')?.no_email_resolved_at, null, 'permits table must remain unchanged on batch failure');
        assert.ok(
          syncEvents.some((e) => e.type === 'supabase-sync-error' && e.detail?.message === NO_EMAIL_MISSING_COLUMN_ERROR_MESSAGE),
          'syncPermitsToSupabase must emit supabase-sync-error with the actionable SQL message'
        );

        // Saves that do NOT set noEmailResolvedAt keep the silent fallback and succeed
        const okNonFlaggedUpdate = await updatePermitInSupabase(recBase);
        assert.equal(okNonFlaggedUpdate, true, 'updatePermitInSupabase must keep silent fallback when noEmailResolvedAt is not set');
        assert.equal(getLastCloudSyncError(), null);

        const okNonFlaggedBatch = await syncPermitsToSupabase([recBase], false);
        assert.equal(okNonFlaggedBatch, true, 'syncPermitsToSupabase must keep silent fallback when noEmailResolvedAt is not set');
        assert.equal(getLastCloudSyncError(), null);

        // Verify rollback: when updatePermitInSupabase fails for noEmailResolvedAt, persisted/UI state stays rolled back
        // and App.tsx handleSaveRecord only shows "Marked cancelled – no email." after Supabase confirms save.
        const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
        const saveBlockStart = appSource.indexOf('const handleSaveRecord = useCallback');
        const saveBlockEnd = appSource.indexOf('const handleDatabaseChange = useCallback', saveBlockStart);
        assert.ok(saveBlockStart !== -1 && saveBlockEnd !== -1);
        const handleSaveBody = appSource.slice(saveBlockStart, saveBlockEnd);
        const awaitSaveIdx = handleSaveBody.indexOf('const cloudSuccess = await updatePermitInSupabase(updatedRecord);');
        const throwIdx = handleSaveBody.indexOf('throw new Error(getLastCloudSyncError()?.message', awaitSaveIdx);
        const rollbackIdx = handleSaveBody.indexOf('rollbackAllSavedChanges();', throwIdx);
        const successToastIdx = handleSaveBody.indexOf('"Marked cancelled – no email."', rollbackIdx);
        assert.ok(awaitSaveIdx !== -1 && throwIdx > awaitSaveIdx && rollbackIdx > throwIdx && successToastIdx > rollbackIdx,
          'handleSaveRecord must await updatePermitInSupabase, throw getLastCloudSyncError message, rollback on catch, and only show success toast afterward');

        if (jsdomAvailable) {
          const dom = setupJsdom();
          (globalThis as any).CustomEvent = dom.window.CustomEvent;
          const React = await import('react');
          const ReactDOMClient = await import('react-dom/client');
          const { act } = await import('react');
          const { DispatchCentre } = await import('../components/DispatchCentre');

          const container = document.createElement('div');
          document.body.appendChild(container);
          const root = ReactDOMClient.createRoot(container);

          const origRow: CsvPermitRecord = {
            ...permitBase,
            id: '9300',
            formId: '9300',
            vrm: 'SY99CCC',
            driverName: 'Orig Sync',
            submissionTime: '2026-12-11T08:00:00Z',
            voucherCode: 'VCH_9300',
            status: 'SENT',
            isDispatched: true,
            dispatchedAt: '2026-12-11T08:10:00Z'
          } as any;
          const dupRow: CsvPermitRecord = {
            ...recBase,
            submissionTime: '2026-12-11T09:00:00Z',
            prePaidCode: 'CANCELLED'
          } as any;

          let dbState: CsvPermitRecord[] = [origRow, dupRow];
          const toasts: Array<{ msg: string; type: string }> = [];

          const renderUi = async () => {
            await act(async () => {
              root.render(
                React.createElement(DispatchCentre, {
                  database: dbState,
                  vouchersDatabase: [
                    { code: 'VCH_9300', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'used' }
                  ] as any,
                  dispatchedKeys: [getRecordPrimaryKey(origRow), ...getRecordKeys(origRow)].filter(Boolean) as string[],
                  unsentKeys: [],
                  dateRangeFilter: 'all',
                  processingDate: '2026-12-11',
                  onSelectRecord: () => {},
                  onSendRecord: () => {},
                  onSaveRecord: async (updated: CsvPermitRecord) => {
                    const snapshot = dbState;
                    dbState = dbState.map((r) => (r.id === updated.id ? updated : r));
                    const ok = await updatePermitInSupabase(updated);
                    if (!ok) {
                      dbState = snapshot;
                      const errMsg = getLastCloudSyncError()?.message || 'Failed to save permit changes to Supabase.';
                      toasts.push({ msg: errMsg, type: 'error' });
                      throw new Error(errMsg);
                    }
                    toasts.push({ msg: 'Marked cancelled – no email.', type: 'success' });
                    return true;
                  }
                })
              );
            });
          };

          await renderUi();
          const row = Array.from(container.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes('Sync Driver'))!;
          const chevron = row.querySelectorAll('td')[12].querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement;
          assert.ok(chevron, 'Row must render dropdown trigger');
          await act(async () => {
            chevron.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
          });
          const noEmailItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
            (el) => el.textContent?.trim() === 'Cancel – no email'
          ) as HTMLButtonElement;
          assert.ok(noEmailItem);

          await act(async () => {
            noEmailItem.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
          });
          await renderUi();

          const rolledBackRow = Array.from(container.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes('Sync Driver'))!;
          assert.equal(dbState.find((r) => r.id === '9301')?.noEmailResolvedAt, undefined, 'Rolled back state must not retain noEmailResolvedAt');
          assert.equal(rolledBackRow.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED', 'Row status must remain CANCELLED after rollback');
          assert.ok(rolledBackRow.querySelectorAll('td')[12].textContent?.includes('Send replacement'), 'Row must remain Send replacement after rollback');
          assert.ok(container.textContent?.includes(NO_EMAIL_MISSING_COLUMN_ERROR_MESSAGE), 'UI must display missing column error message after rollback');
          assert.deepEqual(toasts, [{ msg: NO_EMAIL_MISSING_COLUMN_ERROR_MESSAGE, type: 'error' }]);

          await act(async () => root.unmount());
          container.remove();
        }
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as any).window;
        } else {
          (globalThis as any).window = prevWindow;
        }
        if (prevCustomEvent === undefined) {
          delete (globalThis as any).CustomEvent;
        } else {
          (globalThis as any).CustomEvent = prevCustomEvent;
        }
      }
    } finally {
      setSupabaseClientOverride(null);
    }
  });
});
