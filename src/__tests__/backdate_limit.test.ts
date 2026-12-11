import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  CsvPermitRecord,
  ParsedVoucherData,
  MAX_DAYS_AHEAD,
  MAX_DAYS_BACKDATED,
  isPermitExpiredBackdate,
  isPermitFuture,
  isDateRequiredOutsideValidWindow,
  isRecordCancelled,
  isRecordDispatchedForBackdate,
  checkIsBlockedDuplicate
} from '../utils/csvParser';
import { autoCancelDuplicates, enrichRecordsWithVouchers } from '../App';
import { resolveCancellationDetails, getCancellationEmailContent, NHS_SUPPORT_EMAIL } from '../utils/emailTemplateUtils';
import { getRecordPrimaryKey } from '../utils/dispatchUtils';

function makePermit(overrides: Partial<CsvPermitRecord> = {}): CsvPermitRecord {
  const id = String(overrides.id || overrides.formId || '1001');
  return {
    id,
    formId: id,
    vrm: 'AB12CDE',
    driverName: 'Test Driver',
    email: 'driver@nhs.net',
    phone: '07700900000',
    hospital: 'Whipps Cross Hospital',
    ward: 'Acorn Ward',
    validFrom: '2026-12-11',
    validTo: '2026-12-17',
    dateRequired: '2026-12-11',
    dateExpiry: '2026-12-17',
    startTime: '2026-12-11 09:00:00',
    completionTime: '2026-12-11 09:05:00',
    todayDate: '2026-12-11',
    status: 'PENDING',
    isCancelled: false,
    voucherCode: '-',
    ...overrides
  };
}

