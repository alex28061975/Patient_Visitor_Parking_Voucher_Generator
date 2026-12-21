import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  type CsvPermitRecord,
  isSamePermitReapplicationWindow,
  findOriginalSentPermit,
  findSupersedingDuplicateCandidate,
  findAutoNoEmailDuplicatesForSentPermit,
  getCancelledNoEmailResolution
} from '../utils/csvParser';
import { autoCancelDuplicates } from '../App';
import { buildReplacementRecord } from '../utils/dispatchUtils';
import {
  resolveCancellationDetails,
  getCancellationEmailContent,
  getReplacementEmailContent
} from '../utils/emailTemplateUtils';

function makePermit(overrides: Partial<CsvPermitRecord> & { id: string; vrm: string }): CsvPermitRecord {
  const { id, vrm, ...rest } = overrides;
  return {
    id,
    formId: id,
    vrm,
    driverName: 'FM06 Driver',
    email: 'fm06@example.com',
    hospital: 'Royal London',
    ward: 'Ward 1',
    dateRequired: '19/12/2026',
    validFrom: '19/12/2026',
    dateExpiry: '25/12/2026',
    validTo: '25/12/2026',
    startTime: '19/12/2026 09:00:00',
    voucherCode: 'VCH_ORIG',
    status: 'PENDING',
    ...rest
  } as CsvPermitRecord;
}

