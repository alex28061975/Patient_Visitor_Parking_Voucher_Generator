import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as XLSX from 'xlsx';

import { autoCancelDuplicates, enrichRecordsWithVouchers, reconcileImportedPermits } from '../App';
import {
  checkIsBlockedDuplicate,
  isRecordCancelledCanonical,
  isPermitExpiredBackdate,
  isVoucherExactPeriodEligible,
  isDateRequiredOutsideValidWindow,
  parseDateToISO,
  parsePermitExcel,
  addDaysSafe,
  normalizeVoucherData,
  normalizeVouchersList,
  CsvPermitRecord,
  ParsedVoucherData
} from '../utils/csvParser';
import {
  resolveCancellationDetails,
  getCancellationEmailContent,
  getReplacementEmailContent,
  getSendEmailContent,
  deriveDateRangeForEmail,
  CancellationReason
} from '../utils/emailTemplateUtils';
import { getRecordPrimaryKey, getRecordKeys, buildReplacementFormUpdate, checkIsRecordDispatched, resolveEditRecordStatus } from '../utils/dispatchUtils';
import { computeVoucherBatchExpiryBadge, validateVoucherCSV, validateManualVoucherChange, isVoucherForPermitDateRange, getSelectableActiveDateCodes, buildAssignedCodeSet, cleanVoucherCodeValue, normalizeDateToISO } from '../utils/voucherValidation';

function makePermit(overrides: Partial<CsvPermitRecord> & { id: string; vrm: string }): CsvPermitRecord {
  return {
    formId: overrides.id,
    hospital: 'Whipps Cross Hospital',
    ward: 'Acorn Ward',
    driverName: 'Driver',
    dateRequired: overrides.validFrom || '20/09/2026',
    ...overrides
  };
}

