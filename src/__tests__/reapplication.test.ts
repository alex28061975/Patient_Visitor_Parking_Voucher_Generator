import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findOriginalSentPermit, hasReplacementBeenSent } from '../utils/csvParser';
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
  it('detects re-application with same cleaned VRM (spaces/lowercase) and same valid-from date when original is dispatched', () => {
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

  it('returns null when the valid-from date differs even if VRM matches', () => {
    const original = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      status: 'SENT',
      isCancelled: false
    });

    const reapplication = makePermit({
      id: '101',
      formId: '101',
      vrm: 'AB12CDE',
      validFrom: '2026-11-21', // differs
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM'
    });

    const vrmIndex = new Map<string, CsvPermitRecord[]>();
    vrmIndex.set('AB12CDE', [original, reapplication]);

    const found = findOriginalSentPermit(reapplication, vrmIndex, ['100'], [], () => true);
    assert.equal(found, null);
  });

  it('hasReplacementBeenSent detects replacement after original permit is replaced/resent', () => {
    const original = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      replacementCode: 'VCH_NEW_1',
      emailTemplate: 'replacement',
      isResend: true
    });

    assert.equal(hasReplacementBeenSent(original), true);

    const pristineOriginal = makePermit({
      id: '100',
      formId: '100',
      vrm: 'AB12CDE',
      validFrom: '2026-11-20',
      voucherCode: 'VCH_ORIG'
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
});