describe('ParkPass 7-Day Inclusive Valid From / Expiry Window Rule', () => {
  const originalLocalStorage = (globalThis as any).localStorage;

  afterEach(() => {
    if (originalLocalStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = originalLocalStorage;
    }
  });

  it('1. Exports symmetric 7-day inclusive constants (MAX_DAYS_AHEAD = 6, MAX_DAYS_BACKDATED = 6)', () => {
    assert.equal(MAX_DAYS_AHEAD, 6);
    assert.equal(MAX_DAYS_BACKDATED, 6);
  });

  it('2. Keeps requests within 7 days inclusive (counting start date as day 1) valid in both directions', () => {
    const reqDate = '2026-12-11';
    const opts = { dispatchHistoryLoaded: true, dispatchedKeys: [] as string[] };

    // Request 11/12/2026 with Valid From 05/12/2026 (7 days inclusive: 05/12 day 1 .. 11/12 day 7) -> VALID
    const back6 = makePermit({
      id: '2001',
      vrm: 'VAL05DE',
      validFrom: '2026-12-05',
      dateRequired: '2026-12-05',
      validTo: '2026-12-11',
      completionTime: `${reqDate} 10:00:00`,
      startTime: `${reqDate} 09:55:00`
    });
    // Request 11/12/2026 with Valid From 08/12/2026 (4 days inclusive; previously caught by 2-day rule) -> VALID
    const back3 = makePermit({
      id: '2002',
      vrm: 'VAL08DE',
      validFrom: '2026-12-08',
      dateRequired: '2026-12-08',
      validTo: '2026-12-14',
      completionTime: `${reqDate} 10:00:00`,
      startTime: `${reqDate} 09:55:00`
    });
    // Request 11/12/2026 with Valid From 11/12/2026 (same day) -> VALID
    const sameDay = makePermit({
      id: '2003',
      vrm: 'VAL11DE',
      validFrom: '2026-12-11',
      dateRequired: '2026-12-11',
      validTo: '2026-12-17',
      completionTime: `${reqDate} 10:00:00`,
      startTime: `${reqDate} 09:55:00`
    });
    // Request 11/12/2026 with Valid From 17/12/2026 (7 days ahead inclusive: 11/12 day 1 .. 17/12 day 7) -> VALID
    const ahead6 = makePermit({
      id: '2004',
      vrm: 'VAL17DE',
      validFrom: '2026-12-17',
      dateRequired: '2026-12-17',
      validTo: '2026-12-23',
      completionTime: `${reqDate} 10:00:00`,
      startTime: `${reqDate} 09:55:00`
    });

    for (const rec of [back6, back3, sameDay, ahead6]) {
      assert.equal(isPermitExpiredBackdate(rec, reqDate, opts), false, `${rec.validFrom} must not be expired backdate`);
      assert.equal(isPermitFuture(rec, opts), false, `${rec.validFrom} must not be outside future window`);
      assert.equal(isDateRequiredOutsideValidWindow(rec.validFrom, reqDate), false, `${rec.validFrom} must be inside valid window`);
      assert.equal(isRecordCancelled(rec, reqDate, [rec], opts), false, `${rec.validFrom} must not be cancelled`);
    }

    const reconciled = autoCancelDuplicates([back6, back3, sameDay, ahead6], opts);
    for (const rec of reconciled) {
      assert.notEqual(rec.status, 'CANCELLED');
      assert.equal(rec.isCancelled, false);
      assert.equal(rec.cancellationReason, undefined);
    }
  });

  it('3. Marks requests outside the 7-day window (past or ahead) as EXPIRED', () => {
    const reqDate = '2026-12-11';
    const opts = { dispatchHistoryLoaded: true, dispatchedKeys: [] as string[] };

    // 04/12/2026 -> 8 days inclusive in past -> EXPIRED
    const back7 = makePermit({
      id: '2101',
      vrm: 'EXP04DE',
      validFrom: '2026-12-04',
      dateRequired: '2026-12-04',
      validTo: '2026-12-10',
      completionTime: `${reqDate} 10:00:00`
    });
    // 01/12/2026 -> 11 days inclusive in past -> EXPIRED
    const back10 = makePermit({
      id: '2102',
      vrm: 'EXP01DE',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      validTo: '2026-12-07',
      completionTime: `${reqDate} 10:00:00`
    });
    // 18/12/2026 -> 8 days ahead inclusive -> EXPIRED
    const ahead7 = makePermit({
      id: '2103',
      vrm: 'EXP18DE',
      validFrom: '2026-12-18',
      dateRequired: '2026-12-18',
      validTo: '2026-12-24',
      completionTime: `${reqDate} 10:00:00`
    });
    // 20/12/2026 -> 10 days ahead inclusive -> EXPIRED
    const ahead9 = makePermit({
      id: '2104',
      vrm: 'EXP20DE',
      validFrom: '2026-12-20',
      dateRequired: '2026-12-20',
      validTo: '2026-12-26',
      completionTime: `${reqDate} 10:00:00`
    });

    assert.equal(isPermitExpiredBackdate(back7, reqDate, opts), true);
    assert.equal(isPermitExpiredBackdate(back10, reqDate, opts), true);
    assert.equal(isPermitFuture(ahead7, opts), true);
    assert.equal(isPermitFuture(ahead9, opts), true);

    for (const rec of [back7, back10, ahead7, ahead9]) {
      assert.equal(isDateRequiredOutsideValidWindow(rec.validFrom, reqDate), true, `${rec.validFrom} must be outside valid window`);
      assert.equal(isRecordCancelled(rec, reqDate, [rec], opts), true, `${rec.validFrom} must be cancelled`);
    }

    const reconciled = autoCancelDuplicates([back7, back10, ahead7, ahead9], opts);
    for (const rec of reconciled) {
      assert.equal(rec.status, 'CANCELLED');
      assert.equal(rec.isCancelled, true);
      assert.equal(rec.cancellationReason, 'EXPIRED');
    }

    const enriched = enrichRecordsWithVouchers([back7, back10, ahead7, ahead9], [], {}, reqDate, [], [], opts);
    for (const rec of enriched) {
      assert.equal(rec.status, 'CANCELLED');
      assert.equal(rec.isCancelled, true);
      assert.equal(rec.cancellationReason, 'EXPIRED');
    }
  });

  it('4. Keeps already-dispatched permits untouched (by dispatch history key or flag) even if outside 7 days', () => {
    const dispatchedPast = makePermit({
      id: '2201',
      formId: '2201',
      vrm: 'DSP01AA',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      validTo: '2026-12-07',
      completionTime: '2026-12-11 11:00:00',
      status: 'PENDING',
      isDispatched: false
    });
    const pkPast = getRecordPrimaryKey(dispatchedPast);
    assert.ok(pkPast);

    const dispatchedFuture = makePermit({
      id: '2202',
      formId: '2202',
      vrm: 'DSP02BB',
      validFrom: '2026-12-20',
      dateRequired: '2026-12-20',
      validTo: '2026-12-26',
      completionTime: '2026-12-11 11:00:00',
      status: 'PENDING',
      isDispatched: false
    });
    const pkFuture = getRecordPrimaryKey(dispatchedFuture);
    assert.ok(pkFuture);

    const dispatchedFlag = makePermit({
      id: '2203',
      formId: '2203',
      vrm: 'DSP03CC',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      validTo: '2026-12-07',
      completionTime: '2026-12-11 11:00:00',
      status: 'SENT',
      isDispatched: true
    });

    const opts = { dispatchHistoryLoaded: true, dispatchedKeys: [pkPast, pkFuture] };

    assert.equal(isRecordDispatchedForBackdate(dispatchedPast, opts), true);
    assert.equal(isRecordDispatchedForBackdate(dispatchedFuture, opts), true);
    assert.equal(isPermitExpiredBackdate(dispatchedPast, '2026-12-11', opts), false);
    assert.equal(isPermitFuture(dispatchedFuture, opts), false);
    assert.equal(isPermitExpiredBackdate(dispatchedFlag, '2026-12-11', opts), false);
    assert.equal(isRecordCancelled(dispatchedPast, '2026-12-11', [dispatchedPast], opts), false);
    assert.equal(isRecordCancelled(dispatchedFuture, '2026-12-11', [dispatchedFuture], opts), false);
    assert.equal(isRecordCancelled(dispatchedFlag, '2026-12-11', [dispatchedFlag], opts), false);

    const reconciled = autoCancelDuplicates([dispatchedPast, dispatchedFuture, dispatchedFlag], opts);
    for (const rec of reconciled) {
      assert.notEqual(rec.status, 'CANCELLED');
      assert.notEqual(rec.cancellationReason, 'EXPIRED');
    }

    const vouchers: ParsedVoucherData[] = [
      { code: 'V_DSP_01', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'active', isUsed: false },
      { code: 'V_DSP_02', validFrom: '2026-12-20', validTo: '2026-12-26', status: 'active', isUsed: false }
    ];
    const enriched = enrichRecordsWithVouchers(
      [dispatchedPast, dispatchedFuture],
      vouchers,
      {},
      '2026-12-11',
      [pkPast, pkFuture],
      [],
      opts
    );
    assert.notEqual(enriched[0].status, 'CANCELLED');
    assert.notEqual(enriched[1].status, 'CANCELLED');

    // If explicitly unsent in unsentKeys, the permits become eligible for cancellation
    const unsentOpts = { dispatchHistoryLoaded: true, dispatchedKeys: [pkPast, pkFuture], unsentKeys: [pkPast, pkFuture] };
    assert.equal(isPermitExpiredBackdate(dispatchedPast, '2026-12-11', unsentOpts), true);
    assert.equal(isPermitFuture(dispatchedFuture, unsentOpts), true);
  });

  it('5. Does not auto-cancel permits while dispatch history is loading/unavailable (dispatchHistoryLoaded = false)', () => {
    const pastOutside = makePermit({
      id: '2301',
      formId: '2301',
      vrm: 'LOAD01A',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      validTo: '2026-12-07',
      completionTime: '2026-12-11 10:00:00'
    });
    const futureOutside = makePermit({
      id: '2302',
      formId: '2302',
      vrm: 'LOAD02B',
      validFrom: '2026-12-20',
      dateRequired: '2026-12-20',
      validTo: '2026-12-26',
      completionTime: '2026-12-11 10:00:00'
    });
    const pkPast = getRecordPrimaryKey(pastOutside);

    const unloadedOpts = { dispatchHistoryLoaded: false, dispatchedKeys: [] as string[] };
    assert.equal(isPermitExpiredBackdate(pastOutside, '2026-12-11', unloadedOpts), false);
    assert.equal(isPermitFuture(futureOutside, unloadedOpts), false);
    assert.equal(isRecordCancelled(pastOutside, '2026-12-11', [pastOutside], unloadedOpts), false);
    assert.equal(isRecordCancelled(futureOutside, '2026-12-11', [futureOutside], unloadedOpts), false);

    const duringLoad = autoCancelDuplicates([pastOutside, futureOutside], unloadedOpts);
    assert.notEqual(duringLoad[0].status, 'CANCELLED');
    assert.notEqual(duringLoad[1].status, 'CANCELLED');

    // Once loaded: dispatched past permit stays untouched; non-dispatched future permit becomes EXPIRED
    const loadedOpts = { dispatchHistoryLoaded: true, dispatchedKeys: [pkPast] };
    const afterLoad = autoCancelDuplicates(duringLoad, loadedOpts);
    assert.notEqual(afterLoad[0].status, 'CANCELLED');
    assert.equal(afterLoad[1].status, 'CANCELLED');
    assert.equal(afterLoad[1].cancellationReason, 'EXPIRED');
  });

  it('6. Never overwrites protected cancellation reasons (MANUAL, BLOCKLIST, DUPLICATE_VRM, FUTURE)', () => {
    const manualRec = makePermit({
      id: '2401',
      vrm: 'MAN01AA',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      completionTime: '2026-12-11 10:00:00',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      voucherCode: 'CANCELLED'
    });
    const blocklistRec = makePermit({
      id: '2402',
      vrm: 'BLK01AA',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      completionTime: '2026-12-11 10:00:00',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'BLOCKLIST',
      voucherCode: 'CANCELLED'
    });
    const dupRec = makePermit({
      id: '2403',
      vrm: 'DUP01AA',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      completionTime: '2026-12-11 10:00:00',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      voucherCode: 'CANCELLED'
    });
    const futureRec = makePermit({
      id: '2404',
      vrm: 'FUT01AA',
      validFrom: '2026-12-20',
      dateRequired: '2026-12-20',
      completionTime: '2026-12-11 10:00:00',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'FUTURE',
      voucherCode: 'CANCELLED'
    });

    const opts = { dispatchHistoryLoaded: true, dispatchedKeys: [] as string[] };
    const reconciled = autoCancelDuplicates([manualRec, blocklistRec, dupRec, futureRec], opts);
    assert.equal(reconciled[0].cancellationReason, 'MANUAL');
    assert.equal(reconciled[1].cancellationReason, 'BLOCKLIST');
    assert.equal(reconciled[2].cancellationReason, 'DUPLICATE_VRM');
    assert.equal(reconciled[3].cancellationReason, 'FUTURE');
  });

  it('7. UK DD/MM/YYYY and ISO YYYY-MM-DD give identical results even with US date format hint and across later refresh dates', () => {
    (globalThis as any).localStorage = {
      getItem: (k: string) => (k === 'concessions_date_format_resolved' || k === 'concessions_date_format' ? 'US' : null),
      setItem: () => {},
      removeItem: () => {}
    };

    const opts = { dispatchHistoryLoaded: true, dispatchedKeys: [] as string[] };

    // Valid: 11/12/2026 with Valid From 05/12/2026 (even if refreshed on 25/12/2026)
    const ukValidBack = makePermit({
      id: '2501',
      vrm: 'UKISO01',
      validFrom: '05/12/2026',
      dateRequired: '05/12/2026',
      validTo: '11/12/2026',
      completionTime: '11/12/2026 09:00:00',
      todayDate: '25/12/2026'
    });
    const isoValidBack = makePermit({
      id: '2502',
      vrm: 'UKISO01',
      validFrom: '2026-12-05',
      dateRequired: '2026-12-05',
      validTo: '2026-12-11',
      completionTime: '2026-12-11 09:00:00',
      todayDate: '2026-12-25'
    });
    assert.equal(isPermitExpiredBackdate(ukValidBack, '25/12/2026', opts), false);
    assert.equal(isPermitExpiredBackdate(isoValidBack, '2026-12-25', opts), false);

    // Valid: 11/12/2026 with Valid From 17/12/2026
    const ukValidAhead = makePermit({
      id: '2503',
      vrm: 'UKISO02',
      validFrom: '17/12/2026',
      dateRequired: '17/12/2026',
      validTo: '23/12/2026',
      completionTime: '11/12/2026 09:00:00'
    });
    const isoValidAhead = makePermit({
      id: '2504',
      vrm: 'UKISO02',
      validFrom: '2026-12-17',
      dateRequired: '2026-12-17',
      validTo: '2026-12-23',
      completionTime: '2026-12-11 09:00:00'
    });
    assert.equal(isPermitFuture(ukValidAhead, opts), false);
    assert.equal(isPermitFuture(isoValidAhead, opts), false);

    // Expired: 11/12/2026 with Valid From 01/12/2026 and 20/12/2026
    const ukExpPast = makePermit({
      id: '2505',
      vrm: 'UKISO03',
      validFrom: '01/12/2026',
      dateRequired: '01/12/2026',
      completionTime: '11/12/2026 09:00:00'
    });
    const isoExpPast = makePermit({
      id: '2506',
      vrm: 'UKISO03',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      completionTime: '2026-12-11 09:00:00'
    });
    assert.equal(isPermitExpiredBackdate(ukExpPast, '11/12/2026', opts), true);
    assert.equal(isPermitExpiredBackdate(isoExpPast, '2026-12-11', opts), true);

    const ukExpAhead = makePermit({
      id: '2507',
      vrm: 'UKISO04',
      validFrom: '20/12/2026',
      dateRequired: '20/12/2026',
      completionTime: '11/12/2026 09:00:00'
    });
    const isoExpAhead = makePermit({
      id: '2508',
      vrm: 'UKISO04',
      validFrom: '2026-12-20',
      dateRequired: '2026-12-20',
      completionTime: '2026-12-11 09:00:00'
    });
    assert.equal(isPermitFuture(ukExpAhead, opts), true);
    assert.equal(isPermitFuture(isoExpAhead, opts), true);
  });

  it('8. Duplicate checks ignore expired outside-7-day earlier requests and stay deterministic', () => {
    const opts = { dispatchHistoryLoaded: true, dispatchedKeys: [] as string[] };
    const expiredEarlier = makePermit({
      id: '2601',
      vrm: 'DET01OK',
      validFrom: '2026-12-01',
      dateRequired: '2026-12-01',
      validTo: '2026-12-07',
      completionTime: '2026-12-11 09:00:00'
    });
    const validLater = makePermit({
      id: '2602',
      vrm: 'DET01OK',
      validFrom: '2026-12-05',
      dateRequired: '2026-12-05',
      validTo: '2026-12-11',
      completionTime: '2026-12-11 10:00:00'
    });
    const dupLater = makePermit({
      id: '2603',
      vrm: 'DET01OK',
      validFrom: '2026-12-08',
      dateRequired: '2026-12-08',
      validTo: '2026-12-14',
      completionTime: '2026-12-11 11:00:00'
    });

    assert.equal(checkIsBlockedDuplicate(validLater, [expiredEarlier, validLater], '2026-12-11', undefined, opts), false);
    const run1 = autoCancelDuplicates([expiredEarlier, validLater, dupLater], opts);
    const run2 = autoCancelDuplicates(run1, opts);
    assert.deepEqual(
      run1.map(r => ({ id: r.id, status: r.status, reason: r.cancellationReason })),
      run2.map(r => ({ id: r.id, status: r.status, reason: r.cancellationReason }))
    );
    assert.equal(run2[0].cancellationReason, 'EXPIRED');
    assert.equal(run2[1].status, 'ACTIVE');
    assert.equal(run2[2].cancellationReason, 'DUPLICATE_VRM');
  });

  it('9. Keeps EXPIRED cancellation email wording aligned with the 7-day rule (no 2-day message)', () => {
    const expiredPast = makePermit({
      id: '2701',
      vrm: 'EML01EX',
      driverName: 'Jane Doe',
      validFrom: '01/12/2026',
      dateRequired: '01/12/2026',
      validTo: '07/12/2026',
      completionTime: '11/12/2026 09:00:00',
      cancellationReason: 'EXPIRED',
      isCancelled: true,
      status: 'CANCELLED'
    });

    const opts = { dispatchHistoryLoaded: true, dispatchedKeys: [] as string[] };
    const details = resolveCancellationDetails(expiredPast, [expiredPast], '11/12/2026', opts);
    assert.equal(details.reason, 'expired');

    const email = getCancellationEmailContent({
      vrm: expiredPast.vrm,
      driverName: expiredPast.driverName,
      validFrom: expiredPast.validFrom,
      reason: details.reason,
      cancellationReason: expiredPast.cancellationReason
    });

    assert.equal(email.subject, 'Cancelled: Parking Concession – EML01EX');
    assert.ok(email.plainText.includes('The start date on your application was 01/12/2026, and the 7-day validity period for this concession has now ended. As the concession can no longer be issued for this period, your request has been cancelled.'));
    assert.ok(email.plainText.includes(NHS_SUPPORT_EMAIL));

    // Future outside 7-day window (20/12/2026 on 11/12/2026) resolves to advance booking email
    const expiredFuture = makePermit({
      id: '2702',
      vrm: 'EML02FU',
      driverName: 'Jane Doe',
      validFrom: '20/12/2026',
      dateRequired: '20/12/2026',
      validTo: '26/12/2026',
      completionTime: '11/12/2026 09:00:00',
      cancellationReason: 'EXPIRED',
      isCancelled: true,
      status: 'CANCELLED'
    });
    const futureDetails = resolveCancellationDetails(expiredFuture, [expiredFuture], '11/12/2026', opts);
    assert.equal(futureDetails.reason, 'future');
    const futureEmail = getCancellationEmailContent({
      vrm: expiredFuture.vrm,
      driverName: expiredFuture.driverName,
      validFrom: expiredFuture.validFrom,
      submissionDate: '11/12/2026',
      reason: futureDetails.reason
    });
    assert.ok(futureEmail.plainText.includes('The start date on your application was set to 20/12/2026, which is outside the permitted advance booking period.'));
  });
});