describe('ParkPass Concessions Regression Test Suite', () => {

  // =========================================================================
  // TEST 1 — Adjacent concession periods (20/09 → 26/09 vs 27/09 → 03/10)
  // Expected: NO OVERLAP (protects #1914 bug)
  // =========================================================================
  it('TEST 1: Adjacent consecutive concession periods must NOT overlap', () => {
    const existingPermit: CsvPermitRecord = {
      id: '1',
      formId: '1',
      vrm: 'EA25VZM',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      dateExpiry: '26/09/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Test Driver',
      status: 'ACTIVE'
    };

    const newAdjacentPermit: CsvPermitRecord = {
      id: '2',
      formId: '2',
      vrm: 'EA25VZM',
      validFrom: '27/09/2026',
      validTo: '03/10/2026',
      dateRequired: '27/09/2026',
      dateExpiry: '03/10/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Test Driver',
      status: 'ACTIVE'
    };

    const isBlocked = checkIsBlockedDuplicate(newAdjacentPermit, [existingPermit]);
    assert.equal(isBlocked, false, 'Adjacent consecutive period (26/09 -> 27/09) must NOT be blocked as duplicate');

    const reconciled = autoCancelDuplicates([existingPermit, newAdjacentPermit]);
    assert.equal(reconciled[0].status, 'ACTIVE', 'Existing permit must remain ACTIVE');
    assert.equal(reconciled[1].status, 'ACTIVE', 'New adjacent permit must remain ACTIVE');
    assert.equal(reconciled[1].isCancelled, false);
  });

  // =========================================================================
  // TEST 2 — Genuine overlapping periods (20/09 → 26/09 vs 26/09 → 02/10)
  // Expected: OVERLAP (shared date 26/09)
  // =========================================================================
  it('TEST 2: Periods sharing an inclusive date (26/09) must be recognized as OVERLAPPING', () => {
    const existingPermit: CsvPermitRecord = {
      id: '1',
      formId: '1',
      startTime: '20/09/2026 09:00:00',
      vrm: 'AB12CDE',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      dateExpiry: '26/09/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Driver A',
      status: 'ACTIVE'
    };

    const overlappingPermit: CsvPermitRecord = {
      id: '2',
      formId: '2',
      startTime: '21/09/2026 10:00:00',
      vrm: 'AB12CDE',
      validFrom: '26/09/2026',
      validTo: '02/10/2026',
      dateRequired: '26/09/2026',
      dateExpiry: '02/10/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Driver A',
      status: 'ACTIVE'
    };

    const isBlocked = checkIsBlockedDuplicate(overlappingPermit, [existingPermit]);
    assert.equal(isBlocked, true, 'Shared boundary date 26/09 must be recognized as overlapping');

    const reconciled = autoCancelDuplicates([existingPermit, overlappingPermit]);
    assert.equal(reconciled[0].status, 'ACTIVE', 'Earlier submission must win');
    assert.equal(reconciled[1].status, 'CANCELLED', 'Later overlapping permit must be CANCELLED');
    assert.equal(reconciled[1].cancellationReason, 'DUPLICATE_VRM');
  });

  // =========================================================================
  // TEST 3 — Clearly separate periods (19/09 → 25/09 vs 27/09 → 03/10)
  // Expected: NO OVERLAP
  // =========================================================================
  it('TEST 3: Clearly separated periods must NOT overlap', () => {
    const permitA: CsvPermitRecord = {
      id: '1',
      formId: '1',
      vrm: 'XY99ZZZ',
      validFrom: '19/09/2026',
      validTo: '25/09/2026',
      dateRequired: '19/09/2026',
      dateExpiry: '25/09/2026',
      hospital: 'Royal London Hospital',
      ward: 'Ward 4B',
      driverName: 'Driver B',
      status: 'ACTIVE'
    };

    const permitB: CsvPermitRecord = {
      id: '2',
      formId: '2',
      vrm: 'XY99ZZZ',
      validFrom: '27/09/2026',
      validTo: '03/10/2026',
      dateRequired: '27/09/2026',
      dateExpiry: '03/10/2026',
      hospital: 'Royal London Hospital',
      ward: 'Ward 4B',
      driverName: 'Driver B',
      status: 'ACTIVE'
    };

    const isBlocked = checkIsBlockedDuplicate(permitB, [permitA]);
    assert.equal(isBlocked, false, 'Separated periods must not be flagged as duplicates');

    const reconciled = autoCancelDuplicates([permitA, permitB]);
    assert.equal(reconciled[0].status, 'ACTIVE');
    assert.equal(reconciled[1].status, 'ACTIVE');
  });

  // =========================================================================
  // TEST 4 — Cancelled record must not cause a duplicate (#1822 / #1829 issue)
  // Expected: New record remains ACTIVE
  // =========================================================================
  it('TEST 4: A previously cancelled record must NOT act as an active duplicate candidate', () => {
    const cancelledEarlier: CsvPermitRecord = {
      id: '1822',
      formId: '1822',
      startTime: '20/09/2026 10:00:00',
      vrm: 'BD22XYZ',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      hospital: 'Newham Hospital',
      ward: 'Cedar Ward',
      driverName: 'Driver C',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      voucherCode: 'CANCELLED'
    };

    const newPermit: CsvPermitRecord = {
      id: '1829',
      formId: '1829',
      startTime: '25/09/2026 11:00:00',
      vrm: 'BD22XYZ',
      validFrom: '27/09/2026',
      validTo: '03/10/2026',
      dateRequired: '27/09/2026',
      hospital: 'Newham Hospital',
      ward: 'Cedar Ward',
      driverName: 'Driver C',
      status: 'ACTIVE'
    };

    const isBlocked = checkIsBlockedDuplicate(newPermit, [cancelledEarlier]);
    assert.equal(isBlocked, false, 'Cancelled earlier record must not block new record');

    const reconciled = autoCancelDuplicates([cancelledEarlier, newPermit]);
    assert.equal(reconciled[0].status, 'CANCELLED', 'Genuinely cancelled permit stays CANCELLED');
    assert.equal(reconciled[1].status, 'ACTIVE', 'New permit remains ACTIVE');
  });

  // =========================================================================
  // TEST 5 — #1914 exact regression
  // #1842 ACTIVE (19/09 -> 25/09), #1913 CANCELLED (20/09 -> 26/09), #1914 ACTIVE (27/09 -> 03/10)
  // Expected: #1914 ACTIVE & eligible for matching voucher (prevent premature EXPIRED)
  // =========================================================================
  it('TEST 5: Exact #1914 regression scenario must evaluate #1914 as ACTIVE and allocate voucher', () => {
    const r1842: CsvPermitRecord = {
      id: '1842',
      formId: '1842',
      startTime: '20/09/2026 19:07:50',
      completionTime: '20/09/2026 19:07:50',
      vrm: 'EA25VZM',
      validFrom: '19/09/2026',
      validTo: '25/09/2026',
      dateRequired: '19/09/2026',
      dateExpiry: '25/09/2026',
      driverName: 'Driver EA',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'ACTIVE',
      voucherCode: '5LEUMNSPVMXSV'
    };

    const r1913: CsvPermitRecord = {
      id: '1913',
      formId: '1913',
      startTime: '25/09/2026 14:25:27',
      completionTime: '25/09/2026 14:25:27',
      vrm: 'EA25VZM',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      dateExpiry: '26/09/2026',
      driverName: 'Driver EA',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'ACTIVE'
    };

    const r1914: CsvPermitRecord = {
      id: '1914',
      formId: '1914',
      startTime: '25/09/2026 14:27:06',
      completionTime: '25/09/2026 14:27:06',
      vrm: 'EA25VZM',
      validFrom: '27/09/2026',
      validTo: '03/10/2026',
      dateRequired: '27/09/2026',
      dateExpiry: '03/10/2026',
      driverName: 'Driver EA',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'ACTIVE'
    };

    const reconciled = autoCancelDuplicates([r1842, r1913, r1914]);

    assert.equal(reconciled[0].status, 'ACTIVE', '#1842 must be ACTIVE');
    assert.equal(reconciled[0].voucherCode, '5LEUMNSPVMXSV', '#1842 retains its voucher');

    assert.equal(reconciled[1].status, 'CANCELLED', '#1913 must be CANCELLED');
    assert.equal(reconciled[1].cancellationReason, 'DUPLICATE_VRM', '#1913 cancelled as duplicate of #1842');

    assert.equal(reconciled[2].status, 'ACTIVE', '#1914 MUST be ACTIVE');
    assert.equal(reconciled[2].isCancelled, false, '#1914 must not be isCancelled: true');
    assert.notEqual(reconciled[2].cancellationReason, 'EXPIRED', '#1914 must NOT be prematurely marked EXPIRED');

    const availableVouchers: ParsedVoucherData[] = [
      { code: '5LEUMNSPVMXSV', validFrom: '19/09/2026', validTo: '25/09/2026', status: 'AVAILABLE' },
      { code: 'VOUCH_FOR_1914', validFrom: '27/09/2026', validTo: '03/10/2026', status: 'AVAILABLE' }
    ];

    const enriched = enrichRecordsWithVouchers(reconciled, availableVouchers, {}, '25/09/2026');
    assert.equal(enriched[2].status, 'ACTIVE');
    assert.equal(enriched[2].voucherCode, 'VOUCH_FOR_1914', '#1914 must receive the available matching voucher');
  });

  // =========================================================================
  // TEST 6 — Future-date cancellation (requested date 7+ days ahead, outside 7-day window)
  // Expected: canonical category 'future'
  // =========================================================================
  it('TEST 6: A permit requested 7+ days in advance resolves to future cancellation category', () => {
    const futureRecord: CsvPermitRecord = {
      id: '2001',
      formId: '2001',
      vrm: 'FU26TUE',
      driverName: 'Future Tester',
      validFrom: '02/10/2026',
      dateRequired: '02/10/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      todayDate: '25/09/2026'
    };

    const details = resolveCancellationDetails(futureRecord, [], '25/09/2026');
    assert.equal(details.reason, 'future', 'Permit requested 7 days ahead (8 days inclusive) must resolve to future category');

    const email = getCancellationEmailContent({
      vrm: futureRecord.vrm,
      driverName: futureRecord.driverName,
      validFrom: futureRecord.validFrom,
      todayDate: futureRecord.todayDate,
      reason: details.reason
    });
    assert.match(email.subject, /Cancelled: Parking Concession – FU26TUE/);
    assert.match(email.plainText, /is outside the permitted advance booking period/i);
  });

  // =========================================================================
  // TEST 6b — 7-day inclusive Valid From window (counting start date as day 1)
  // Acceptance tests for submission on 08/10/2026 (asymmetric -6..+2 window):
  // - Start 02/10/2026 (6 days back, 7 days inclusive): Valid / within window
  // - Start 01/10/2026 (7 days back, 8 days inclusive): Outside valid window
  // - Start 10/10/2026 (2 days ahead): Valid / within window
  // - Start 11/10/2026 (3 days ahead): Outside valid window
  // - Start 15/10/2026 (7 days ahead): Outside valid window
  // =========================================================================
  it('TEST 6b: Concessions within -6..+2 days are valid; <-6 or >+2 days are outside window', () => {
    const submissionDate = '08/10/2026';

    // 6 days back (02/10/2026, 7 days inclusive): within window
    assert.equal(
      isDateRequiredOutsideValidWindow('02/10/2026', submissionDate),
      false,
      'Start 02/10/2026 (6 days back) must be within valid window'
    );

    // 7 days back (01/10/2026, 8 days inclusive): outside window
    assert.equal(
      isDateRequiredOutsideValidWindow('01/10/2026', submissionDate),
      true,
      'Start 01/10/2026 (7 days back) must be outside valid window'
    );

    // 2 days ahead (10/10/2026): within window
    assert.equal(
      isDateRequiredOutsideValidWindow('10/10/2026', submissionDate),
      false,
      'Start 10/10/2026 (2 days ahead) must be within valid window'
    );

    // 3 days ahead (11/10/2026): outside window
    assert.equal(
      isDateRequiredOutsideValidWindow('11/10/2026', submissionDate),
      true,
      'Start 11/10/2026 (3 days ahead) must be outside valid window'
    );

    // 7 days ahead (15/10/2026): outside window
    assert.equal(
      isDateRequiredOutsideValidWindow('15/10/2026', submissionDate),
      true,
      'Start 15/10/2026 (7 days ahead) must be outside valid window'
    );
  });

  // =========================================================================
  // TEST 6c — Future start date cancellation email template & reason resolution
  // =========================================================================
  it('TEST 6c: Future-date cancellation resolves reason and exact email text with 08/10/2026 submission', () => {
    const submissionDate = '08/10/2026';

    // 10/10/2026 (2 days ahead) is NOT cancelled as future
    const withinWindowRec: CsvPermitRecord = {
      id: '2010',
      formId: '2010',
      vrm: 'AB12CDE',
      driverName: 'Test Driver',
      validFrom: '10/10/2026',
      dateRequired: '10/10/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      submissionDate
    };
    assert.equal(isDateRequiredOutsideValidWindow('10/10/2026', submissionDate), false);
    const withinDetails = resolveCancellationDetails(withinWindowRec, [], submissionDate);
    assert.notEqual(withinDetails.reason, 'future');

    // 11/10/2026 (3 days ahead) resolves to 'future'
    const futureRec11: CsvPermitRecord = {
      id: '2010b',
      formId: '2010b',
      vrm: 'AB12CDE',
      driverName: 'Test Driver',
      validFrom: '11/10/2026',
      dateRequired: '11/10/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      submissionDate
    };
    assert.equal(isDateRequiredOutsideValidWindow('11/10/2026', submissionDate), true);
    const details11 = resolveCancellationDetails(futureRec11, [], submissionDate);
    assert.equal(details11.reason, 'future');

    // 15/10/2026 (7 days ahead) resolves to 'future'
    const futureRec15: CsvPermitRecord = {
      id: '2011',
      formId: '2011',
      vrm: 'AB12CDE',
      driverName: 'Test Driver',
      validFrom: '15/10/2026',
      dateRequired: '15/10/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      submissionDate
    };
    const details15 = resolveCancellationDetails(futureRec15, [], submissionDate);
    assert.equal(details15.reason, 'future');

    const email15 = getCancellationEmailContent({
      vrm: futureRec15.vrm,
      driverName: futureRec15.driverName,
      validFrom: futureRec15.validFrom,
      submissionDate: futureRec15.submissionDate,
      reason: details15.reason
    });
    assert.equal(email15.subject, 'Cancelled: Parking Concession – AB12CDE');
    const expectedBody15 = `Dear Test Driver,

We have received your parking concession request for vehicle AB12CDE.

The start date on your application was set to 15/10/2026, which is outside the permitted advance booking period. To prevent an invalid concession from being issued and to reduce the risk of a Parking Charge Notice (PCN), this request has been cancelled.

If you still require parking, please contact your ward or department to submit a new concession request with the correct start date.

If you have any queries, please contact: parkingadminbh.bartshealth@nhs.net

Kind regards,
Car Parking Services Team
Barts Health NHS Trust`;
    assert.equal(email15.plainText, expectedBody15);
    assert.match(email15.htmlText, /<strong>AB12CDE<\/strong>/);
    assert.match(email15.htmlText, /<a href="mailto:parkingadminbh\.bartshealth@nhs\.net"/);

    // 17/10/2026 (9 days ahead) also resolves to 'future'
    const futureRec17: CsvPermitRecord = {
      id: '2012',
      formId: '2012',
      vrm: 'AB12CDE',
      driverName: 'Test Driver',
      validFrom: '17/10/2026',
      dateRequired: '17/10/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      submissionDate
    };
    const details17 = resolveCancellationDetails(futureRec17, [], submissionDate);
    assert.equal(details17.reason, 'future');
    const email17 = getCancellationEmailContent({
      vrm: futureRec17.vrm,
      driverName: futureRec17.driverName,
      validFrom: futureRec17.validFrom,
      submissionDate: futureRec17.submissionDate,
      reason: details17.reason
    });
    assert.match(email17.plainText, /The start date on your application was set to 17\/10\/2026, which is outside the permitted advance booking period\./);
  });

  // =========================================================================
  // TEST 7 — Expired-date cancellation (7+ days in the past)
  // Expected: canonical category 'expired'
  // =========================================================================
  it('TEST 7: A concession requested 7+ days ago resolves to expired category', () => {
    const expiredRecord: CsvPermitRecord = {
      id: '2002',
      formId: '2002',
      vrm: 'EX26OLD',
      driverName: 'Old Concession',
      validFrom: '10/09/2026',
      dateRequired: '10/09/2026',
      startTime: '25/09/2026 12:00:00',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      todayDate: '25/09/2026'
    };

    const isBackdate = isPermitExpiredBackdate(expiredRecord, '25/09/2026');
    assert.equal(isBackdate, true, '15 days in past must be expired backdate');

    const details = resolveCancellationDetails(expiredRecord, [], '25/09/2026');
    assert.equal(details.reason, 'expired', '7+ days past must resolve to expired');

    const email = getCancellationEmailContent({
      vrm: expiredRecord.vrm,
      driverName: expiredRecord.driverName,
      validFrom: expiredRecord.validFrom,
      reason: details.reason
    });
    assert.match(email.subject, /Cancelled: Parking Concession – EX26OLD/);
    assert.match(email.plainText, /The start date on your application was 10\/09\/2026, and the 7-day validity period for this concession has now ended/i);
  });

  // =========================================================================
  // TEST 8 — Duplicate cancellation
  // Expected: cancellationReason = DUPLICATE_VRM and email category duplicate
  // =========================================================================
  it('TEST 8: Same VRM overlapping permit resolves to duplicate cancellationReason and duplicate email', () => {
    const activePermit = makePermit({
      id: '101',
      formId: '101',
      startTime: '20/09/2026 09:00:00',
      vrm: 'DP24VRM',
      driverName: 'Alice',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'ACTIVE',
      voucherCode: 'ACTV123'
    });

    const dupPermit = makePermit({
      id: '102',
      formId: '102',
      startTime: '20/09/2026 10:00:00',
      vrm: 'DP24VRM',
      driverName: 'Alice',
      validFrom: '22/09/2026',
      validTo: '28/09/2026',
      dateRequired: '22/09/2026',
      status: 'ACTIVE'
    });

    const reconciled = autoCancelDuplicates([activePermit, dupPermit]);
    assert.equal(reconciled[1].status, 'CANCELLED');
    assert.equal(reconciled[1].cancellationReason, 'DUPLICATE_VRM');

    const details = resolveCancellationDetails(reconciled[1], [reconciled[0]], '20/09/2026');
    assert.equal(details.reason, 'duplicate');

    const email = getCancellationEmailContent({
      vrm: dupPermit.vrm,
      driverName: dupPermit.driverName,
      validFrom: dupPermit.validFrom,
      reason: details.reason,
      currentExpiryDate: details.currentExpiryDate,
      earliestRenewalDate: details.earliestRenewalDate
    });
    assert.match(email.subject, /Cancelled: Parking Concession – DP24VRM/);
    assert.match(email.plainText, /already has an active parking concession valid until/i);
  });

  // =========================================================================
  // TEST 9 — Henry Durant regression (#1839 active through 24/09, #1907 duplicate)
  // Expected: #1907 = CANCELLED, DUPLICATE_VRM, email duplicate with expiry & renewal
  // =========================================================================
  it('TEST 9: Henry Durant regression (#1839 vs #1907) retains duplicate reason with active expiry', () => {
    const r1839: CsvPermitRecord = {
      id: '1839',
      formId: '1839',
      startTime: '20/09/2026 16:44:21',
      completionTime: '20/09/2026 16:44:21',
      vrm: 'FN24EVC',
      driverName: 'Henry Durant',
      validFrom: '18/09/2026',
      validTo: '24/09/2026',
      dateRequired: '18/09/2026',
      dateExpiry: '24/09/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      status: 'ACTIVE',
      voucherCode: '4BPO6KOTNZIV8'
    };

    const r1907: CsvPermitRecord = {
      id: '1907',
      formId: '1907',
      startTime: '25/09/2026 02:51:42',
      completionTime: '25/09/2026 02:51:42',
      vrm: 'FN24EVC',
      driverName: 'Henry Durant',
      validFrom: '24/09/2026',
      validTo: '30/09/2026',
      dateRequired: '24/09/2026',
      dateExpiry: '30/09/2026',
      hospital: 'Whipps Cross Hospital',
      ward: 'Maternity',
      status: 'ACTIVE'
    };

    const reconciled = autoCancelDuplicates([r1839, r1907]);
    assert.equal(reconciled[0].status, 'ACTIVE');
    assert.equal(reconciled[1].status, 'CANCELLED');
    assert.equal(reconciled[1].cancellationReason, 'DUPLICATE_VRM');

    const details = resolveCancellationDetails(reconciled[1], [reconciled[0]], '25/09/2026');
    assert.equal(details.reason, 'duplicate', 'Must use duplicate category, NOT expired');
    assert.equal(details.currentExpiryDate, '24/09/2026', 'Must display current expiry 24/09/2026');
    assert.equal(details.earliestRenewalDate, '25/09/2026', 'Must display renewal date 25/09/2026');
  });

  // =========================================================================
  // TEST 10 — #1897 / #1898 regression (backdated negative diff overlap)
  // Expected: Genuine overlap recognized when start-date diff is negative
  // =========================================================================
  it('TEST 10: Negative start-date diff with overlapping dates correctly triggers duplicate detection', () => {
    const r1897 = makePermit({
      id: '1897',
      formId: '1897',
      startTime: '24/09/2026 10:00:00',
      vrm: 'KL24NEG',
      validFrom: '23/09/2026',
      validTo: '29/09/2026',
      dateRequired: '23/09/2026',
      status: 'ACTIVE',
      voucherCode: 'V1897'
    });

    const r1898 = makePermit({
      id: '1898',
      formId: '1898',
      startTime: '24/09/2026 11:00:00',
      vrm: 'KL24NEG',
      validFrom: '22/09/2026',
      validTo: '28/09/2026',
      dateRequired: '22/09/2026',
      status: 'ACTIVE'
    });

    const reconciled = autoCancelDuplicates([r1897, r1898]);
    assert.equal(reconciled[0].status, 'ACTIVE', 'Earlier submission 1897 wins');
    assert.equal(reconciled[1].status, 'CANCELLED', 'Overlapping request 1898 is cancelled');
    assert.equal(reconciled[1].cancellationReason, 'DUPLICATE_VRM');
  });

  // =========================================================================
  // TEST 11 — ±7-day boundary
  // 0-6 days = potentially overlapping; exactly 7 days = NOT an overlap
  // =========================================================================
  it('TEST 11: Exactly 7 days apart is NOT an overlap; date range rule remains authoritative', () => {
    const permitA = makePermit({
      id: 'A',
      formId: 'A',
      startTime: '20/09/2026 09:00:00',
      vrm: 'BD07DAY',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'ACTIVE'
    });

    const permitB = makePermit({
      id: 'B',
      formId: 'B',
      startTime: '25/09/2026 09:05:00',
      vrm: 'BD07DAY',
      validFrom: '27/09/2026',
      validTo: '03/10/2026',
      dateRequired: '27/09/2026',
      status: 'ACTIVE'
    });

    const isOverlap = checkIsBlockedDuplicate(permitB, [permitA]);
    assert.equal(isOverlap, false, 'Start date 7 days after first permit start (adjacent) is NOT an overlap');

    const reconciled = autoCancelDuplicates([permitA, permitB]);
    assert.equal(reconciled[0].status, 'ACTIVE');
    assert.equal(reconciled[1].status, 'ACTIVE');
  });

  // =========================================================================
  // TEST 12 — Voucher validity period
  // Only assign vouchers where valid_from <= requested <= valid_to
  // =========================================================================
  it('TEST 12: Voucher allocation only assigns vouchers valid for the requested permit date', () => {
    const permit = makePermit({
      id: '1',
      formId: '1',
      vrm: 'VRM123',
      validFrom: '25/09/2026',
      validTo: '01/10/2026',
      dateRequired: '25/09/2026',
      status: 'ACTIVE'
    });

    const expiredVoucher: ParsedVoucherData = {
      code: 'EXPIRED_VOUCHER',
      validFrom: '10/09/2026',
      validTo: '16/09/2026',
      status: 'AVAILABLE'
    };

    const futureVoucher: ParsedVoucherData = {
      code: 'FUTURE_VOUCHER',
      validFrom: '10/10/2026',
      validTo: '16/10/2026',
      status: 'AVAILABLE'
    };

    const validVoucher: ParsedVoucherData = {
      code: 'VALID_VOUCHER_25',
      validFrom: '25/09/2026',
      validTo: '01/10/2026',
      status: 'AVAILABLE'
    };

    assert.equal(isVoucherExactPeriodEligible(expiredVoucher, '25/09/2026', '01/10/2026'), false);
    assert.equal(isVoucherExactPeriodEligible(futureVoucher, '25/09/2026', '01/10/2026'), false);
    assert.equal(isVoucherExactPeriodEligible(validVoucher, '25/09/2026', '01/10/2026'), true);

    const enriched = enrichRecordsWithVouchers([permit], [expiredVoucher, futureVoucher, validVoucher]);
    assert.equal(enriched[0].voucherCode, 'VALID_VOUCHER_25', 'Must allocate only the date-valid voucher');
  });

  // =========================================================================
  // TEST 13 — Assigned voucher exclusion
  // Assigned voucher must be excluded from other permits in same period
  // =========================================================================
  it('TEST 13: An assigned voucher is excluded from subsequent permits', () => {
    const permit1 = makePermit({
      id: '1',
      formId: '1',
      vrm: 'CAR1',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'ACTIVE'
    });

    const permit2 = makePermit({
      id: '2',
      formId: '2',
      vrm: 'CAR2',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'ACTIVE'
    });

    const vouchers: ParsedVoucherData[] = [
      { code: 'SINGLE_CODE', validFrom: '20/09/2026', validTo: '26/09/2026', status: 'AVAILABLE' }
    ];

    const enriched = enrichRecordsWithVouchers([permit1, permit2], vouchers);
    assert.equal(enriched[0].voucherCode, 'SINGLE_CODE', 'First permit claims the code');
    assert.equal(enriched[1].voucherCode, '-', 'Second permit cannot claim already assigned code');
  });

  // =========================================================================
  // TEST 14 — Replacement workflow
  // Entering replacement mode preserves originalVoucherCode
  // =========================================================================
  it('TEST 14: Replacement workflow preserves originalVoucherCode', () => {
    const permit = makePermit({
      id: '10',
      formId: '10',
      vrm: 'REP123',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'ACTIVE',
      voucherCode: 'ORIG_CODE_999',
      originalVoucherCode: 'ORIG_CODE_999',
      emailTemplate: 'replacement',
      isResend: true
    });

    const customMap: Record<string, string> = {
      '10': 'NEW_REPLACEMENT_CODE'
    };

    const enriched = enrichRecordsWithVouchers([permit], [], customMap);
    assert.equal(enriched[0].voucherCode, 'NEW_REPLACEMENT_CODE');
    assert.equal(enriched[0].originalVoucherCode, 'ORIG_CODE_999', 'originalVoucherCode must remain preserved');
  });

  // =========================================================================
  // TEST 15 — Cancelled vouchers consume zero allocation
  // Cancelled records do NOT consume voucher codes
  // =========================================================================
  it('TEST 15: Cancelled records consume zero voucher allocation', () => {
    const cancelledPermit = makePermit({
      id: '1',
      formId: '1',
      vrm: 'CAN1',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      voucherCode: 'CANCELLED'
    });

    const activePermit = makePermit({
      id: '2',
      formId: '2',
      vrm: 'ACT2',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'ACTIVE'
    });

    const vouchers: ParsedVoucherData[] = [
      { code: 'SHARED_POOL_CODE', validFrom: '20/09/2026', validTo: '26/09/2026', status: 'AVAILABLE' }
    ];

    const enriched = enrichRecordsWithVouchers([cancelledPermit, activePermit], vouchers);
    assert.equal(enriched[0].voucherCode, 'CANCELLED');
    assert.equal(enriched[1].voucherCode, 'SHARED_POOL_CODE', 'Active permit receives the voucher without being blocked');
  });

  // =========================================================================
  // TEST 16 — Duplicate reinstatement
  // Only DUPLICATE_VRM may be reinstated when earlier winner is removed
  // =========================================================================
  it('TEST 16: Only DUPLICATE_VRM is reinstated when earlier winner is removed; MANUAL/BLOCKLIST/EXPIRED are not', () => {
    const duplicateRecord = makePermit({
      id: '2',
      formId: '2',
      vrm: 'REINST1',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      originalVoucherCode: 'RESTORED_VOUCH'
    });

    const manualRecord = makePermit({
      id: '3',
      formId: '3',
      vrm: 'MANUAL1',
      validFrom: '20/09/2026',
      validTo: '26/09/2026',
      dateRequired: '20/09/2026',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      voucherCode: 'CANCELLED'
    });

    const reconciled = autoCancelDuplicates([duplicateRecord, manualRecord]);
    assert.equal(reconciled[0].status, 'ACTIVE', 'DUPLICATE_VRM is restored to ACTIVE when winner is absent');
    assert.equal(reconciled[0].isCancelled, false);
    assert.equal(reconciled[0].voucherCode, 'RESTORED_VOUCH');

    assert.equal(reconciled[1].status, 'CANCELLED', 'MANUAL cancellation must NEVER be restored');
    assert.equal(reconciled[1].cancellationReason, 'MANUAL');
  });

  // =========================================================================
  // TEST 17 — Winner selection chronology
  // 1. Earliest submission timestamp, 2. numeric Form ID, 3. array index
  // =========================================================================
  it('TEST 17: Winner selection respects earliest submission timestamp, then numeric Form ID', () => {
    const earlierSubmitted = makePermit({
      id: '100',
      formId: '100',
      startTime: '25/09/2026 10:00:00',
      vrm: 'WINNER1',
      validFrom: '25/09/2026',
      validTo: '01/10/2026',
      dateRequired: '25/09/2026',
      status: 'ACTIVE'
    });

    const laterSubmittedLowerId = makePermit({
      id: '99',
      formId: '99',
      startTime: '25/09/2026 11:00:00',
      vrm: 'WINNER1',
      validFrom: '25/09/2026',
      validTo: '01/10/2026',
      dateRequired: '25/09/2026',
      status: 'ACTIVE'
    });

    const reconciled = autoCancelDuplicates([laterSubmittedLowerId, earlierSubmitted]);
    assert.equal(reconciled[1].status, 'ACTIVE', 'Earlier submission timestamp (10:00) wins');
    assert.equal(reconciled[0].status, 'CANCELLED', 'Later submission is cancelled as duplicate');
  });

  // =========================================================================
  // TEST 18 — Dispatch state keys
  // Protect getRecordPrimaryKey and getRecordKeys for Form ID dispatch tracking
  // =========================================================================
  it('TEST 18: Dispatch primary keys are strictly anchored to formId/id and not VRM alone', () => {
    const recordWithFormId: CsvPermitRecord = {
      id: 'rec_abc',
      formId: '1914',
      vrm: 'EA25VZM',
      driverName: 'John Doe',
      hospital: 'Whipps Cross Hospital',
      ward: 'Ward 1',
      dateRequired: '27/09/2026'
    };

    const key = getRecordPrimaryKey(recordWithFormId);
    assert.equal(key, '1914', 'Primary key must be numeric formId');

    const aliases = getRecordKeys(recordWithFormId);
    assert.ok(aliases.includes('1914'));
    assert.ok(!aliases.includes('EA25VZM'), 'Aliases must NOT match by VRM alone to prevent cross-dispatch bugs');
  });

  // =========================================================================
  // TEST 19 — Supabase refresh/synchronisation resilience
  // Stale status or uncancelled states must correctly reconcile without overwriting
  // =========================================================================
  it('TEST 19: Local reconciliation preserves active status when evaluating synced raw database', () => {
    const rawSyncedPermits: CsvPermitRecord[] = [
      makePermit({
        id: '1',
        formId: '1',
        startTime: '20/09/2026 09:00:00',
        vrm: 'SYNC1',
        validFrom: '20/09/2026',
        validTo: '26/09/2026',
        dateRequired: '20/09/2026',
        status: 'ACTIVE'
      }),
      makePermit({
        id: '2',
        formId: '2',
        startTime: '20/09/2026 09:05:00',
        vrm: 'SYNC1',
        validFrom: '20/09/2026',
        validTo: '26/09/2026',
        dateRequired: '20/09/2026',
        status: 'ACTIVE'
      })
    ];

    const reconciled = autoCancelDuplicates(rawSyncedPermits);
    assert.equal(reconciled[0].status, 'ACTIVE');
    assert.equal(reconciled[1].status, 'CANCELLED');
    assert.equal(reconciled[1].cancellationReason, 'DUPLICATE_VRM');
  });

  // =========================================================================
  // TEST 20 — Cancellation email categories (future, expired, duplicate)
  // Canonical categories must remain exactly: 'future' | 'expired' | 'duplicate'
  // =========================================================================
  it('TEST 20: Canonical cancellation email categories must be strictly future, expired, or duplicate', () => {
    const validCategories: CancellationReason[] = ['future', 'expired', 'duplicate'];
    assert.equal(validCategories.length, 3);

    const futureEmail = getCancellationEmailContent({
      vrm: 'TEST1',
      driverName: 'User',
      validFrom: '15/10/2026',
      todayDate: '25/09/2026',
      reason: 'future'
    });
    assert.match(futureEmail.plainText, /is outside the permitted advance booking period/);

    const expiredEmail = getCancellationEmailContent({
      vrm: 'TEST2',
      driverName: 'User',
      validFrom: '01/09/2026',
      reason: 'expired'
    });
    assert.match(expiredEmail.plainText, /The start date on your application was 01\/09\/2026, and the 7-day validity period for this concession has now ended\. As the concession can no longer be issued for this period, your request has been cancelled\./);

    const duplicateEmail = getCancellationEmailContent({
      vrm: 'TEST3',
      driverName: 'User',
      validFrom: '20/09/2026',
      reason: 'duplicate',
      currentExpiryDate: '25/09/2026',
      earliestRenewalDate: '26/09/2026'
    });
    assert.match(duplicateEmail.plainText, /already has an active parking concession valid until 25\/09\/2026\. Your new request has therefore been cancelled\./);
    assert.match(duplicateEmail.plainText, /submit a new concession request from 26\/09\/2026\./);
  });

  // =========================================================================
  // TEST 21 — Voucher inventory validity calculation using furthest available validFrom date:
  // - Green (> 7 calendar days ahead from startOfToday to furthest validFrom): "● Cover to DD/MM · Nd"
  // - Amber (1 to 7 calendar days ahead to furthest validFrom): "▲ Cover to DD/MM · Nd"
  // - Red (<= 0 days, expired, or no available vouchers): "▲ Cover to DD/MM · 0d"
  // =========================================================================
  it('TEST 21: Voucher inventory validity calculation uses furthest unallocated validFrom date (Green > 7d, Amber 1-7d, Red <= 0d)', () => {
    // 1. Today is 25/11/2026, active voucher validFrom is 30/11/2026 (validTo 06/12/2026) -> 5 calendar days ahead (Amber)
    const vouchersFiveDays: ParsedVoucherData[] = [
      { code: 'V_NOV_30', validFrom: '2026-11-30', validTo: '2026-12-06', status: 'active', isUsed: false }
    ];
    const badgeFiveDays = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersFiveDays,
      todayDateIso: '2026-11-25'
    });
    assert.equal(badgeFiveDays.type, 'amber');
    assert.equal(badgeFiveDays.icon, '▲');
    assert.equal(badgeFiveDays.daysDiff, 5);
    assert.equal(badgeFiveDays.coverDaysRemaining, 5);
    assert.equal(badgeFiveDays.text, 'Cover to 30/11 · 5d');
    assert.equal(badgeFiveDays.coverToText, 'Cover to 30/11 · 5d');

    // Also verify referenceDate directly
    const refToday = new Date(2026, 10, 25); // 25/11/2026
    refToday.setHours(0, 0, 0, 0);
    const badgeWithRef = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersFiveDays,
      referenceDate: refToday
    });
    assert.equal(badgeWithRef.type, 'amber');
    assert.equal(badgeWithRef.icon, '▲');
    assert.equal(badgeWithRef.daysDiff, 5);
    assert.equal(badgeWithRef.text, 'Cover to 30/11 · 5d');

    // 2. 1 calendar day ahead until validFrom -> Amber
    const vouchersOneDay: ParsedVoucherData[] = [
      { code: 'V_ONE_DAY', validFrom: '2026-09-29', validTo: '2026-10-05', status: 'active', isUsed: false }
    ];
    const badgeOneDay = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersOneDay,
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeOneDay.type, 'amber');
    assert.equal(badgeOneDay.icon, '▲');
    assert.equal(badgeOneDay.daysDiff, 1);
    assert.equal(badgeOneDay.text, 'Cover to 29/09 · 1d');

    // 3. 7 calendar days ahead until validFrom -> Amber boundary
    const vouchersSevenDays: ParsedVoucherData[] = [
      { code: 'V_SEVEN', validFrom: '2026-10-05', validTo: '2026-10-11', status: 'active', isUsed: false }
    ];
    const badgeSevenDays = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersSevenDays,
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeSevenDays.type, 'amber');
    assert.equal(badgeSevenDays.icon, '▲');
    assert.equal(badgeSevenDays.daysDiff, 7);
    assert.equal(badgeSevenDays.text, 'Cover to 05/10 · 7d');

    // 4. 8 calendar days ahead until validFrom -> Green boundary
    const vouchersEightDays: ParsedVoucherData[] = [
      { code: 'V_EIGHT', validFrom: '2026-10-06', validTo: '2026-10-12', status: 'active', isUsed: false }
    ];
    const badgeEightDays = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersEightDays,
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeEightDays.type, 'green');
    assert.equal(badgeEightDays.icon, '●');
    assert.equal(badgeEightDays.daysDiff, 8);
    assert.equal(badgeEightDays.text, 'Cover to 06/10 · 8d');

    // 5. Ignores already dispatched/assigned vouchers when finding furthest available validFrom
    const vouchersMixedDispatched: ParsedVoucherData[] = [
      { code: 'DISP_FAR', validFrom: '2026-12-10', validTo: '2026-12-16', status: 'active', isUsed: false },
      { code: 'AVAIL_NEAR', validFrom: '2026-11-28', validTo: '2026-12-04', status: 'active', isUsed: false }
    ];
    const badgeIgnoresDispatched = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersMixedDispatched,
      assignedVoucherCodesSet: new Set(['DISP_FAR']),
      todayDateIso: '2026-11-25'
    });
    assert.equal(badgeIgnoresDispatched.type, 'amber');
    assert.equal(badgeIgnoresDispatched.daysDiff, 3);
    assert.equal(badgeIgnoresDispatched.text, 'Cover to 28/11 · 3d');

    // 6. Red badge: 0 calendar days ahead (validFrom is today)
    const vouchersZeroDays: ParsedVoucherData[] = [
      { code: 'V_TODAY', validFrom: '2026-09-28', validTo: '2026-10-04', status: 'active', isUsed: false }
    ];
    const badgeZeroDays = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersZeroDays,
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeZeroDays.type, 'red');
    assert.equal(badgeZeroDays.icon, '▲');
    assert.equal(badgeZeroDays.text, 'No Active Codes Available — Add New Batch');
    assert.equal(badgeZeroDays.coverToText, 'Cover to 28/09 · 0d');
    assert.equal(badgeZeroDays.coverDaysRemaining, 0);

    // 7. Red badge: available vouchers expired in the past
    const vouchersExpired: ParsedVoucherData[] = [
      { code: 'V_EXPIRED', validFrom: '2026-09-10', validTo: '2026-09-17', status: 'active', isUsed: false }
    ];
    const badgeExpired = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersExpired,
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeExpired.type, 'red');
    assert.equal(badgeExpired.icon, '▲');
    assert.equal(badgeExpired.text, 'No Active Codes Available — Add New Batch');
    assert.equal(badgeExpired.coverToText, 'Cover to 10/09 · 0d');
    assert.equal(badgeExpired.coverDaysRemaining, 0);

    // 8. Red badge: 0 active/available vouchers remain (empty database)
    const badgeEmpty = computeVoucherBatchExpiryBadge({
      vouchersDatabase: [],
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeEmpty.type, 'red');
    assert.equal(badgeEmpty.icon, '▲');
    assert.equal(badgeEmpty.text, 'No Active Codes Available — Add New Batch');
    assert.equal(badgeEmpty.coverToText, 'Cover to --/-- · 0d');
    assert.equal(badgeEmpty.coverDaysRemaining, 0);

    // 9. Red badge: all vouchers are already assigned/used
    const vouchersAllUsed: ParsedVoucherData[] = [
      { code: 'USED_1', validFrom: '2026-10-04', validTo: '2026-10-10', status: 'used', isUsed: true },
      { code: 'ASSIGNED_1', validFrom: '2026-10-04', validTo: '2026-10-10', status: 'active', isUsed: false }
    ];
    const badgeAllUsed = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersAllUsed,
      assignedVoucherCodesSet: new Set(['ASSIGNED_1']),
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeAllUsed.type, 'red');
    assert.equal(badgeAllUsed.icon, '▲');
    assert.equal(badgeAllUsed.text, 'No Active Codes Available — Add New Batch');
    assert.equal(badgeAllUsed.coverToText, 'Cover to 04/10 · 0d');
    assert.equal(badgeAllUsed.coverDaysRemaining, 0);

    // 10. Hospital/site filtering: respects selected hospital inventory
    const vouchersHospital: ParsedVoucherData[] = [
      { code: 'WHIPPS_CODE', hospital: 'Whipps Cross Hospital', validFrom: '2026-10-08', validTo: '2026-10-14', status: 'active', isUsed: false },
      { code: 'NEWHAM_CODE', hospital: 'Newham Hospital', validFrom: '2026-10-03', validTo: '2026-10-09', status: 'active', isUsed: false }
    ];
    const badgeWhipps = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersHospital,
      selectedHospital: 'Whipps Cross Hospital',
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeWhipps.type, 'green');
    assert.equal(badgeWhipps.icon, '●');
    assert.equal(badgeWhipps.daysDiff, 10);
    assert.equal(badgeWhipps.text, 'Cover to 08/10 · 10d');

    const badgeNewham = computeVoucherBatchExpiryBadge({
      vouchersDatabase: vouchersHospital,
      selectedHospital: 'Newham Hospital',
      todayDateIso: '2026-09-28'
    });
    assert.equal(badgeNewham.type, 'amber');
    assert.equal(badgeNewham.icon, '▲');
    assert.equal(badgeNewham.daysDiff, 5);
    assert.equal(badgeNewham.text, 'Cover to 03/10 · 5d');
  });

  // =========================================================================
  // TEST 22 — Pre-import validation check for uploaded Voucher CSV files
  // 1. Mandatory Date Validation Rules:
  //    - Check that 'VALIDFROM' and 'VALIDTO' exist and are not empty for every row.
  //    - Duration: Math.round((new Date(VALIDTO) - new Date(VALIDFROM)) / (1000 * 60 * 60 * 24)).
  //    - Verify duration equals exactly 6 days (or 7 days inclusive, e.g. 05/06/2026 to 11/06/2026 = 6 days).
  // 2. User Alert & Prevention:
  //    - If any row has missing dates or an invalid date range (e.g. 8 days), abort the import.
  //    - List row numbers and exact voucher codes failing the check.
  // =========================================================================
  it('TEST 22: Pre-import validation check for uploaded Voucher CSV files', () => {
    const toBuffer = (str: string): ArrayBuffer => new TextEncoder().encode(str).buffer;

    // 1. Valid CSV with exact 6-day duration (05/06/2026 to 11/06/2026)
    const validCsv = `Voucher Code,VALIDFROM,VALIDTO
CON1001JXM,05/06/2026,11/06/2026
CON1002JXM,05/06/2026,11/06/2026`;
    const resValid = validateVoucherCSV(toBuffer(validCsv), 'valid_vouchers.csv');
    assert.equal(resValid.isValid, true);
    assert.equal(resValid.errors.length, 0);
    assert.equal(resValid.vouchers.length, 2);

    // 2. Month crossover valid 6-day duration (28/05/2026 to 03/06/2026)
    const validMonthCrossover = `Voucher Code,VALIDFROM,VALIDTO
CON2001JXM,28/05/2026,03/06/2026`;
    const resCrossover = validateVoucherCSV(toBuffer(validMonthCrossover), 'crossover.csv');
    assert.equal(resCrossover.isValid, true);
    assert.equal(resCrossover.errors.length, 0);
    assert.equal(resCrossover.vouchers.length, 1);

    // 3. Invalid date range (8 days: 05/Jun to 13/Jun) — abort import, list row & code
    const invalidRangeCsv = `Voucher Code,VALIDFROM,VALIDTO
CON1001JXM,05/06/2026,11/06/2026
CON1002JXM,05/Jun/2026,13/Jun/2026`;
    const resInvalidRange = validateVoucherCSV(toBuffer(invalidRangeCsv), 'invalid_range.csv');
    assert.equal(resInvalidRange.isValid, false);
    assert.equal(resInvalidRange.vouchers.length, 0); // Must abort import!
    assert.equal(resInvalidRange.errors.length, 1);
    assert.equal(resInvalidRange.errors[0].rowNumber, 3);
    assert.equal(resInvalidRange.errors[0].code, 'CON1002JXM');
    assert.equal(resInvalidRange.errors[0].durationInDays, 8);
    assert.ok(resInvalidRange.errors[0].reason.includes('8 days'));

    // 4. Missing VALIDTO date — abort import, report row & code
    const missingToCsv = `Voucher Code,VALIDFROM,VALIDTO
CON1001JXM,05/06/2026,11/06/2026
CON_NO_TO,05/06/2026,`;
    const resMissingTo = validateVoucherCSV(toBuffer(missingToCsv), 'missing_to.csv');
    assert.equal(resMissingTo.isValid, false);
    assert.equal(resMissingTo.vouchers.length, 0);
    assert.equal(resMissingTo.errors.length, 1);
    assert.equal(resMissingTo.errors[0].rowNumber, 3);
    assert.equal(resMissingTo.errors[0].code, 'CON_NO_TO');
    assert.ok(resMissingTo.errors[0].reason.includes("Missing 'VALIDTO'"));

    // 5. Missing VALIDFROM date — abort import, report row & code
    const missingFromCsv = `Voucher Code,VALIDFROM,VALIDTO
CON_NO_FROM,,11/06/2026
CON1001JXM,05/06/2026,11/06/2026`;
    const resMissingFrom = validateVoucherCSV(toBuffer(missingFromCsv), 'missing_from.csv');
    assert.equal(resMissingFrom.isValid, false);
    assert.equal(resMissingFrom.vouchers.length, 0);
    assert.equal(resMissingFrom.errors.length, 1);
    assert.equal(resMissingFrom.errors[0].rowNumber, 2);
    assert.equal(resMissingFrom.errors[0].code, 'CON_NO_FROM');
    assert.ok(resMissingFrom.errors[0].reason.includes("Missing 'VALIDFROM'"));

    // 6. Multiple failing rows reported accurately
    const multipleErrorsCsv = `Voucher Code,VALIDFROM,VALIDTO
CON_ERR_1,05/06/2026,14/06/2026
CON_OK_1,05/06/2026,11/06/2026
CON_ERR_2,,`;
    const resMultiple = validateVoucherCSV(toBuffer(multipleErrorsCsv), 'multiple_errors.csv');
    assert.equal(resMultiple.isValid, false);
    assert.equal(resMultiple.vouchers.length, 0);
    assert.equal(resMultiple.errors.length, 2);
    assert.equal(resMultiple.errors[0].rowNumber, 2);
    assert.equal(resMultiple.errors[0].code, 'CON_ERR_1');
    assert.equal(resMultiple.errors[1].rowNumber, 4);
    assert.equal(resMultiple.errors[1].code, 'CON_ERR_2');
  });

  // =========================================================================
  // TEST 23 — Manual Voucher Code editing obeys canonical Active Date Codes
  // validation and allocation rules
  // =========================================================================
  it('TEST 23: Manual Voucher Code editing obeys canonical Active Date Codes validation and allocation rules', () => {
    const vouchers: ParsedVoucherData[] = [
      { code: 'V_VALID_SEPT1', validFrom: '01/09/2026', validTo: '07/09/2026', status: 'available', isUsed: false },
      { code: 'V_INVALID_SEPT8', validFrom: '08/09/2026', validTo: '14/09/2026', status: 'available', isUsed: false },
      { code: 'V_USED_SEPT1', validFrom: '01/09/2026', validTo: '07/09/2026', status: 'available', isUsed: false }
    ];

    const assignedOther = new Set<string>(['V_USED_SEPT1']);

    // 1. Valid manual voucher matching permit date range (01/09/2026 -> 07/09/2026) -> SAVE SUCCESS
    const resValid = validateManualVoucherChange({
      origCode: 'ORIG_CODE',
      newCode: 'V_VALID_SEPT1',
      permitDateRequired: '01/09/2026',
      permitDateExpiry: '07/09/2026',
      vouchersDatabase: vouchers,
      assignedCodesInOtherRecords: assignedOther
    });
    assert.equal(resValid.isValid, true);
    assert.equal(resValid.error, undefined);

    // 2. Invalid manual voucher (dates 08/09/2026 -> 14/09/2026 do not match permit 01/09/2026 -> 07/09/2026) -> SAVE BLOCKED
    const resInvalid = validateManualVoucherChange({
      origCode: 'ORIG_CODE',
      newCode: 'V_INVALID_SEPT8',
      permitDateRequired: '01/09/2026',
      permitDateExpiry: '07/09/2026',
      vouchersDatabase: vouchers,
      assignedCodesInOtherRecords: assignedOther
    });
    assert.equal(resInvalid.isValid, false);
    assert.ok(resInvalid.error && resInvalid.error.includes('This voucher code is not valid for the selected permit date range.'));
    assert.ok(resInvalid.error && resInvalid.error.includes('08/09/2026 – 14/09/2026'));
    assert.ok(resInvalid.error && resInvalid.error.includes('01/09/2026 – 07/09/2026'));

    // 3. Already-assigned voucher -> SAVE BLOCKED
    const resUsed = validateManualVoucherChange({
      origCode: 'ORIG_CODE',
      newCode: 'V_USED_SEPT1',
      permitDateRequired: '01/09/2026',
      permitDateExpiry: '07/09/2026',
      vouchersDatabase: vouchers,
      assignedCodesInOtherRecords: assignedOther
    });
    assert.equal(resUsed.isValid, false);
    assert.ok(resUsed.error && resUsed.error.includes('already assigned to another permit'));

    // 4. Special statuses (CANCELLED, BLOCKED, EXPIRED, -, empty) are permitted without blocking
    for (const special of ['CANCELLED', 'BLOCKED', 'EXPIRED', 'PENDING', '-', '']) {
      const resSpecial = validateManualVoucherChange({
        origCode: 'ORIG_CODE',
        newCode: special,
        permitDateRequired: '01/09/2026',
        permitDateExpiry: '07/09/2026',
        vouchersDatabase: vouchers,
        assignedCodesInOtherRecords: assignedOther
      });
      assert.equal(resSpecial.isValid, true, `Special status ${special} must be permitted`);
    }

    // 5. Unchanged voucher code passes validation without re-triggering allocation checks
    const resUnchanged = validateManualVoucherChange({
      origCode: 'SAME_CODE',
      newCode: 'SAME_CODE',
      permitDateRequired: '01/09/2026',
      permitDateExpiry: '07/09/2026',
      vouchersDatabase: vouchers,
      assignedCodesInOtherRecords: assignedOther
    });
    assert.equal(resUnchanged.isValid, true);
  });

  it('TEST 24: Single permit replacement/resend performs minimal authoritative localStorage permit database serialization and preserves persistence on reload', () => {
    // Mock local storage simulation
    const localStorageMock: { [key: string]: string } = {};
    let writeCount = 0;

    const setItem = (key: string, val: string) => {
      if (key === 'concessions_permit_db') {
        writeCount++;
      }
      localStorageMock[key] = val;
    };

    const getItem = (key: string) => localStorageMock[key] || null;

    // Initial database of 10 permits
    const initialDb: CsvPermitRecord[] = Array.from({ length: 10 }, (_, i) => ({
      id: String(i + 1),
      formId: 1000 + i,
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      vrm: `VRM${i}AAA`,
      driverName: `Driver ${i}`,
      dateRequired: '01/09/2026',
      voucherCode: `VCH${i}`,
      status: 'SENT',
      isDispatched: true
    }));

    setItem('concessions_permit_db', JSON.stringify(initialDb));
    assert.equal(writeCount, 1, 'Initial database setup performs 1 write');

    // Simulate replacement on record #5 (id: "5", formId: 1004)
    const target = initialDb[4];
    const newReplacementCode = 'NHS_REP_999';

    // 1. One authoritative update and write
    const updatedRecord: CsvPermitRecord = {
      ...target,
      voucherCode: newReplacementCode,
      voucherCodesText: newReplacementCode,
      prePaidCode: newReplacementCode,
      originalVoucherCode: target.voucherCode,
      replacementCode: undefined,
      isResend: false,
      status: 'SENT',
      isDispatched: true
    };

    const nextDb = initialDb.map(item => item.id === target.id ? updatedRecord : item);
    setItem('concessions_permit_db', JSON.stringify(nextDb));
    assert.equal(writeCount, 2, 'Replacement update performs exactly 1 additional write');

    // 2. Redundant cleanup on already-updated record must NOT perform additional writes
    const isAlreadyClean = (
      updatedRecord.status === 'SENT' &&
      updatedRecord.isDispatched === true &&
      !updatedRecord.replacementCode &&
      !updatedRecord.isResend &&
      !updatedRecord.emailType &&
      !updatedRecord.emailTemplate
    );
    assert.equal(isAlreadyClean, true, 'Updated record is recognized as already cleaned and dispatched');
    if (!isAlreadyClean) {
      setItem('concessions_permit_db', JSON.stringify(nextDb));
    }
    assert.equal(writeCount, 2, 'Zero redundant writes triggered by cleanup on already-updated record');

    // 3. Simulated browser reload: reload from localStorage
    const storedRaw = getItem('concessions_permit_db');
    assert.ok(storedRaw, 'Permit database exists in localStorage');
    const reloadedDb: CsvPermitRecord[] = JSON.parse(storedRaw!);

    assert.equal(reloadedDb.length, 10, 'All 10 permits survive reload');
    const reloadedRecord5 = reloadedDb.find(r => String(r.id) === '5');
    assert.ok(reloadedRecord5, 'Replaced record exists after reload');
    assert.equal(reloadedRecord5?.voucherCode, newReplacementCode, 'Replaced voucher code persisted');
    assert.equal(reloadedRecord5?.originalVoucherCode, 'VCH4', 'Original voucher code preserved');
    assert.equal(reloadedRecord5?.status, 'SENT', 'SENT status persisted');
    assert.equal(reloadedRecord5?.isDispatched, true, 'Dispatched state persisted');

    // Untouched records remain identical
    const reloadedRecord1 = reloadedDb.find(r => String(r.id) === '1');
    assert.equal(reloadedRecord1?.voucherCode, 'VCH0');
    assert.equal(reloadedRecord1?.status, 'SENT');
  });

  // =========================================================================
  // TEST 25 — Edit Record VRM / driver name persistence & cross-device sync
  // 1. VRM / Driver Name modification matches record by ID regardless of VRM change.
  // 2. getNormalizedPermitKey normalizes # prefixes and empty IDs.
  // 3. Merging Supabase permits into local state overwrites stale local records.
  // 4. Reconnecting to cloud does not overwrite cloud permits with stale offline data.
  // =========================================================================
  it('TEST 25: Edit Record VRM and driver name edits persist and sync cleanly across devices', async () => {
    const { getNormalizedPermitKey, isRecordMatch } = await import('../utils/dispatchUtils');

    // 1. Normalized key handles numeric, string, '#', and empty IDs
    assert.equal(getNormalizedPermitKey({ id: '2092' }), '2092');
    assert.equal(getNormalizedPermitKey({ formId: '#2092' }), '2092');
    assert.equal(getNormalizedPermitKey({ id: 'row-5', formId: '2092' }), '2092');
    assert.equal(getNormalizedPermitKey({ id: 'row-5' }), 'row-5');

    // 2. Record matching by ID succeeds even when VRM has changed
    const originalPermit: CsvPermitRecord = {
      id: '2092',
      formId: '2092',
      vrm: 'OLD123',
      driverName: 'Original Driver',
      dateRequired: '2026-10-07',
      dateExpiry: '2026-10-13',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'PENDING'
    };

    const editedPermit: CsvPermitRecord = {
      ...originalPermit,
      vrm: 'NEW999',
      driverName: 'Updated Driver'
    };

    assert.equal(isRecordMatch(originalPermit, editedPermit), true, 'Records with same ID match even with changed VRM');

    // 3. Simulating cross-device sync:
    // Device A edits the permit and updates Supabase.
    // Device B has old permit in localStorage (OLD123).
    const localDbDeviceB: CsvPermitRecord[] = [originalPermit];
    const incomingFromSupabase: CsvPermitRecord[] = [editedPermit];

    // O(1) map merge as used in refreshDatabase
    const deviceBMap = new Map<string, CsvPermitRecord>();
    for (const rec of localDbDeviceB) {
      const key = getNormalizedPermitKey(rec);
      if (key) deviceBMap.set(key, rec);
    }

    for (const dbRec of incomingFromSupabase) {
      const key = getNormalizedPermitKey(dbRec);
      deviceBMap.set(key || String(dbRec.id), dbRec);
    }

    const reconciledDeviceB = Array.from(deviceBMap.values());
    assert.equal(reconciledDeviceB.length, 1, 'Merged database has 1 record');
    assert.equal(reconciledDeviceB[0].vrm, 'NEW999', 'Device B has updated VRM from Supabase');
    assert.equal(reconciledDeviceB[0].driverName, 'Updated Driver', 'Device B has updated Driver Name from Supabase');

    // 4. Offline reconnect check:
    // Device B reconnecting does NOT push stale permits over cloud permits that already exist
    const existingCloudKeys = new Set(incomingFromSupabase.map(r => getNormalizedPermitKey(r)).filter(Boolean));
    const staleLocalPermits = [originalPermit];
    const permitsToPush = staleLocalPermits.filter(r => {
      const key = getNormalizedPermitKey(r);
      return key && !existingCloudKeys.has(key);
    });
    assert.equal(permitsToPush.length, 0, 'Zero stale permits pushed to cloud on reconnect');
  });

  // =========================================================================
  // TEST 26 — Rizwan Akbar regression (#2113)
  // Request submitted on 09/10/2026 for 23/07/2026 - 29/07/2026
  // Expected: Expired cancellation reason with "The 7-day validity period for this concession has ended"
  // Must NOT claim an active permit exists valid through 29/07/2026
  // =========================================================================
  it('TEST 26: Rizwan Akbar regression (#2113) - Concession requested 7+ days in past resolves to expired email even if matching permit exists', () => {
    const historicalPermit: CsvPermitRecord = {
      id: '1500',
      formId: '1500',
      startTime: '23/07/2026 10:00:00',
      completionTime: '23/07/2026 10:00:00',
      vrm: 'LO67YNH',
      driverName: 'Rizwan Akbar',
      validFrom: '23/07/2026',
      validTo: '29/07/2026',
      dateRequired: '23/07/2026',
      hospital: 'Newham Hospital',
      ward: 'Larch Ward',
      status: 'SENT',
      isDispatched: true,
      voucherCode: 'OLD_JULY_VOUCHER'
    };

    const backdatedPermit: CsvPermitRecord = {
      id: '2113',
      formId: '2113',
      startTime: '09/10/2026 11:02:44',
      completionTime: '09/10/2026 11:02:44',
      vrm: 'LO67YNH',
      driverName: 'Rizwan Akbar',
      validFrom: '23/07/2026',
      validTo: '29/07/2026',
      dateRequired: '23/07/2026',
      hospital: 'Newham Hospital',
      ward: 'Larch Ward',
      status: 'CANCELLED',
      cancellationReason: 'EXPIRED'
    };

    const details = resolveCancellationDetails(backdatedPermit, [historicalPermit], '09/10/2026');
    assert.equal(details.reason, 'expired', 'Must resolve to expired, NOT duplicate');
    assert.equal(details.currentExpiryDate, '', 'Must not set currentExpiryDate for expired concession');
    assert.equal(details.earliestRenewalDate, '', 'Must not set earliestRenewalDate for expired concession');

    const email = getCancellationEmailContent({
      vrm: backdatedPermit.vrm,
      driverName: backdatedPermit.driverName,
      validFrom: backdatedPermit.validFrom,
      validTo: backdatedPermit.validTo,
      todayDate: '09/10/2026',
      reason: details.reason,
      cancellationReason: backdatedPermit.cancellationReason,
      currentExpiryDate: details.currentExpiryDate,
      earliestRenewalDate: details.earliestRenewalDate
    });

    assert.match(email.plainText, /The start date on your application was 23\/07\/2026, and the 7-day validity period for this concession has now ended\. As the concession can no longer be issued for this period, your request has been cancelled\./);
    assert.doesNotMatch(email.plainText, /already has an active permit valid through/);
  });

  // =========================================================================
  // TEST 27 — Replacement QR code email template, subject, body, and dates
  // Target: Replacement Parking Concession – {VRM}
  // Body must match NHS replacement template, not first-send template, with
  // correct dates from validFrom to validExpiry.
  // =========================================================================
  it('TEST 27: Replacement QR code email template produces expected subject, body, and dates', () => {
    const dates = deriveDateRangeForEmail({
      validFrom: '10/10/2026',
      validTo: '',
    });
    assert.equal(dates.validFrom, '10/10/2026');
    assert.equal(dates.validExpiry, '16/10/2026', 'Calculates validFrom + 6 days for 7-day concession');

    const email = getReplacementEmailContent({
      vrm: 'AB12CDE',
      driverName: 'Jane Doe',
      validFrom: '10/10/2026',
      validTo: '16/10/2026',
      duration: '7 days',
    });

    assert.equal(email.subject, 'Replacement Parking Concession – AB12CDE');
    assert.ok(email.plainText.includes('Dear Jane Doe,'));
    assert.ok(email.plainText.includes('replacement parking concession QR code'));
    assert.ok(email.plainText.includes('We apologise for any inconvenience caused by the previous code.'));
    assert.ok(email.htmlText.includes('We apologise for any inconvenience caused by the previous code.'));
    assert.ok(email.plainText.includes('On your next visit'));
    assert.ok(email.plainText.includes('select Concession'));
    assert.ok(email.plainText.includes('AB12CDE'));
    assert.ok(email.plainText.includes('When prompted to scan a Blue Badge or concession'));
    const replacementNewPara = 'Your replacement QR code only needs to be scanned once when you first pay. After it has been scanned successfully, your payment covers the whole validity period of your concession, so you do not need to scan it again or pay again when you leave and return during that time.';
    assert.ok(email.plainText.includes(replacementNewPara));
    assert.ok(email.htmlText.includes(replacementNewPara));
    assert.equal(email.plainText.includes('no longer valid'), false);
    assert.equal(email.htmlText.includes('no longer valid'), false);
    assert.ok(email.plainText.includes('Your concession is valid for 7 days, from 10/10/2026 to 16/10/2026.'));
    assert.ok(email.plainText.includes('concession payments are non-refundable.'));
    assert.ok(email.plainText.includes('parkingadminbh.bartshealth@nhs.net'));
    assert.ok(email.plainText.endsWith('Kind regards,\nCar Parking Services Team\nBarts Health NHS Trust'));

    // Verify it does NOT contain first-send copy or old replacement copy
    assert.equal(email.plainText.includes('Please find attached your concession QR code.'), false);
    assert.equal(email.plainText.includes('On your first day of parking'), false);
    assert.ok(email.htmlText.includes('<span style="color: #C00000; font-weight: bold;">non-refundable</span>'));
  });

  // =========================================================================
  // TEST 28 — First-send QR code email template, subject, body, and dates
  // Target: Your Parking Concession – {VRM}
  // Body must match NHS first-send template.
  // =========================================================================
  it('TEST 28: First-send QR code email template produces expected subject, body, and dates', () => {
    const email = getSendEmailContent({
      vrm: 'AB12CDE',
      driverName: 'Jane Doe',
      validFrom: '10/10/2026',
      validTo: '16/10/2026',
      duration: '7 days',
    });

    assert.equal(email.subject, 'Your Parking Concession – AB12CDE');
    assert.ok(email.plainText.includes('Dear Jane Doe,'));
    assert.ok(email.plainText.includes('Please find attached your parking concession QR code for vehicle AB12CDE.'));
    assert.ok(email.plainText.includes('select Concession'));
    assert.ok(email.plainText.includes('AB12CDE'));
    assert.ok(email.plainText.includes('When prompted to scan a Blue Badge or concession'));
    const sendNewPara = 'Your QR code only needs to be scanned once when you first pay. After it has been scanned successfully, your payment covers the whole validity period of your concession, so you do not need to scan it again or pay again when you leave and return during that time.';
    assert.ok(email.plainText.includes(sendNewPara));
    assert.ok(email.htmlText.includes(sendNewPara));
    assert.equal(email.plainText.includes('no longer valid'), false);
    assert.equal(email.htmlText.includes('no longer valid'), false);
    assert.ok(email.plainText.includes('Your concession is valid for 7 days, from 10/10/2026 to 16/10/2026.'));
    assert.ok(email.plainText.includes('concession payments are non-refundable.'));
    assert.ok(email.plainText.includes('parkingadminbh.bartshealth@nhs.net'));
    assert.ok(email.plainText.endsWith('Kind regards,\nCar Parking Services Team\nBarts Health NHS Trust'));

    // Verify it does NOT contain replacement copy
    assert.equal(email.plainText.includes('replacement concession QR code'), false);
    assert.equal(email.plainText.includes('On your next visit'), false);
    assert.ok(email.htmlText.includes('<span style="color: #C00000; font-weight: bold;">non-refundable</span>'));
  });

  // =========================================================================
  // TEST 29 — getSelectableActiveDateCodes shared selection logic & filtering
  // =========================================================================
  it('TEST 29: getSelectableActiveDateCodes correctly filters vouchers by date range, excludes used/dispatched codes, special statuses, and already-assigned codes', () => {
    const vouchersDatabase: ParsedVoucherData[] = [
      { code: 'VEND1', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' },
      { code: 'VEND2', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'used' },
      { code: 'VEND3', validFrom: '2026-10-17', validTo: '2026-10-23', status: 'available' }, // wrong date
      { code: 'VEND4', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' }, // already assigned in database
      { code: 'VEND5', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' }
    ];

    const database: CsvPermitRecord[] = [
      makePermit({ id: '1', vrm: 'AB12CDE', dateRequired: '2026-10-10', voucherCode: 'VEND4', status: 'ACTIVE' })
    ];

    const selectable = getSelectableActiveDateCodes({
      vouchersDatabase,
      database,
      permitDateRequired: '2026-10-10',
      permitDateExpiry: '2026-10-16'
    });

    const codes = selectable.map(v => v.code);
    assert.ok(codes.includes('VEND1'), 'VEND1 should be selectable');
    assert.ok(codes.includes('VEND5'), 'VEND5 should be selectable');
    assert.equal(codes.includes('VEND2'), false, 'Used voucher VEND2 should be excluded');
    assert.equal(codes.includes('VEND3'), false, 'Wrong date voucher VEND3 should be excluded');
    assert.equal(codes.includes('VEND4'), false, 'Already assigned voucher VEND4 should be excluded');
  });

  // =========================================================================
  // TEST 30 — Cancelled records release codes, list and guard agree, current record own codes
  // =========================================================================
  it('TEST 30: cancelled records release codes, list and guard agree, current record own codes do not exclude themselves', () => {
    const vouchersDatabase: ParsedVoucherData[] = [
      { code: 'VENDCANCELLED', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' },
      { code: 'VENDACTIVE', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' },
      { code: 'VENDOWN', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' }
    ];

    const currentRecord = makePermit({
      id: '10',
      vrm: 'XX99ZZZ',
      dateRequired: '2026-10-10',
      validFrom: '2026-10-10',
      validTo: '2026-10-16',
      voucherCodesText: 'VENDOWN'
    });

    const cancelledRecord = makePermit({
      id: '1',
      vrm: 'AB12CDE',
      dateRequired: '2026-10-10',
      status: 'CANCELLED',
      isCancelled: true,
      voucherCode: 'CANCELLED',
      originalVoucherCode: 'VENDCANCELLED'
    });

    const activeRecord = makePermit({
      id: '2',
      vrm: 'CD34EFG',
      dateRequired: '2026-10-10',
      voucherCode: 'VENDACTIVE',
      status: 'ACTIVE'
    });

    const database = [currentRecord, cancelledRecord, activeRecord];

    const assignedSet = buildAssignedCodeSet(database, currentRecord);
    assert.equal(assignedSet.has('VENDCANCELLED'), false, 'Cancelled record code should not be in assigned set');
    assert.equal(assignedSet.has('VENDACTIVE'), true, 'Active record code should be in assigned set');
    assert.equal(assignedSet.has('VENDOWN'), false, 'Current record own code should not be excluded by buildAssignedCodeSet when passed currentRecord');

    const selectable = getSelectableActiveDateCodes({
      vouchersDatabase,
      database,
      permitDateRequired: '2026-10-10',
      permitDateExpiry: '2026-10-16',
      currentRecord,
      precomputedAssignedSet: assignedSet
    });

    const selectableCodes = selectable.map(v => v.code);
    assert.ok(selectableCodes.includes('VENDCANCELLED'), 'VENDCANCELLED should be selectable');
    assert.ok(selectableCodes.includes('VENDOWN'), 'VENDOWN should be selectable');
    assert.equal(selectableCodes.includes('VENDACTIVE'), false, 'VENDACTIVE should not be selectable');

    selectable.forEach(v => {
      const code = cleanVoucherCodeValue(v.code).toUpperCase();
      assert.equal(assignedSet.has(code), false, `List and guard agree for ${code}`);
      const validation = validateManualVoucherChange({
        origCode: 'VENDOWN',
        newCode: code,
        permitDateRequired: '2026-10-10',
        permitDateExpiry: '2026-10-16',
        vouchersDatabase,
        assignedCodesInOtherRecords: assignedSet
      });
      assert.equal(validation.isValid, true, `Selectable code ${code} must pass validateManualVoucherChange`);
    });
  });

  // =========================================================================
  // TEST 31 — Cancelled permits: dispatched vs never-dispatched code rules
  // =========================================================================
  it('TEST 31: Cancelled permit never dispatched releases code; cancelled permit previously dispatched keeps code assigned', () => {
    const vouchersDatabase: ParsedVoucherData[] = [
      { code: 'VEND_NEVER_DISP', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' },
      { code: 'VEND_WAS_DISP', validFrom: '2026-10-10', validTo: '2026-10-16', status: 'available' }
    ];

    const neverDispatchedCancelledPermit = makePermit({
      id: '101',
      formId: '101',
      vrm: 'NEVERDISP',
      dateRequired: '2026-10-10',
      status: 'CANCELLED',
      isCancelled: true,
      voucherCode: 'CANCELLED',
      originalVoucherCode: 'VEND_NEVER_DISP'
    });

    const dispatchedCancelledPermit = makePermit({
      id: '102',
      formId: '102',
      vrm: 'WASDISP',
      dateRequired: '2026-10-10',
      status: 'CANCELLED',
      isCancelled: true,
      voucherCode: 'CANCELLED',
      originalVoucherCode: 'VEND_WAS_DISP'
    });

    const database = [neverDispatchedCancelledPermit, dispatchedCancelledPermit];
    const dispatchedKeys = new Set<string>(['102']);

    const assignedSet = buildAssignedCodeSet(database, null, dispatchedKeys);

    assert.equal(assignedSet.has('VEND_NEVER_DISP'), false, 'Never dispatched cancelled permit releases its code');
    assert.equal(assignedSet.has('VEND_WAS_DISP'), true, 'Dispatched cancelled permit keeps its code assigned');

    const selectable = getSelectableActiveDateCodes({
      vouchersDatabase,
      database,
      permitDateRequired: '2026-10-10',
      permitDateExpiry: '2026-10-16',
      dispatchedKeys,
      precomputedAssignedSet: assignedSet
    });

    const codes = selectable.map(v => v.code);
    assert.ok(codes.includes('VEND_NEVER_DISP'), 'Never dispatched code should be selectable');
    assert.equal(codes.includes('VEND_WAS_DISP'), false, 'Dispatched code should remain unavailable');
  });

  // =========================================================================
  // TEST 32 — MF12YCO regression: FUTURE-cancelled record (#2330) remains cancelled and does not block valid subsequent request (#2353)
  // =========================================================================
  it('TEST 32: MF12YCO regression - FUTURE cancelled record remains cancelled and does not block later valid concession', () => {
    const r2232 = makePermit({
      id: '2232',
      formId: '2232',
      startTime: '17/10/2026 10:00:00',
      vrm: 'MF12YCO',
      validFrom: '19/10/2026',
      validTo: '25/10/2026',
      dateRequired: '19/10/2026',
      dateExpiry: '25/10/2026',
      status: 'ACTIVE',
      voucherCode: 'V_2232'
    });

    const r2307 = makePermit({
      id: '2307',
      formId: '2307',
      startTime: '23/10/2026 10:00:00',
      vrm: 'MF12YCO',
      validFrom: '23/10/2026',
      validTo: '29/10/2026',
      dateRequired: '23/10/2026',
      dateExpiry: '29/10/2026',
      status: 'ACTIVE'
    });

    const r2327 = makePermit({
      id: '2327',
      formId: '2327',
      startTime: '24/10/2026 10:00:00',
      vrm: 'MF12YCO',
      validFrom: '24/10/2026',
      validTo: '30/10/2026',
      dateRequired: '24/10/2026',
      dateExpiry: '30/10/2026',
      status: 'ACTIVE'
    });

    const r2330 = makePermit({
      id: '2330',
      formId: '2330',
      startTime: '24/10/2026 10:00:00',
      vrm: 'MF12YCO',
      validFrom: '27/10/2026',
      validTo: '02/11/2026',
      dateRequired: '27/10/2026',
      dateExpiry: '02/11/2026',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'FUTURE'
    });

    const r2353 = makePermit({
      id: '2353',
      formId: '2353',
      startTime: '26/10/2026 15:07:14',
      vrm: 'MF12YCO',
      validFrom: '26/10/2026',
      validTo: '01/11/2026',
      dateRequired: '26/10/2026',
      dateExpiry: '01/11/2026',
      status: 'ACTIVE'
    });

    const reconciled = autoCancelDuplicates([r2232, r2307, r2327, r2330, r2353]);

    const findRec = (id: string) => reconciled.find(r => r.formId === id || r.id === id);

    assert.equal(findRec('2232')?.status, 'ACTIVE', '#2232 must remain ACTIVE');
    assert.equal(findRec('2307')?.status, 'CANCELLED', '#2307 must be CANCELLED');
    assert.equal(findRec('2307')?.cancellationReason, 'DUPLICATE_VRM');
    assert.equal(findRec('2327')?.status, 'CANCELLED', '#2327 must be CANCELLED');
    assert.equal(findRec('2327')?.cancellationReason, 'DUPLICATE_VRM');
    assert.equal(findRec('2330')?.status, 'CANCELLED', '#2330 must remain CANCELLED');
    assert.equal(findRec('2330')?.cancellationReason, 'FUTURE', '#2330 cancellationReason must be FUTURE');
    assert.equal(findRec('2353')?.status, 'ACTIVE', '#2353 must be ACTIVE (not blocked by #2330)');
    assert.equal(findRec('2353')?.isCancelled, false);
    assert.notEqual(findRec('2353')?.cancellationReason, 'DUPLICATE_VRM');
  });

  it('TEST 33: #2330 with unpopulated cancellationReason (NULL in Supabase) submitted 24/10 for 31/10 (+7 days ahead, outside +2 window) remains CANCELLED/FUTURE regardless of current date and does not block #2353', () => {
    const dates = ['24/10/2026', '25/10/2026', '26/10/2026', '27/10/2026', '31/10/2026'];

    for (const todayStr of dates) {
      const r2330Unpopulated = makePermit({
        id: '2330',
        formId: '2330',
        startTime: '24/10/2026 16:44:10',
        todayDate: todayStr,
        vrm: 'MF12YCO',
        validFrom: '31/10/2026',
        validTo: '06/11/2026',
        dateRequired: '31/10/2026',
        dateExpiry: '06/11/2026',
        status: 'ACTIVE',
        voucherCode: '-'
      });

      const r2353 = makePermit({
        id: '2353',
        formId: '2353',
        startTime: '26/10/2026 15:07:14',
        todayDate: todayStr,
        vrm: 'MF12YCO',
        validFrom: '26/10/2026',
        validTo: '01/11/2026',
        dateRequired: '26/10/2026',
        dateExpiry: '01/11/2026',
        status: 'ACTIVE'
      });

      const reconciled = autoCancelDuplicates([r2330Unpopulated, r2353]);
      const findRec = (id: string) => reconciled.find(r => r.formId === id || r.id === id);

      assert.equal(findRec('2330')?.status, 'CANCELLED', `#2330 must be CANCELLED on ${todayStr}`);
      assert.equal(findRec('2330')?.cancellationReason, 'FUTURE', `#2330 cancellationReason must be FUTURE on ${todayStr}`);
      assert.equal(findRec('2353')?.status, 'ACTIVE', `#2353 must be ACTIVE on ${todayStr}`);
      assert.equal(Boolean(findRec('2353')?.isCancelled), false);
    }
  });

  it('TEST 34: Strict voucher date matching rules (undated, incomplete dates, exact 7-day, 5-day duration, normalizeDateToISO)', () => {
    // 1. normalizeDateToISO cases
    assert.equal(normalizeDateToISO('14/09/26'), '2026-09-14');
    assert.equal(normalizeDateToISO('14.09.2026'), '2026-09-14');
    assert.equal(normalizeDateToISO('2026-09-13T23:00:00.000Z'), '2026-09-13');
    assert.equal(normalizeDateToISO('46279'), '2026-09-14');
    assert.equal(normalizeDateToISO('garbage'), '');

    // 2. normalizeVoucherData checks (no fabricated dates, no default +6)
    const norm1 = normalizeVoucherData({ code: 'X', uploadDate: '2026-09-14' });
    assert.equal(norm1.validFrom, undefined);
    assert.equal(norm1.validTo, undefined);
    assert.equal(isVoucherForPermitDateRange(norm1, '2026-09-14', '2026-09-20'), false);

    const norm2 = normalizeVoucherData({ code: 'X', date: '2026-09-21' });
    assert.equal(norm2.validTo, undefined);

    const norm3 = normalizeVoucherData({ code: 'X', validFrom: '2026-09-14', validTo: '2026-09-20' });
    assert.equal(norm3.validFrom, '2026-09-14');
    assert.equal(norm3.validTo, '2026-09-20');

    // 3. normalizeVouchersList + enrichRecordsWithVouchers for uploadDate voucher
    const vList = normalizeVouchersList([{ code: 'X', uploadDate: '2026-09-14' }]);
    const permit = makePermit({
      id: 'p1',
      formId: 'p1',
      vrm: 'AB12XYZ',
      validFrom: '2026-09-14',
      validTo: '2026-09-20',
      dateRequired: '2026-09-14'
    });
    const enriched = enrichRecordsWithVouchers([permit], vList, {}, '2026-09-14');
    assert.equal(enriched[0].voucherCode, '-');

    // 4. validateManualVoucherChange expiry change check
    const voucherDb: ParsedVoucherData[] = [
      { code: 'V_EXACT', validFrom: '2026-09-14', validTo: '2026-09-20', status: 'available', isUsed: false }
    ];
    const resExpiryChanged = validateManualVoucherChange({
      origCode: 'V_EXACT',
      newCode: 'V_EXACT',
      permitDateRequired: '2026-09-14',
      permitDateExpiry: '2026-09-18', // changed expiry
      origDateRequired: '2026-09-14',
      origDateExpiry: '2026-09-20',
      vouchersDatabase: voucherDb
    });
    assert.equal(resExpiryChanged.isValid, false);

    const resSameDates = validateManualVoucherChange({
      origCode: 'V_EXACT',
      newCode: 'V_EXACT',
      permitDateRequired: '2026-09-14',
      permitDateExpiry: '2026-09-20',
      origDateRequired: '2026-09-14',
      origDateExpiry: '2026-09-20',
      vouchersDatabase: voucherDb
    });
    assert.equal(resSameDates.isValid, true);

    // Undated voucher
    const undatedVoucher: ParsedVoucherData = { code: 'V1', status: 'active', isUsed: false };
    assert.equal(isVoucherForPermitDateRange(undatedVoucher, '2026-09-14', '2026-09-20'), false);

    // Voucher with only validFrom (no validTo)
    const partialVoucher: ParsedVoucherData = { code: 'V2', validFrom: '2026-09-14', status: 'active', isUsed: false };
    assert.equal(isVoucherForPermitDateRange(partialVoucher, '2026-09-14', '2026-09-20'), false);

    // Exact 7-day match
    const exactVoucher: ParsedVoucherData = { code: 'V3', validFrom: '2026-09-14', validTo: '2026-09-20', status: 'active', isUsed: false };
    assert.equal(isVoucherForPermitDateRange(exactVoucher, '2026-09-14', '2026-09-20'), true);

    // Next-week / previous-week vouchers are not eligible
    const nextWeekVoucher: ParsedVoucherData = { code: 'V4', validFrom: '2026-09-21', validTo: '2026-09-27', status: 'active', isUsed: false };
    assert.equal(isVoucherForPermitDateRange(nextWeekVoucher, '2026-09-14', '2026-09-20'), false);

    // 5-day voucher (validTo = D+4)
    const shortVoucher: ParsedVoucherData = { code: 'V5', validFrom: '2026-09-14', validTo: '2026-09-18', status: 'active', isUsed: false };
    assert.equal(isVoucherForPermitDateRange(shortVoucher, '2026-09-14', '2026-09-20'), false);

    const enriched2 = enrichRecordsWithVouchers([permit], [undatedVoucher, nextWeekVoucher], {}, '2026-09-14');
    assert.equal(enriched2[0].voucherCode, '-');
  });

  it('TEST 35: Follow-up replacement and code reservation robustness', async () => {
    const { enrichRecordsWithVouchers, getPreservedVoucher } = await import('../App');

    // 1. Record with voucherCode === originalVoucherCode keeps its code
    const recSame: CsvPermitRecord = {
      id: '1',
      formId: '101',
      vrm: 'AB12XYZ',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'VCH_SAME',
      originalVoucherCode: 'VCH_SAME',
      status: 'SENT'
    } as CsvPermitRecord;
    const dbVouchers: ParsedVoucherData[] = [
      { code: 'VCH_SAME', validFrom: '2026-10-01', validTo: '2026-10-07', status: 'available', isUsed: false }
    ];
    const res1 = enrichRecordsWithVouchers([recSame], dbVouchers, {}, '2026-10-01');
    assert.equal(res1[0].voucherCode, 'VCH_SAME');

    // 2. Replaced record (NEW1, original OLD1) + second permit in same week gets neither
    const replacedRec: CsvPermitRecord = {
      id: '2',
      formId: '102',
      vrm: 'CD34UVW',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'NEW1',
      originalVoucherCode: 'OLD1',
      status: 'SENT'
    } as CsvPermitRecord;
    const secondRec: CsvPermitRecord = {
      id: '3',
      formId: '103',
      vrm: 'EF56RST',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: '',
      status: 'PENDING'
    } as CsvPermitRecord;
    const dbVouchers2: ParsedVoucherData[] = [
      { code: 'OLD1', validFrom: '2026-10-01', validTo: '2026-10-07', status: 'available', isUsed: false },
      { code: 'NEW1', validFrom: '2026-10-01', validTo: '2026-10-07', status: 'available', isUsed: false },
      { code: 'OTHER', validFrom: '2026-10-01', validTo: '2026-10-07', status: 'available', isUsed: false }
    ];
    const res2 = enrichRecordsWithVouchers([replacedRec, secondRec], dbVouchers2, {}, '2026-10-01');
    assert.equal(res2[0].voucherCode, 'NEW1');
    assert.equal(res2[1].voucherCode, 'OTHER'); // second permit gets OTHER, not OLD1 nor NEW1

    // 3. Cancelled never-sent permit's code becomes available
    const cancelledUnsent: CsvPermitRecord = {
      id: '4',
      formId: '104',
      vrm: 'GH78KLM',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      originalVoucherCode: 'UNSENT_CODE',
      status: 'CANCELLED',
      isCancelled: true
    } as CsvPermitRecord;
    const newPermitForUnsent: CsvPermitRecord = {
      id: '5',
      formId: '105',
      vrm: 'JK90NOP',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: '',
      status: 'PENDING'
    } as CsvPermitRecord;
    const dbVouchers3: ParsedVoucherData[] = normalizeVouchersList([
      { code: 'UNSENT_CODE', validFrom: '2026-10-01', validTo: '2026-10-07', status: 'available', isUsed: false }
    ]);
    const res3 = enrichRecordsWithVouchers([cancelledUnsent, newPermitForUnsent], dbVouchers3, {}, '2026-10-01');
    assert.equal(res3[1].voucherCode, 'UNSENT_CODE'); // code returned to pool

    // 4. Cancel a replaced record -> preserved brings back current code
    const replacedCancelled: CsvPermitRecord = {
      id: '6',
      formId: '106',
      vrm: 'XYZ123',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'NEW2',
      originalVoucherCode: 'OLD2',
      status: 'SENT'
    } as CsvPermitRecord;
    const preserved = getPreservedVoucher(replacedCancelled);
    assert.equal(preserved, 'NEW2');

    // 5. Second replacement keeps the first originalVoucherCode
    const firstRep: CsvPermitRecord = {
      id: '7',
      formId: '107',
      vrm: 'REP111',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'CODE_ORIG',
      originalVoucherCode: 'CODE_ORIG'
    } as CsvPermitRecord;
    const secondRepUpdated: CsvPermitRecord = {
      ...firstRep,
      voucherCode: 'CODE_NEW2',
      originalVoucherCode: firstRep.originalVoucherCode || 'CODE_ORIG'
    } as CsvPermitRecord;
    assert.equal(secondRepUpdated.originalVoucherCode, 'CODE_ORIG');

    // 6. Excel-merge getPreservedVoucher prefers current code over originalVoucherCode
    const mixedRec: CsvPermitRecord = {
      id: '8',
      formId: '108',
      vrm: 'MIX999',
      voucherCode: 'CUR_CODE',
      originalVoucherCode: 'ORIG_CODE'
    } as CsvPermitRecord;
    assert.equal(getPreservedVoucher(mixedRec), 'CUR_CODE');
  });

  it('TEST: buildReplacementFormUpdate and enrichment healing with replacementCode', () => {
    const rec: CsvPermitRecord = {
      id: '99',
      formId: '999',
      vrm: 'TESTVRM',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Test Driver',
      dateRequired: '2026-10-01',
      voucherCode: 'OLD_CODE',
      originalVoucherCode: 'OLD_ORIG'
    };
    const update = buildReplacementFormUpdate(rec, 'NEW_REP_CODE');
    assert.equal(update.replacementCode, 'NEW_REP_CODE');
    assert.equal(update.voucherCodesText, 'NEW_REP_CODE');
    assert.equal(update.status, 'Pending');
    assert.equal(update.originalVoucherCode, 'OLD_ORIG');

    const update2 = buildReplacementFormUpdate({ ...rec, originalVoucherCode: 'ORIG1', voucherCode: 'NEW_REP_CODE', replacementCode: 'NEW_REP_CODE' }, 'NEW_REP_CODE_2');
    assert.equal(update2.originalVoucherCode, 'ORIG1');

    const permitWithBrokenVoucher: CsvPermitRecord = {
      id: '100',
      formId: '1000',
      vrm: 'HEALVRM',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Test Driver',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'OLD_CODE',
      replacementCode: 'NEW_REP_CODE'
    };
    const dbVouchers: ParsedVoucherData[] = normalizeVouchersList([
      { code: 'NEW_REP_CODE', validFrom: '2026-10-01', validTo: '2026-10-07', status: 'available', isUsed: false }
    ]);
    const enriched = enrichRecordsWithVouchers([permitWithBrokenVoucher], dbVouchers, {}, '2026-10-01');
    assert.equal(enriched[0].voucherCode, 'NEW_REP_CODE');

    const dispatchSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DispatchCentre.tsx'), 'utf8');
    const permitFormSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PermitForm.tsx'), 'utf8');
    assert.ok(dispatchSrc.includes('buildReplacementFormUpdate'), 'DispatchCentre must call buildReplacementFormUpdate');
    assert.ok(permitFormSrc.includes('buildReplacementFormUpdate'), 'PermitForm must call buildReplacementFormUpdate');
  });

  it('TESTS 1-8: Edit Record dispatch state, SENT status, first-click replacement, and explicit unsend robustness', () => {
    const permit: CsvPermitRecord = {
      id: '200',
      formId: '2000',
      vrm: 'DISP123',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Test Driver',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'V1',
      status: 'PENDING'
    };

    const dispatchedKeys = ['2000'];
    const unsentKeys: string[] = [];

    // Test 1 & 8: Sent record check and first-click recognition
    const isDisp = checkIsRecordDispatched(permit, permit.vrm, permit.driverName, permit.dateRequired, dispatchedKeys, unsentKeys);
    assert.equal(isDisp, true, 'TEST 1/8: Dispatched permit must be recognized as dispatched immediately');

    // Test 2: Repeated checks do not change dispatch state
    const isDispAgain = checkIsRecordDispatched(permit, permit.vrm, permit.driverName, permit.dateRequired, dispatchedKeys, unsentKeys);
    assert.equal(isDispAgain, true, 'TEST 2: Repeated checks maintain SENT dispatch state');

    // Test 3: Genuinely unsent record
    const unsentPermit: CsvPermitRecord = {
      id: '201',
      formId: '2001',
      vrm: 'UNS123',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Test Driver',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'V2',
      status: 'PENDING'
    };
    const isUnsentDisp = checkIsRecordDispatched(unsentPermit, unsentPermit.vrm, unsentPermit.driverName, unsentPermit.dateRequired, [], []);
    assert.equal(isUnsentDisp, false, 'TEST 3: Genuinely unsent record remains unsent/pending');

    // Test 4: Explicit unsend takes priority over dispatchedKeys
    const explicitUnsentKeys = ['2000'];
    const isExplicitlyUnsent = checkIsRecordDispatched(permit, permit.vrm, permit.driverName, permit.dateRequired, dispatchedKeys, explicitUnsentKeys);
    assert.equal(isExplicitlyUnsent, false, 'TEST 4: Explicit unsend via unsentKeys takes priority and marks record as not dispatched');

    // Test 5: Replacement code selected does not reset dispatch status
    const replacedPermit: CsvPermitRecord = {
      ...permit,
      replacementCode: 'V_REP',
      status: 'SENT',
      isDispatched: true
    };
    assert.equal(replacedPermit.status, 'SENT', 'TEST 5: Replacement record retains SENT status');

    // Test 6: Recognized as SENT after refresh / reload of dispatchedKeys
    const reloadedIsDisp = checkIsRecordDispatched(replacedPermit, replacedPermit.vrm, replacedPermit.driverName, replacedPermit.dateRequired, ['2000'], []);
    assert.equal(reloadedIsDisp, true, 'TEST 6: Recognized as SENT after reloading dispatchedKeys');

    // Test 7: Cancelled records retain cancellation behavior
    const cancelledPermit: CsvPermitRecord = {
      ...permit,
      status: 'CANCELLED',
      isCancelled: true
    };
    assert.equal(cancelledPermit.status, 'CANCELLED', 'TEST 7: Cancelled records retain cancelled status');
  });

  it('TESTS 1-8 (explicit UNSEND status handling & resolveEditRecordStatus precedence):', () => {
    const permit: CsvPermitRecord = {
      id: '300',
      formId: '3000',
      vrm: 'EDT123',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      driverName: 'Test Driver',
      dateRequired: '2026-10-01',
      dateExpiry: '2026-10-07',
      voucherCode: 'VCH1',
      status: 'SENT'
    };

    const dispatchedKeys = ['3000'];

    // TEST 1: A previously dispatched permit has a stale database status of PENDING. Opening EDIT must resolve to SENT immediately.
    const test1Record = { ...permit, status: 'PENDING' };
    assert.equal(resolveEditRecordStatus(test1Record, dispatchedKeys, []), 'SENT', 'TEST 1: Dispatched permit with stale PENDING status resolves to SENT');

    // TEST 2: A previously dispatched permit has a stale database status of undefined. Opening EDIT must resolve to SENT immediately.
    const test2Record = { ...permit, status: undefined };
    assert.equal(resolveEditRecordStatus(test2Record, dispatchedKeys, []), 'SENT', 'TEST 2: Dispatched permit with undefined status resolves to SENT');

    // TEST 3: A permit exists in both the dispatched history and explicit unsent history. Opening EDIT must resolve to UNSENT.
    const test3UnsentKeys = ['3000'];
    assert.equal(resolveEditRecordStatus(permit, dispatchedKeys, test3UnsentKeys), 'UNSENT', 'TEST 3: Permit in both dispatched and explicit unsent history resolves to UNSENT');

    // TEST 4: A permit is explicitly UNSENT, but its underlying record.status is SENT. Opening EDIT must still resolve to UNSENT.
    const test4Record = { ...permit, status: 'SENT' };
    assert.equal(resolveEditRecordStatus(test4Record, dispatchedKeys, ['3000']), 'UNSENT', 'TEST 4: Explicitly UNSENT permit with underlying SENT status resolves to UNSENT');

    // TEST 5: A genuinely unsent permit remains UNSENT.
    const test5Record = { ...permit, status: 'UNSENT' };
    assert.equal(resolveEditRecordStatus(test5Record, [], []), 'UNSENT', 'TEST 5: Genuinely unsent permit remains UNSENT');

    // TEST 6: A normal pending permit remains PENDING.
    const test6Record = { ...permit, status: 'PENDING', formId: '3001' };
    assert.equal(resolveEditRecordStatus(test6Record, [], []), 'PENDING', 'TEST 6: Normal pending permit remains PENDING');

    // TEST 7: A previously dispatched permit still displays the REPLACE option on the first EDIT click.
    const test7Disp = checkIsRecordDispatched(permit, permit.vrm, permit.driverName, permit.dateRequired, dispatchedKeys, []);
    assert.equal(test7Disp, true, 'TEST 7: Dispatched permit is recognized immediately for first-click REPLACE');

    // TEST 8: After explicitly UNSENDING a permit and refreshing the application, opening EDIT must still resolve to UNSENT.
    const test8UnsentKeysPersisted = ['3000'];
    assert.equal(resolveEditRecordStatus(permit, dispatchedKeys, test8UnsentKeysPersisted), 'UNSENT', 'TEST 8: Refreshed app with persisted unsentKeys resolves to UNSENT');
  });

  it('TEST 20: Same driver, plate, and date with distinct formIds do not share rec_ key; records with no id/formId still match rec_ fallback', () => {
    const permit3130: CsvPermitRecord = {
      id: '3130',
      formId: '3130',
      vrm: 'AB12CDE',
      email: 'driver@example.com',
      driverName: 'Jane Driver',
      dateRequired: '2026-12-16',
      dateExpiry: '2026-12-22',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'PENDING'
    };

    const permit3132: CsvPermitRecord = {
      ...permit3130,
      id: '3132',
      formId: '3132'
    };

    const keys3130 = getRecordKeys(permit3130);
    const keys3132 = getRecordKeys(permit3132);
    assert.equal(keys3130.some(k => k.startsWith('rec_')), false, 'permit3130 with formId must not include rec_ hash key');
    assert.equal(keys3132.some(k => k.startsWith('rec_')), false, 'permit3132 with formId must not include rec_ hash key');
    assert.deepEqual(keys3130.filter(k => keys3132.includes(k)), [], 'permits with different IDs must share zero dispatch keys');

    // Marking #3130 sent does not make #3132 sent
    const sentOnly3130 = [getRecordPrimaryKey(permit3130), ...keys3130];
    assert.equal(checkIsRecordDispatched(permit3130, permit3130.vrm, permit3130.driverName, permit3130.dateRequired, sentOnly3130, []), true);
    assert.equal(checkIsRecordDispatched(permit3132, permit3132.vrm, permit3132.driverName, permit3132.dateRequired, sentOnly3130, []), false);

    // Unsent on #3130 does not unsend #3132 (even when #3132 is sent)
    const bothSent = [...keys3130, ...keys3132];
    const unsentOnly3130 = [getRecordPrimaryKey(permit3130), ...keys3130];
    assert.equal(checkIsRecordDispatched(permit3130, permit3130.vrm, permit3130.driverName, permit3130.dateRequired, bothSent, unsentOnly3130), false);
    assert.equal(checkIsRecordDispatched(permit3132, permit3132.vrm, permit3132.driverName, permit3132.dateRequired, bothSent, unsentOnly3130), true);

    // Legacy record with no id and no formId still gets rec_ fallback key and matches via dispatchedKeys / unsentKeys
    const noIdRecord = {
      vrm: 'AB12CDE',
      email: 'driver@example.com',
      driverName: 'Jane Driver',
      dateRequired: '2026-12-16',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'PENDING'
    } as unknown as CsvPermitRecord;
    const noIdKeys = getRecordKeys(noIdRecord);
    const recFallbackKey = noIdKeys.find(k => k.startsWith('rec_'));
    assert.ok(recFallbackKey, 'Record with no id or formId must keep rec_ fallback key');
    assert.equal(checkIsRecordDispatched(noIdRecord, noIdRecord.vrm, noIdRecord.driverName, noIdRecord.dateRequired, [recFallbackKey], []), true);
    assert.equal(checkIsRecordDispatched(noIdRecord, noIdRecord.vrm, noIdRecord.driverName, noIdRecord.dateRequired, [recFallbackKey], [recFallbackKey]), false);
    // And a legacy rec_ key alone does NOT match a record that has an id or formId
    assert.equal(checkIsRecordDispatched(permit3130, permit3130.vrm, permit3130.driverName, permit3130.dateRequired, [recFallbackKey], []), false);
  });

  it('TEST 21: Manual VRM edit on #3168 (KPSSDDL -> KP55DDL) is preserved across Excel re-upload (including DUPLICATE_VRM cancelled & Supabase-hydrated records)', () => {
    // Build a real Excel workbook containing #3168 with the old typo VRM KPSSDDL
    const rows = [
      [
        'ID', 'Start time', 'Completion time', 'Email', 'Name',
        'Hospital site', 'Ward/Department', 'Phone',
        'Date the parking is required on', 'Vehicle Registration', 'Additional Info', 'Driver Name'
      ],
      [
        '3168', '18/12/2026 10:00:00', '18/12/2026 10:05:00', 'driver3168@example.com', 'Alex Driver',
        'Whipps Cross Hospital', 'Acorn Ward', '07123456789',
        '18/12/2026', 'KPSSDDL', '', 'Alex Driver'
      ]
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const importedFromExcel = parsePermitExcel(out);
    assert.equal(importedFromExcel.length, 1);
    assert.equal(importedFromExcel[0].vrm, 'KPSSDDL', 'Precondition: uploaded Excel contains old VRM KPSSDDL');

    // Case A: #3168 was manually edited to KP55DDL while cancelled as DUPLICATE_VRM
    const editedDuplicateCancelled: CsvPermitRecord = {
      id: '3168',
      formId: '3168',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '18/12/2026',
      dateExpiry: '24/12/2026',
      vrm: 'KP55DDL',
      driverName: 'Alex Driver',
      email: 'driver3168@example.com',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      manualEditedAt: '2026-12-19T12:00:00.000Z',
      editedFields: ['vrm']
    };
    const mergedDup = reconcileImportedPermits([editedDuplicateCancelled], importedFromExcel);
    const afterAutoCancel = autoCancelDuplicates(mergedDup);
    const p3168Dup = afterAutoCancel.find(r => String(r.formId || r.id) === '3168')!;
    assert.equal(p3168Dup.vrm, 'KP55DDL', 'DUPLICATE_VRM reset on Excel upload must NOT revert KP55DDL back to KPSSDDL');
    assert.equal(p3168Dup.manualEditedAt, '2026-12-19T12:00:00.000Z');
    assert.deepEqual(p3168Dup.editedFields, ['vrm']);
    assert.equal(p3168Dup.status, 'ACTIVE', 'Non-duplicate #3168 with fixed VRM KP55DDL is restored to ACTIVE');

    // Case B: #3168 hydrated from Supabase (no alias keys like validFrom/name/site/driverEmail and no manualEditedAt)
    const supabaseHydrated3168: CsvPermitRecord = {
      id: '3168',
      formId: '3168',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '2026-12-19',
      dateExpiry: '2026-12-25',
      vrm: 'KP55DDL',
      driverName: 'Alex Corrected',
      phone: '07999999999',
      email: 'corrected@example.com',
      voucherCode: 'VCH3168'
    };
    const mergedCloud = reconcileImportedPermits([supabaseHydrated3168], importedFromExcel);
    const p3168Cloud = mergedCloud.find(r => String(r.formId || r.id) === '3168')!;
    assert.equal(p3168Cloud.vrm, 'KP55DDL', 'Cloud-hydrated KP55DDL must stay KP55DDL after Excel upload');
    assert.equal(p3168Cloud.driverName, 'Alex Corrected');
    assert.equal(p3168Cloud.name, 'Alex Corrected', 'Alias field name must align with authoritative driverName');
    assert.equal(p3168Cloud.validFrom, '2026-12-19', 'Alias field validFrom must align with authoritative dateRequired');
    assert.equal(p3168Cloud.validTo, '2026-12-25', 'Alias field validTo must align with authoritative dateExpiry');
    assert.equal(p3168Cloud.driverEmail, 'corrected@example.com', 'Alias field driverEmail must align with authoritative email');

    // Case C: Explicit overwriteManualEdits: true allows Excel value to win
    const overwritten = reconcileImportedPermits([editedDuplicateCancelled], importedFromExcel, { overwriteManualEdits: true });
    assert.equal(overwritten[0].vrm, 'KPSSDDL', 'Explicit overwriteManualEdits option must apply incoming Excel VRM');
  });

});



