import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findOriginalSentPermit, findAutoNoEmailDuplicatesForSentPermit, findEarlierUnsentPermit, findResolvingSentPermit, getCancelledNoEmailResolution, hasReplacementBeenSent, isSubmittedBeforeReplacementCutoff } from '../utils/csvParser';
import { resolveCancellationDetails, getCancellationEmailContent, getReplacementEmailContent } from '../utils/emailTemplateUtils';
import type { CsvPermitRecord } from '../utils/csvParser';

const makePermit = (overrides: Partial<CsvPermitRecord> & { id: string; vrm: string; validFrom: string }): CsvPermitRecord => ({
  formId: overrides.id,
  hospital: 'Whipps Cross Hospital',
  ward: 'Acorn Ward',
  driverName: 'Test Driver',
  dateRequired: overrides.validFrom,
  ...overrides
});

describe('Re-application and Replacement Flow Tests', () => {
  it('detects re-application with same cleaned VRM (spaces/lowercase) and overlapping validity window when original is dispatched', () => {
    const original = makePermit({
      id: '100',
      formId: '100',
      vrm: '  ab12 cde ',
      validFrom: '2026-11-20',
      validTo: '2026-11-26',
      status: 'SENT',
      isCancelled: false
    });

    const reapplication = makePermit({
      id: '101',
      formId: '101',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      validTo: '2026-11-26',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const database = [original, reapplication];
    const vrmIndex = new Map<string, CsvPermitRecord[]>();
    vrmIndex.set('AB12CDE', database);
    const dispatchedKeys = ['100'];

    const found = findOriginalSentPermit(reapplication, vrmIndex, dispatchedKeys, [], (rec) => dispatchedKeys.includes(String(rec.formId)));
    assert.deepEqual(found, original);
  });

  it('returns null when the original was never sent (not dispatched)', () => {
    const original = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      validTo: '2026-11-26',
      status: 'PENDING',
      isCancelled: false
    });

    const reapplication = makePermit({
      id: '101',
      formId: '101',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      validTo: '2026-11-26',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const database = [original, reapplication];
    const vrmIndex = new Map<string, CsvPermitRecord[]>();
    vrmIndex.set('AB12CDE', database);

    const found = findOriginalSentPermit(reapplication, vrmIndex, [], [], () => false);
    assert.equal(found, null);
  });

  it('returns null for MANUAL or BLOCKLIST cancellations', () => {
    const original = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      status: 'SENT',
      isCancelled: false
    });

    const manualCancel = makePermit({
      id: '101',
      formId: '101',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });

    const vrmIndex = new Map<string, CsvPermitRecord[]>();
    vrmIndex.set('AB12CDE', [original, manualCancel]);

    const found = findOriginalSentPermit(manualCancel, vrmIndex, ['100'], [], () => true);
    assert.equal(found, null);
  });

  it('flags overlapping re-applications starting strictly before and ending on/before original validTo, ignores extending or on/after validTo and #2891/#2962, treats UK and ISO identically, and keeps replacement email wording unchanged', () => {
    const originalISO = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      validTo: '2026-11-26',
      status: 'SENT',
      isCancelled: false
    });
    const originalUK = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '20/11/2026',
      validTo: '26/11/2026',
      dateRequired: '20/11/2026',
      dateExpiry: '26/11/2026',
      status: 'SENT',
      isCancelled: false
    });

    const mkDup = (id: string, validFrom: string, validTo?: string) => makePermit({
      id,
      formId: id,
      vrm: 'AB12CDE',
      validFrom,
      validTo,
      dateRequired: validFrom,
      dateExpiry: validTo,
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const assertMatchesBothFormats = (id: string, isoFrom: string, ukFrom: string, shouldMatch: boolean, label: string, isoTo?: string, ukTo?: string) => {
      const candISO = mkDup(id, isoFrom, isoTo);
      const candUK = mkDup(id, ukFrom, ukTo);
      const resISOwithISOOrig = findOriginalSentPermit(candISO, new Map([['AB12CDE', [originalISO, candISO]]]), ['100'], [], () => true);
      const resUKwithISOOrig = findOriginalSentPermit(candUK, new Map([['AB12CDE', [originalISO, candUK]]]), ['100'], [], () => true);
      const resISOwithUKOrig = findOriginalSentPermit(candISO, new Map([['AB12CDE', [originalUK, candISO]]]), ['100'], [], () => true);
      const resUKwithUKOrig = findOriginalSentPermit(candUK, new Map([['AB12CDE', [originalUK, candUK]]]), ['100'], [], () => true);

      if (shouldMatch) {
        assert.deepEqual(resISOwithISOOrig, originalISO, `${label} (ISO->ISO) must be flagged`);
        assert.deepEqual(resUKwithISOOrig, originalISO, `${label} (UK->ISO) must be flagged`);
        assert.deepEqual(resISOwithUKOrig, originalUK, `${label} (ISO->UK) must be flagged`);
        assert.deepEqual(resUKwithUKOrig, originalUK, `${label} (UK->UK) must be flagged`);
      } else {
        assert.equal(resISOwithISOOrig, null, `${label} (ISO->ISO) must NOT be flagged`);
        assert.equal(resUKwithISOOrig, null, `${label} (UK->ISO) must NOT be flagged`);
        assert.equal(resISOwithUKOrig, null, `${label} (ISO->UK) must NOT be flagged`);
        assert.equal(resUKwithUKOrig, null, `${label} (UK->UK) must NOT be flagged`);
      }
    };

    // Flagged cases: same validFrom..validTo, earlier (-1d), or shorter window ending on/before original validTo
    assertMatchesBothFormats('101', '2026-11-20', '20/11/2026', true, 'Same Valid From & Valid To', '2026-11-26', '26/11/2026');
    assertMatchesBothFormats('102b', '2026-11-21', '21/11/2026', true, 'One day later (+1d) ending on original validTo', '2026-11-26', '26/11/2026');
    assertMatchesBothFormats('103', '2026-11-19', '19/11/2026', true, 'One day earlier (-1d)');
    assertMatchesBothFormats('104', '2026-11-25', '25/11/2026', true, 'Day before original ends (25/11..26/11)', '2026-11-26', '26/11/2026');

    // Flagged: day-after (+1d) rolling 7-day window (21/11..27/11 vs 20/11..26/11) matches (replacement keeps original validTo)
    assertMatchesBothFormats('102', '2026-11-21', '21/11/2026', true, 'One day later (+1d) rolling window (21/11..27/11)', '2026-11-27', '27/11/2026');

    // NOT flagged: >= +2d extending past original validTo, starting ON original validTo (2026-11-26), after validTo, and non-overlapping before
    assertMatchesBothFormats('102c', '2026-11-22', '22/11/2026', false, 'Two days later (+2d) extending past validTo (22/11..28/11)', '2026-11-28', '28/11/2026');
    assertMatchesBothFormats('104b', '2026-11-25', '25/11/2026', false, 'Extending past validTo (25/11..01/12)');
    assertMatchesBothFormats('105', '2026-11-26', '26/11/2026', false, 'Starts ON original validTo');
    assertMatchesBothFormats('106', '2026-11-27', '27/11/2026', false, 'Starts after original validTo', '2026-12-03', '03/12/2026');
    assertMatchesBothFormats('107', '2026-11-13', '13/11/2026', false, 'Non-overlapping before original', '2026-11-19', '19/11/2026');

    // Explicit #2891 vs #2962 check (both UK and ISO give identical non-flagged result)
    const p2891UK = makePermit({
      id: '2891', formId: '2891', vrm: 'LY22FBC',
      startTime: '28/11/2026 09:00:00',
      validFrom: '27/11/2026', validTo: '03/12/2026',
      dateRequired: '27/11/2026', dateExpiry: '03/12/2026',
      status: 'SENT', isDispatched: true
    });
    const p2962UK = makePermit({
      id: '2962', formId: '2962', vrm: 'LY22FBC',
      startTime: '03/12/2026 10:15:00',
      validFrom: '03/12/2026', validTo: '09/12/2026',
      dateRequired: '03/12/2026', dateExpiry: '09/12/2026',
      voucherCode: 'CANCELLED', status: 'CANCELLED', isCancelled: true, cancellationReason: 'DUPLICATE_VRM'
    });
    const p2891ISO = makePermit({
      id: '2891', formId: '2891', vrm: 'LY22FBC',
      startTime: '2026-11-28 09:00:00',
      validFrom: '2026-11-27', validTo: '2026-12-03',
      dateRequired: '2026-11-27', dateExpiry: '2026-12-03',
      status: 'SENT', isDispatched: true
    });
    const p2962ISO = makePermit({
      id: '2962', formId: '2962', vrm: 'LY22FBC',
      startTime: '2026-12-03 10:15:00',
      validFrom: '2026-12-03', validTo: '2026-12-09',
      dateRequired: '2026-12-03', dateExpiry: '2026-12-09',
      voucherCode: 'CANCELLED', status: 'CANCELLED', isCancelled: true, cancellationReason: 'DUPLICATE_VRM'
    });
    assert.equal(findOriginalSentPermit(p2962UK, [p2891UK, p2962UK], ['2891'], [], () => true), null, '#2891/#2962 UK must NOT be flagged');
    assert.equal(findOriginalSentPermit(p2962ISO, [p2891ISO, p2962ISO], ['2891'], [], () => true), null, '#2891/#2962 ISO must NOT be flagged');
    assert.equal(getCancelledNoEmailResolution(p2962UK, [p2891UK, p2962UK], ['2891'], [], () => true), null, '#2962 must not get REPLACED or newer_permit_sent resolution');

    // Replacement email wording remains completely unchanged
    const repEmail = getReplacementEmailContent({
      vrm: 'AB12CDE',
      driverName: 'Jane Doe',
      validFrom: '2026-11-20',
      validTo: '2026-11-26',
      dateRequired: '2026-11-20',
      duration: '7 days'
    });
    assert.equal(repEmail.subject, 'Replacement Parking Concession – AB12CDE');
    assert.ok(repEmail.plainText.includes('Dear Jane Doe,'));
    assert.ok(repEmail.plainText.includes('Please find attached your replacement parking concession QR code for vehicle AB12CDE.'));
    assert.ok(repEmail.plainText.includes('We apologise for any inconvenience caused by the previous code.'));
    assert.ok(repEmail.plainText.includes('Please use this replacement QR code instead of your previous QR code.'));
    assert.ok(repEmail.plainText.includes('Your replacement QR code only needs to be scanned once when you first pay.'));
    assert.ok(repEmail.plainText.includes('Your concession is valid for 7 days, from 20/11/2026 to 26/11/2026.'));
    assert.ok(repEmail.plainText.includes('Please note that concession payments are non-refundable.'));
  });

  it('hasReplacementBeenSent detects replacement after original permit is replaced/resent (pending and completed)', () => {
    const pendingReplacement = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      replacementCode: 'VCH_NEW_1',
      emailTemplate: 'replacement',
      isResend: true
    });

    assert.equal(hasReplacementBeenSent(pendingReplacement), true);

    const completedReplacement = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      voucherCode: 'VCH_NEW_1',
      originalVoucherCode: 'VCH_ORIG',
      replacementCode: undefined,
      emailTemplate: undefined,
      isResend: false,
      status: 'SENT',
      isDispatched: true
    });

    assert.equal(hasReplacementBeenSent(completedReplacement), true);

    const pristineOriginal = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      voucherCode: 'VCH_ORIG',
      originalVoucherCode: 'VCH_ORIG'
    });

    assert.equal(hasReplacementBeenSent(pristineOriginal), false);
  });

  it('new application cancellation reason remains DUPLICATE_VRM and unchanged', () => {
    const reapplication = makePermit({
      id: '101',
      formId: '101',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    assert.equal(reapplication.cancellationReason, 'DUPLICATE_VRM');
    assert.equal(reapplication.isCancelled, true);
  });

  it('renders Send replacement in Actions (not Status) for 30/11/2026+ rows in both Send and Unsend states, exposes fallback dropdown, triggers onResendRecord, and reverts after completion', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const original = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      driverName: 'Alice Driver',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '28/11/2026 09:00:00',
      voucherCode: 'VCH_ORIG',
      prePaidCode: 'VCH_ORIG',
      status: 'SENT',
      isDispatched: true
    });

    const pastReapplication = makePermit({
      id: '101',
      formId: '101',
      vrm: 'AB12CDE',
      driverName: 'Alice Past',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '29/11/2026 23:55:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // Today re-application in Send state (!isDispatched)
    const todayReapplicationSendState = makePermit({
      id: '102',
      formId: '102',
      vrm: 'AB12CDE',
      driverName: 'Alice Reapplied Send',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '30/11/2026 08:15:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // Today re-application in Unsend state (isDispatched = true via dispatchedKeys)
    const secondOriginal = makePermit({
      id: '200',
      formId: '200',
      vrm: 'XY99ZZZ',
      driverName: 'Bob Driver',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '28/11/2026 10:00:00',
      voucherCode: 'VCH_BOB_ORIG',
      prePaidCode: 'VCH_BOB_ORIG',
      status: 'SENT',
      isDispatched: true
    });

    const todayReapplicationUnsendState = makePermit({
      id: '202',
      formId: '202',
      vrm: 'XY99ZZZ',
      driverName: 'Bob Reapplied Unsend',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '30/11/2026 09:30:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    assert.equal(isSubmittedBeforeReplacementCutoff(pastReapplication), true);
    assert.equal(isSubmittedBeforeReplacementCutoff(todayReapplicationSendState), false);
    assert.equal(isSubmittedBeforeReplacementCutoff(todayReapplicationUnsendState), false);

    const dispatchedKeys = [
      getRecordPrimaryKey(original),
      ...getRecordKeys(original),
      getRecordPrimaryKey(secondOriginal),
      ...getRecordKeys(secondOriginal),
      getRecordPrimaryKey(todayReapplicationUnsendState),
      ...getRecordKeys(todayReapplicationUnsendState)
    ].filter(Boolean) as string[];

    const vouchers = [
      { code: 'VCH_ORIG', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'used', isUsed: true },
      { code: 'VCH_BOB_ORIG', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'used', isUsed: true },
      { code: 'VCH_NEW_1', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'active', isUsed: false }
    ];

    const selectedCalls: CsvPermitRecord[] = [];
    const sendCalls: CsvPermitRecord[] = [];
    const unsendCalls: CsvPermitRecord[] = [];
    const resendCalls: CsvPermitRecord[] = [];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [
            original,
            pastReapplication,
            todayReapplicationSendState,
            secondOriginal,
            todayReapplicationUnsendState
          ],
          vouchersDatabase: vouchers as any,
          dispatchedKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-30',
          onSelectRecord: (rec) => { selectedCalls.push(rec); },
          onSendRecord: (rec) => { sendCalls.push(rec); },
          onResendRecord: async (rec) => {
            resendCalls.push(rec);
            return true;
          },
          onUnsendRecord: (rec) => { unsendCalls.push(rec); }
        })
      );
    });

    const sendRepButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Send replacement'
    );
    assert.equal(sendRepButtons.length, 2, 'Both today re-application rows (Send and Unsend states) should show Send replacement in Actions');
    assert.ok(container.textContent?.includes('Re-applied (2)'), 'Re-applied filter count should only count records from 30/11/2026 onwards');

    // Verify Status column (col index 11) is strictly read-only on all rows
    const rows = Array.from(container.querySelectorAll('tbody tr'));
    for (const tr of rows) {
      const cells = tr.querySelectorAll('td');
      const statusCell = cells[11];
      assert.equal(statusCell?.querySelectorAll('button').length ?? 0, 0, 'Status column must be strictly read-only with zero buttons');
    }

    // Past row keeps plain CANCELLED status and normal Send/Unsend button in Actions (no Send replacement)
    const pastRow = rows.find(tr => tr.textContent?.includes('Alice Past'));
    assert.ok(pastRow, 'Past re-application row must render');
    assert.equal(pastRow.textContent?.includes('Send replacement'), false, 'Pre-30/11/2026 row must NOT show Send replacement');
    assert.equal(pastRow.textContent?.includes('Re-applied · original sent'), false, 'Pre-30/11/2026 row must only show CANCELLED badge');

    // Today Send-state row shows plain CANCELLED in Status (no amber text) and Send replacement in Actions
    const sendStateRow = rows.find(tr => tr.textContent?.includes('Alice Reapplied Send'));
    assert.ok(sendStateRow);
    const sendStateStatusCell = sendStateRow.querySelectorAll('td')[11];
    const sendStateActionsCell = sendStateRow.querySelectorAll('td')[12];
    assert.equal(sendStateStatusCell?.textContent?.trim(), 'CANCELLED', 'Cancelled row Status cell must show only plain CANCELLED');
    assert.equal(sendStateStatusCell?.textContent?.includes('Re-applied · original sent'), false, 'Cancelled row Status cell must not contain amber Re-applied text');
    assert.equal(sendStateActionsCell?.querySelector('button[title*="Send replacement"]')?.textContent?.trim(), 'Send replacement');

    // Today Unsend-state row also overrides Unsend with Send replacement in Actions
    const unsendStateRow = rows.find(tr => tr.textContent?.includes('Bob Reapplied Unsend'));
    assert.ok(unsendStateRow);
    const unsendStateActionsCell = unsendStateRow.querySelectorAll('td')[12];
    const unsendRowActionLabels = Array.from(unsendStateActionsCell?.querySelectorAll('button') || []).map(b => b.textContent?.trim());
    assert.ok(unsendRowActionLabels.includes('Send replacement'), 'Unsend-state re-application row must replace Unsend with Send replacement');
    assert.equal(unsendRowActionLabels.includes('Unsend'), false, 'Primary button must not show Unsend while Send replacement is active');

    // Open dropdown on Send-state row -> exposes "Send cancellation" and calls onSendRecord when clicked
    const sendChevron = sendStateActionsCell?.querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement;
    assert.ok(sendChevron, 'Chevron trigger should exist for Send-state re-applied row');
    await act(async () => {
      sendChevron.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    const sendCancellationItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      el => el.textContent?.trim() === 'Send cancellation'
    ) as HTMLButtonElement | undefined;
    assert.ok(sendCancellationItem, 'Dropdown must expose Send cancellation for non-dispatched cancelled row');
    await act(async () => {
      sendCancellationItem.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(sendCalls.length, 1);
    assert.equal(String(sendCalls[0].formId), '102');

    // Open dropdown on Unsend-state row -> exposes "Unsend" and calls onUnsendRecord when clicked
    const unsendChevron = unsendStateActionsCell?.querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement;
    assert.ok(unsendChevron, 'Chevron trigger should exist for Unsend-state re-applied row');
    await act(async () => {
      unsendChevron.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    const unsendMenuItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      el => el.textContent?.trim() === 'Unsend'
    ) as HTMLButtonElement | undefined;
    assert.ok(unsendMenuItem, 'Dropdown must expose Unsend for dispatched cancelled row');
    await act(async () => {
      unsendMenuItem.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    const unsendConfirmDialog = win.document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    assert.ok(unsendConfirmDialog, 'Cancelled row Unsend must open red confirmation popup');
    assert.ok(
      unsendConfirmDialog.textContent?.includes('Mark the cancellation on #202 as not sent? Any email already received cannot be recalled.'),
      'Popup must show exact cancellation Unsend message for #202'
    );
    const confirmYesBtn = Array.from(unsendConfirmDialog.querySelectorAll('button')).find(
      (b: any) => b.textContent?.trim() === 'Yes'
    ) as HTMLButtonElement | undefined;
    assert.ok(confirmYesBtn, 'Popup must have Yes button');
    await act(async () => {
      confirmYesBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    assert.equal(unsendCalls.length, 1);
    assert.equal(String(unsendCalls[0].formId), '202');

    // Click primary "Send replacement" button on Alice Reapplied Send -> selects #100 & calls onResendRecord
    const sendRepBtn = Array.from(sendStateActionsCell?.querySelectorAll('button') || []).find(
      b => b.textContent?.trim() === 'Send replacement'
    )!;
    await act(async () => {
      sendRepBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    const repRecipientDialog = win.document.body.querySelector('[role="dialog"]');
    if (repRecipientDialog) {
      const liveRadio = repRecipientDialog.querySelector('input[type="radio"][value="live"]') as HTMLInputElement | null;
      const continueBtn = Array.from(repRecipientDialog.querySelectorAll('button')).find(
        (b: any) => b.textContent?.trim() === 'Continue to email'
      ) as HTMLButtonElement | undefined;
      assert.ok(liveRadio && continueBtn, 'Recipient choice dialog should offer #100 radio option and Continue to email button');
      assert.equal(continueBtn.disabled, true, 'Continue to email must be disabled until an option is chosen');
      await act(async () => {
        liveRadio.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(continueBtn.disabled, false);
      await act(async () => {
        continueBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        await Promise.resolve();
      });
    }

    assert.equal(selectedCalls.length, 1);
    assert.equal(String(selectedCalls[0].formId), '100');
    assert.equal(resendCalls.length, 1, 'onResendRecord must be triggered once when Send replacement is pressed');
    assert.equal(String(resendCalls[0].formId), '100');
    assert.equal(resendCalls[0].replacementCode, 'VCH_NEW_1');
    assert.equal(resendCalls[0].originalVoucherCode, 'VCH_ORIG');
    assert.equal(resendCalls[0].isResend, true);
    assert.equal(resendCalls[0].emailTemplate, 'replacement');

    // Simulate post-send database update where both #100 and #200 have completed replacements
    const updatedOriginal: CsvPermitRecord = {
      ...original,
      voucherCode: 'VCH_NEW_1',
      prePaidCode: 'VCH_NEW_1',
      originalVoucherCode: 'VCH_ORIG',
      replacementCode: undefined,
      isResend: false,
      emailTemplate: undefined,
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-11-30T11:00:00Z'
    };
    const updatedSecondOriginal: CsvPermitRecord = {
      ...secondOriginal,
      voucherCode: 'VCH_BOB_NEW',
      prePaidCode: 'VCH_BOB_NEW',
      originalVoucherCode: 'VCH_BOB_ORIG',
      replacementCode: undefined,
      isResend: false,
      emailTemplate: undefined,
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-11-30T11:05:00Z'
    };

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [
            updatedOriginal,
            pastReapplication,
            todayReapplicationSendState,
            updatedSecondOriginal,
            todayReapplicationUnsendState
          ],
          vouchersDatabase: vouchers.map(v => ({ ...v, status: 'used', isUsed: true })) as any,
          dispatchedKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-30',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onResendRecord: async () => true,
          onUnsendRecord: () => {}
        })
      );
    });

    const sendRepBtnAfter = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Send replacement'
    );
    assert.equal(sendRepBtnAfter, undefined, 'Send replacement button must revert to Send/Unsend after replacement has been sent');
    assert.equal(container.textContent?.includes('Re-applied · original sent'), false);

    const rowsAfter = Array.from(container.querySelectorAll('tbody tr'));
    const sendRowAfter = rowsAfter.find(tr => tr.textContent?.includes('Alice Reapplied Send'));
    const unsendRowAfter = rowsAfter.find(tr => tr.textContent?.includes('Bob Reapplied Unsend'));
    assert.ok(sendRowAfter?.querySelectorAll('td')[12]?.textContent?.includes('Unsend'), 'Cancelled re-application row shows Unsend button after replacement sent on original');
    assert.ok(unsendRowAfter?.querySelectorAll('td')[12]?.textContent?.includes('Unsend'), 'Dispatched cancelled row shows Unsend');

    await act(async () => root.unmount());
    container.remove();
  });


  it('isSubmittedBeforeReplacementCutoff treats pre-30/11/2026 records as past and 30/11/2026+ as active', () => {
    assert.equal(
      isSubmittedBeforeReplacementCutoff(makePermit({ id: '1', vrm: 'AB12CDE', validFrom: '2026-11-28', startTime: '29/11/2026 23:59:59', createdAt: '2026-11-30T08:00:00Z' })),
      true
    );
    assert.equal(
      isSubmittedBeforeReplacementCutoff(makePermit({ id: '2', vrm: 'AB12CDE', validFrom: '2026-11-28', startTime: '30/11/2026 00:01:00' })),
      false
    );
    assert.equal(
      isSubmittedBeforeReplacementCutoff(makePermit({ id: '3', vrm: 'AB12CDE', validFrom: '2026-12-01', createdAt: '2026-12-01T10:00:00Z' })),
      false
    );
  });

  it('Header notice under title shows exact wording, max 3 newest-first + "+N more", hides at 0, sets REAPPLIED filter on click, and removes lines as replacements are sent', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { Header } = await import('../components/Header');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    function TestHarness({ db, dispKeys }: { db: CsvPermitRecord[]; dispKeys: string[] }) {
      const [notices, setNotices] = React.useState([] as string[]);
      const [requestedFilter, setRequestedFilter] = React.useState(null as { status: 'REAPPLIED'; seq: number } | null);
      const handleNoticeClick = React.useCallback(() => {
        setRequestedFilter((prev: { status: 'REAPPLIED'; seq: number } | null) => ({ status: 'REAPPLIED', seq: (prev?.seq ?? 0) + 1 }));
      }, []);

      return React.createElement(
        React.Fragment,
        null,
        React.createElement(Header, {
          darkMode: false,
          onToggleDarkMode: () => {},
          reappliedNotices: notices,
          onClickReappliedNotice: handleNoticeClick
        }),
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-30',
          onSelectRecord: () => {},
          onReappliedNoticesChange: setNotices,
          requestedStatusFilter: requestedFilter
        })
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // 1. Zero re-applied cases -> notice is completely hidden
    const singleNormal = makePermit({
      id: '10',
      formId: '10',
      vrm: 'AA11AAA',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      status: 'SENT',
      isDispatched: true
    });
    const keys0 = [getRecordPrimaryKey(singleNormal), ...getRecordKeys(singleNormal)].filter(Boolean) as string[];

    await act(async () => {
      root.render(React.createElement(TestHarness, { db: [singleNormal], dispKeys: keys0 }));
    });
    assert.equal(container.querySelector('[data-testid="reapplied-header-notice"]'), null, 'Notice must be hidden when there are 0 cases');

    // 2. Five re-applied cases -> shows exact wording, newest 3 first + "+2 more", cancelled rows stay plain CANCELLED
    const originals: CsvPermitRecord[] = [];
    const reapplieds: CsvPermitRecord[] = [];
    const allKeys: string[] = [];
    const vrms = ['AB11AAA', 'CD22BBB', 'EF33CCC', 'GH44DDD', 'IJ55EEE'];

    for (let i = 0; i < 5; i++) {
      const origId = String(100 + i);
      const reapId = String(200 + i);
      const orig = makePermit({
        id: origId,
        formId: origId,
        vrm: vrms[i],
        driverName: `Orig Driver ${i}`,
        validFrom: '2026-11-28',
        validTo: '2026-12-04',
        dateRequired: '2026-11-28',
        dateExpiry: '2026-12-04',
        dispatchedAt: `28/11/2026 09:0${i}:00`,
        startTime: `28/11/2026 09:0${i}:00`,
        voucherCode: `VCH_${origId}`,
        status: 'SENT',
        isDispatched: true
      });
      const reap = makePermit({
        id: reapId,
        formId: reapId,
        vrm: vrms[i],
        driverName: `Reap Driver ${i}`,
        validFrom: '2026-11-28',
        validTo: '2026-12-04',
        dateRequired: '2026-11-28',
        dateExpiry: '2026-12-04',
        startTime: `30/11/2026 10:0${i}:00`,
        voucherCode: 'CANCELLED',
        status: 'CANCELLED',
        isCancelled: true,
        cancellationReason: 'DUPLICATE_VRM'
      });
      originals.push(orig);
      reapplieds.push(reap);
      allKeys.push(...[getRecordPrimaryKey(orig), ...getRecordKeys(orig)].filter(Boolean) as string[]);
    }

    await act(async () => {
      root.render(React.createElement(TestHarness, { db: [...originals, ...reapplieds], dispKeys: allKeys }));
    });

    const noticeBox = container.querySelector('[data-testid="reapplied-header-notice"]');
    assert.ok(noticeBox, 'Header notice must render directly under the title when re-applied cases exist');
    const noticeButtons = Array.from(noticeBox.querySelectorAll('span[role="button"]'));
    assert.equal(noticeButtons.length, 4, 'Should show at most 3 case lines plus 1 "+2 more" line');
    assert.equal(noticeBox.querySelectorAll('button').length, 0, 'Must use <span role="button"> instead of <button>');

    // Newest first (reapplieds #204 -> orig #104, #203 -> orig #103, #202 -> orig #102)
    assert.equal(noticeButtons[0].textContent?.trim(), 'Re-applied · original sent 28/11, valid until 04/12 (#104)');
    assert.equal(noticeButtons[1].textContent?.trim(), 'Re-applied · original sent 28/11, valid until 04/12 (#103)');
    assert.equal(noticeButtons[2].textContent?.trim(), 'Re-applied · original sent 28/11, valid until 04/12 (#102)');
    assert.equal(noticeButtons[3].textContent?.trim(), '+2 more');

    // Cancelled table rows do not contain the amber Re-applied text, and keep Send replacement in Actions
    const tbodyText = container.querySelector('tbody')?.textContent || '';
    assert.equal(tbodyText.includes('Re-applied · original sent'), false, 'Cancelled rows must not show the amber Re-applied text');
    const actionSendRepButtons = Array.from(container.querySelectorAll('tbody button')).filter(b => b.textContent?.trim() === 'Send replacement');
    assert.equal(actionSendRepButtons.length, 5, 'Actions column must still show Send replacement on each active re-applied row');

    // 3. Clicking "+2 more" (or any notice line) sets Status filter to REAPPLIED
    await act(async () => {
      noticeButtons[3].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    const statusSelect = Array.from(container.querySelectorAll('select')).find(s =>
      Array.from(s.options).some(o => o.value === 'REAPPLIED')
    );
    assert.ok(statusSelect, 'Status filter select must exist');
    assert.equal(statusSelect.value, 'REAPPLIED', 'Clicking notice must set Status filter to REAPPLIED');
    assert.equal(container.querySelectorAll('tbody tr').length, 5, 'Only the 5 re-applied rows should remain visible under REAPPLIED filter');

    // 4. Send replacement on the newest original (#104) -> line disappears, leaving #103, #102, #101 + "+1 more"
    const updatedOne = originals.map((o, idx) =>
      idx === 4 ? { ...o, voucherCode: 'VCH_NEW_104', originalVoucherCode: 'VCH_104', replacementSentAt: '2026-11-30T12:00:00Z' } : o
    );
    await act(async () => {
      root.render(React.createElement(TestHarness, { db: [...updatedOne, ...reapplieds], dispKeys: allKeys }));
    });

    const noticeAfterOne = container.querySelector('[data-testid="reapplied-header-notice"]');
    assert.ok(noticeAfterOne);
    const linesAfterOne = Array.from(noticeAfterOne.querySelectorAll('span[role="button"]')).map(el => el.textContent?.trim());
    assert.deepEqual(linesAfterOne, [
      'Re-applied · original sent 28/11, valid until 04/12 (#103)',
      'Re-applied · original sent 28/11, valid until 04/12 (#102)',
      'Re-applied · original sent 28/11, valid until 04/12 (#101)',
      '+1 more'
    ]);

    // 5. All replacements sent -> entire notice vanishes
    const allReplaced = originals.map(o => ({
      ...o,
      voucherCode: `VCH_NEW_${o.id}`,
      originalVoucherCode: `VCH_${o.id}`,
      replacementSentAt: '2026-11-30T12:05:00Z'
    }));
    await act(async () => {
      root.render(React.createElement(TestHarness, { db: [...allReplaced, ...reapplieds], dispKeys: allKeys }));
    });
    assert.equal(container.querySelector('[data-testid="reapplied-header-notice"]'), null, 'Whole notice must disappear once all replacements are sent');

    await act(async () => root.unmount());
    container.remove();
  });

  it('renders disabled red Unsend button matching sent row style with tooltip, preserves dispatched Unsend, Edit, Eye, and excludes from PENDING/REAPPLIED filters', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const originalWithRep = makePermit({
      id: '300',
      formId: '300',
      vrm: 'REPL999',
      driverName: 'Original Driver',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '28/11/2026 10:00:00',
      voucherCode: 'VCH_NEW_300',
      originalVoucherCode: 'VCH_ORIG_300',
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-11-30T12:30:00Z'
    });

    const reappliedDuplicate = makePermit({
      id: '301',
      formId: '301',
      vrm: 'REPL999',
      driverName: 'Reapplied Driver',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '30/11/2026 11:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const dispatchedCancelDuplicate = makePermit({
      id: '302',
      formId: '302',
      vrm: 'REPL999',
      driverName: 'Already Cancelled Driver',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '30/11/2026 12:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      isDispatched: true
    });

    const dispatchedKeys = [
      getRecordPrimaryKey(originalWithRep),
      ...getRecordKeys(originalWithRep),
      getRecordPrimaryKey(dispatchedCancelDuplicate),
      ...getRecordKeys(dispatchedCancelDuplicate)
    ].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [originalWithRep, reappliedDuplicate, dispatchedCancelDuplicate],
          vouchersDatabase: [],
          dispatchedKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-30',
          onSelectRecord: () => {},
          onSendRecord: () => {}
        })
      );
    });

    const rows = Array.from(container.querySelectorAll('tbody tr'));
    const origRow = rows.find(tr => tr.textContent?.includes('Original Driver'));
    const reappliedRow = rows.find(tr => tr.textContent?.includes('Reapplied Driver'));
    const dispatchedCancelRow = rows.find(tr => tr.textContent?.includes('Already Cancelled Driver'));

    assert.ok(origRow && reappliedRow && dispatchedCancelRow);

    const origActionsCell = origRow.querySelectorAll('td')[12];
    const reappliedActionsCell = reappliedRow.querySelectorAll('td')[12];
    const dispatchedCancelActionsCell = dispatchedCancelRow.querySelectorAll('td')[12];

    const origButtons = Array.from(origActionsCell.querySelectorAll('button'));
    const reappliedButtons = Array.from(reappliedActionsCell.querySelectorAll('button'));
    const dispatchedCancelButtons = Array.from(dispatchedCancelActionsCell.querySelectorAll('button'));

    // Buttons order: [Edit, PrimaryAction, EyePreview] (no ⋮ button when menu is empty; spacer kept)
    assert.equal(reappliedButtons.length, 3);
    const [editBtn, unsendBtn, eyeBtn] = reappliedButtons;
    const origUnsendBtn = origButtons[1];

    assert.equal(editBtn.disabled, false, 'Edit button must remain enabled');
    assert.ok(editBtn.textContent?.includes('Edit'));
    assert.equal(eyeBtn.disabled, false, 'Eye preview button must remain enabled');
    assert.equal(eyeBtn.title, 'Preview Permit Card');

    assert.ok(unsendBtn.textContent?.includes('Unsend'), 'Primary action button text should be Unsend');
    assert.equal(unsendBtn.disabled, true, 'Red Unsend button must be disabled when no rollback exists');
    assert.equal(unsendBtn.title, 'Replacement sent on #300. Click to undo it.');
    assert.ok(unsendBtn.className.includes('bg-[#dc2626]') && unsendBtn.className.includes('hover:bg-[#b91c1c]') && unsendBtn.className.includes('text-white'));
    assert.equal(unsendBtn.className.includes('disabled:opacity-50'), false, 'Unsend button must omit disabled:opacity-50 to render at full solid red opacity');
    assert.equal(unsendBtn.className, origUnsendBtn.className.replace('disabled:opacity-50 ', ''), 'Unsend button classes must match normal sent Unsend button minus disabled:opacity-50');
    assert.equal(reappliedActionsCell.querySelector('[data-action-dropdown-trigger]'), null, 'No More actions dropdown trigger');
    assert.ok(reappliedActionsCell.querySelector('span[aria-hidden="true"].w-\\[22px\\]'), 'Alignment spacer must be kept');

    // Already-dispatched cancellation row keeps normal enabled Unsend behavior
    const dispatchedCancelUnsendBtn = dispatchedCancelButtons[1];
    assert.ok(dispatchedCancelUnsendBtn.textContent?.includes('Unsend'));
    assert.equal(dispatchedCancelUnsendBtn.disabled, false, 'Already-dispatched cancellation notice Unsend must remain enabled');
    assert.equal(dispatchedCancelUnsendBtn.title, '', 'Already-dispatched cancellation notice must not show replacement-sent undo tooltip');

    // Verify PENDING and REAPPLIED filters both exclude Reapplied Driver
    const selects = Array.from(container.querySelectorAll('select'));
    const statusSelect = selects.find(s => Array.from(s.options).some(o => o.value === 'REAPPLIED')) as HTMLSelectElement | undefined;
    assert.ok(statusSelect, 'Status filter select should exist');

    await act(async () => {
      statusSelect.value = 'PENDING';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.equal(container.textContent?.includes('Reapplied Driver'), false, 'PENDING filter must exclude replacement-sent re-application row');

    await act(async () => {
      statusSelect.value = 'REAPPLIED';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.equal(container.textContent?.includes('Reapplied Driver'), false, 'REAPPLIED filter must exclude replacement-sent re-application row');

    await act(async () => root.unmount());
    container.remove();
  });

  it('PermitCard sendOne and bulkEmail refuse/exclude replacement-sent re-applications and matchingStats excludes them from pending', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        ...win.navigator,
        clipboard: {
          write: async () => {},
          writeText: async () => {}
        }
      },
      configurable: true
    });
    globalThis.ClipboardItem = class {
      constructor(public items: Record<string, Blob>) {}
    } as any;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const openedUrls: string[] = [];
    win.open = (url: string) => {
      openedUrls.push(String(url));
      return null;
    };
    (globalThis as any).window.open = win.open;

    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'canvas') {
        (el as any).getContext = () => ({
          fillRect: () => {},
          clearRect: () => {},
          drawImage: () => {},
          fillText: () => {},
          measureText: () => ({ width: 10 }),
          save: () => {},
          restore: () => {},
          translate: () => {},
          scale: () => {}
        });
        (el as any).toBlob = (cb: any) => cb(new Blob(['png'], { type: 'image/png' }));
      }
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          openedUrls.push(el.getAttribute('href') || '');
        };
      }
      return el;
    }) as any;

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { PermitCard } = await import('../components/PermitCard');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);
    const cardRef: { current: any } = { current: null };
    const dispatchedCalls: string[] = [];

    const originalWithRep = makePermit({
      id: '400',
      formId: '400',
      vrm: 'GUARD88',
      driverName: 'Orig Guard',
      email: 'orig@example.com',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '28/11/2026 09:00:00',
      voucherCode: 'VCH_REP_400',
      originalVoucherCode: 'VCH_ORIG_400',
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-11-30T11:30:00Z'
    });

    const reappliedDuplicate = makePermit({
      id: '401',
      formId: '401',
      vrm: 'GUARD88',
      driverName: 'Dup Guard',
      email: 'dup@example.com',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '30/11/2026 11:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const normalPending = makePermit({
      id: '402',
      formId: '402',
      vrm: 'NORM123',
      driverName: 'Normal Pending',
      email: 'normal@example.com',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      dateRequired: '2026-11-30',
      dateExpiry: '2026-12-06',
      startTime: '30/11/2026 12:00:00',
      voucherCode: 'VCH_NORM_402',
      status: 'PENDING'
    });

    const dispatchedKeys = [
      getRecordPrimaryKey(originalWithRep),
      ...getRecordKeys(originalWithRep)
    ].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(PermitCard, {
          ref: cardRef,
          data: {
            title: 'Whipps Cross Concession',
            site: 'Whipps Cross Hospital',
            name: 'Dup Guard',
            phone: '',
            vrm: 'GUARD88',
            validFrom: '2026-11-28',
            validTo: '2026-12-04',
            ward: 'Acorn Ward',
            email: 'dup@example.com',
            voucherCodesText: 'CANCELLED',
            qrOverride: ''
          },
          database: [originalWithRep, reappliedDuplicate, normalPending],
          vouchersDatabase: [{ code: 'VCH_NORM_402', validFrom: '2026-11-30', validTo: '2026-12-06', status: 'active' }],
          dispatchedKeys,
          unsentKeys: [],
          markAsDispatched: (_vrm: any, _email: any, rec: any) => {
            dispatchedCalls.push(String(rec?.formId || rec?.id));
            return true;
          }
        })
      );
    });

    // Verify matchingStats pending text shows 1 Pending (only normalPending, not reappliedDuplicate)
    assert.ok(container.textContent?.includes('1 Pending'), 'Only the normal unsent record should be counted as pending');

    // Attempt to send cancellation email directly for reappliedDuplicate
    let sendResult: any;
    await act(async () => {
      sendResult = await cardRef.current.sendOne(reappliedDuplicate);
    });

    assert.equal(sendResult, false, 'sendOne must refuse sending cancellation email for replacement-sent re-application');
    assert.equal(dispatchedCalls.length, 0, 'Must not mark as dispatched');
    assert.equal(openedUrls.length, 0, 'Must not open mailto/Outlook');
    assert.ok(
      container.textContent?.includes('Replacement already sent, no cancellation email needed.'),
      'Toast message must explain why cancellation email was blocked'
    );

    // Verify bulkEmail excludes reappliedDuplicate even if explicitly passed
    await act(async () => {
      await cardRef.current.bulkEmail([reappliedDuplicate]);
    });
    assert.equal(dispatchedCalls.length, 0, 'bulkEmail must skip reappliedDuplicate when explicitly passed');
    assert.equal(openedUrls.length, 0, 'bulkEmail must not open mailto/Outlook for reappliedDuplicate');

    await act(async () => root.unmount());
    container.remove();
  });

  it('isReappliedReplacementSentUnsend helper matches post-cutoff non-dispatched duplicates with replacement sent only', async () => {
    const { isReappliedReplacementSentUnsend } = await import('../utils/csvParser');
    const origSent = makePermit({
      id: '500',
      formId: '500',
      vrm: 'HLP500',
      validFrom: '2026-11-28',
      startTime: '28/11/2026 09:00:00',
      voucherCode: 'VCH_NEW',
      originalVoucherCode: 'VCH_OLD',
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-11-30T11:00:00Z'
    });
    const origNoRep = makePermit({
      id: '501',
      formId: '501',
      vrm: 'HLP501',
      validFrom: '2026-11-28',
      startTime: '28/11/2026 09:00:00',
      voucherCode: 'VCH_OLD',
      status: 'SENT',
      isDispatched: true
    });
    const dupWithRep = makePermit({
      id: '502',
      formId: '502',
      vrm: 'HLP500',
      validFrom: '2026-11-28',
      startTime: '30/11/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const dupPreCutoff = makePermit({
      id: '503',
      formId: '503',
      vrm: 'HLP500',
      validFrom: '2026-11-28',
      startTime: '29/11/2026 23:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const dupNoRep = makePermit({
      id: '504',
      formId: '504',
      vrm: 'HLP501',
      validFrom: '2026-11-28',
      startTime: '30/11/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const db = [origSent, origNoRep, dupWithRep, dupPreCutoff, dupNoRep];
    const disp = ['form_500', 'form_501'];

    assert.equal(isReappliedReplacementSentUnsend(dupWithRep, db, disp, []), true);
    assert.equal(isReappliedReplacementSentUnsend(dupWithRep, db, [...disp, 'form_502'], []), false, 'Already dispatched cancellation returns false');
    assert.equal(isReappliedReplacementSentUnsend(dupPreCutoff, db, disp, []), false, 'Pre-cutoff row returns false');
    assert.equal(isReappliedReplacementSentUnsend(dupNoRep, db, disp, []), false, 'No replacement sent returns false');
  });

  it('Send replacement saves pending state first so original row turns amber/REPLACEMENT while sending, turns SENT on success, stays amber with Resend on failure, reuses existing pending code, and preserves replacement email template', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys, isRecordMatch } = await import('../utils/dispatchUtils');
    const { getResendConcessionEmailContent } = await import('../utils/emailTemplateUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const makeScenarioData = () => {
      const orig = makePermit({
        id: '600',
        formId: '600',
        vrm: 'AMBER1',
        driverName: 'Original Amber',
        validFrom: '2026-11-28',
        validTo: '2026-12-04',
        dateRequired: '2026-11-28',
        dateExpiry: '2026-12-04',
        startTime: '28/11/2026 09:00:00',
        voucherCode: 'VCH_ORIG_600',
        prePaidCode: 'VCH_ORIG_600',
        status: 'SENT',
        isDispatched: true
      });
      const dup = makePermit({
        id: '601',
        formId: '601',
        vrm: 'AMBER1',
        driverName: 'Dup Amber',
        validFrom: '2026-11-28',
        validTo: '2026-12-04',
        dateRequired: '2026-11-28',
        dateExpiry: '2026-12-04',
        startTime: '30/11/2026 10:00:00',
        voucherCode: 'CANCELLED',
        status: 'CANCELLED',
        isCancelled: true,
        cancellationReason: 'DUPLICATE_VRM'
      });
      const vouchers = [
        { code: 'VCH_ORIG_600', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'used', isUsed: true },
        { code: 'VCH_REP_600', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'active', isUsed: false },
        { code: 'VCH_ALT_600', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'active', isUsed: false }
      ];
      return { orig, dup, vouchers };
    };

    // Scenario A: Pending state while in-flight -> then success -> SENT
    {
      const { orig, dup, vouchers } = makeScenarioData();
      const dispKeys = [getRecordPrimaryKey(orig), ...getRecordKeys(orig)].filter(Boolean) as string[];
      let currentDb: CsvPermitRecord[] = [orig, dup];
      let currentVouchers = [...vouchers];
      const savedRecords: CsvPermitRecord[] = [];
      let resolveResend!: (val: boolean) => void;
      const resendCalls: CsvPermitRecord[] = [];

      const renderControlled = async () => {
        await act(async () => {
          root.render(
            React.createElement(DispatchCentre, {
              database: currentDb,
              vouchersDatabase: currentVouchers as any,
              dispatchedKeys: dispKeys,
              unsentKeys: [],
              dateRangeFilter: 'all',
              processingDate: '2026-11-30',
              onSelectRecord: () => {},
              onSendRecord: () => {},
              onSaveRecord: async (rec) => {
                savedRecords.push(rec);
                currentDb = currentDb.map(r => (isRecordMatch(r, rec) ? rec : r));
              },
              onResendRecord: (rec) => {
                resendCalls.push(rec);
                return new Promise<boolean>((resolve) => {
                  resolveResend = resolve;
                });
              }
            })
          );
        });
      };

      await renderControlled();

      const dupRow = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Dup Amber'))!;
      const sendRepBtn = Array.from(dupRow.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Send replacement')!;

      // Click Send replacement and pause while onResendRecord is pending
      await act(async () => {
        sendRepBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      const recipientDialogA = win.document.body.querySelector('[role="dialog"]');
      if (recipientDialogA) {
        const liveRadioA = recipientDialogA.querySelector('input[type="radio"][value="live"]') as HTMLInputElement | null;
        const continueBtnA = Array.from(recipientDialogA.querySelectorAll('button')).find(
          (b: any) => b.textContent?.trim() === 'Continue to email'
        ) as HTMLButtonElement | undefined;
        assert.ok(liveRadioA && continueBtnA, 'Recipient choice dialog should offer #600 radio option and Continue to email button');
        await act(async () => {
          liveRadioA.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        });
        await act(async () => {
          continueBtnA.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
          await Promise.resolve();
          await Promise.resolve();
        });
      }

      assert.equal(savedRecords.length, 1, 'Pending replacement must be saved on original permit before sending');
      assert.equal(String(savedRecords[0].formId), '600');
      assert.equal(savedRecords[0].replacementCode, 'VCH_REP_600');
      assert.equal(savedRecords[0].originalVoucherCode, 'VCH_ORIG_600');
      assert.equal(savedRecords[0].isResend, true);
      assert.equal(savedRecords[0].emailTemplate, 'replacement');
      assert.equal(resendCalls.length, 1);

      // Re-render controlled props as App would after onSaveRecord updated database
      await renderControlled();

      // Before send completes, original row must show amber REPLACEMENT status, amber code text without pill/border, and solid amber Resend button
      const origRowWhileSending = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Original Amber'))!;
      const codeCellWhileSending = origRowWhileSending.querySelectorAll('td')[5];
      const statusCellWhileSending = origRowWhileSending.querySelectorAll('td')[11];
      const actionsCellWhileSending = origRowWhileSending.querySelectorAll('td')[12];

      assert.equal(statusCellWhileSending.textContent?.trim(), 'REPLACEMENT', 'Original row status must be REPLACEMENT while sending');
      assert.ok(codeCellWhileSending.textContent?.includes('VCH_REP_600'), 'Original row code cell must show pending replacement code');
      const amberCodeSpan = codeCellWhileSending.querySelector('span.text-amber-500');
      assert.ok(amberCodeSpan && amberCodeSpan.querySelector('svg'), 'Original row code cell must show amber text with refresh icon');
      assert.equal(amberCodeSpan.className.includes('bg-amber-'), false, 'Voucher code must not have pill background');
      assert.equal(amberCodeSpan.className.split(/\s+/).includes('border'), false, 'Voucher code must not have border');
      const resendBtnWhileSending = Array.from(actionsCellWhileSending.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Resend') as HTMLButtonElement;
      assert.ok(resendBtnWhileSending, 'Original row action button must be Resend while sending');
      assert.ok(resendBtnWhileSending.className.includes('bg-amber-600') && resendBtnWhileSending.className.includes('text-white'), 'Resend button must be solid amber with white text');
      assert.equal(resendBtnWhileSending.className.includes('bg-[#dc2626]'), false, 'Resend button must NOT be red');
      assert.equal(resendBtnWhileSending.disabled, true, 'Original row Resend button must be disabled in busy state while sending');
      assert.ok(resendBtnWhileSending.querySelector('svg.animate-spin'), 'Busy spinner must render inside Resend button while sending');

      // Complete transaction cleanly -> original returns to SENT with new code
      await act(async () => {
        resolveResend(true);
        await Promise.resolve();
      });
      currentDb = currentDb.map(r => (String(r.formId) === '600' ? {
        ...r,
        voucherCode: 'VCH_REP_600',
        voucherCodesText: 'VCH_REP_600',
        prePaidCode: 'VCH_REP_600',
        originalVoucherCode: 'VCH_ORIG_600',
        replacementCode: undefined,
        isResend: false,
        emailType: undefined,
        emailTemplate: undefined,
        status: 'SENT',
        isDispatched: true
      } : r));
      currentVouchers = currentVouchers.map(v => (v.code === 'VCH_REP_600' ? { ...v, isUsed: true, status: 'used' } : v));
      await renderControlled();

      const origRowAfterSuccess = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Original Amber'))!;
      assert.ok(origRowAfterSuccess.querySelectorAll('td')[11].textContent?.includes('SENT'));
      assert.ok(origRowAfterSuccess.querySelectorAll('td')[5].textContent?.includes('VCH_REP_600'));
      assert.ok(origRowAfterSuccess.querySelectorAll('td')[12].textContent?.includes('Unsend'));
    }

    // Scenario B: Failure (returns false AND thrown error) keeps original row amber with enabled Resend button and shows error
    {
      const { orig, dup, vouchers } = makeScenarioData();
      const dispKeys = [getRecordPrimaryKey(orig), ...getRecordKeys(orig)].filter(Boolean) as string[];
      let currentDb: CsvPermitRecord[] = [orig, dup];

      const renderFailScenario = async (mode: 'false' | 'throw') => {
        await act(async () => {
          root.render(
            React.createElement(DispatchCentre, {
              database: currentDb,
              vouchersDatabase: vouchers as any,
              dispatchedKeys: dispKeys,
              unsentKeys: [],
              dateRangeFilter: 'all',
              processingDate: '2026-11-30',
              onSelectRecord: () => {},
              onSendRecord: () => {},
              onSaveRecord: async (rec) => {
                currentDb = currentDb.map(r => (isRecordMatch(r, rec) ? rec : r));
              },
              onResendRecord: async () => {
                if (mode === 'throw') throw new Error('Outlook launch failed');
                return false;
              }
            })
          );
        });
      };

      await renderFailScenario('throw');
      const dupRow = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Dup Amber'))!;
      const sendRepBtn = Array.from(dupRow.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Send replacement')!;

      await act(async () => {
        sendRepBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      const recipientDialogB = win.document.body.querySelector('[role="dialog"]');
      if (recipientDialogB) {
        const liveRadioB = recipientDialogB.querySelector('input[type="radio"][value="live"]') as HTMLInputElement | null;
        const continueBtnB = Array.from(recipientDialogB.querySelectorAll('button')).find(
          (b: any) => b.textContent?.trim() === 'Continue to email'
        ) as HTMLButtonElement | undefined;
        assert.ok(liveRadioB && continueBtnB, 'Recipient choice dialog should offer #600 radio option and Continue to email button');
        await act(async () => {
          liveRadioB.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        });
        await act(async () => {
          continueBtnB.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
          await Promise.resolve();
          await Promise.resolve();
        });
      }
      await renderFailScenario('throw');

      const origRowAfterFail = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Original Amber'))!;
      assert.equal(origRowAfterFail.querySelectorAll('td')[11].textContent?.trim(), 'REPLACEMENT', 'Original row must stay amber REPLACEMENT on failure');
      assert.ok(origRowAfterFail.querySelectorAll('td')[5].textContent?.includes('VCH_REP_600'), 'Pending replacement code must NOT be cleared on failure');
      const actionButtonsAfterFail = Array.from(origRowAfterFail.querySelectorAll('td')[12].querySelectorAll('button'));
      const resendBtnAfterFail = actionButtonsAfterFail.find(b => b.textContent?.trim() === 'Resend') as HTMLButtonElement;
      assert.ok(resendBtnAfterFail, 'Normal Resend button must stay visible after failure');
      assert.ok(resendBtnAfterFail.className.includes('bg-amber-600') && resendBtnAfterFail.className.includes('text-white') && resendBtnAfterFail.className.includes('rounded-md'), 'Resend button must be rounded solid amber with white text');
      assert.equal(resendBtnAfterFail.className.includes('bg-[#dc2626]'), false, 'Resend button must NOT be red');
      assert.equal(origRowAfterFail.querySelectorAll('td')[12].querySelector('[data-action-dropdown-trigger]'), null, 'Resend row has no menu items so no ⋮ button');
      assert.equal(resendBtnAfterFail.disabled, false, 'Resend button must be enabled again after failure');
      assert.ok(container.textContent?.includes('Outlook launch failed'), 'Error message must display on failure');
    }

    // Scenario C: Existing pending replacement on original permit is reused without picking another code
    {
      await act(async () => root.unmount());
      const scenarioCRoot = ReactDOMClient.createRoot(container);
      const { orig, dup, vouchers } = makeScenarioData();
      const origWithPending = {
        ...orig,
        originalVoucherCode: 'VCH_ORIG_600',
        replacementCode: 'VCH_ALT_600',
        voucherCodesText: 'VCH_ALT_600',
        isResend: true,
        emailType: 'RESEND_CONCESSION',
        emailTemplate: 'replacement'
      } as CsvPermitRecord;
      const dispKeys = [getRecordPrimaryKey(origWithPending), ...getRecordKeys(origWithPending)].filter(Boolean) as string[];
      const saveCalls: CsvPermitRecord[] = [];
      const resendCalls: CsvPermitRecord[] = [];

      await act(async () => {
        scenarioCRoot.render(
          React.createElement(DispatchCentre, {
            database: [origWithPending, dup],
            vouchersDatabase: vouchers as any,
            dispatchedKeys: dispKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-11-30',
            onSelectRecord: () => {},
            onSendRecord: () => {},
            onSaveRecord: async (rec) => { saveCalls.push(rec); },
            onResendRecord: async (rec) => { resendCalls.push(rec); return true; }
          })
        );
      });

      const origRow = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Original Amber'))!;
      const resendBtn = Array.from(origRow.querySelectorAll('td')[12].querySelectorAll('button')).find(b => b.textContent?.trim() === 'Resend')!;
      await act(async () => {
        resendBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        await Promise.resolve();
      });

      const recipientDialog = win.document.body.querySelector('[role="dialog"]');
      if (recipientDialog) {
        const liveRadio = recipientDialog.querySelector('input[type="radio"][value="live"]') as HTMLInputElement | null;
        const continueBtn = Array.from(recipientDialog.querySelectorAll('button')).find(
          (b: any) => b.textContent?.trim() === 'Continue to email'
        ) as HTMLButtonElement | undefined;
        assert.ok(liveRadio && continueBtn, 'Recipient choice dialog should offer #600 radio option and Continue to email button');
        await act(async () => {
          liveRadio.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        });
        await act(async () => {
          continueBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
          await Promise.resolve();
        });
      }

      assert.equal(saveCalls.length, 0, 'Must not pick/save a new code when a pending replacement already exists');
      assert.equal(resendCalls.length, 1);
      assert.equal(resendCalls[0].replacementCode, 'VCH_ALT_600', 'Must reuse existing pending code VCH_ALT_600');
      await act(async () => scenarioCRoot.unmount());
    }

    // Scenario D: Replacement email text remains unchanged
    const emailContent = getResendConcessionEmailContent({
      driverName: 'Original Amber',
      vrm: 'AMBER1',
      validFrom: '2026-11-28',
      validTo: '2026-12-04'
    });
    assert.equal(emailContent.subject, 'Replacement Parking Concession – AMBER1');
    assert.ok(emailContent.plainText.includes('Dear Original Amber,'));
    assert.ok(emailContent.plainText.includes('Please find attached your replacement parking concession QR code for vehicle AMBER1.'));
    assert.ok(emailContent.plainText.includes('We apologise for any inconvenience caused by the previous code.'));
    assert.ok(emailContent.plainText.includes('Please use this replacement QR code instead of your previous QR code.'));
    assert.ok(emailContent.htmlText.includes('Dear Original Amber,'));
    assert.ok(emailContent.htmlText.includes('replacement parking concession QR code for vehicle <strong>AMBER1</strong>.'));

    container.remove();
  });

  it('Fix 1: Send replacement button renders amber classes when original or reapplication is dispatched', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const orig = makePermit({
      id: '700',
      formId: '700',
      vrm: 'AMBERBTN',
      driverName: 'Orig Amber Btn',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '28/11/2026 09:00:00',
      voucherCode: 'VCH_ORIG_700',
      status: 'SENT',
      isDispatched: true
    });
    const reapp = makePermit({
      id: '701',
      formId: '701',
      vrm: 'AMBERBTN',
      driverName: 'Reapp Amber Btn',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '30/11/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      isDispatched: true // dispatched cancellation notice
    });

    const dispKeys = [
      getRecordPrimaryKey(orig),
      ...getRecordKeys(orig),
      getRecordPrimaryKey(reapp),
      ...getRecordKeys(reapp)
    ].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [orig, reapp],
          vouchersDatabase: [{ code: 'VCH_REP_700', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'active', isUsed: false }] as any,
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-30',
          onSelectRecord: () => {},
          onSendRecord: () => {}
        })
      );
    });

    const reappRow = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Reapp Amber Btn'))!;
    const sendRepBtn = Array.from(reappRow.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Send replacement')!;
    assert.ok(sendRepBtn.className.includes('bg-amber-600'), 'Send replacement button must use amber classes even when dispatched');
    assert.equal(sendRepBtn.className.includes('bg-[#dc2626]'), false, 'Send replacement button must NOT use red classes');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Fix 2: findOriginalSentPermit returns null when a newer resolving permit was already sent, and requires overlapping window and later submission', () => {
    const original = makePermit({
      id: '800',
      formId: '800',
      vrm: '  ab12 cde ',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      startTime: '30/11/2026 08:00:00',
      status: 'SENT',
      isCancelled: false
    });

    const reapplication = makePermit({
      id: '801',
      formId: '801',
      vrm: 'AB12CDE',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      startTime: '30/11/2026 09:32:00',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // Real example resolving permit: valid 01/12 to 07/12 (overlaps 30/11..06/12), submitted 30/11 19:38 (later), sent
    const resolvingSent = makePermit({
      id: '802',
      formId: '802',
      vrm: 'AB12CDE',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '30/11/2026 19:38:00',
      status: 'SENT',
      isCancelled: false
    });

    // Resolving permit not sent (pending)
    const resolvingPending = makePermit({
      id: '803',
      formId: '803',
      vrm: 'AB12CDE',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '30/11/2026 19:38:00',
      status: 'PENDING',
      isCancelled: false
    });

    // Resolving permit cancelled
    const resolvingCancelled = makePermit({
      id: '804',
      formId: '804',
      vrm: 'AB12CDE',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '30/11/2026 19:38:00',
      status: 'CANCELLED',
      isCancelled: true
    });

    // Resolving permit non-overlapping (starts after reapplication window ends)
    const resolvingNonOverlap = makePermit({
      id: '805',
      formId: '805',
      vrm: 'AB12CDE',
      validFrom: '2026-12-07',
      validTo: '2026-12-13',
      startTime: '30/11/2026 19:38:00',
      status: 'SENT',
      isCancelled: false
    });

    // Resolving permit submitted EARLIER than reapplication
    const resolvingEarlier = makePermit({
      id: '806',
      formId: '806',
      vrm: 'AB12CDE',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '30/11/2026 09:00:00',
      status: 'SENT',
      isCancelled: false
    });

    const resolvingSentWithSpacesLower = makePermit({
      id: '807',
      formId: '807',
      vrm: ' ab12  cde ',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '30/11/2026 19:38:00',
      status: 'SENT',
      isCancelled: false
    });

    const vrmIndex = new Map<string, CsvPermitRecord[]>();
    const dispatchedKeys = ['800', '802', '805', '806', '807'];

    // 1. With sent resolving permit overlapping and submitted later -> returns null (not flagged)
    vrmIndex.set('AB12CDE', [original, reapplication, resolvingSent]);
    assert.equal(findOriginalSentPermit(reapplication, vrmIndex, dispatchedKeys, [], (rec) => dispatchedKeys.includes(String(rec.formId))), null);

    // 1b. Plate spaces and lowercase still match resolving permit
    vrmIndex.set('AB12CDE', [original, reapplication, resolvingSentWithSpacesLower]);
    assert.equal(findOriginalSentPermit(reapplication, vrmIndex, dispatchedKeys, [], (rec) => dispatchedKeys.includes(String(rec.formId))), null);

    // 2. With pending resolving permit -> still finds original
    vrmIndex.set('AB12CDE', [original, reapplication, resolvingPending]);
    assert.deepEqual(findOriginalSentPermit(reapplication, vrmIndex, ['800'], [], (rec) => String(rec.formId) === '800'), original);

    // 3. With cancelled resolving permit -> still finds original
    vrmIndex.set('AB12CDE', [original, reapplication, resolvingCancelled]);
    assert.deepEqual(findOriginalSentPermit(reapplication, vrmIndex, ['800'], [], (rec) => String(rec.formId) === '800'), original);

    // 4. With non-overlapping resolving permit -> still finds original
    vrmIndex.set('AB12CDE', [original, reapplication, resolvingNonOverlap]);
    assert.deepEqual(findOriginalSentPermit(reapplication, vrmIndex, dispatchedKeys, [], (rec) => dispatchedKeys.includes(String(rec.formId))), original);

    // 5. With earlier resolving permit -> still finds original
    vrmIndex.set('AB12CDE', [original, reapplication, resolvingEarlier]);
    assert.deepEqual(findOriginalSentPermit(reapplication, vrmIndex, dispatchedKeys, [], (rec) => dispatchedKeys.includes(String(rec.formId))), original);
  });

  it('Fix 3: resolved cancelled row renders disabled full-opacity red Unsend with exact tooltip, keeps sent Unsend unchanged, and blocks sendOne/handleSendClick/bulkEmail', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        ...win.navigator,
        clipboard: {
          write: async () => {},
          writeText: async () => {}
        }
      },
      configurable: true
    });
    globalThis.ClipboardItem = class {
      constructor(public items: Record<string, Blob>) {}
    } as any;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const openedUrls: string[] = [];
    win.open = (url: string) => {
      openedUrls.push(String(url));
      return null;
    };
    (globalThis as any).window.open = win.open;

    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'canvas') {
        (el as any).getContext = () => ({
          fillRect: () => {},
          clearRect: () => {},
          drawImage: () => {},
          fillText: () => {},
          measureText: () => ({ width: 10 }),
          save: () => {},
          restore: () => {},
          translate: () => {},
          scale: () => {}
        });
        (el as any).toBlob = (cb: any) => cb(new Blob(['png'], { type: 'image/png' }));
      }
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          openedUrls.push(el.getAttribute('href') || '');
        };
      }
      return el;
    }) as any;

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { PermitCard } = await import('../components/PermitCard');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const orig = makePermit({
      id: '840',
      formId: '840',
      vrm: 'RESV123',
      driverName: 'Orig Resolved Driver',
      email: 'origres@example.com',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      dateRequired: '2026-11-28',
      dateExpiry: '2026-12-04',
      startTime: '28/11/2026 09:00:00',
      voucherCode: 'VCH_ORIG_840',
      status: 'SENT',
      isDispatched: true
    });

    const reappUnsent = makePermit({
      id: '845',
      formId: '845',
      vrm: 'RESV123',
      driverName: 'Resolved Unsent Cancel',
      email: 'reapp845@example.com',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      dateRequired: '2026-11-30',
      dateExpiry: '2026-12-06',
      startTime: '30/11/2026 09:32:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const reappAlreadySentNotice = makePermit({
      id: '846',
      formId: '846',
      vrm: 'RESV123',
      driverName: 'Resolved Dispatched Cancel',
      email: 'reapp846@example.com',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      dateRequired: '2026-11-30',
      dateExpiry: '2026-12-06',
      startTime: '30/11/2026 09:45:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      isDispatched: true
    });

    const newerResolving = makePermit({
      id: '852',
      formId: '852',
      vrm: ' resv 123 ',
      driverName: 'Newer Resolving Sent',
      email: 'newer852@example.com',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      dateRequired: '2026-12-01',
      dateExpiry: '2026-12-07',
      startTime: '30/11/2026 19:38:00',
      voucherCode: 'VCH_NEW_852',
      status: 'SENT',
      isCancelled: false,
      isDispatched: true
    });

    const normalPending = makePermit({
      id: '860',
      formId: '860',
      vrm: 'PEND860',
      driverName: 'Normal Pending 860',
      email: 'pend860@example.com',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      dateRequired: '2026-11-30',
      dateExpiry: '2026-12-06',
      startTime: '30/11/2026 20:00:00',
      voucherCode: 'VCH_PEND_860',
      status: 'PENDING'
    });

    const dispKeys = [
      getRecordPrimaryKey(orig),
      ...getRecordKeys(orig),
      getRecordPrimaryKey(reappAlreadySentNotice),
      ...getRecordKeys(reappAlreadySentNotice),
      getRecordPrimaryKey(newerResolving),
      ...getRecordKeys(newerResolving)
    ].filter(Boolean) as string[];

    // Part A: DispatchCentre UI checks (Fix 2 + Fix 3)
    const dcContainer = document.createElement('div');
    document.body.appendChild(dcContainer);
    const dcRoot = ReactDOMClient.createRoot(dcContainer);
    const noticesReported: string[][] = [];

    await act(async () => {
      dcRoot.render(
        React.createElement(DispatchCentre, {
          database: [orig, reappUnsent, reappAlreadySentNotice, newerResolving],
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-30',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onReappliedNoticesChange: (n) => { noticesReported.push(n); }
        })
      );
    });

    assert.equal(noticesReported[noticesReported.length - 1]?.length ?? 0, 0, 'Resolved re-application must not appear in re-applied notice');
    assert.equal(dcContainer.textContent?.includes('Send replacement'), false, 'Resolved re-application must not show Send replacement');

    const rows = Array.from(dcContainer.querySelectorAll('tbody tr'));
    const sentOrigRow = rows.find(tr => tr.textContent?.includes('Orig Resolved Driver'))!;
    const resolvedUnsentRow = rows.find(tr => tr.textContent?.includes('Resolved Unsent Cancel'))!;
    const resolvedDispatchedRow = rows.find(tr => tr.textContent?.includes('Resolved Dispatched Cancel'))!;

    const origSentBtn = sentOrigRow.querySelectorAll('td')[12].querySelectorAll('button')[1];

    const resolvedBtns = Array.from(resolvedUnsentRow.querySelectorAll('td')[12].querySelectorAll('button'));
    assert.equal(resolvedBtns.length, 3);
    const [, resolvedUnsendBtn] = resolvedBtns;
    assert.ok(resolvedUnsendBtn.textContent?.includes('Unsend'), 'Resolved row must show Unsend instead of blue Send');
    assert.equal(resolvedUnsendBtn.textContent?.trim(), 'Unsend');
    assert.equal(resolvedUnsendBtn.disabled, true, 'Resolved Unsend button must be disabled');
    assert.equal(resolvedUnsendBtn.title, 'A newer permit #852 was already sent, so no cancellation email is needed.');
    assert.equal(resolvedUnsendBtn.className.includes('bg-[#1d75f2]'), false, 'Never show blue Send button for resolved row');
    assert.equal(resolvedUnsendBtn.className.includes('disabled:opacity-50'), false, 'Disabled red Unsend must render at full opacity');
    assert.equal(resolvedUnsendBtn.className, origSentBtn.className.replace('disabled:opacity-50 ', ''), 'Must match sent row Unsend style minus disabled:opacity-50');
    assert.equal(resolvedUnsentRow.querySelectorAll('td')[12].querySelector('[data-action-dropdown-trigger]'), null);
    assert.ok(resolvedUnsentRow.querySelectorAll('td')[12].querySelector('span[aria-hidden="true"].w-\\[22px\\]'));

    // Already-dispatched cancellation notice keeps existing enabled red Unsend behaviour
    const dispatchedCancelBtn = resolvedDispatchedRow.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.ok(dispatchedCancelBtn.textContent?.includes('Unsend'));
    assert.equal(dispatchedCancelBtn.disabled, false, 'Already-sent cancellation notice must keep enabled Unsend');
    assert.equal(dispatchedCancelBtn.title, '', 'Already-sent cancellation notice must not get resolved-by-newer tooltip');

    await act(async () => dcRoot.unmount());
    dcContainer.remove();

    // Part B: PermitCard sendOne & bulkEmail checks
    const pcContainer = document.createElement('div');
    document.body.appendChild(pcContainer);
    const pcRoot = ReactDOMClient.createRoot(pcContainer);
    const cardRef: { current: any } = { current: null };
    const dispatchedIds: string[] = [];

    await act(async () => {
      pcRoot.render(
        React.createElement(PermitCard, {
          ref: cardRef,
          data: {
            title: 'Whipps Cross Concession',
            site: 'Whipps Cross Hospital',
            name: 'Resolved Unsent Cancel',
            phone: '',
            vrm: 'RESV123',
            validFrom: '2026-11-30',
            validTo: '2026-12-06',
            ward: 'Acorn Ward',
            email: 'reapp845@example.com',
            voucherCodesText: 'CANCELLED',
            qrOverride: ''
          },
          database: [orig, reappUnsent, newerResolving, normalPending],
          vouchersDatabase: [{ code: 'VCH_PEND_860', validFrom: '2026-11-30', validTo: '2026-12-06', status: 'active' }],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          markAsDispatched: (_vrm: any, _email: any, rec: any) => {
            dispatchedIds.push(String(rec?.formId || rec?.id));
            return true;
          }
        })
      );
    });

    let sendRes: any;
    await act(async () => {
      sendRes = await cardRef.current.sendOne(reappUnsent);
    });
    assert.equal(sendRes, false, 'sendOne must refuse sending cancellation email for resolved row');
    assert.equal(dispatchedIds.length, 0);
    assert.equal(openedUrls.length, 0);
    assert.ok(
      pcContainer.textContent?.includes('A newer permit was already sent, no cancellation email needed.'),
      'Toast must match exact Fix 3 message'
    );

    // bulkEmail excludes reappUnsent, while sending normalPending
    await act(async () => {
      await cardRef.current.bulkEmail([reappUnsent, normalPending]);
    });
    assert.deepEqual(dispatchedIds, ['860'], 'bulkEmail must exclude resolved row and only dispatch normalPending');
    assert.equal(openedUrls.length, 1, 'bulkEmail must open exactly one email link for normalPending');
    assert.ok(openedUrls[0].includes('pend860%40example.com'), 'Email link must target normalPending');

    await act(async () => pcRoot.unmount());
    pcContainer.remove();
  });

  it('Item 4a: MANUAL-cancelled row and pre-30/11/2026 row with a newer sent permit keep normal Send', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const manualCancelRow = makePermit({
      id: '901',
      formId: '901',
      vrm: 'MAN901',
      driverName: 'Manual Cancel Driver',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      dateRequired: '2026-11-30',
      dateExpiry: '2026-12-06',
      startTime: '30/11/2026 09:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });
    const newerForManual = makePermit({
      id: '902',
      formId: '902',
      vrm: 'MAN901',
      driverName: 'Newer Manual Sent',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      dateRequired: '2026-12-01',
      dateExpiry: '2026-12-07',
      startTime: '30/11/2026 15:00:00',
      voucherCode: 'VCH_902',
      status: 'SENT',
      isCancelled: false,
      isDispatched: true
    });

    const preCutoffOrig = makePermit({
      id: '910',
      formId: '910',
      vrm: 'PRE910',
      driverName: 'Pre Cutoff Orig',
      validFrom: '2026-11-11',
      validTo: '2026-11-17',
      dateRequired: '2026-11-11',
      dateExpiry: '2026-11-17',
      startTime: '11/11/2026 08:00:00',
      voucherCode: 'VCH_910',
      status: 'SENT',
      isDispatched: true
    });
    const preCutoffDup = makePermit({
      id: '911',
      formId: '911',
      vrm: 'PRE910',
      driverName: 'Pre Cutoff Dup',
      validFrom: '2026-11-11',
      validTo: '2026-11-17',
      dateRequired: '2026-11-11',
      dateExpiry: '2026-11-17',
      startTime: '11/11/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const newerForPreCutoff = makePermit({
      id: '912',
      formId: '912',
      vrm: 'PRE910',
      driverName: 'Newer Pre Cutoff Sent',
      validFrom: '2026-11-12',
      validTo: '2026-11-18',
      dateRequired: '2026-11-12',
      dateExpiry: '2026-11-18',
      startTime: '30/11/2026 16:00:00',
      voucherCode: 'VCH_912',
      status: 'SENT',
      isCancelled: false,
      isDispatched: true
    });

    const db = [manualCancelRow, newerForManual, preCutoffOrig, preCutoffDup, newerForPreCutoff];
    const dispKeys = [
      getRecordPrimaryKey(newerForManual),
      ...getRecordKeys(newerForManual),
      getRecordPrimaryKey(preCutoffOrig),
      ...getRecordKeys(preCutoffOrig),
      getRecordPrimaryKey(newerForPreCutoff),
      ...getRecordKeys(newerForPreCutoff)
    ].filter(Boolean) as string[];

    assert.equal(getCancelledNoEmailResolution(manualCancelRow, db, dispKeys, []), null, 'MANUAL-cancelled row must not be blocked');
    assert.equal(getCancelledNoEmailResolution(preCutoffDup, db, dispKeys, []), null, 'Pre-30/11/2026 row must not be blocked');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-30',
          onSelectRecord: () => {},
          onSendRecord: () => {}
        })
      );
    });

    const rows = Array.from(container.querySelectorAll('tbody tr'));
    const manualRow = rows.find(tr => tr.textContent?.includes('Manual Cancel Driver'))!;
    const preCutoffRow = rows.find(tr => tr.textContent?.includes('Pre Cutoff Dup'))!;

    const manualActionBtn = manualRow.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.equal(manualActionBtn.textContent?.trim(), 'Send', 'MANUAL-cancelled row must keep normal Send button');
    assert.equal(manualActionBtn.disabled, false);
    assert.ok(manualActionBtn.className.includes('bg-[#1d75f2]'), 'MANUAL-cancelled row must keep blue Send style');

    const preCutoffActionBtn = preCutoffRow.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.equal(preCutoffActionBtn.textContent?.trim(), 'Send', 'Pre-30/11/2026 cancelled row must keep normal Send button');
    assert.equal(preCutoffActionBtn.disabled, false);
    assert.ok(preCutoffActionBtn.className.includes('bg-[#1d75f2]'), 'Pre-30/11/2026 cancelled row must keep blue Send style');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Item 4b: records without submission times never create a false resolver from validFrom/dateRequired', () => {
    // Original (#100) has later validFrom than re-application (#101), neither has submission times -> #100 must NOT resolve #101
    const origLaterValidFrom = makePermit({
      id: '100',
      formId: '100',
      vrm: 'NOSUB1',
      validFrom: '2026-11-20',
      validTo: '2026-11-26',
      status: 'SENT',
      isCancelled: false
    });
    const reappEarlierValidFrom = makePermit({
      id: '101',
      formId: '101',
      vrm: 'NOSUB1',
      validFrom: '2026-11-19',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const db1 = [origLaterValidFrom, reappEarlierValidFrom];
    assert.equal(findResolvingSentPermit(reappEarlierValidFrom, db1, ['100'], []), null, 'Earlier formId without submission time must not resolve later formId');
    assert.deepEqual(findOriginalSentPermit(reappEarlierValidFrom, db1, ['100'], []), origLaterValidFrom, 'Overlapping Valid From (-1 day, strictly before original validTo) still detects strictly earlier sent original');

    const reappSameValidFrom = makePermit({
      id: '102',
      formId: '102',
      vrm: 'NOSUB1',
      validFrom: '2026-11-20',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    assert.deepEqual(findOriginalSentPermit(reappSameValidFrom, [origLaterValidFrom, reappSameValidFrom], ['100'], []), origLaterValidFrom, 'Matching Valid From still detects strictly earlier sent original');

    // Candidate lacks submission time AND numeric formId (even with later validFrom) -> never resolves
    const reappWithSub = makePermit({
      id: '200',
      formId: '200',
      vrm: 'NOSUB2',
      validFrom: '2026-11-30',
      validTo: '2026-12-06',
      startTime: '30/11/2026 09:32:00',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const sentNoIdNoSub = makePermit({
      id: '',
      formId: '',
      vrm: 'NOSUB2',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      status: 'SENT',
      isCancelled: false
    });
    assert.equal(
      findResolvingSentPermit(reappWithSub, [reappWithSub, sentNoIdNoSub], [], [], (r) => r === sentNoIdNoSub),
      null,
      'Candidate without submission time or numeric form ID must not resolve'
    );

    // Candidate lacks submission time and has LOWER numeric formId despite later validFrom -> never resolves
    const sentLowerIdNoSub = makePermit({
      id: '150',
      formId: '150',
      vrm: 'NOSUB2',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      status: 'SENT',
      isCancelled: false
    });
    assert.equal(
      findResolvingSentPermit(reappWithSub, [reappWithSub, sentLowerIdNoSub], ['150'], []),
      null,
      'Candidate lacking submission time must compare numeric form ID instead of validFrom'
    );
  });

  it('Display-only REPLACED badge, tooltip, and arrow code show only for replacement_sent rows while keeping Unsend, other cancelled rows, original REPLACEMENT status, Cancelled filter, search, sorting, and export unchanged', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const XLSX = require('xlsx');
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // 1. Original permit (#900) with replacement sent -> replacement_sent reapplication (#901)
    const origReplaced = makePermit({
      id: '900',
      formId: '900',
      vrm: 'REP900',
      driverName: 'Orig Sent Rep Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 09:00:00',
      voucherCode: 'VCH_NEW_900',
      originalVoucherCode: 'VCH_OLD_900',
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-12-02T11:00:00Z'
    });
    const reappReplaced = makePermit({
      id: '901',
      formId: '901',
      vrm: 'REP900',
      driverName: 'Reapp Replaced Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '02/12/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // 2. Newer-permit resolved reapplication (#911 resolved by #912) -> stays CANCELLED
    const origForNewer = makePermit({
      id: '910',
      formId: '910',
      vrm: 'NEW910',
      driverName: 'Orig Before Newer Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 08:00:00',
      voucherCode: 'VCH_910',
      status: 'SENT',
      isDispatched: true
    });
    const reappNewerResolved = makePermit({
      id: '911',
      formId: '911',
      vrm: 'NEW910',
      driverName: 'Reapp Newer Resolved Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 11:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const newerSentPermit = makePermit({
      id: '912',
      formId: '912',
      vrm: 'NEW910',
      driverName: 'Newer Resolving Driver',
      validFrom: '2026-12-02',
      validTo: '2026-12-08',
      startTime: '02/12/2026 09:00:00',
      voucherCode: 'VCH_912',
      status: 'SENT',
      isDispatched: true
    });

    // 3. Manual cancellation -> stays CANCELLED
    const manualCancelRow = makePermit({
      id: '920',
      formId: '920',
      vrm: 'MAN920',
      driverName: 'Manual Cancel Display Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '02/12/2026 12:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });

    // 4. Original permit with pending replacement -> stays amber REPLACEMENT
    const origPendingReplacement = makePermit({
      id: '930',
      formId: '930',
      vrm: 'PEND930',
      driverName: 'Orig Pending Replacement Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 10:00:00',
      voucherCode: 'VCH_ORIG_930',
      replacementCode: 'VCH_REP_930',
      isResend: true,
      emailTemplate: 'replacement',
      status: 'SENT',
      isDispatched: true
    });

    const db = [
      origReplaced,
      reappReplaced,
      origForNewer,
      reappNewerResolved,
      newerSentPermit,
      manualCancelRow,
      origPendingReplacement
    ];
    const dispKeys = [
      origReplaced,
      origForNewer,
      newerSentPermit,
      origPendingReplacement
    ].flatMap(r => [getRecordPrimaryKey(r), ...getRecordKeys(r)]).filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [
            { code: 'VCH_NEW_900', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true },
            { code: 'VCH_910', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true },
            { code: 'VCH_912', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true },
            { code: 'VCH_ORIG_930', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true },
            { code: 'VCH_REP_930', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'active', isUsed: false }
          ] as any,
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-12-02',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onResendRecord: () => {}
        })
      );
    });

    const getRow = (name: string) => {
      const row = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes(name));
      assert.ok(row, `Row for ${name} must exist`);
      return row;
    };

    // Assert replacement_sent row (#901 -> #900)
    const replacedRow = getRow('Reapp Replaced Driver');
    const replacedCodeCell = replacedRow.querySelectorAll('td')[5];
    const replacedStatusCell = replacedRow.querySelectorAll('td')[11];
    const replacedActionsCell = replacedRow.querySelectorAll('td')[12];

    const replacedBadge = replacedStatusCell.querySelector('span') as HTMLSpanElement;
    assert.ok(replacedBadge, 'REPLACED status badge span must exist');
    assert.equal(replacedBadge.textContent?.trim(), 'REPLACED');
    assert.equal(replacedBadge.title, 'Cancelled as a duplicate. Replacement sent on #900.');
    assert.ok(replacedBadge.className.includes('bg-amber-50') && replacedBadge.className.includes('text-amber-700') && replacedBadge.className.includes('border-amber-300'), 'REPLACED badge must use calm amber styling');
    assert.equal(replacedBadge.className.includes('bg-red-50'), false, 'REPLACED badge must not use red CANCELLED background');
    assert.equal(replacedBadge.className.includes('text-red-700'), false, 'REPLACED badge must not use red CANCELLED text');

    const replacedCodeSpan = replacedCodeCell.querySelector('span') as HTMLSpanElement;
    assert.ok(replacedCodeSpan, 'Voucher code span must exist');
    assert.equal(replacedCodeSpan.tagName, 'SPAN', 'Must use <span role="button">, not <button>');
    assert.equal(replacedCodeSpan.getAttribute('role'), 'button');
    assert.equal(replacedCodeSpan.tabIndex, 0);
    assert.equal(replacedCodeSpan.textContent?.trim(), '→ #900');
    assert.equal(replacedCodeSpan.title, 'Replacement sent on #900. Click to show all permits for REP900.');
    assert.ok(
      replacedCodeSpan.className.includes('text-amber-700') &&
      replacedCodeSpan.className.includes('dark:text-amber-500/80') &&
      replacedCodeSpan.className.includes('hover:underline') &&
      replacedCodeSpan.className.includes('cursor-pointer'),
      'Arrow reference must use muted amber, hover underline, and cursor-pointer classes'
    );
    assert.equal(replacedCodeSpan.className.includes('text-red-600'), false, 'Arrow reference must not use red CANCELLED text');

    const replacedActionBtn = replacedActionsCell.querySelectorAll('button')[1] as HTMLButtonElement;
    assert.equal(replacedActionBtn.textContent?.trim(), 'Unsend', 'Red Unsend button must stay unchanged');
    assert.ok(replacedActionBtn.className.includes('bg-[#dc2626]'), 'Unsend button must stay solid red');
    assert.equal(replacedActionBtn.disabled, true);
    assert.equal(replacedActionBtn.title, 'Replacement sent on #900. Click to undo it.');

    // Assert newer_permit_sent row stays CANCELLED
    const newerRow = getRow('Reapp Newer Resolved Driver');
    assert.equal(newerRow.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');
    assert.ok(newerRow.querySelectorAll('td')[11].querySelector('span')?.className.includes('bg-red-50'));
    assert.equal(newerRow.querySelectorAll('td')[5].textContent?.trim(), 'CANCELLED');
    assert.ok(newerRow.querySelectorAll('td')[5].querySelector('span')?.className.includes('text-red-600'));

    // Assert manual cancellation row stays CANCELLED
    const manualRow = getRow('Manual Cancel Display Driver');
    assert.equal(manualRow.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');
    assert.ok(manualRow.querySelectorAll('td')[11].querySelector('span')?.className.includes('bg-red-50'));
    assert.equal(manualRow.querySelectorAll('td')[5].textContent?.trim(), 'CANCELLED');
    assert.ok(manualRow.querySelectorAll('td')[5].querySelector('span')?.className.includes('text-red-600'));

    // Assert original pending replacement row keeps amber REPLACEMENT status unchanged
    const origPendingRow = getRow('Orig Pending Replacement Driver');
    assert.equal(origPendingRow.querySelectorAll('td')[11].textContent?.trim(), 'REPLACEMENT');
    assert.ok(origPendingRow.querySelectorAll('td')[11].querySelector('span')?.className.includes('bg-amber-500/15'));

    // Assert Cancelled status filter excludes REPLACED row (which appears under REPLACED) while keeping other cancelled rows
    const statusSelect = Array.from(container.querySelectorAll('select')).find(s => Array.from(s.options).some(o => o.value === 'CANCELLED')) as HTMLSelectElement;
    assert.ok(statusSelect);
    await act(async () => {
      statusSelect.value = 'CANCELLED';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.ok(!container.textContent?.includes('Reapp Replaced Driver'), 'Cancelled filter must exclude REPLACED row');
    assert.ok(container.textContent?.includes('Manual Cancel Display Driver'));
    assert.ok(container.textContent?.includes('Reapp Newer Resolved Driver'));
    await act(async () => {
      statusSelect.value = 'REPLACED';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.ok(container.textContent?.includes('Reapp Replaced Driver'), 'REPLACED filter must include REPLACED row');

    // Reset filter and assert searching "cancelled" still finds REPLACED row
    await act(async () => {
      statusSelect.value = 'ALL';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    const searchInput = container.querySelector('input[placeholder*="Search"]') as HTMLInputElement;
    assert.ok(searchInput);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(searchInput, 'cancelled');
      searchInput.dispatchEvent(new win.Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.ok(container.textContent?.includes('Reapp Replaced Driver'), 'Searching "cancelled" must still find REPLACED row');

    // Reset search filter and assert sorting by Status groups REPLACED row with CANCELLED rows (using underlying CANCELLED status)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(searchInput, '');
      searchInput.dispatchEvent(new win.Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    const statusHeader = Array.from(container.querySelectorAll('thead th')).find(th => th.textContent?.includes('STATUS'))!;
    assert.ok(statusHeader, 'STATUS column header must exist');
    await act(async () => {
      statusHeader.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    const sortedStatuses = Array.from(container.querySelectorAll('tbody tr')).map(tr => tr.querySelectorAll('td')[11]?.textContent?.trim() || '');
    // Ascending status sort: CANCELLED (including REPLACED) comes before REPLACEMENT and SENT
    const firstNonCancelledIdx = sortedStatuses.findIndex(s => s !== 'CANCELLED' && s !== 'REPLACED');
    assert.ok(firstNonCancelledIdx > 0, 'CANCELLED and REPLACED rows must sort together before REPLACEMENT/SENT');
    assert.ok(sortedStatuses.slice(0, firstNonCancelledIdx).includes('REPLACED'), 'REPLACED row must group within CANCELLED block when sorted');
    assert.ok(sortedStatuses.slice(0, firstNonCancelledIdx).includes('CANCELLED'), 'CANCELLED rows must group alongside REPLACED when sorted');

    // Assert Excel export still exports "CANCELLED" for the REPLACED row
    const { exportToExcel } = await import('../utils/csvParser');
    const origJsonToSheet = XLSX.utils.json_to_sheet;
    const origWriteFile = XLSX.writeFile;
    let exportedRows: any[] = [];
    XLSX.utils.json_to_sheet = (rows: any[], opts: any) => {
      exportedRows = rows;
      return origJsonToSheet(rows, opts);
    };
    XLSX.writeFile = () => {};
    try {
      exportToExcel(db, 'test.xlsx', undefined, '2026-12-02');
    } finally {
      XLSX.utils.json_to_sheet = origJsonToSheet;
      XLSX.writeFile = origWriteFile;
    }
    const exportedReplaced = exportedRows.find(r => r['Form ID'] === '901');
    assert.ok(exportedReplaced, 'REPLACED row must be included in export');
    assert.equal(exportedReplaced['Voucher Code'], 'CANCELLED', 'Exported Voucher Code for REPLACED row must remain CANCELLED');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Clicking or pressing Enter/Space on → #<id> filters search to row VRM, resets page to 1, keeps other filters unchanged, and does not select the row', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // Build 52 filler permits on page 1, plus #900 (original sent with replacement) and #901 (REPLACED row on page 2)
    const fillers = Array.from({ length: 52 }, (_, i) => makePermit({
      id: String(2000 - i),
      formId: String(2000 - i),
      vrm: `FILL${String(i).padStart(2, '0')}`,
      driverName: `Filler Driver ${i}`,
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 08:00:00',
      status: 'PENDING'
    }));

    const origPermit = makePermit({
      id: '900',
      formId: '900',
      vrm: 'PLT900',
      driverName: 'Target Original Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 09:00:00',
      voucherCode: 'VCH_NEW_900',
      originalVoucherCode: 'VCH_OLD_900',
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-12-02T11:00:00Z'
    });

    const reappReplaced = makePermit({
      id: '901',
      formId: '901',
      vrm: 'PLT900',
      driverName: 'Target Replaced Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '02/12/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const manualCancel = makePermit({
      id: '902',
      formId: '902',
      vrm: 'MAN902',
      driverName: 'Other Manual Cancelled',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '02/12/2026 11:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });

    const db = [...fillers, origPermit, reappReplaced, manualCancel];
    const dispKeys = [getRecordPrimaryKey(origPermit), ...getRecordKeys(origPermit)].filter(Boolean) as string[];
    const selectedCalls: CsvPermitRecord[] = [];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [
            { code: 'VCH_NEW_900', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true }
          ] as any,
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-12-02',
          onSelectRecord: (rec) => { selectedCalls.push(rec); },
          onSendRecord: () => {}
        })
      );
    });

    const goToPage2 = async () => {
      const page2Btn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.trim() === '2');
      assert.ok(page2Btn, 'Page 2 button must exist');
      await act(async () => {
        page2Btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      assert.ok(container.textContent?.includes('Showing 51 – 55 of 55 permits'), 'Must be on page 2 before clicking');
    };

    const getReplacedSpanOnPage2 = () => {
      const row = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Target Replaced Driver'))!;
      assert.ok(row, 'Target Replaced Driver must be visible on page 2');
      return row.querySelectorAll('td')[5].querySelector('span[role="button"]') as HTMLSpanElement;
    };

    const searchInput = container.querySelector('input[placeholder*="Search"]') as HTMLInputElement;
    const statusSelect = Array.from(container.querySelectorAll('select')).find(s => Array.from(s.options).some(o => o.value === 'CANCELLED')) as HTMLSelectElement;

    // 1. Click interaction from page 2 -> filters to PLT900, resets page to 1, preserves other filters, does not select row
    await goToPage2();
    const clickSpan = getReplacedSpanOnPage2();
    assert.ok(clickSpan);
    await act(async () => {
      clickSpan.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(searchInput.value, 'PLT900', 'Clicking → #900 must set search box to row VRM');
    assert.ok(container.textContent?.includes('Showing 1 – 2 of 2 permits'), 'Page must reset to 1 and list both permits for PLT900');
    assert.ok(container.textContent?.includes('Target Original Driver') && container.textContent?.includes('Target Replaced Driver'));
    assert.equal(statusSelect.value, 'ALL', 'Other filters must remain unchanged');
    assert.equal(selectedCalls.length, 0, 'Clicking → #900 must not trigger row selection');

    // Clear search, confirm manual cancellation row still unchanged
    await act(async () => {
      const clearBtn = container.querySelector('button[title="Clear search"]') as HTMLButtonElement;
      clearBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    await goToPage2();
    const manualRow = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Other Manual Cancelled'))!;
    assert.equal(manualRow.querySelectorAll('td')[5].querySelector('[role="button"]'), null, 'Other cancelled rows must remain plain non-interactive text');

    // 2. Keyboard Enter from page 2
    const enterSpan = getReplacedSpanOnPage2();
    await act(async () => {
      enterSpan.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    assert.equal(searchInput.value, 'PLT900', 'Pressing Enter must set search box to row VRM');
    assert.ok(container.textContent?.includes('Showing 1 – 2 of 2 permits'), 'Pressing Enter must reset page to 1');
    assert.equal(selectedCalls.length, 0, 'Pressing Enter must not trigger row selection');

    // Clear search and test Keyboard Space (' ') from page 2
    await act(async () => {
      const clearBtn = container.querySelector('button[title="Clear search"]') as HTMLButtonElement;
      clearBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    await goToPage2();
    const spaceSpan = getReplacedSpanOnPage2();
    await act(async () => {
      spaceSpan.dispatchEvent(new win.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    assert.equal(searchInput.value, 'PLT900', 'Pressing Space must set search box to row VRM');
    assert.ok(container.textContent?.includes('Showing 1 – 2 of 2 permits'), 'Pressing Space must reset page to 1');
    assert.equal(selectedCalls.length, 0, 'Pressing Space must not trigger row selection');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Status dropdown REPLACED and CANCELLED partition rows using isReplacedRow without altering REAPPLIED, REPLACEMENT, or header filter behaviour', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // 1. Sent original with replacement already sent + its REPLACED re-application
    const origReplaced = makePermit({
      id: '950',
      formId: '950',
      vrm: 'REP950',
      driverName: 'Orig Replaced Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 09:00:00',
      voucherCode: 'VCH_NEW_950',
      originalVoucherCode: 'VCH_OLD_950',
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-12-02T11:00:00Z'
    });
    const reappReplaced = makePermit({
      id: '951',
      formId: '951',
      vrm: 'REP950',
      driverName: 'Reapp Replaced Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '02/12/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // 2. Sent original WITHOUT replacement sent + its unresolved REAPPLIED re-application
    const origUnresolved = makePermit({
      id: '960',
      formId: '960',
      vrm: 'UNR960',
      driverName: 'Orig Unresolved Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 09:00:00',
      voucherCode: 'VCH_960',
      status: 'SENT',
      isDispatched: true
    });
    const reappUnresolved = makePermit({
      id: '961',
      formId: '961',
      vrm: 'UNR960',
      driverName: 'Reapp Unresolved Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '02/12/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // 3. Re-application resolved by a newer sent permit (stays CANCELLED, not REPLACED)
    const origForNewer = makePermit({
      id: '970',
      formId: '970',
      vrm: 'NEW970',
      driverName: 'Orig Newer Driver',
      validFrom: '2026-11-24',
      validTo: '2026-11-30',
      startTime: '24/11/2026 09:00:00',
      voucherCode: 'VCH_970',
      status: 'SENT',
      isDispatched: true
    });
    const reappNewerResolved = makePermit({
      id: '971',
      formId: '971',
      vrm: 'NEW970',
      driverName: 'Reapp Newer Resolved Driver',
      validFrom: '2026-11-28',
      validTo: '2026-12-04',
      startTime: '01/12/2026 11:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const newerSentPermit = makePermit({
      id: '972',
      formId: '972',
      vrm: 'NEW970',
      driverName: 'Newer Resolving Driver',
      validFrom: '2026-12-02',
      validTo: '2026-12-08',
      startTime: '02/12/2026 09:00:00',
      voucherCode: 'VCH_972',
      status: 'SENT',
      isDispatched: true
    });

    // 4. Manual cancellation (stays CANCELLED, not REPLACED)
    const manualCancelRow = makePermit({
      id: '980',
      formId: '980',
      vrm: 'MAN980',
      driverName: 'Manual Cancel Filter Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '02/12/2026 12:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });

    // 4b. Plain cancelled row (e.g. EXPIRED cancellation, displays red CANCELLED badge)
    const plainCancelRow = makePermit({
      id: '985',
      formId: '985',
      vrm: 'PLN985',
      driverName: 'Plain Cancel Filter Driver',
      validFrom: '2026-11-15',
      validTo: '2026-11-21',
      startTime: '02/12/2026 12:30:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'EXPIRED'
    });

    // 5. Original permit with pending replacement code (REPLACEMENT status)
    const origPendingReplacement = makePermit({
      id: '990',
      formId: '990',
      vrm: 'PEND990',
      driverName: 'Orig Pending Replacement Driver',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      startTime: '01/12/2026 10:00:00',
      voucherCode: 'VCH_ORIG_990',
      replacementCode: 'VCH_REP_990',
      isResend: true,
      emailTemplate: 'replacement',
      status: 'SENT',
      isDispatched: true
    });

    // 6. Regular PENDING permit
    const pendingRow = makePermit({
      id: '995',
      formId: '995',
      vrm: 'PEN995',
      driverName: 'Pending Only Driver',
      validFrom: '2026-12-02',
      validTo: '2026-12-08',
      startTime: '02/12/2026 13:00:00',
      status: 'PENDING'
    });

    const db = [
      origReplaced,
      reappReplaced,
      origUnresolved,
      reappUnresolved,
      origForNewer,
      reappNewerResolved,
      newerSentPermit,
      manualCancelRow,
      plainCancelRow,
      origPendingReplacement,
      pendingRow
    ];
    const dispKeys = [
      origReplaced,
      origUnresolved,
      origForNewer,
      newerSentPermit,
      origPendingReplacement
    ].flatMap(r => [getRecordPrimaryKey(r), ...getRecordKeys(r)]).filter(Boolean) as string[];

    const renderWithRequestedFilter = async (requestedFilter: { status: 'ALL' | 'PENDING' | 'SENT' | 'CANCELLED' | 'REPLACED' | 'BLOCKED' | 'REPLACEMENT' | 'REAPPLIED'; seq: number } | null = null) => {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: db,
            vouchersDatabase: [
              { code: 'VCH_NEW_950', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true },
              { code: 'VCH_960', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true },
              { code: 'VCH_970', validFrom: '2026-11-24', validTo: '2026-11-30', status: 'used', isUsed: true },
              { code: 'VCH_972', validFrom: '2026-12-02', validTo: '2026-12-08', status: 'used', isUsed: true },
              { code: 'VCH_ORIG_990', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'used', isUsed: true },
              { code: 'VCH_REP_990', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'active', isUsed: false }
            ] as any,
            dispatchedKeys: dispKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-02',
            requestedStatusFilter: requestedFilter,
            onSelectRecord: () => {},
            onSendRecord: () => {},
            onResendRecord: () => {}
          })
        );
      });
    };

    await renderWithRequestedFilter(null);

    const statusSelect = Array.from(container.querySelectorAll('select')).find(s => Array.from(s.options).some(o => o.value === 'CANCELLED')) as HTMLSelectElement;
    assert.ok(statusSelect, 'Status dropdown must exist');

    // Verify option values, order, and labels (REPLACED right below CANCELLED, Re-applied preserved)
    const optionValues = Array.from(statusSelect.options).map(o => o.value);
    assert.deepEqual(
      optionValues,
      ['ALL', 'PENDING', 'SENT', 'CANCELLED', 'REPLACED', 'REAPPLIED', 'BLOCKED', 'REPLACEMENT'],
      'REPLACED option must appear directly below CANCELLED while keeping all existing options'
    );
    const replacedOption = Array.from(statusSelect.options).find(o => o.value === 'REPLACED')!;
    assert.equal(replacedOption.textContent?.trim(), 'REPLACED');
    const reappliedOption = Array.from(statusSelect.options).find(o => o.value === 'REAPPLIED')!;
    assert.equal(reappliedOption.textContent?.trim(), 'Re-applied (1)', 'Re-applied count must remain unchanged');

    const getVisibleDrivers = () =>
      Array.from(container.querySelectorAll('tbody tr')).map(tr => tr.querySelectorAll('td')[2]?.textContent?.trim() || '');

    // 0. Status: ALL shows both REPLACED and plain/manual/newer_permit_sent CANCELLED rows
    const allDrivers = getVisibleDrivers();
    assert.ok(allDrivers.includes('Reapp Replaced Driver'), 'Status: All must show REPLACED rows');
    assert.ok(allDrivers.includes('Plain Cancel Filter Driver'), 'Status: All must show plain cancelled rows');
    assert.ok(allDrivers.includes('Manual Cancel Filter Driver'), 'Status: All must show manual cancelled rows');
    assert.ok(allDrivers.includes('Reapp Newer Resolved Driver'), 'Status: All must show newer_permit_sent rows');
    const replacedRowAll = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Reapp Replaced Driver'))!;
    assert.equal(replacedRowAll.querySelectorAll('td')[11].textContent?.trim(), 'REPLACED');
    assert.equal(replacedRowAll.querySelectorAll('td')[5].textContent?.trim(), '→ #950');
    const plainCancelledRowAll = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Plain Cancel Filter Driver'))!;
    assert.equal(plainCancelledRowAll.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');
    assert.equal(plainCancelledRowAll.querySelectorAll('td')[5].textContent?.trim(), 'CANCELLED');

    // 1. Selecting REPLACED shows ONLY replacement_sent rows (#951), never plain/manual/newer_permit_sent rows
    await act(async () => {
      statusSelect.value = 'REPLACED';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.deepEqual(
      getVisibleDrivers(),
      ['Reapp Replaced Driver'],
      'REPLACED filter must show only cancelled rows with reason replacement_sent'
    );

    // 2. Selecting CANCELLED excludes REPLACED rows while keeping plain cancelled, unresolved REAPPLIED, newer_permit_sent, and manual CANCELLED rows
    await act(async () => {
      statusSelect.value = 'CANCELLED';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    const cancelledDrivers = getVisibleDrivers();
    assert.equal(cancelledDrivers.length, 4);
    assert.ok(!cancelledDrivers.includes('Reapp Replaced Driver'), 'CANCELLED must NOT include REPLACED rows');
    assert.ok(cancelledDrivers.includes('Plain Cancel Filter Driver'), 'CANCELLED must include plain cancelled rows');
    assert.ok(cancelledDrivers.includes('Reapp Unresolved Driver'), 'CANCELLED must still include unresolved REAPPLIED rows');
    assert.ok(cancelledDrivers.includes('Reapp Newer Resolved Driver'), 'CANCELLED must still include newer_permit_sent rows');
    assert.ok(cancelledDrivers.includes('Manual Cancel Filter Driver'), 'CANCELLED must still include manual CANCELLED rows');

    // 3. Selecting REAPPLIED still shows only unresolved re-applications awaiting Send replacement
    await act(async () => {
      statusSelect.value = 'REAPPLIED';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.deepEqual(
      getVisibleDrivers(),
      ['Reapp Unresolved Driver'],
      'REAPPLIED filter must still show only unresolved re-applications'
    );

    // 4. Selecting REPLACEMENT still shows only original permits with a pending replacement code
    await act(async () => {
      statusSelect.value = 'REPLACEMENT';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    assert.deepEqual(
      getVisibleDrivers(),
      ['Orig Pending Replacement Driver'],
      'REPLACEMENT filter must still show only original permits with pending replacement'
    );

    // 5. Header click-to-filter (requestedStatusFilter -> REAPPLIED) still works identically
    await act(async () => {
      statusSelect.value = 'ALL';
      statusSelect.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    await renderWithRequestedFilter({ status: 'REAPPLIED', seq: 1 });
    assert.equal(statusSelect.value, 'REAPPLIED');
    assert.deepEqual(
      getVisibleDrivers(),
      ['Reapp Unresolved Driver'],
      'Header click-to-filter to REAPPLIED must still work as before'
    );

    // 6. Verify REPLACED badge, -> #id display, REPLACED filter, and CANCELLED filter all use the single isReplacedRow helper
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dispatchCentreSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DispatchCentre.tsx'), 'utf8');
    assert.ok(/const isReplacedRow = useCallback\(/.test(dispatchCentreSrc), 'DispatchCentre.tsx must define a single isReplacedRow helper');
    assert.ok(
      /statusFilter === "CANCELLED" && \(status\.toUpperCase\(\) !== "CANCELLED" \|\| isReplacedRow\(record, idx\)\)/.test(dispatchCentreSrc),
      'CANCELLED filter branch must exclude isReplacedRow(record, idx)'
    );
    assert.ok(
      /statusFilter === "REPLACED" && !isReplacedRow\(record, idx\)/.test(dispatchCentreSrc),
      'REPLACED filter branch must use isReplacedRow(record, idx)'
    );
    assert.ok(
      /const isReplacedReapplicationRow = isReplacedRow\(record, index\);/.test(dispatchCentreSrc),
      'Row rendering for REPLACED badge and -> #id link must use isReplacedRow(record, index)'
    );
    const replacementReasonMatches = dispatchCentreSrc.match(/reason === "replacement_sent"/g) || [];
    assert.equal(replacementReasonMatches.length, 1, 'reason === "replacement_sent" condition must live in only one helper inside DispatchCentre.tsx');

    await act(async () => root.unmount());
    container.remove();
  });

  it('LY22FBC (#2891 vs #2962) and UK/ISO + yesterday/tomorrow boundary cases: different Valid From overlapping permits stay CANCELLED (never REPLACED), generate 04/12/2026 cancellation email, trigger Outlook send without marking sent prematurely, and persist cleanly', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    let JSDOMClass: any = null;
    try {
      JSDOMClass = require('jsdom').JSDOM;
    } catch {
      return;
    }

    const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        ...win.navigator,
        clipboard: {
          write: async () => {},
          writeText: async () => {}
        }
      },
      configurable: true
    });
    globalThis.ClipboardItem = class {
      constructor(public items: Record<string, Blob>) {}
    } as any;
    // Deliberately simulate an MS Forms CSV import having left concessions_date_format_resolved = "US"
    // to prove UK DD/MM/YYYY vs ISO YYYY-MM-DD cannot flip day/month in replacement or email resolution!
    globalThis.localStorage = {
      getItem: (key: string) => (key === 'concessions_date_format_resolved' ? 'US' : null),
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
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const openedUrls: string[] = [];
    win.open = (url: string) => {
      openedUrls.push(String(url));
      return null;
    };
    (globalThis as any).window.open = win.open;

    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'canvas') {
        (el as any).getContext = () => ({
          fillRect: () => {},
          clearRect: () => {},
          drawImage: () => {},
          fillText: () => {},
          measureText: () => ({ width: 10 }),
          save: () => {},
          restore: () => {},
          translate: () => {},
          scale: () => {}
        });
        (el as any).toBlob = (cb: any) => cb(new Blob(['png'], { type: 'image/png' }));
      }
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          openedUrls.push(el.getAttribute('href') || '');
        };
      }
      return el;
    }) as any;

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { PermitCard } = await import('../components/PermitCard');
    const { autoCancelDuplicates } = await import('../App');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');
    const { setSupabaseClientOverride, updatePermitInSupabase, fetchPermitsFromSupabase } = await import('../lib/supabase');

    // Real bug case from screenshot: LY22FBC (#2891 replaced/sent vs #2962 different Valid From)
    const p2891 = makePermit({
      id: '2891',
      formId: '2891',
      vrm: 'LY22FBC',
      driverName: 'Driver LY22',
      email: 'ly22fbc@example.com',
      startTime: '28/11/2026 09:00:00',
      completionTime: '28/11/2026 09:00:00',
      validFrom: '27/11/2026',
      validTo: '03/12/2026',
      dateRequired: '27/11/2026',
      dateExpiry: '03/12/2026',
      voucherCode: 'VCH_2891_REP',
      originalVoucherCode: 'VCH_2891_ORIG',
      isResend: true,
      emailTemplate: 'replacement',
      status: 'SENT',
      isDispatched: true
    });
    const p2962 = makePermit({
      id: '2962',
      formId: '2962',
      vrm: 'LY22FBC',
      driverName: 'Driver LY22',
      email: 'ly22fbc@example.com',
      startTime: '03/12/2026 10:15:00',
      completionTime: '03/12/2026 10:15:00',
      validFrom: '03/12/2026',
      validTo: '09/12/2026',
      dateRequired: '03/12/2026',
      dateExpiry: '09/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // Matching Valid From case (genuine replacementsent with mixed ISO vs UK formats)
    const pMatchOrig = makePermit({
      id: '3100',
      formId: '3100',
      vrm: 'MAT3100',
      driverName: 'Match Orig Replaced',
      startTime: '01/12/2026 08:00:00',
      validFrom: '2026-12-03',
      validTo: '2026-12-09',
      dateRequired: '2026-12-03',
      dateExpiry: '2026-12-09',
      voucherCode: 'VCH_3100_NEW',
      originalVoucherCode: 'VCH_3100_OLD',
      isResend: true,
      emailTemplate: 'replacement',
      status: 'SENT',
      isDispatched: true,
      replacementSentAt: '2026-12-01T11:00:00Z'
    });
    const pMatchDup = makePermit({
      id: '3101',
      formId: '3101',
      vrm: 'MAT3100',
      driverName: 'Match Dup UK Date',
      startTime: '01/12/2026 10:00:00',
      validFrom: '03/12/2026',
      validTo: '09/12/2026',
      dateRequired: '03/12/2026',
      dateExpiry: '09/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // Yesterday & Tomorrow date-boundary cases
    // (a) Permit requested for yesterday (-1 day) re-applied with SAME yesterday Valid From -> matches original
    const yestOrig = makePermit({
      id: '3200',
      formId: '3200',
      vrm: 'YST3200',
      driverName: 'Yesterday Orig',
      startTime: '03/12/2026 08:00:00',
      validFrom: '02/12/2026',
      validTo: '08/12/2026',
      dateRequired: '02/12/2026',
      status: 'SENT',
      isDispatched: true
    });
    const yestSameReapp = makePermit({
      id: '3201',
      formId: '3201',
      vrm: 'YST3200',
      driverName: 'Yesterday Same Reapp',
      startTime: '03/12/2026 09:00:00',
      validFrom: '2026-12-02',
      validTo: '2026-12-08',
      dateRequired: '2026-12-02',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    // (b) Yesterday orig (02/12..08/12) vs Today (+1: 03/12..08/12 non-extending or 03/12..09/12 day-after) -> flagged; boundary on validTo (08/12) -> NOT flagged
    const yestTodayDiff = makePermit({
      id: '3202',
      formId: '3202',
      vrm: 'YST3200',
      driverName: 'Today Diff ValidFrom',
      startTime: '03/12/2026 10:00:00',
      validFrom: '03/12/2026',
      validTo: '08/12/2026',
      dateRequired: '03/12/2026',
      dateExpiry: '08/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const yestTodayExtending = makePermit({
      id: '3204',
      formId: '3204',
      vrm: 'YST3200',
      driverName: 'Today Extending ValidTo',
      startTime: '03/12/2026 10:30:00',
      validFrom: '03/12/2026',
      validTo: '09/12/2026',
      dateRequired: '03/12/2026',
      dateExpiry: '09/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const yestEndDay = makePermit({
      id: '3203',
      formId: '3203',
      vrm: 'YST3200',
      driverName: 'On ValidTo Boundary',
      startTime: '03/12/2026 11:00:00',
      validFrom: '08/12/2026',
      dateRequired: '08/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    // (c) Tomorrow (+1 day ahead, valid within MAX_DAYS_AHEAD = 2) with matching Valid From -> matches original
    const tomOrig = makePermit({
      id: '3300',
      formId: '3300',
      vrm: 'TOM3300',
      driverName: 'Tomorrow Orig',
      startTime: '03/12/2026 08:00:00',
      validFrom: '04/12/2026',
      validTo: '10/12/2026',
      dateRequired: '04/12/2026',
      status: 'SENT',
      isDispatched: true
    });
    const tomSameReapp = makePermit({
      id: '3301',
      formId: '3301',
      vrm: 'TOM3300',
      driverName: 'Tomorrow Same Reapp',
      startTime: '03/12/2026 09:30:00',
      validFrom: '2026-12-04',
      dateRequired: '2026-12-04',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const db = [p2891, p2962, pMatchOrig, pMatchDup, yestOrig, yestSameReapp, yestTodayDiff, yestTodayExtending, yestEndDay, tomOrig, tomSameReapp];
    const dispKeys = [p2891, pMatchOrig, yestOrig, tomOrig].flatMap(rec => [
      getRecordPrimaryKey(rec),
      ...getRecordKeys(rec)
    ]).filter(Boolean) as string[];

    // 1. Starts ON original validTo (#2891 validTo 03/12 vs #2962 validFrom 03/12) -> NOT re-application, NOT REPLACED
    assert.equal(findOriginalSentPermit(p2962, db, dispKeys, []), null, '#2962 starting on #2891 validTo must not be flagged as re-application');
    assert.equal(getCancelledNoEmailResolution(p2962, db, dispKeys, []), null, '#2962 must not get replacement_sent resolution');

    // 2. Same Valid From (UK vs ISO, even with "US" resolved flag in localStorage) -> applies replacement criteria
    assert.deepEqual(findOriginalSentPermit(pMatchDup, db, dispKeys, []), pMatchOrig, 'Matching Valid From across ISO and UK formats must find original');
    assert.equal(getCancelledNoEmailResolution(pMatchDup, db, dispKeys, [])?.reason, 'replacement_sent', 'Genuine replaced matching-Valid-From row keeps replacement_sent');

    // 3. Yesterday / tomorrow & validTo boundaries (evaluated independently against yestOrig)
    assert.deepEqual(findOriginalSentPermit(yestSameReapp, [yestOrig, yestSameReapp], dispKeys, []), yestOrig, 'Yesterday (-1d) same Valid From matches original');
    assert.deepEqual(findOriginalSentPermit(yestTodayDiff, [yestOrig, yestTodayDiff], dispKeys, []), yestOrig, 'Overlapping +1d non-extending (03/12..08/12) matches original');
    assert.deepEqual(findOriginalSentPermit(yestTodayExtending, [yestOrig, yestTodayExtending], dispKeys, []), yestOrig, 'Day-after (+1d) rolling window (03/12..09/12 vs 02/12..08/12) matches original (replacement keeps original validTo)');
    assert.equal(findOriginalSentPermit(yestEndDay, [yestOrig, yestEndDay], dispKeys, []), null, 'Starting ON original validTo (08/12) must not match');
    // When all YST3200 duplicates share the same db and sent #3200, only the latest (#3204) is elected
    assert.equal(findOriginalSentPermit(yestSameReapp, db, dispKeys, []), null, 'Earlier duplicate #3201 is superseded when #3204 exists');
    assert.equal(findOriginalSentPermit(yestTodayDiff, db, dispKeys, []), null, 'Earlier duplicate #3202 is superseded when #3204 exists');
    assert.deepEqual(findOriginalSentPermit(yestTodayExtending, db, dispKeys, []), yestOrig, 'Latest duplicate #3204 is elected primary');
    assert.deepEqual(findOriginalSentPermit(tomSameReapp, db, dispKeys, []), tomOrig, 'Tomorrow (+1d) same Valid From matches original');

    // 4 & 7. App refresh / re-evaluation via autoCancelDuplicates keeps #2962 CANCELLED / DUPLICATE_VRM, not REPLACED
    const refreshedDb = autoCancelDuplicates([p2891, p2962]);
    assert.equal(refreshedDb[0].status, 'ACTIVE');
    assert.equal(refreshedDb[1].status, 'CANCELLED');
    assert.equal(refreshedDb[1].cancellationReason, 'DUPLICATE_VRM');
    assert.equal(getCancelledNoEmailResolution(refreshedDb[1], refreshedDb, dispKeys, []), null, 'Re-evaluated #2962 must never revert to REPLACED');

    // 5 & 6. Cancellation email resolution & content for #2962
    const cancelDetails = resolveCancellationDetails(p2962, [p2891], '03/12/2026');
    assert.equal(cancelDetails.reason, 'duplicate');
    assert.equal(cancelDetails.currentExpiryDate, '03/12/2026');
    assert.equal(cancelDetails.earliestRenewalDate, '04/12/2026');

    const cancelEmail = getCancellationEmailContent({
      vrm: p2962.vrm,
      driverName: p2962.driverName,
      validFrom: p2962.validFrom,
      submissionDate: '03/12/2026',
      todayDate: '03/12/2026',
      dateRequired: p2962.dateRequired,
      reason: cancelDetails.reason,
      cancellationReason: p2962.cancellationReason,
      currentExpiryDate: cancelDetails.currentExpiryDate,
      earliestRenewalDate: cancelDetails.earliestRenewalDate
    });
    assert.equal(cancelEmail.subject, 'Cancelled: Parking Concession – LY22FBC');
    assert.ok(cancelEmail.plainText.includes('valid until 03/12/2026'), 'Cancellation email must cite active expiry 03/12/2026');
    assert.ok(cancelEmail.plainText.includes('from 04/12/2026'), 'Cancellation email must request new Valid From 04/12/2026');

    // DispatchCentre UI + PermitCard workflow verification
    const dcContainer = document.createElement('div');
    document.body.appendChild(dcContainer);
    const dcRoot = ReactDOMClient.createRoot(dcContainer);
    const sentRecords: CsvPermitRecord[] = [];
    const pcContainer = document.createElement('div');
    document.body.appendChild(pcContainer);
    const pcRoot = ReactDOMClient.createRoot(pcContainer);
    const cardRef: { current: any } = { current: null };
    let allowConfirmedDispatch = false;
    const confirmedDispatchedIds: string[] = [];

    await act(async () => {
      pcRoot.render(
        React.createElement(PermitCard, {
          ref: cardRef,
          data: {
            title: 'Whipps Cross Concession',
            site: 'Whipps Cross Hospital',
            name: p2962.driverName || '',
            phone: '',
            vrm: p2962.vrm,
            validFrom: '03/12/2026',
            validTo: '09/12/2026',
            ward: 'Acorn Ward',
            email: p2962.email || '',
            voucherCodesText: 'CANCELLED',
            qrOverride: ''
          },
          database: db,
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          markAsDispatched: (_vrm: any, _email: any, rec: any) => {
            if (!allowConfirmedDispatch) return false;
            confirmedDispatchedIds.push(String(rec?.formId || rec?.id));
            return true;
          }
        })
      );
    });
    const sendPromises: Promise<any>[] = [];
    let latestNotices: string[] = [];
    await act(async () => {
      dcRoot.render(
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '03/12/2026',
          onSelectRecord: () => {},
          onReappliedNoticesChange: (notices) => {
            latestNotices = notices;
          },
          onSendRecord: async (rec) => {
            sentRecords.push(rec);
            const p = cardRef.current?.sendOne(rec);
            sendPromises.push(Promise.resolve(p));
            return p;
          }
        })
      );
    });

    const rows = Array.from(dcContainer.querySelectorAll('tbody tr'));
    const row2962 = rows.find(tr => tr.textContent?.includes('2962'))!;
    const rowMatchDup = rows.find(tr => tr.textContent?.includes('3101'))!;
    const rowTomReapp = rows.find(tr => tr.textContent?.includes('3301'))!;

    assert.equal(row2962.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED', '#2962 status badge must be CANCELLED, never REPLACED');
    assert.equal(row2962.querySelectorAll('td')[5].textContent?.trim(), 'CANCELLED', '#2962 code cell must be CANCELLED, never -> #2891');
    const btn2962 = row2962.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.equal(btn2962.textContent?.trim(), 'Send', '#2962 action button must be normal Send');
    assert.equal(btn2962.disabled, false);
    assert.ok(!btn2962.className.includes('bg-amber-600'), '#2962 must not show amber Send replacement styling');
    assert.ok(!latestNotices.some(n => n.includes('LY22FBC') || n.includes('2962')), '#2962 must not emit a re-application notice line');

    // Even when #2891 is a normal SENT permit without a replacement sent yet, #2962 starting on #2891 validTo must stay normal CANCELLED + normal Send with no notice line
    const p2891Normal = { ...p2891, isResend: false, emailTemplate: undefined, originalVoucherCode: undefined, voucherCode: 'VCH_2891_ORIG' };
    let noticesWithoutRep: string[] = [];
    await act(async () => {
      dcRoot.render(
        React.createElement(DispatchCentre, {
          database: [p2891Normal, p2962],
          vouchersDatabase: [],
          dispatchedKeys: ['2891'],
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '03/12/2026',
          onSelectRecord: () => {},
          onReappliedNoticesChange: (notices) => {
            noticesWithoutRep = notices;
          },
          onSendRecord: async () => {}
        })
      );
    });
    const row2962NoRep = Array.from(dcContainer.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('2962'))!;
    assert.equal(row2962NoRep.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');
    assert.equal(row2962NoRep.querySelectorAll('td')[12].querySelectorAll('button')[1].textContent?.trim(), 'Send');
    assert.equal(noticesWithoutRep.length, 0, '#2891 + #2962 must emit zero re-application notices');

    // Restore db render for interactive Send test
    await act(async () => {
      dcRoot.render(
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '03/12/2026',
          onSelectRecord: () => {},
          onSendRecord: async (rec) => {
            sentRecords.push(rec);
            const p = cardRef.current?.sendOne(rec);
            sendPromises.push(Promise.resolve(p));
            return p;
          }
        })
      );
    });

    const btn2962Restored = Array.from(dcContainer.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('2962'))!.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.equal(rowMatchDup.querySelectorAll('td')[11].textContent?.trim(), 'REPLACED', 'Genuine replaced matching-Valid-From row retains REPLACED badge');
    const btnTomReapp = rowTomReapp.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.equal(btnTomReapp.textContent?.trim(), 'Send replacement', 'Tomorrow genuine unresolved re-application keeps Send replacement');

    // Clicking Send when confirmed-dispatch fails / is not confirmed must NOT mark sent or open Outlook
    await act(async () => {
      btn2962Restored.click();
    });
    await act(async () => {
      await Promise.all(sendPromises);
    });
    assert.equal(sentRecords.length, 1);
    assert.equal(confirmedDispatchedIds.length, 0, 'Must not mark sent when confirmed dispatch fails/aborts');
    assert.equal(openedUrls.length, 0, 'Must not open Outlook when confirmed dispatch fails/aborts');

    // Confirmed dispatch triggers Outlook compose with 04/12/2026 renewal date and marks #2962 sent
    allowConfirmedDispatch = true;
    await act(async () => {
      btn2962Restored.click();
    });
    await act(async () => {
      await Promise.all(sendPromises);
    });
    assert.deepEqual(confirmedDispatchedIds, ['2962']);
    assert.equal(openedUrls.length, 1);
    const decodedComposeUrl = decodeURIComponent(openedUrls[0]);
    assert.ok(decodedComposeUrl.includes('Cancelled: Parking Concession – LY22FBC'), 'Outlook subject must match LY22FBC cancellation');
    assert.ok(decodedComposeUrl.includes('valid until 03/12/2026'), 'Outlook body must state expiry 03/12/2026');
    assert.ok(decodedComposeUrl.includes('from 04/12/2026'), 'Outlook body must request Valid From 04/12/2026');

    // 8. Supabase persistence retains CANCELLED status (voucher_code: CANCELLED) and DUPLICATE_VRM cancellation_reason
    const storedRows = new Map<string, any>();
    setSupabaseClientOverride({
      from: (table: string) => {
        if (table !== 'permits') throw new Error(`Unexpected table ${table}`);
        return {
          upsert: async (payload: any) => {
            const items = Array.isArray(payload) ? payload : [payload];
            for (const item of items) {
              storedRows.set(String(item.id), { ...item, created_at: new Date().toISOString() });
            }
            return { error: null };
          },
          select: (_cols?: string, opts?: any) => {
            if (opts?.head) {
              return Promise.resolve({ count: storedRows.size, error: null });
            }
            return {
              range: (_from: number, _to: number) => ({
                order: () => ({
                  gte: async () => ({ data: Array.from(storedRows.values()), error: null })
                })
              })
            };
          }
        };
      }
    });
    try {
      const saved2891 = await updatePermitInSupabase(p2891);
      const saved2962 = await updatePermitInSupabase(p2962);
      assert.equal(saved2891, true);
      assert.equal(saved2962, true);
      assert.equal(storedRows.get('2962')?.voucher_code, 'CANCELLED');
      assert.equal(storedRows.get('2962')?.cancellation_reason, 'DUPLICATE_VRM');

      const fetched = await fetchPermitsFromSupabase({ daysLimit: 90 });
      assert.ok(fetched && fetched.length === 2);
      const afterRefresh = autoCancelDuplicates(fetched!);
      const fetched2962 = afterRefresh.find(r => String(r.id) === '2962')!;
      assert.equal(fetched2962.status, 'CANCELLED');
      assert.equal(fetched2962.cancellationReason, 'DUPLICATE_VRM');
      assert.equal(getCancelledNoEmailResolution(fetched2962, afterRefresh, ['2891'], []), null);
    } finally {
      setSupabaseClientOverride(null);
    }

    await act(async () => {
      dcRoot.unmount();
      pcRoot.unmount();
    });
    dcContainer.remove();
    pcContainer.remove();
  });

  it('earlier replacement only marks older re-applications REPLACED; newer overlapping re-application stays active until a later replacement is sent, handles same-minute/UK/ISO/date-only boundaries, and fails safe on missing timestamps', async () => {
    const {
      normalizeReapplicationTimestampMs,
      isReplacementDispatchedAfterReapplication,
      hasReplacementBeenSent,
      getCancelledNoEmailResolution
    } = await import('../utils/csvParser');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // Scenario 1 -> 2 -> 3 in DispatchCentre UI & helper logic:
    // Original #4000 sent on 01/12 08:00
    // Re-app #4001 submitted 02/12 10:00
    // Replacement #1 sent at 02/12 11:00 -> #4001 becomes REPLACED
    // Re-app #4002 submitted 03/12 09:00 (AFTER Replacement #1) -> #4002 must stay active (CANCELLED + notice + Send replacement) while #4001 stays REPLACED
    // Replacement #2 sent at 03/12 10:30 -> #4002 becomes REPLACED as well
    const origAfterFirstReplacement = makePermit({
      id: '4000',
      formId: '4000',
      vrm: 'SEQ4000',
      driverName: 'Seq Orig Driver',
      email: 'seq@example.com',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      dateRequired: '2026-12-01',
      dateExpiry: '2026-12-07',
      startTime: '01/12/2026 08:00:00',
      voucherCode: 'VCH_4000_REP1',
      originalVoucherCode: 'VCH_4000_ORIG',
      status: 'SENT',
      isDispatched: true,
      dispatchedAt: '2026-12-02T11:00:00Z',
      replacementSentAt: '2026-12-02T11:00:00Z'
    });

    const reapp1BeforeRep1 = makePermit({
      id: '4001',
      formId: '4001',
      vrm: 'SEQ4000',
      driverName: 'Seq Reapp One',
      email: 'seq@example.com',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      dateRequired: '2026-12-01',
      dateExpiry: '2026-12-07',
      startTime: '02/12/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const reapp2AfterRep1 = makePermit({
      id: '4002',
      formId: '4002',
      vrm: 'SEQ4000',
      driverName: 'Seq Reapp Two',
      email: 'seq@example.com',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      dateRequired: '2026-12-01',
      dateExpiry: '2026-12-07',
      startTime: '03/12/2026 09:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const dispKeys = [getRecordPrimaryKey(origAfterFirstReplacement), ...getRecordKeys(origAfterFirstReplacement)].filter(Boolean) as string[];
    const dbStep1 = [origAfterFirstReplacement, reapp1BeforeRep1];

    // Step 1: Replacement #1 sent after #4001 -> #4001 is REPLACED
    assert.equal(getCancelledNoEmailResolution(reapp1BeforeRep1, dbStep1, dispKeys, [])?.reason, 'replacement_sent');
    assert.equal(hasReplacementBeenSent(origAfterFirstReplacement, reapp1BeforeRep1), true);

    // Step 2: Later overlapping #4002 submitted after Replacement #1 -> #4001 stays REPLACED, #4002 stays active
    const dbStep2 = [origAfterFirstReplacement, reapp1BeforeRep1, reapp2AfterRep1];
    assert.equal(getCancelledNoEmailResolution(reapp1BeforeRep1, dbStep2, dispKeys, [])?.reason, 'replacement_sent', '#4001 must remain REPLACED');
    assert.equal(getCancelledNoEmailResolution(reapp2AfterRep1, dbStep2, dispKeys, []), null, '#4002 must NOT be marked replacement_sent by earlier Replacement #1');
    assert.equal(hasReplacementBeenSent(origAfterFirstReplacement, reapp2AfterRep1), false);

    let capturedNotices: string[] = [];
    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: dbStep2,
          vouchersDatabase: [
            { code: 'VCH_4000_REP2', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'active', isUsed: false }
          ] as any,
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-12-03',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onReappliedNoticesChange: (n: string[]) => { capturedNotices = n; }
        })
      );
    });

    assert.equal(capturedNotices.length, 1, 'Header notice must stay active for newer re-application #4002');
    assert.ok(capturedNotices[0].includes('(#4000)'));

    const rowsStep2 = Array.from(container.querySelectorAll('tbody tr'));
    const rowReapp1Step2 = rowsStep2.find(tr => tr.textContent?.includes('Seq Reapp One'))!;
    const rowReapp2Step2 = rowsStep2.find(tr => tr.textContent?.includes('Seq Reapp Two'))!;
    assert.equal(rowReapp1Step2.querySelectorAll('td')[11].textContent?.trim(), 'REPLACED', '#4001 displays REPLACED');
    assert.equal(rowReapp2Step2.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED', '#4002 stays CANCELLED');
    assert.ok(
      Array.from(rowReapp2Step2.querySelectorAll('td')[12].querySelectorAll('button')).some(b => b.textContent?.trim() === 'Send replacement'),
      '#4002 keeps amber Send replacement button'
    );

    // Step 3a: Second replacement sent AFTER #4002 via emailTracking (even before DB replacementSentAt column refreshes) -> #4002 becomes REPLACED
    const trackingAfterSecondReplacement = {
      '4000': { status: 'SENT', sentAt: '2026-12-03T10:30:00Z' }
    };
    assert.equal(
      getCancelledNoEmailResolution(reapp2AfterRep1, dbStep2, dispKeys, [], undefined, undefined, trackingAfterSecondReplacement)?.reason,
      'replacement_sent'
    );

    // Step 3b: Updated record with replacementSentAt after #4002 -> #4002 becomes REPLACED in UI and notices clear
    const origAfterSecondReplacement = {
      ...origAfterFirstReplacement,
      voucherCode: 'VCH_4000_REP2',
      dispatchedAt: '2026-12-03T10:30:00Z',
      replacementSentAt: '2026-12-03T10:30:00Z'
    };
    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [origAfterSecondReplacement, reapp1BeforeRep1, reapp2AfterRep1],
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          emailTracking: trackingAfterSecondReplacement,
          dateRangeFilter: 'all',
          processingDate: '2026-12-03',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onReappliedNoticesChange: (n: string[]) => { capturedNotices = n; }
        })
      );
    });

    assert.equal(capturedNotices.length, 0, 'Header notices must clear once replacement #2 is sent after #4002');
    const rowsStep3 = Array.from(container.querySelectorAll('tbody tr'));
    const rowReapp1Step3 = rowsStep3.find(tr => tr.textContent?.includes('Seq Reapp One'))!;
    const rowReapp2Step3 = rowsStep3.find(tr => tr.textContent?.includes('Seq Reapp Two'))!;
    assert.equal(rowReapp1Step3.querySelectorAll('td')[11].textContent?.trim(), 'REPLACED');
    assert.equal(rowReapp2Step3.querySelectorAll('td')[11].textContent?.trim(), 'REPLACED');

    // Step 4: Same-minute / boundary timestamps & UK vs ISO vs date-only equivalence
    const ukBoundaryOrig = { ...origAfterFirstReplacement, replacementSentAt: '03/12/2026 10:15:30' };
    const isoBoundaryOrig = { ...origAfterFirstReplacement, replacementSentAt: '2026-12-03T10:15:30Z' };
    const sameMinBeforeUK = { ...reapp2AfterRep1, startTime: '03/12/2026 10:15:10' };
    const sameMinBeforeISO = { ...reapp2AfterRep1, startTime: '2026-12-03T10:15:10Z' };
    const sameMinAfterUK = { ...reapp2AfterRep1, startTime: '03/12/2026 10:15:45' };
    const sameMinAfterISO = { ...reapp2AfterRep1, startTime: '2026-12-03T10:15:45Z' };
    const sameSecEqualUK = { ...reapp2AfterRep1, startTime: '03/12/2026 10:15:30' };
    const sameSecEqualISO = { ...reapp2AfterRep1, startTime: '2026-12-03T10:15:30Z' };

    assert.equal(normalizeReapplicationTimestampMs('03/12/2026 10:15'), normalizeReapplicationTimestampMs('2026-12-03T10:15:00Z'));
    assert.equal(normalizeReapplicationTimestampMs('03/12/2026'), normalizeReapplicationTimestampMs('2026-12-03'));

    // Strictly after within the same minute -> covered; strictly earlier in same minute -> NOT covered
    assert.equal(isReplacementDispatchedAfterReapplication(ukBoundaryOrig, sameMinBeforeUK), true);
    assert.equal(isReplacementDispatchedAfterReapplication(ukBoundaryOrig, sameMinBeforeISO), true);
    assert.equal(isReplacementDispatchedAfterReapplication(isoBoundaryOrig, sameMinBeforeUK), true);
    assert.equal(isReplacementDispatchedAfterReapplication(ukBoundaryOrig, sameMinAfterUK), false);
    assert.equal(isReplacementDispatchedAfterReapplication(isoBoundaryOrig, sameMinAfterISO), false);
    // Exact equal timestamp boundary fails safe (strictly after required) consistently in UK and ISO
    assert.equal(isReplacementDispatchedAfterReapplication(ukBoundaryOrig, sameSecEqualUK), false);
    assert.equal(isReplacementDispatchedAfterReapplication(isoBoundaryOrig, sameSecEqualISO), false);
    // Date-only fallback comparisons: next day > prev day -> true; same-day date-only -> false (ambiguous)
    assert.equal(
      isReplacementDispatchedAfterReapplication(
        { ...origAfterFirstReplacement, replacementSentAt: '04/12/2026' },
        { ...reapp2AfterRep1, startTime: '03/12/2026' }
      ),
      true
    );
    assert.equal(
      isReplacementDispatchedAfterReapplication(
        { ...origAfterFirstReplacement, replacementSentAt: '03/12/2026' },
        { ...reapp2AfterRep1, startTime: '03/12/2026' }
      ),
      false
    );

    // Step 5: Legacy cutoff safeguard vs strict fail-safe for new data (2026-12-10+) and invalid/missing timestamps
    const origMissingRepTs: CsvPermitRecord = {
      ...origAfterFirstReplacement,
      dispatchedAt: undefined,
      replacementSentAt: undefined
    };
    const origInvalidRepTs: CsvPermitRecord = {
      ...origAfterFirstReplacement,
      dispatchedAt: 'not-a-timestamp',
      replacementSentAt: '32/13/2026 99:99'
    };

    // Pre-cutoff re-applications (< 2026-12-10) when original has NO replacement timestamp at all stay REPLACED (legacy behaviour)
    const legacyPreCutoffReappUK = makePermit({
      ...reapp2AfterRep1,
      id: '4003',
      formId: '4003',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      dateRequired: '2026-12-01',
      dateExpiry: '2026-12-07',
      startTime: '09/12/2026 23:59:59'
    });
    assert.equal(hasReplacementBeenSent(origMissingRepTs, reapp2AfterRep1), true, 'Pre-cutoff (03/12) with no replacement timestamp uses legacy safeguard');
    assert.equal(getCancelledNoEmailResolution(reapp2AfterRep1, [origMissingRepTs, reapp2AfterRep1], dispKeys, [])?.reason, 'replacement_sent', 'Pre-cutoff (03/12) with no replacement timestamp keeps REPLACED');
    assert.equal(hasReplacementBeenSent(origMissingRepTs, legacyPreCutoffReappUK), true, 'Pre-cutoff boundary (09/12 23:59:59) with no replacement timestamp uses legacy safeguard');
    assert.equal(getCancelledNoEmailResolution(legacyPreCutoffReappUK, [origMissingRepTs, legacyPreCutoffReappUK], dispKeys, [])?.reason, 'replacement_sent');

    // Pre-cutoff re-application STILL follows strict rule if original HAS a replacement timestamp (e.g. earlier than re-app)
    assert.equal(hasReplacementBeenSent(origAfterFirstReplacement, legacyPreCutoffReappUK), false, 'Pre-cutoff with explicit earlier replacement timestamp (02/12 < 09/12) still follows strict rule');
    assert.equal(getCancelledNoEmailResolution(legacyPreCutoffReappUK, [origAfterFirstReplacement, legacyPreCutoffReappUK], dispKeys, []), null);

    // On or after LEGACY_REPLACEMENT_CUTOFF_ISO (2026-12-10+): NO replacement timestamp follows strict fail-safe rule (NOT REPLACED)
    const onCutoffReappUK: CsvPermitRecord = {
      ...reapp2AfterRep1,
      id: '4004',
      formId: '4004',
      startTime: '10/12/2026 00:00:00'
    };
    const onCutoffReappISO: CsvPermitRecord = {
      ...reapp2AfterRep1,
      id: '4005',
      formId: '4005',
      startTime: '2026-12-10T09:00:00Z'
    };
    const postCutoffReapp: CsvPermitRecord = {
      ...reapp2AfterRep1,
      id: '4006',
      formId: '4006',
      startTime: '11/12/2026 10:00:00'
    };
    assert.equal(hasReplacementBeenSent(origMissingRepTs, onCutoffReappUK), false, 'On cutoff date (10/12/2026 UK) with no replacement timestamp must fail safe');
    assert.equal(getCancelledNoEmailResolution(onCutoffReappUK, [origMissingRepTs, onCutoffReappUK], dispKeys, []), null);
    assert.equal(hasReplacementBeenSent(origMissingRepTs, onCutoffReappISO), false, 'On cutoff date (2026-12-10 ISO) with no replacement timestamp must fail safe');
    assert.equal(getCancelledNoEmailResolution(onCutoffReappISO, [origMissingRepTs, onCutoffReappISO], dispKeys, []), null);
    assert.equal(hasReplacementBeenSent(origMissingRepTs, postCutoffReapp), false, 'After cutoff date (11/12/2026) with no replacement timestamp must fail safe');
    assert.equal(getCancelledNoEmailResolution(postCutoffReapp, [origMissingRepTs, postCutoffReapp], dispKeys, []), null);

    // Post-cutoff re-application WITH replacement timestamp strictly after -> REPLACED
    const origPostCutoffRep = {
      ...origAfterFirstReplacement,
      replacementSentAt: '2026-12-11T11:00:00Z'
    };
    assert.equal(hasReplacementBeenSent(origPostCutoffRep, postCutoffReapp), true, 'Post-cutoff with replacement sent after (11/12 11:00 > 10:00) becomes REPLACED');
    assert.equal(getCancelledNoEmailResolution(postCutoffReapp, [origPostCutoffRep, postCutoffReapp], dispKeys, [])?.reason, 'replacement_sent');

    // Unparseable / missing submission timestamps fail safe on both sides of the cutoff
    const reappMissingSubTs: CsvPermitRecord = {
      ...reapp2AfterRep1,
      startTime: undefined,
      completionTime: undefined,
      createdAt: undefined,
      validFrom: '2026-12-02'
    };
    const reappInvalidSubTs: CsvPermitRecord = {
      ...reapp2AfterRep1,
      startTime: 'invalid-date',
      completionTime: undefined
    };

    assert.equal(getCancelledNoEmailResolution(reapp2AfterRep1, [origInvalidRepTs, reapp2AfterRep1], dispKeys, []), null, 'Unparseable replacement timestamp must fail safe even before cutoff');
    assert.equal(getCancelledNoEmailResolution(postCutoffReapp, [origInvalidRepTs, postCutoffReapp], dispKeys, []), null, 'Unparseable replacement timestamp must fail safe after cutoff');
    assert.equal(getCancelledNoEmailResolution(reappMissingSubTs, [origAfterSecondReplacement, reappMissingSubTs], dispKeys, []), null, 'Missing re-application submission timestamp must fail safe (do not use validFrom)');
    assert.equal(getCancelledNoEmailResolution(reappInvalidSubTs, [origAfterSecondReplacement, reappInvalidSubTs], dispKeys, []), null, 'Unparseable re-application submission timestamp must fail safe');

    await act(async () => root.unmount());
    container.remove();
  });

  it('extending re-application (#3074 11/12-17/12 vs #3126 16/12-22/12) returns null for findOriginalSentPermit and shows Send cancellation (valid until 17/12, renew from 18/12), while same-dates re-application (14/12-20/12 twice) keeps Send replacement & Re-applied banner', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    // Case 1: Original #3074 valid 11/12-17/12 (sent); extending re-application #3126 valid 16/12-22/12
    const orig3074 = makePermit({
      id: '3074',
      formId: '3074',
      vrm: 'EXT3074',
      driverName: 'Extending Orig',
      email: 'ext@example.com',
      startTime: '11/12/2026 09:00:00',
      validFrom: '11/12/2026',
      validTo: '17/12/2026',
      dateRequired: '11/12/2026',
      dateExpiry: '17/12/2026',
      voucherCode: 'VCH_3074',
      status: 'SENT',
      isDispatched: true
    });
    const reapp3126 = makePermit({
      id: '3126',
      formId: '3126',
      vrm: 'EXT3074',
      driverName: 'Extending Reapp',
      email: 'ext@example.com',
      startTime: '16/12/2026 10:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // Case 2: Same-dates re-application (14/12-20/12 twice)
    const origSame14 = makePermit({
      id: '3140',
      formId: '3140',
      vrm: 'SAME1420',
      driverName: 'SameDates Orig',
      email: 'same@example.com',
      startTime: '14/12/2026 08:30:00',
      validFrom: '14/12/2026',
      validTo: '20/12/2026',
      dateRequired: '14/12/2026',
      dateExpiry: '20/12/2026',
      voucherCode: 'VCH_3140',
      status: 'SENT',
      isDispatched: true
    });
    const reappSame14 = makePermit({
      id: '3141',
      formId: '3141',
      vrm: 'SAME1420',
      driverName: 'SameDates Reapp',
      email: 'same@example.com',
      startTime: '14/12/2026 11:00:00',
      validFrom: '14/12/2026',
      validTo: '20/12/2026',
      dateRequired: '14/12/2026',
      dateExpiry: '20/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const db = [orig3074, reapp3126, origSame14, reappSame14];
    const dispKeys = [orig3074, origSame14].flatMap(rec => [
      getRecordPrimaryKey(rec),
      ...getRecordKeys(rec)
    ]).filter(Boolean) as string[];

    // findOriginalSentPermit checks
    assert.equal(findOriginalSentPermit(reapp3126, db, dispKeys, []), null, 'Extending re-application #3126 (16/12-22/12 > 17/12) must return null');
    assert.equal(getCancelledNoEmailResolution(reapp3126, db, dispKeys, []), null);
    assert.deepEqual(findOriginalSentPermit(reappSame14, db, dispKeys, []), origSame14, 'Same-dates re-application (14/12-20/12 twice) must still match original');

    // Duplicate cancellation email details for #3126 cite active concession valid until 17/12/2026, renew from 18/12/2026
    const cancelDetails = resolveCancellationDetails(reapp3126, db, '16/12/2026');
    assert.equal(cancelDetails.reason, 'duplicate');
    assert.equal(cancelDetails.currentExpiryDate, '17/12/2026');
    assert.equal(cancelDetails.earliestRenewalDate, '18/12/2026');
    const cancelEmail = getCancellationEmailContent({
      vrm: reapp3126.vrm,
      driverName: reapp3126.driverName,
      validFrom: reapp3126.validFrom,
      submissionDate: '16/12/2026',
      todayDate: '16/12/2026',
      dateRequired: reapp3126.dateRequired,
      reason: cancelDetails.reason,
      cancellationReason: reapp3126.cancellationReason,
      currentExpiryDate: cancelDetails.currentExpiryDate,
      earliestRenewalDate: cancelDetails.earliestRenewalDate
    });
    assert.ok(cancelEmail.plainText.includes('valid until 17/12/2026'));
    assert.ok(cancelEmail.plainText.includes('from 18/12/2026'));

    // newer_permit_sent resolution remains intact even for an extending cancelled row when a newer permit was sent
    const newerFor3126 = makePermit({
      id: '3130',
      formId: '3130',
      vrm: 'EXT3074',
      driverName: 'Extending Newer Sent',
      startTime: '16/12/2026 12:00:00',
      validFrom: '18/12/2026',
      validTo: '24/12/2026',
      dateRequired: '18/12/2026',
      dateExpiry: '24/12/2026',
      voucherCode: 'VCH_3130',
      status: 'SENT',
      isDispatched: true
    });
    assert.equal(
      getCancelledNoEmailResolution(reapp3126, [...db, newerFor3126], [...dispKeys, '3130'], [])?.reason,
      'newer_permit_sent',
      'newer_permit_sent resolution must remain untouched'
    );

    // DispatchCentre UI check: #3126 shows normal Send (not Send replacement) and is excluded from Re-applied banner, while #3141 keeps Send replacement + Re-applied banner
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);
    let notices: string[] = [];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '16/12/2026',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onReappliedNoticesChange: (n: string[]) => { notices = n; }
        })
      );
    });

    const rows = Array.from(container.querySelectorAll('tbody tr'));
    const row3126 = rows.find(tr => tr.textContent?.includes('3126'))!;
    const rowSame14 = rows.find(tr => tr.textContent?.includes('3141'))!;

    const actionBtn3126 = row3126.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.equal(actionBtn3126.textContent?.trim(), 'Send', 'Extending re-application #3126 must show normal Send button');
    assert.equal(row3126.querySelectorAll('td')[12].textContent?.includes('Send replacement'), false);

    const actionBtnSame14 = rowSame14.querySelectorAll('td')[12].querySelectorAll('button')[1];
    assert.equal(actionBtnSame14.textContent?.trim(), 'Send replacement', 'Same-dates re-application #3141 must still show Send replacement');

    assert.equal(notices.length, 1, 'Re-applied banner must only count same-dates re-application #3141');
    assert.ok(notices[0].includes('(#3140)'));
    assert.equal(notices.some(n => n.includes('#3074') || n.includes('3126')), false);

    await act(async () => root.unmount());
    container.remove();
  });

  it('findEarlierUnsentPermit detects earlier overlapping non-cancelled non-blocked unsent permits and ignores dispatched, cancelled, blocked, or non-overlapping ones', () => {
    const origUnsent = makePermit({
      id: '910',
      formId: '910',
      vrm: '  ab12 xyz ',
      validFrom: '11/12/2026',
      validTo: '17/12/2026',
      dateRequired: '11/12/2026',
      dateExpiry: '17/12/2026',
      startTime: '11/12/2026 09:00:00',
      status: 'PENDING',
      isCancelled: false
    });
    const dupSameDates = makePermit({
      id: '911',
      formId: '911',
      vrm: 'AB12XYZ',
      validFrom: '11/12/2026',
      validTo: '17/12/2026',
      dateRequired: '11/12/2026',
      dateExpiry: '17/12/2026',
      startTime: '11/12/2026 11:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const dupExtending = makePermit({
      id: '912',
      formId: '912',
      vrm: 'AB12XYZ',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      startTime: '16/12/2026 10:00:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const manualCancel = makePermit({
      id: '913',
      formId: '913',
      vrm: 'AB12XYZ',
      validFrom: '11/12/2026',
      validTo: '17/12/2026',
      startTime: '11/12/2026 11:30:00',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });

    // 1. Earlier overlapping unsent permit exists -> returned for both same-dates and extending DUPLICATE_VRM rows
    assert.deepEqual(findEarlierUnsentPermit(dupSameDates, [origUnsent, dupSameDates], [], []), origUnsent);
    assert.deepEqual(findEarlierUnsentPermit(dupExtending, [origUnsent, dupExtending], [], []), origUnsent);
    assert.equal(findEarlierUnsentPermit(manualCancel, [origUnsent, manualCancel], [], []), null, 'MANUAL cancellation must not be blocked');

    // 2. Once earlier permit is dispatched -> returns null
    assert.equal(findEarlierUnsentPermit(dupSameDates, [origUnsent, dupSameDates], ['910'], []), null);
    assert.equal(findEarlierUnsentPermit(dupExtending, [origUnsent, dupExtending], ['910'], []), null);

    // 3. Dispatched earlier permit returned via unsentKeys override -> blocked again
    assert.deepEqual(findEarlierUnsentPermit(dupSameDates, [origUnsent, dupSameDates], ['910'], ['910']), origUnsent);

    // 4. Earlier permit cancelled or blocked -> returns null
    const earlierCancelled = { ...origUnsent, status: 'CANCELLED', isCancelled: true, cancellationReason: 'MANUAL', voucherCode: 'CANCELLED' };
    const earlierBlocked = { ...origUnsent, status: 'BLOCKED', voucherCode: 'BLOCKED' };
    assert.equal(findEarlierUnsentPermit(dupSameDates, [earlierCancelled, dupSameDates], [], []), null);
    assert.equal(findEarlierUnsentPermit(dupSameDates, [earlierBlocked, dupSameDates], [], []), null);

    // 5. Non-overlapping earlier unsent permit -> returns null
    const nonOverlapUnsent = { ...origUnsent, validFrom: '01/12/2026', validTo: '07/12/2026', dateRequired: '01/12/2026', dateExpiry: '07/12/2026' };
    assert.equal(findEarlierUnsentPermit(dupSameDates, [nonOverlapUnsent, dupSameDates], [], []), null);
  });

  it('enforces send order in DispatchCentre and PermitCard: blocks early cancellation with Send #<id> first + keeps Cancel – no email, unblocks when earlier is sent, and does not block when earlier is cancelled', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        ...win.navigator,
        clipboard: { write: async () => {}, writeText: async () => {} }
      },
      configurable: true
    });
    globalThis.ClipboardItem = class {
      constructor(public items: Record<string, Blob>) {}
    } as any;
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const openedUrls: string[] = [];
    win.open = (url: string) => {
      openedUrls.push(String(url));
      return null;
    };
    (globalThis as any).window.open = win.open;
    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'canvas') {
        (el as any).getContext = () => ({
          fillRect: () => {}, clearRect: () => {}, drawImage: () => {},
          fillText: () => {}, measureText: () => ({ width: 10 }),
          save: () => {}, restore: () => {}, translate: () => {}, scale: () => {}
        });
        (el as any).toBlob = (cb: any) => cb(new Blob(['png'], { type: 'image/png' }));
      }
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          openedUrls.push(el.getAttribute('href') || '');
        };
      }
      return el;
    }) as any;

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { PermitCard } = await import('../components/PermitCard');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const origUnsent = makePermit({
      id: '950',
      formId: '950',
      vrm: 'ORD950A',
      driverName: 'Order Orig Unsent',
      email: 'order@example.com',
      startTime: '14/12/2026 09:00:00',
      validFrom: '14/12/2026',
      validTo: '20/12/2026',
      dateRequired: '14/12/2026',
      dateExpiry: '20/12/2026',
      voucherCode: 'VCH_950',
      status: 'PENDING'
    });
    const dupWaiting = makePermit({
      id: '951',
      formId: '951',
      vrm: 'ORD950A',
      driverName: 'Order Dup Waiting',
      email: 'order@example.com',
      startTime: '14/12/2026 10:30:00',
      validFrom: '14/12/2026',
      validTo: '20/12/2026',
      dateRequired: '14/12/2026',
      dateExpiry: '20/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const earlierCancelledOrig = makePermit({
      id: '952',
      formId: '952',
      vrm: 'ORD952B',
      driverName: 'Earlier Cancelled Orig',
      email: 'cancelled-orig@example.com',
      startTime: '14/12/2026 08:00:00',
      validFrom: '14/12/2026',
      validTo: '20/12/2026',
      dateRequired: '14/12/2026',
      dateExpiry: '20/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });
    const dupAfterCancelled = makePermit({
      id: '953',
      formId: '953',
      vrm: 'ORD952B',
      driverName: 'Dup After Cancelled',
      email: 'cancelled-orig@example.com',
      startTime: '14/12/2026 10:00:00',
      validFrom: '14/12/2026',
      validTo: '20/12/2026',
      dateRequired: '14/12/2026',
      dateExpiry: '20/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);
    const sendCalls: CsvPermitRecord[] = [];
    const saveCalls: CsvPermitRecord[] = [];

    const renderCentre = async (db: CsvPermitRecord[], dispKeys: string[]) => {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: db,
            vouchersDatabase: [{ code: 'VCH_950', validFrom: '2026-12-14', validTo: '2026-12-20', status: 'active' }] as any,
            dispatchedKeys: dispKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '14/12/2026',
            onSelectRecord: () => {},
            onSendRecord: (rec) => { sendCalls.push(rec); },
            onSaveRecord: async (rec) => { saveCalls.push(rec); }
          })
        );
      });
    };

    const getRow = (driverName: string) =>
      Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes(driverName))!;

    // 1. Earlier permit #950 unsent -> #951 disabled with "Send #950 first" + tooltip; earlier permit #952 cancelled -> #953 NOT blocked ("Send")
    await renderCentre([origUnsent, dupWaiting, earlierCancelledOrig, dupAfterCancelled], []);

    const dupWaitingRow = getRow('Order Dup Waiting');
    const dupWaitingBtns = Array.from(dupWaitingRow.querySelectorAll('td')[12].querySelectorAll('button'));
    const dupMainBtn = dupWaitingBtns[1] as HTMLButtonElement;
    const dupChevronBtn = dupWaitingBtns[2] as HTMLButtonElement;

    assert.equal(dupMainBtn.disabled, true, 'Duplicate row main action button must be disabled when earlier permit is unsent');
    assert.equal(dupMainBtn.textContent?.trim(), 'Send #950 first');
    assert.ok(dupMainBtn.title.includes('#950'), 'Tooltip must explain sending #950 first');
    assert.equal(dupChevronBtn.disabled, false, 'Chevron must stay enabled so Cancel – no email remains accessible');

    // Dropdown disables "Send cancellation" and keeps "Cancel – no email" enabled & clickable
    await act(async () => {
      dupChevronBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLButtonElement[];
    const sendCancelMenuItem = menuItems.find(el => el.textContent?.trim() === 'Send cancellation');
    const cancelNoEmailMenuItem = menuItems.find(el => el.textContent?.trim() === 'Cancel – no email');
    assert.ok(sendCancelMenuItem && sendCancelMenuItem.disabled, 'Send cancellation menuitem must be disabled while earlier permit is unsent');
    assert.ok(cancelNoEmailMenuItem && !cancelNoEmailMenuItem.disabled, 'Cancel – no email menuitem must remain enabled');

    await act(async () => {
      cancelNoEmailMenuItem!.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(saveCalls.length, 1, 'Cancel – no email must still work on a send-order-blocked duplicate');
    assert.ok(saveCalls[0].noEmailResolvedAt, 'noEmailResolvedAt must be saved');
    assert.equal(sendCalls.length, 0, 'Cancel – no email must never trigger email send');

    // Earlier permit cancelled (#952) -> #953 is NOT blocked (shows enabled "Send")
    const dupAfterCancelledBtn = getRow('Dup After Cancelled').querySelectorAll('td')[12].querySelectorAll('button')[1] as HTMLButtonElement;
    assert.equal(dupAfterCancelledBtn.disabled, false, 'Cancelled earlier permit must not block later duplicate');
    assert.equal(dupAfterCancelledBtn.textContent?.trim(), 'Send');

    // 2. After earlier permit #950 is sent -> normal "Send replacement" button appears on #951
    const origDispatched = { ...origUnsent, status: 'SENT', isDispatched: true };
    const dispKeysAfterOrigSent = [getRecordPrimaryKey(origDispatched), ...getRecordKeys(origDispatched)].filter(Boolean) as string[];
    await renderCentre([origDispatched, dupWaiting], dispKeysAfterOrigSent);

    const dupRowAfterOrigSent = getRow('Order Dup Waiting');
    const unblockedMainBtn = dupRowAfterOrigSent.querySelectorAll('td')[12].querySelectorAll('button')[1] as HTMLButtonElement;
    assert.equal(unblockedMainBtn.disabled, false);
    assert.equal(unblockedMainBtn.textContent?.trim(), 'Send replacement');

    await act(async () => root.unmount());

    // 3. PermitCard sendOne, keyboard Enter, and bulkEmail also refuse sending #951 while #950 is unsent and show visible message
    const cardRoot = ReactDOMClient.createRoot(container);
    const cardRef: { current: any } = { current: null };
    const cardDispatchedCalls: string[] = [];

    await act(async () => {
      cardRoot.render(
        React.createElement(PermitCard, {
          ref: cardRef,
          data: {
            title: 'Whipps Cross Concession',
            site: 'Whipps Cross Hospital',
            name: dupWaiting.driverName!,
            phone: '',
            vrm: dupWaiting.vrm,
            validFrom: '2026-12-14',
            validTo: '2026-12-20',
            ward: 'Acorn Ward',
            email: dupWaiting.email!,
            voucherCodesText: 'CANCELLED',
            qrOverride: ''
          },
          database: [origUnsent, dupWaiting],
          vouchersDatabase: [],
          dispatchedKeys: [],
          unsentKeys: [],
          markAsDispatched: (_vrm: any, _email: any, rec: any) => {
            cardDispatchedCalls.push(String(rec?.formId || rec?.id));
            return true;
          }
        })
      );
    });

    let sendRes: any;
    await act(async () => {
      sendRes = await cardRef.current.sendOne(dupWaiting);
    });
    assert.equal(sendRes, false, 'PermitCard sendOne must refuse early cancellation send');
    assert.equal(cardDispatchedCalls.length, 0);
    assert.equal(openedUrls.length, 0);
    assert.ok(container.textContent?.includes('Send permit #950 first'), 'Visible message must state Send permit #950 first');

    await act(async () => {
      await cardRef.current.bulkEmail([dupWaiting]);
    });
    assert.equal(cardDispatchedCalls.length, 0, 'bulkEmail must skip early duplicate cancellation');
    assert.equal(openedUrls.length, 0);

    await act(async () => cardRoot.unmount());
    container.remove();
  });

  it('original dispatched AFTER re-application (#3130 sent 23:00 vs #3132 submitted 22:31) returns original_sent_after_request without Send replacement, whereas sent BEFORE (20:00) or missing dispatchedAt keeps Send replacement', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    const orig3130SentAfter = makePermit({
      id: '3130',
      formId: '3130',
      vrm: 'LATE3130',
      driverName: 'Late Sent Orig',
      email: 'late@example.com',
      startTime: '16/12/2026 19:48:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'VCH_3130',
      status: 'SENT',
      isDispatched: true,
      dispatchedAt: '16/12/2026 23:00:00'
    });
    const dup3132AfterRequest = makePermit({
      id: '3132',
      formId: '3132',
      vrm: 'LATE3130',
      driverName: 'Late Sent Dup',
      email: 'late@example.com',
      startTime: '16/12/2026 22:31:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const origBefore = makePermit({
      id: '3150',
      formId: '3150',
      vrm: 'EARLY3150',
      driverName: 'Early Sent Orig',
      email: 'early@example.com',
      startTime: '16/12/2026 19:48:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'VCH_3150',
      status: 'SENT',
      isDispatched: true,
      dispatchedAt: '16/12/2026 20:00:00'
    });
    const dupAfterEarlyOrig = makePermit({
      id: '3152',
      formId: '3152',
      vrm: 'EARLY3150',
      driverName: 'Early Sent Dup',
      email: 'early@example.com',
      startTime: '16/12/2026 22:31:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const origMissingDispAt = {
      ...origBefore,
      id: '3160',
      formId: '3160',
      vrm: 'MISS3160',
      driverName: 'Missing DispAt Orig',
      dispatchedAt: undefined
    };
    const dupMissingDispAt = {
      ...dupAfterEarlyOrig,
      id: '3162',
      formId: '3162',
      vrm: 'MISS3160',
      driverName: 'Missing DispAt Dup'
    };

    const db = [orig3130SentAfter, dup3132AfterRequest, origBefore, dupAfterEarlyOrig, origMissingDispAt, dupMissingDispAt];
    const dispKeys = [orig3130SentAfter, origBefore, origMissingDispAt].flatMap(rec => [
      getRecordPrimaryKey(rec),
      ...getRecordKeys(rec)
    ]).filter(Boolean) as string[];

    // 1. Original sent AFTER request (23:00 > 22:31) -> findOriginalSentPermit returns null, getCancelledNoEmailResolution returns original_sent_after_request
    assert.equal(findOriginalSentPermit(dup3132AfterRequest, db, dispKeys, []), null);
    const lateRes = getCancelledNoEmailResolution(dup3132AfterRequest, db, dispKeys, []);
    assert.equal(lateRes?.reason, 'original_sent_after_request');
    assert.equal(lateRes?.relatedPermit, orig3130SentAfter);
    assert.equal(lateRes?.tooltip, 'Original #3130 was sent after this request, so no email is needed');

    // 2. Original sent BEFORE request (20:00 < 22:31) -> Send replacement as before
    assert.deepEqual(findOriginalSentPermit(dupAfterEarlyOrig, db, dispKeys, []), origBefore);
    assert.equal(getCancelledNoEmailResolution(dupAfterEarlyOrig, db, dispKeys, []), null);

    // 3. Original dispatch time missing -> keeps current behaviour (Send replacement)
    assert.deepEqual(findOriginalSentPermit(dupMissingDispAt, db, dispKeys, []), origMissingDispAt);
    assert.equal(getCancelledNoEmailResolution(dupMissingDispAt, db, dispKeys, []), null);

    // 4. UI verification in DispatchCentre: #3132 shows CANCELLED + disabled red Unsend with exact tooltip (same as newer_permit_sent), while #3152 keeps Send replacement
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);
    let notices: string[] = [];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: db,
          vouchersDatabase: [],
          dispatchedKeys: dispKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '16/12/2026',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onReappliedNoticesChange: (n: string[]) => { notices = n; }
        })
      );
    });

    const rows = Array.from(container.querySelectorAll('tbody tr'));
    const lateDupRow = rows.find(tr => tr.textContent?.includes('Late Sent Dup'))!;
    const earlyDupRow = rows.find(tr => tr.textContent?.includes('Early Sent Dup'))!;

    assert.equal(lateDupRow.querySelectorAll('td')[5].textContent?.trim(), '→ #3130', '#3132 shows → #3130 in voucher column');
    assert.equal(lateDupRow.querySelectorAll('td')[11].textContent?.trim(), 'REPLACED', '#3132 shows REPLACED chip');
    const lateButtons = Array.from(lateDupRow.querySelectorAll('td')[12].querySelectorAll('button'));
    assert.equal(lateButtons.length, 3);
    const lateUnsendBtn = lateButtons[1] as HTMLButtonElement;
    assert.equal(lateUnsendBtn.textContent?.trim(), 'Unsend');
    assert.equal(lateUnsendBtn.disabled, true);
    assert.equal(lateUnsendBtn.title, 'Original #3130 was sent after this request, so no email is needed');
    assert.ok(lateUnsendBtn.className.includes('bg-[#dc2626]'), 'Uses disabled full-opacity red Unsend button matching newer_permit_sent');
    assert.equal(lateUnsendBtn.className.includes('disabled:opacity-50'), false);
    assert.equal(lateDupRow.querySelectorAll('td')[12].querySelector('[data-action-dropdown-trigger]'), null);

    const earlyActionBtn = earlyDupRow.querySelectorAll('td')[12].querySelectorAll('button')[1] as HTMLButtonElement;
    assert.equal(earlyActionBtn.textContent?.trim(), 'Send replacement');
    assert.equal(earlyActionBtn.disabled, false);

    assert.equal(notices.some(n => n.includes('#3130')), false, '#3130/#3132 must NOT appear in Re-applied notices');
    assert.equal(notices.some(n => n.includes('#3150')), true, '#3150/#3152 keeps Re-applied notice');

    await act(async () => root.unmount());
    container.remove();
  });

  it('auto-applies Cancel – no email to earlier unsent DUPLICATE_VRM rows when normal permit send succeeds, flags multiple duplicates, skips post-send duplicates, supports Unsend restore, and rolls back on save failure', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost/'
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(win.navigator, 'clipboard', {
      value: {
        write: async () => {},
        writeText: async () => {}
      },
      configurable: true
    });
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    (globalThis as any).ClipboardItem = class {
      constructor(public items: Record<string, Blob>) {}
    };
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as any;
    globalThis.matchMedia = win.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.KeyboardEvent = win.KeyboardEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));

    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { getRecordPrimaryKey, getRecordKeys } = await import('../utils/dispatchUtils');

    // Pure helper unit assertions
    const helperOrig = makePermit({
      id: '3200',
      formId: '3200',
      vrm: 'AUTO3200',
      driverName: 'Helper Orig',
      startTime: '16/12/2026 09:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'VCH_3200',
      status: 'PENDING'
    });
    const helperDupBefore = makePermit({
      id: '3201',
      formId: '3201',
      vrm: 'AUTO3200',
      driverName: 'Helper Dup Before',
      startTime: '16/12/2026 10:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const helperDupAfterSend = makePermit({
      id: '3202',
      formId: '3202',
      vrm: 'AUTO3200',
      driverName: 'Helper Dup After',
      startTime: '16/12/2026 13:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const helperDupExtending = makePermit({
      id: '3203',
      formId: '3203',
      vrm: 'AUTO3200',
      driverName: 'Helper Dup Extending',
      startTime: '16/12/2026 10:30:00',
      validFrom: '18/12/2026',
      validTo: '24/12/2026',
      dateRequired: '18/12/2026',
      dateExpiry: '24/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const sendTs = new Date(2026, 11, 16, 11, 0, 0).getTime();
    const helperMatches = findAutoNoEmailDuplicatesForSentPermit(
      helperOrig,
      [helperOrig, helperDupBefore, helperDupAfterSend, helperDupExtending],
      [],
      [],
      () => false,
      sendTs,
      false
    );
    assert.deepEqual(helperMatches.map(r => r.id), ['3201'], 'Only non-extending duplicate submitted before send should match');

    // Replacement / cancellation / already-dispatched / original-sent-before-dup must all return []
    assert.equal(
      findAutoNoEmailDuplicatesForSentPermit({ ...helperOrig, replacementCode: 'VCH_REP' }, [helperOrig, helperDupBefore], [], [], () => false, sendTs, false).length,
      0
    );
    assert.equal(
      findAutoNoEmailDuplicatesForSentPermit({ ...helperOrig, isCancelled: true, status: 'CANCELLED' }, [helperOrig, helperDupBefore], [], [], () => false, sendTs, false).length,
      0
    );
    assert.equal(
      findAutoNoEmailDuplicatesForSentPermit(helperOrig, [helperOrig, helperDupBefore], [], [], () => false, sendTs, true).length,
      0
    );
    assert.equal(
      findAutoNoEmailDuplicatesForSentPermit({ ...helperOrig, dispatchedAt: '16/12/2026 09:30:00' }, [helperOrig, helperDupBefore], [], [], () => false, sendTs, false).length,
      0
    );

    // 1. UI + flow test: send original with TWO overlapping unsent duplicates -> both get noEmailResolvedAt and render REPLACED / → #<id>, and Unsend restores Send replacement
    const origTwo = makePermit({
      id: '3300',
      formId: '3300',
      vrm: 'DUAL3300',
      driverName: 'Orig Dual',
      email: 'dual@example.com',
      startTime: '16/12/2026 08:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'VCH_3300',
      status: 'PENDING'
    });
    const dupOne = makePermit({
      id: '3301',
      formId: '3301',
      vrm: 'DUAL3300',
      driverName: 'Dup One Dual',
      email: 'dual@example.com',
      startTime: '16/12/2026 09:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const dupTwo = makePermit({
      id: '3302',
      formId: '3302',
      vrm: 'DUAL3300',
      driverName: 'Dup Two Dual',
      email: 'dual@example.com',
      startTime: '16/12/2026 09:30:00',
      validFrom: '17/12/2026',
      validTo: '22/12/2026',
      dateRequired: '17/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    // Duplicate submitted AFTER an already-sent original (#3400 sent at 10:00, #3401 submitted at 11:00) -> still shows Send replacement
    const origAlreadySent = makePermit({
      id: '3400',
      formId: '3400',
      vrm: 'POST3400',
      driverName: 'Orig Post',
      email: 'post@example.com',
      startTime: '16/12/2026 08:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'VCH_3400',
      status: 'SENT',
      isDispatched: true,
      dispatchedAt: '16/12/2026 10:00:00'
    });
    const dupAfterOrigSent = makePermit({
      id: '3401',
      formId: '3401',
      vrm: 'POST3400',
      driverName: 'Dup After Sent',
      email: 'post@example.com',
      startTime: '16/12/2026 11:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    let dbState: CsvPermitRecord[] = [origTwo, dupOne, dupTwo, origAlreadySent, dupAfterOrigSent];
    let dispKeys: string[] = [
      getRecordPrimaryKey(origAlreadySent),
      ...getRecordKeys(origAlreadySent)
    ].filter(Boolean) as string[];
    const emailTrackingState: Record<string, any> = {};
    const saveCalls: CsvPermitRecord[] = [];
    let shouldFailSave = false;
    let shouldFailSend = false;
    const toasts: Array<{ msg: string; type: string }> = [];

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const renderUi = async () => {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: dbState,
            vouchersDatabase: [
              { code: 'VCH_NEW_3300', validFrom: '16/12/2026', validTo: '22/12/2026', status: 'active' },
              { code: 'VCH_NEW_3400', validFrom: '16/12/2026', validTo: '22/12/2026', status: 'active' }
            ] as any,
            dispatchedKeys: dispKeys,
            unsentKeys: [],
            emailTracking: emailTrackingState,
            dateRangeFilter: 'all',
            processingDate: '16/12/2026',
            onSelectRecord: () => {},
            onSendRecord: async (rec: CsvPermitRecord) => {
              if (shouldFailSend) return false;
              const keys = [getRecordPrimaryKey(rec), ...getRecordKeys(rec)].filter(Boolean) as string[];
              dispKeys = Array.from(new Set([...dispKeys, ...keys]));
              dbState = dbState.map(r => (r.id === rec.id ? { ...r, status: 'SENT', isDispatched: true } : r));
              await renderUi();
              return true;
            },
            onSaveRecord: async (updated: CsvPermitRecord) => {
              saveCalls.push(updated);
              if (shouldFailSave) {
                const errMsg = 'Failed to save permit changes to Supabase.';
                toasts.push({ msg: `❌ Failed to persist changes to Supabase: ${errMsg}. Changes rolled back.`, type: 'error' });
                throw new Error(errMsg);
              }
              dbState = dbState.map(r => (r.id === updated.id ? { ...r, ...updated } : r));
              await renderUi();
              return true;
            }
          })
        );
      });
    };

    await renderUi();

    const getRow = (driver: string) =>
      Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes(driver))!;

    // Initially dupAfterOrigSent shows Send replacement, while dupOne/dupTwo are blocked by unsent #3300
    assert.equal(getRow('Dup After Sent').querySelectorAll('td')[12].querySelectorAll('button')[1].textContent?.trim(), 'Send replacement');
    assert.equal(getRow('Dup One Dual').querySelectorAll('td')[12].querySelectorAll('button')[1].textContent?.trim(), 'Send #3300 first');

    const clickAndFlush = async (btn: HTMLButtonElement) => {
      await act(async () => {
        btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
      });
    };

    // Failed send must NOT auto-apply Cancel – no email
    shouldFailSend = true;
    const origSendBtn = getRow('Orig Dual').querySelectorAll('td')[12].querySelectorAll('button')[1] as HTMLButtonElement;
    await clickAndFlush(origSendBtn);
    assert.equal(saveCalls.length, 0, 'Failed send must not trigger Cancel – no email');
    shouldFailSend = false;

    // Click Send on #3300 -> succeeds and automatically flags BOTH #3301 and #3302
    await clickAndFlush(origSendBtn);

    assert.equal(saveCalls.length, 2, 'Both overlapping unsent duplicates must receive Cancel – no email');
    const saved3301 = dbState.find(r => r.id === '3301')!;
    const saved3302 = dbState.find(r => r.id === '3302')!;
    assert.ok(saved3301.noEmailResolvedAt, '#3301 must have noEmailResolvedAt set');
    assert.ok(saved3302.noEmailResolvedAt, '#3302 must have noEmailResolvedAt set');
    assert.equal(saved3301.replacementSentAt, undefined, 'replacementSentAt must not be touched');
    assert.equal(saved3301.dispatchedAt, undefined, 'dispatchedAt must not be set on duplicate');
    assert.equal(dispKeys.includes('3301'), false, 'dispatched_history/dispatchedKeys must not include #3301');
    assert.equal(dispKeys.includes('3302'), false, 'dispatched_history/dispatchedKeys must not include #3302');
    assert.deepEqual(emailTrackingState, {}, 'emailTracking must not be touched');

    // Both duplicates render as REPLACED + → #3300 + enabled Unsend
    for (const name of ['Dup One Dual', 'Dup Two Dual']) {
      const row = getRow(name);
      const cells = row.querySelectorAll('td');
      assert.equal(cells[5].textContent?.trim(), '→ #3300', `${name} must display → #3300`);
      assert.equal(cells[11].textContent?.trim(), 'REPLACED', `${name} must display REPLACED chip`);
      const unsendBtn = cells[12].querySelectorAll('button')[1] as HTMLButtonElement;
      assert.equal(unsendBtn.textContent?.trim(), 'Unsend');
      assert.equal(unsendBtn.disabled, false);
    }

    // Duplicate submitted after original was already sent stays untouched and still shows Send replacement
    assert.equal(dbState.find(r => r.id === '3401')?.noEmailResolvedAt, undefined);
    assert.equal(getRow('Dup After Sent').querySelectorAll('td')[12].querySelectorAll('button')[1].textContent?.trim(), 'Send replacement');

    // Clicking Unsend on REPLACED #3301 opens the red warning popup and changes nothing
    const unsend3301Btn = getRow('Dup One Dual').querySelectorAll('td')[12].querySelectorAll('button')[1] as HTMLButtonElement;
    await clickAndFlush(unsend3301Btn);
    const rep3301Dialog = win.document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    assert.ok(rep3301Dialog, 'Clicking Unsend on REPLACED #3301 must open the red replaced warning popup');
    assert.ok(
      rep3301Dialog.textContent?.includes('#3301 was replaced by #3300. A new code here will not work and will be wasted. Change the code on #3300 instead.'),
      'Popup must show exact REPLACED message for #3301 -> #3300'
    );
    const rep3301Cancel = Array.from(rep3301Dialog.querySelectorAll('button')).find(
      (b: any) => b.textContent?.trim() === 'Cancel'
    ) as HTMLButtonElement;
    await clickAndFlush(rep3301Cancel);
    assert.ok(dbState.find(r => r.id === '3301')?.noEmailResolvedAt, 'REPLACED #3301 must keep noEmailResolvedAt unchanged');
    assert.equal(getRow('Dup One Dual').querySelectorAll('td')[11].textContent?.trim(), 'REPLACED', '#3301 remains REPLACED');
    assert.equal(getRow('Dup Two Dual').querySelectorAll('td')[11].textContent?.trim(), 'REPLACED', '#3302 remains REPLACED');

    // Also test failure during auto-save: error toast fires and duplicate remains unchanged without noEmailResolvedAt
    const failOrig = makePermit({
      id: '3500',
      formId: '3500',
      vrm: 'FAIL3500',
      driverName: 'Orig Fail',
      email: 'fail@example.com',
      startTime: '16/12/2026 08:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'VCH_3500',
      status: 'PENDING'
    });
    const failDup = makePermit({
      id: '3501',
      formId: '3501',
      vrm: 'FAIL3500',
      driverName: 'Dup Fail',
      email: 'fail@example.com',
      startTime: '16/12/2026 09:00:00',
      validFrom: '16/12/2026',
      validTo: '22/12/2026',
      dateRequired: '16/12/2026',
      dateExpiry: '22/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    dbState = [...dbState, failOrig, failDup];
    shouldFailSave = true;
    await renderUi();

    const failOrigSendBtn = getRow('Orig Fail').querySelectorAll('td')[12].querySelectorAll('button')[1] as HTMLButtonElement;
    await clickAndFlush(failOrigSendBtn);
    assert.equal(dbState.find(r => r.id === '3501')?.noEmailResolvedAt, undefined, 'Failed save must leave duplicate without noEmailResolvedAt');
    assert.ok(toasts.some(t => t.type === 'error' && t.msg.includes('Failed to persist changes to Supabase')), 'Existing error toast must be shown on save failure');
    assert.equal(getRow('Dup Fail').querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED');

    await act(async () => root.unmount());
    container.remove();
  });
});