describe('FM06MWF Day-After Replacement Window Alignment (fm06mwf_replacement_window.test.ts)', () => {
  it('shared UTC calendar-date rule matches same-window and day-after (+1d) requests, rejects >= +2d extending, multi-day extending, and boundary starts', () => {
    const existing = { fromISO: '2026-12-19', toISO: '2026-12-25' };

    // Same window & non-extending
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-19', toISO: '2026-12-25' }), true);
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-20', toISO: '2026-12-25' }), true);
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-18', toISO: '2026-12-24' }), true);

    // Day-after rolling 7-day request (FM06MWF: 19/12-25/12 vs 20/12-26/12)
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-20', toISO: '2026-12-26' }), true);

    // Day-after but extending > 1 day past existing Valid To -> rejected
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-20', toISO: '2026-12-30' }), false);

    // >= 2 days after existing Valid From and extending past existing Valid To -> rejected
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-21', toISO: '2026-12-27' }), false);
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-23', toISO: '2026-12-29' }), false);

    // Starting ON or AFTER existing Valid To -> rejected
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-25', toISO: '2026-12-31' }), false);
    assert.equal(isSamePermitReapplicationWindow(existing, { fromISO: '2026-12-26', toISO: '2027-01-01' }), false);

    // DST transition stability (UTC calendar days, not local ms)
    assert.equal(
      isSamePermitReapplicationWindow(
        { fromISO: '2026-03-29', toISO: '2026-04-04' },
        { fromISO: '2026-03-30', toISO: '2026-04-05' }
      ),
      true,
      'UK spring-forward +1 calendar day must match'
    );
    assert.equal(
      isSamePermitReapplicationWindow(
        { fromISO: '2026-03-29', toISO: '2026-04-04' },
        { fromISO: '2026-03-31', toISO: '2026-04-06' }
      ),
      false,
      'UK spring-forward +2 calendar days must not match'
    );
    assert.equal(
      isSamePermitReapplicationWindow(
        { fromISO: '2026-10-25', toISO: '2026-10-31' },
        { fromISO: '2026-10-26', toISO: '2026-11-01' }
      ),
      true,
      'UK fall-back +1 calendar day must match'
    );
    assert.equal(
      isSamePermitReapplicationWindow(
        { fromISO: '2026-10-25', toISO: '2026-10-31' },
        { fromISO: '2026-10-27', toISO: '2026-11-02' }
      ),
      false,
      'UK fall-back +2 calendar days must not match'
    );
  });

  it('FM06MWF day-after request (19/12-25/12 vs 20/12-26/12) matches both replacement and auto no-email matchers, keeps existing Valid To, and creates no duplicate active permit', () => {
    const existingSent = makePermit({
      id: '4100',
      vrm: 'FM06MWF',
      startTime: '19/12/2026 09:00:00',
      dispatchedAt: '19/12/2026 10:00:00',
      validFrom: '19/12/2026',
      dateRequired: '19/12/2026',
      validTo: '25/12/2026',
      dateExpiry: '25/12/2026',
      voucherCode: 'VCH_4100',
      status: 'SENT',
      isDispatched: true
    });
    const dayAfterDup = makePermit({
      id: '4101',
      vrm: 'FM06MWF',
      startTime: '20/12/2026 09:15:00',
      validFrom: '20/12/2026',
      dateRequired: '20/12/2026',
      validTo: '26/12/2026',
      dateExpiry: '26/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const db = [existingSent, dayAfterDup];
    const dispKeys = ['4100', 'form_4100', 'id_4100'];

    // 1. Replacement matcher matches existing sent permit
    const origMatch = findOriginalSentPermit(dayAfterDup, db, dispKeys, []);
    assert.deepEqual(origMatch, existingSent);

    // 2. Replacement record & email keep the EXISTING window (19/12/2026 - 25/12/2026), never extending to 26/12/2026
    const replacementRec = buildReplacementRecord(origMatch, 'VCH_4100_REP');
    assert.equal(replacementRec.validFrom, '19/12/2026');
    assert.equal(replacementRec.dateRequired, '19/12/2026');
    assert.equal(replacementRec.validTo, '25/12/2026');
    assert.equal(replacementRec.dateExpiry, '25/12/2026');
    const replacementEmail = getReplacementEmailContent({
      vrm: replacementRec.vrm,
      driverName: replacementRec.driverName,
      validFrom: replacementRec.validFrom,
      validTo: replacementRec.validTo,
      dateRequired: replacementRec.dateRequired
    });
    assert.ok(replacementEmail.plainText.includes('from 19/12/2026 to 25/12/2026'));
    assert.ok(!replacementEmail.plainText.includes('26/12/2026'));

    // 3. Auto-cancel never creates a duplicate active permit
    const reEvaluated = autoCancelDuplicates([
      { ...existingSent, status: 'ACTIVE', isCancelled: false, cancellationReason: undefined },
      { ...dayAfterDup, status: 'ACTIVE', isCancelled: false, cancellationReason: undefined }
    ]);
    assert.equal(reEvaluated.filter(r => r.status === 'ACTIVE').length, 1);
    assert.equal(reEvaluated.find(r => r.id === '4101')?.status, 'CANCELLED');
    assert.equal(reEvaluated.find(r => r.id === '4101')?.cancellationReason, 'DUPLICATE_VRM');

    // 4. Automatic no-email matcher uses the exact same rule when the original is sent AFTER the day-after dup was submitted
    const unsentOrig = { ...existingSent, status: 'PENDING', isDispatched: false, dispatchedAt: undefined };
    const sendTs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const autoNoEmail = findAutoNoEmailDuplicatesForSentPermit(
      unsentOrig,
      [unsentOrig, dayAfterDup],
      [],
      [],
      () => false,
      sendTs,
      false
    );
    assert.deepEqual(autoNoEmail.map(r => r.id), ['4101']);
  });

  it('FM06MWF >= 2 days after Valid From (21/12-27/12 vs 19/12-25/12) stays on duplicate-cancellation notice (valid until 25/12/2026, renew from 26/12/2026)', () => {
    const existingSent = makePermit({
      id: '4200',
      vrm: 'FM06MWF',
      startTime: '19/12/2026 09:00:00',
      dispatchedAt: '19/12/2026 10:00:00',
      validFrom: '19/12/2026',
      dateRequired: '19/12/2026',
      validTo: '25/12/2026',
      dateExpiry: '25/12/2026',
      voucherCode: 'VCH_4200',
      status: 'SENT',
      isDispatched: true
    });
    const twoDaysAfterDup = makePermit({
      id: '4201',
      vrm: 'FM06MWF',
      startTime: '21/12/2026 09:15:00',
      validFrom: '21/12/2026',
      dateRequired: '21/12/2026',
      validTo: '27/12/2026',
      dateExpiry: '27/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const db = [existingSent, twoDaysAfterDup];
    const dispKeys = ['4200', 'form_4200', 'id_4200'];

    assert.equal(findOriginalSentPermit(twoDaysAfterDup, db, dispKeys, []), null);
    assert.equal(getCancelledNoEmailResolution(twoDaysAfterDup, db, dispKeys, []), null);

    const unsentOrig = { ...existingSent, status: 'PENDING', isDispatched: false, dispatchedAt: undefined };
    const sendTs = Date.UTC(2026, 11, 21, 12, 0, 0);
    assert.deepEqual(
      findAutoNoEmailDuplicatesForSentPermit(
        unsentOrig,
        [unsentOrig, twoDaysAfterDup],
        [],
        [],
        () => false,
        sendTs,
        false
      ),
      []
    );

    const cancelDetails = resolveCancellationDetails(twoDaysAfterDup, db, '21/12/2026');
    assert.equal(cancelDetails.reason, 'duplicate');
    assert.equal(cancelDetails.currentExpiryDate, '25/12/2026');
    assert.equal(cancelDetails.earliestRenewalDate, '26/12/2026');

    const cancelEmail = getCancellationEmailContent({
      vrm: twoDaysAfterDup.vrm,
      driverName: twoDaysAfterDup.driverName,
      validFrom: twoDaysAfterDup.validFrom,
      submissionDate: '21/12/2026',
      todayDate: '21/12/2026',
      dateRequired: twoDaysAfterDup.dateRequired,
      reason: cancelDetails.reason,
      cancellationReason: twoDaysAfterDup.cancellationReason,
      currentExpiryDate: cancelDetails.currentExpiryDate,
      earliestRenewalDate: cancelDetails.earliestRenewalDate
    });
    assert.ok(cancelEmail.plainText.includes('25/12/2026'), 'Cancellation notice must cite valid until 25/12/2026');
    assert.ok(cancelEmail.plainText.includes('26/12/2026'), 'Cancellation notice must cite renew from 26/12/2026');
  });

  it('multiple duplicate CANCELLED rows (#3196 and #3197 against SENT #3191) elect only latest #3197 for Send Replacement, keep #3196 on no-email path, promote #3196 on fallback, and exclude non-eligible siblings', () => {
    const orig3191 = makePermit({
      id: '3191',
      vrm: 'FM06MWF',
      startTime: '19/12/2026 09:00:00',
      dispatchedAt: '19/12/2026 10:00:00',
      validFrom: '19/12/2026',
      dateRequired: '19/12/2026',
      validTo: '25/12/2026',
      dateExpiry: '25/12/2026',
      voucherCode: 'VCH_3191',
      status: 'SENT',
      isDispatched: true
    });
    const dup3196 = makePermit({
      id: '3196',
      vrm: 'FM06MWF',
      startTime: '19/12/2026 11:00:00',
      validFrom: '19/12/2026',
      dateRequired: '19/12/2026',
      validTo: '25/12/2026',
      dateExpiry: '25/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });
    const dup3197 = makePermit({
      id: '3197',
      vrm: 'FM06MWF',
      startTime: '20/12/2026 09:15:00',
      validFrom: '20/12/2026',
      dateRequired: '20/12/2026',
      validTo: '26/12/2026',
      dateExpiry: '26/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const db = [orig3191, dup3196, dup3197];
    const dispKeys = ['3191', 'form_3191', 'id_3191'];

    // 1. Only latest #3197 is elected primary candidate for SENT #3191
    assert.deepEqual(findOriginalSentPermit(dup3197, db, dispKeys, []), orig3191);
    assert.equal(getCancelledNoEmailResolution(dup3197, db, dispKeys, []), null);
    assert.equal(findSupersedingDuplicateCandidate(dup3197, orig3191, db, dispKeys), null);

    // 2. Sibling #3196 does NOT get Send Replacement and instead stays on no-email path
    assert.equal(findOriginalSentPermit(dup3196, db, dispKeys, []), null);
    assert.deepEqual(findSupersedingDuplicateCandidate(dup3196, orig3191, db, dispKeys), dup3197);
    const res3196 = getCancelledNoEmailResolution(dup3196, db, dispKeys, []);
    assert.equal(res3196?.reason, 'superseded_by_newer_duplicate');
    assert.deepEqual(res3196?.relatedPermit, dup3197);
    assert.ok(res3196?.tooltip.includes('#3197') && res3196?.tooltip.includes('#3191'));

    // 3. Fallback: if #3197 is manually resolved with noEmailResolvedAt, #3196 becomes primary
    const dup3197Resolved = { ...dup3197, noEmailResolvedAt: '2026-12-20T10:00:00.000Z' };
    const dbFallback = [orig3191, dup3196, dup3197Resolved];
    assert.deepEqual(findOriginalSentPermit(dup3196, dbFallback, dispKeys, []), orig3191);
    assert.equal(getCancelledNoEmailResolution(dup3196, dbFallback, dispKeys, []), null);

    // 4. Non-eligible MANUAL cancelled sibling #3198 never suppresses #3197
    const manual3198 = makePermit({
      id: '3198',
      vrm: 'FM06MWF',
      startTime: '20/12/2026 11:00:00',
      validFrom: '20/12/2026',
      dateRequired: '20/12/2026',
      validTo: '26/12/2026',
      dateExpiry: '26/12/2026',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    });
    assert.deepEqual(findOriginalSentPermit(dup3197, [orig3191, dup3196, dup3197, manual3198], dispKeys, []), orig3191);

    // 5. After replacement is sent on #3191, both #3196 and #3197 resolve to replacement_sent
    const orig3191Replaced = {
      ...orig3191,
      replacementCode: 'VCH_3191_REP',
      replacementSentAt: '2026-12-20T12:00:00.000Z'
    };
    const dbReplaced = [orig3191Replaced, dup3196, dup3197];
    assert.equal(getCancelledNoEmailResolution(dup3196, dbReplaced, dispKeys, [])?.reason, 'replacement_sent');
    assert.equal(getCancelledNoEmailResolution(dup3197, dbReplaced, dispKeys, [])?.reason, 'replacement_sent');
  });
});
