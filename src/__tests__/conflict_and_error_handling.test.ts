import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  setSupabaseClientOverride,
  VoucherCodeConflictError,
  isVoucherCodeConflictError,
  updatePermitInSupabase,
  syncPermitsToSupabase,
  fetchPermitsFromSupabase,
  fetchVouchersFromSupabase,
  syncVouchersToSupabase,
  syncDispatchedToSupabase,
  type CloudSyncErrorDetail
} from '../lib/supabase';
import { executeReplacementResendTransaction } from '../App';
import type { CsvPermitRecord, ParsedVoucherData } from '../utils/csvParser';
import type { PermitData } from '../types';

function withMockWindowAndConsole<T>(
  fn: (ctx: {
    events: Array<{ type: string; detail?: CloudSyncErrorDetail }>;
    errors: any[][];
  }) => Promise<T>
): Promise<T> {
  const prevWindow = (globalThis as any).window;
  const prevCustomEvent = (globalThis as any).CustomEvent;
  const prevConsoleError = console.error;

  const events: Array<{ type: string; detail?: CloudSyncErrorDetail }> = [];
  const errors: any[][] = [];

  class MockCustomEvent {
    type: string;
    detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  (globalThis as any).CustomEvent = MockCustomEvent;
  (globalThis as any).window = {
    dispatchEvent: (ev: any) => {
      events.push({ type: ev?.type, detail: ev?.detail });
      return true;
    }
  };
  console.error = (...args: any[]) => {
    errors.push(args);
  };

  return fn({ events, errors }).finally(() => {
    console.error = prevConsoleError;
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
  });
}

describe('Duplicate Voucher Conflict (23505) & Error Surfacing Test Suite', () => {
  it('1. updatePermitInSupabase throws VoucherCodeConflictError on 23505 idx_permits_voucher_code_unique and emits sync error event', async () => {
    await withMockWindowAndConsole(async ({ events, errors }) => {
      const mockClient = {
        from: (table: string) => {
          assert.equal(table, 'permits');
          return {
            upsert: async () => ({
              error: {
                code: '23505',
                message: 'duplicate key value violates unique constraint "idx_permits_voucher_code_unique"',
                details: 'Key (voucher_code)=(DUP12345) already exists.'
              }
            })
          };
        }
      };

      setSupabaseClientOverride(mockClient);
      try {
        const permit: CsvPermitRecord = {
          id: '2001',
          formId: '2001',
          hospital: 'Whipps Cross',
          ward: 'Acorn',
          dateRequired: '2026-11-27',
          vrm: 'AB12CDE',
          driverName: 'Jane Doe',
          voucherCode: 'DUP12345'
        };

        await assert.rejects(
          () => updatePermitInSupabase(permit),
          (err: any) => {
            assert.ok(err instanceof VoucherCodeConflictError);
            assert.equal(err.code, '23505');
            assert.equal(err.voucherCode, 'DUP12345');
            assert.match(err.message, /Voucher code DUP12345 was already assigned to another permit/i);
            assert.equal(isVoucherCodeConflictError(err), true);
            return true;
          }
        );

        assert.equal(errors.length > 0, true);
        const syncErrEvent = events.find(e => e.type === 'supabase-sync-error');
        assert.ok(syncErrEvent);
        assert.equal(syncErrEvent!.detail?.isConflict, true);
        assert.equal(syncErrEvent!.detail?.code, '23505');
      } finally {
        setSupabaseClientOverride(null);
      }
    });
  });

  it('2. syncPermitsToSupabase throws VoucherCodeConflictError on 23505 batch conflict', async () => {
    await withMockWindowAndConsole(async ({ events, errors }) => {
      const mockClient = {
        from: () => ({
          upsert: async () => ({
            error: {
              code: '23505',
              message: 'duplicate key value violates unique constraint "idx_permits_voucher_code_unique"'
            }
          })
        })
      };

      setSupabaseClientOverride(mockClient);
      try {
        await assert.rejects(
          () =>
            syncPermitsToSupabase(
              [
                {
                  id: '2002',
                  formId: '2002',
                  hospital: 'Whipps Cross',
                  ward: 'Acorn',
                  dateRequired: '2026-11-27',
                  vrm: 'CD34EFG',
                  driverName: 'John Smith',
                  voucherCode: 'BATCHDUP1'
                }
              ],
              false
            ),
          (err: any) => err instanceof VoucherCodeConflictError
        );

        assert.equal(errors.length > 0, true);
        assert.equal(events.some(e => e.type === 'supabase-sync-error' && e.detail?.isConflict === true), true);
      } finally {
        setSupabaseClientOverride(null);
      }
    });
  });

  it('3. executeReplacementResendTransaction surfaces 23505 warning, aborts send, and refreshes from Supabase', async () => {
    const record: CsvPermitRecord = {
      id: '3001',
      formId: '3001',
      vrm: 'XY99ZZZ',
      driverName: 'Alex Ray',
      email: 'alex@example.com',
      hospital: 'Whipps Cross',
      ward: 'Ward 1',
      dateRequired: '2026-11-27',
      voucherCode: 'OLD_CODE',
      replacementCode: 'CONFLICT_CODE',
      status: 'SENT',
      isDispatched: true
    };

    let vouchersState: ParsedVoucherData[] = [{ code: 'CONFLICT_CODE', status: 'active', isUsed: false }];
    let dbState: CsvPermitRecord[] = [record];
    let sendOneCalled = false;
    let markDispatchedCalled = false;
    let refreshCalled = false;
    let revertedTrackingId: string | null = null;
    let rejectedErr: unknown = null;
    const toasts: Array<{ msg: string; type?: string }> = [];

    const formState: PermitData = {
      id: '3001',
      formId: '3001',
      title: 'Concessions',
      site: 'Whipps Cross',
      name: 'Alex Ray',
      vrm: 'XY99ZZZ',
      validFrom: '2026-11-27',
      validTo: '2026-12-03',
      ward: 'Ward 1',
      qrOverride: '',
      voucherCodesText: 'CONFLICT_CODE',
      replacementCode: 'CONFLICT_CODE',
      phone: '',
      email: 'alex@example.com',
      todayDate: '2026-11-27'
    };

    const ok = await executeReplacementResendTransaction(
      record,
      {
        writePromise: null,
        resolveBlob: () => {},
        rejectBlob: (err) => {
          rejectedErr = err;
        }
      },
      {
        getFormData: () => formState,
        getDatabase: () => dbState,
        getVouchersDatabase: () => vouchersState,
        getCustomVouchers: () => ({ '3001': 'OLD_CODE' }),
        getEmailTracking: () => ({}),
        applyEmailTracking: () => {},
        applyVouchersDatabase: (next) => {
          vouchersState = next;
        },
        applyDatabase: (next) => {
          dbState = next;
        },
        applyCustomVouchers: () => {},
        applyFormData: () => {},
        storageMode: 'cloud',
        isSupabaseConfigured: () => true,
        checkVrmBlocked: async () => false,
        resendEmailApi: async () => ({
          ok: true,
          status: 200,
          voucherCode: 'CONFLICT_CODE',
          trackingId: 'trk_conflict_1'
        }),
        revertEmailApi: async (id) => {
          revertedTrackingId = id;
          return true;
        },
        updatePermitInSupabase: async () => {
          throw new VoucherCodeConflictError('CONFLICT_CODE');
        },
        refreshFromSupabase: async () => {
          refreshCalled = true;
          return true;
        },
        markAsDispatched: async () => {
          markDispatchedCalled = true;
          return true;
        },
        selectRecord: () => {},
        sendOne: async () => {
          sendOneCalled = true;
          return true;
        },
        showToast: (msg, type) => {
          toasts.push({ msg, type });
        }
      }
    );

    assert.equal(ok, false);
    assert.equal(sendOneCalled, false);
    assert.equal(markDispatchedCalled, false);
    assert.equal(refreshCalled, true);
    assert.equal(revertedTrackingId, 'trk_conflict_1');
    assert.equal(vouchersState[0].isUsed, false);
    assert.equal(dbState[0].voucherCode, 'OLD_CODE');
    assert.ok(rejectedErr instanceof VoucherCodeConflictError);
    assert.equal(
      toasts.some((t) => t.type === 'warning' && t.msg.includes('CONFLICT_CODE') && t.msg.includes('already assigned')),
      true
    );
  });

  it('4. Non-conflict Supabase failures log errors, emit supabase-sync-error, and return explicit failure values', async () => {
    await withMockWindowAndConsole(async ({ events, errors }) => {
      const buildFailingChain = (msg: string) => {
        const res = { data: null, error: { code: '500', message: msg } };
        const p: any = Promise.resolve(res);
        p.range = () => buildFailingChain(msg);
        p.order = () => buildFailingChain(msg);
        p.gte = () => buildFailingChain(msg);
        p.in = () => buildFailingChain(msg);
        return p;
      };

      const failingClient = {
        rpc: async () => ({ error: { message: 'rpc failed' } }),
        from: (table: string) => ({
          select: () => buildFailingChain(`${table} select failed`),
          upsert: async () => ({ error: { code: '500', message: `${table} upsert failed` } })
        })
      };

      setSupabaseClientOverride(failingClient);
      try {
        const updateOk = await updatePermitInSupabase({
          id: '4001',
          formId: '4001',
          hospital: 'Whipps Cross',
          ward: 'Acorn',
          dateRequired: '2026-11-27',
          vrm: 'AB12CDE',
          driverName: 'Test'
        });
        assert.equal(updateOk, false);

        const permits = await fetchPermitsFromSupabase();
        assert.equal(permits, null);

        const vouchers = await fetchVouchersFromSupabase();
        assert.equal(vouchers, null);

        const vouchersSyncOk = await syncVouchersToSupabase([{ code: 'V12345', status: 'active', isUsed: false }], false);
        assert.equal(vouchersSyncOk, false);

        const dispatchRes = await syncDispatchedToSupabase('4001', '2026-11-27', 'Tester');
        assert.equal(dispatchRes.success, false);
        assert.match(dispatchRes.error || '', /dispatched_history upsert failed/i);

        assert.equal(errors.length >= 5, true);
        const operations = events.filter(e => e.type === 'supabase-sync-error').map(e => e.detail?.operation);
        assert.ok(operations.includes('updatePermit'));
        assert.ok(operations.includes('fetchPermits'));
        assert.ok(operations.includes('fetchVouchers'));
        assert.ok(operations.includes('syncVouchers'));
        assert.ok(operations.includes('syncDispatched'));
      } finally {
        setSupabaseClientOverride(null);
      }
    });
  });

  it('5. Codebase hygiene: no empty catch blocks, no debug_duplicates, and proper App.tsx cleanup guards', () => {
    const filesToCheck = [
      'src/lib/supabase.ts',
      'src/App.tsx',
      'src/lib/blocklist.ts',
      'src/utils/csvParser.ts',
      'src/components/PermitForm.tsx'
    ];
    const emptyCatchRegex = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;

    for (const relPath of filesToCheck) {
      const content = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      assert.equal(
        emptyCatchRegex.test(content),
        false,
        `${relPath} must not contain empty catch blocks`
      );
    }

    const appContent = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    assert.equal(appContent.includes('debug_duplicates'), false, 'debug_duplicates logging must be removed');
    assert.equal(appContent.includes('alert('), false, 'window.alert calls must not be used');
    assert.equal(appContent.includes('let isCancelled = false;'), true, 'initAndFetch must guard against unmount races');
    assert.equal(appContent.includes('delete (window as any).resetVoucherInventory;'), true, 'window handlers must be cleaned up on unmount');
    assert.equal(appContent.includes('supabase-sync-error'), true, 'App.tsx must subscribe to supabase-sync-error events');
  });
});
