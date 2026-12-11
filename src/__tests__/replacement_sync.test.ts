import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  setSupabaseClientOverride,
  updatePermitInSupabase,
  fetchPermitsFromSupabase,
  fetchDispatchedFromSupabase,
  cleanupCorruptedDispatchedKeys,
  deleteReplacementSentFromSupabase,
  syncReplacementSentToSupabase,
  REPLACEMENT_SENT_KEY_PREFIX,
  getReplacementSentDispatchKey
} from '../lib/supabase';
import { markRecordAsDispatched, checkIsRecordDispatched } from '../utils/dispatchUtils';
import {
  hasReplacementBeenSent,
  findOriginalSentPermit,
  getCancelledNoEmailResolution,
  type CsvPermitRecord
} from '../utils/csvParser';
import {
  executeReplacementResendTransaction,
  mergeReplacementTimestampsIntoPermits,
  mergeSyncedReplacementEmailTracking
} from '../App';

interface MockDbOptions {
  missingPermitsColumns?: string[];
  initialPermits?: Record<string, any>[];
  initialDispatched?: Record<string, any>[];
}

function createCrossDeviceMockSupabase(options: MockDbOptions = {}) {
  const missingCols = new Set((options.missingPermitsColumns || []).map((c) => c.toLowerCase()));
  const permitsTable = new Map<string, Record<string, any>>();
  const dispatchedTable = new Map<string, Record<string, any>>();

  for (const row of options.initialPermits || []) {
    permitsTable.set(String(row.id), { ...row });
  }
  for (const row of options.initialDispatched || []) {
    dispatchedTable.set(String(row.key), { ...row });
  }

  const client = {
    rpc: async (fnName: string, params: Record<string, any>) => {
      if (fnName === 'log_dispatch') {
        const key = String(params.p_key || '').trim();
        const existing = dispatchedTable.get(key);
        dispatchedTable.set(key, {
          key,
          dispatch_date: params.p_dispatch_date,
          dispatch_by: params.p_dispatch_by,
          vrm: params.p_vrm ?? existing?.vrm ?? null,
          email: params.p_email ?? existing?.email ?? null
        });
        return { data: true, error: null };
      }
      return { data: null, error: { message: `RPC ${fnName} not found` } };
    },
    from: (table: string) => ({
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        const rows = table === 'permits'
          ? Array.from(permitsTable.values()).map((r) => ({ ...r }))
          : table === 'dispatched_history'
            ? Array.from(dispatchedTable.values()).map((r) => ({ ...r }))
            : [];

        if (opts?.head) {
          return Promise.resolve({ data: null, count: rows.length, error: null });
        }

        const builder: any = {
          range: (from: number, to: number) => {
            const sliced = rows.slice(from, to + 1);
            const result = { data: sliced, error: null };
            return {
              order: () => ({
                gte: async () => result,
                then: (resolve: any) => resolve(result)
              }),
              then: (resolve: any) => resolve(result)
            };
          },
          in: async (col: string, vals: string[]) => {
            const set = new Set(vals.map(String));
            return { data: rows.filter((r) => set.has(String(r[col]))), error: null };
          },
          then: (resolve: any) => resolve({ data: rows, error: null })
        };
        return builder;
      },
      upsert: async (payload: any) => {
        const list = Array.isArray(payload) ? payload : [payload];
        if (table === 'permits') {
          for (const item of list) {
            for (const key of Object.keys(item)) {
              if (missingCols.has(key.toLowerCase())) {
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
            const id = String(item.id);
            const existing = permitsTable.get(id) || {};
            permitsTable.set(id, {
              ...existing,
              ...item,
              created_at: existing.created_at || '2026-12-11T08:00:00.000Z'
            });
          }
          return { data: list, error: null };
        }
        if (table === 'dispatched_history') {
          for (const item of list) {
            const key = String(item.key);
            const existing = dispatchedTable.get(key) || {};
            dispatchedTable.set(key, { ...existing, ...item });
          }
          return { data: list, error: null };
        }
        return { data: list, error: null };
      },
      delete: () => ({
        in: async (col: string, vals: string[]) => {
          const set = new Set(vals.map(String));
          if (table === 'dispatched_history' && col === 'key') {
            for (const k of set) dispatchedTable.delete(k);
          }
          return { data: null, error: null };
        },
        eq: async (col: string, val: string) => {
          if (table === 'dispatched_history' && col === 'key') {
            dispatchedTable.delete(String(val));
          }
          return { data: null, error: null };
        }
      })
    })
  };

  return { client, permitsTable, dispatchedTable };
}

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    }
  };
}

describe('Cross-Device Send Replacement Sync', () => {
  it('syncs replacement sent on Device A to Device B even when permits.replacement_sent_at AND original_voucher_code columns do not exist in Supabase', async () => {
    const mock = createCrossDeviceMockSupabase({
      missingPermitsColumns: ['replacement_sent_at', 'original_voucher_code', 'replacement_code', 'pre_cancel_voucher_code'],
      initialPermits: [
        {
          id: '5001',
          hospital: 'Whipps Cross Hospital',
          ward: 'Acorn Ward',
          date_required: '2026-12-11',
          date_expiry: '2026-12-17',
          vrm: 'AB12CDE',
          driver_name: 'Alice Driver',
          email: 'alice@example.com',
          voucher_code: 'VCH_ORIG_5001',
          start_time: '11/12/2026 08:00:00',
          completion_time: '11/12/2026 08:00:00',
          created_at: '2026-12-11T08:00:00.000Z'
        },
        {
          id: '5002',
          hospital: 'Whipps Cross Hospital',
          ward: 'Acorn Ward',
          date_required: '2026-12-11',
          date_expiry: '2026-12-17',
          vrm: 'AB12CDE',
          driver_name: 'Alice Driver',
          email: 'alice@example.com',
          voucher_code: 'CANCELLED',
          start_time: '11/12/2026 09:00:00',
          completion_time: '11/12/2026 09:00:00',
          cancellation_reason: 'DUPLICATE_VRM',
          created_at: '2026-12-11T09:00:00.000Z'
        }
      ],
      initialDispatched: [
        {
          key: '5001',
          dispatch_date: '2026-12-11',
          dispatch_by: 'Home Laptop User',
          vrm: 'AB12CDE',
          email: 'alice@example.com'
        }
      ]
    });

    setSupabaseClientOverride(mock.client);
    try {
      // Device A sends a replacement for original permit #5001 after re-application #5002
      let deviceADb: CsvPermitRecord[] = (await fetchPermitsFromSupabase({ daysLimit: null }))!;
      const origOnA: CsvPermitRecord = {
        ...deviceADb.find((r) => r.id === '5001')!,
        replacementCode: 'VCH_REP_5001',
        originalVoucherCode: 'VCH_ORIG_5001',
        isResend: true,
        emailTemplate: 'replacement'
      };
      let deviceAEmailTracking: Record<string, any> = {};
      let deviceAVouchers: any[] = [
        { code: 'VCH_ORIG_5001', status: 'used', isUsed: true },
        { code: 'VCH_REP_5001', status: 'active', isUsed: false }
      ];
      let deviceACustom: Record<string, string> = {};
      let deviceAForm: any = { id: '5001', formId: '5001', vrm: 'AB12CDE', replacementCode: 'VCH_REP_5001' };

      const ok = await executeReplacementResendTransaction(origOnA, undefined, {
        getFormData: () => deviceAForm,
        getDatabase: () => deviceADb,
        getVouchersDatabase: () => deviceAVouchers,
        getCustomVouchers: () => deviceACustom,
        getEmailTracking: () => deviceAEmailTracking,
        applyEmailTracking: (next) => { deviceAEmailTracking = next; },
        applyVouchersDatabase: (next) => { deviceAVouchers = next; },
        applyDatabase: (next) => { deviceADb = next; },
        applyCustomVouchers: (next) => { deviceACustom = next; },
        applyFormData: (next) => { deviceAForm = next; },
        storageMode: 'cloud',
        isSupabaseConfigured: () => true,
        checkVrmBlocked: async () => false,
        resendEmailApi: async (payload) => ({
          ok: true,
          status: 200,
          voucherCode: payload.requestedCode,
          trackingId: 'trk_device_a'
        }),
        confirmEmailApi: async () => true,
        revertEmailApi: async () => true,
        updatePermitInSupabase,
        markAsDispatched: async (_vrm, _email, rec) => {
          const res = await markRecordAsDispatched(rec!, 'Home Laptop User');
          return res.success;
        },
        selectRecord: () => {},
        sendOne: async () => true,
        showToast: () => {},
        storage: createMemoryStorage()
      });

      assert.equal(ok, true, 'Device A replacement send transaction must succeed');

      // Verify Supabase permits row updated voucher_code (even without replacement_sent_at/original_voucher_code columns)
      assert.equal(mock.permitsTable.get('5001')?.voucher_code, 'VCH_REP_5001');
      // Verify dispatched_history persisted the dedicated REPLACEMENT_SENT:5001 ISO timestamp row
      const repRow = mock.dispatchedTable.get(`${REPLACEMENT_SENT_KEY_PREFIX}5001`);
      assert.ok(repRow, 'dispatched_history must store REPLACEMENT_SENT:5001');
      assert.ok(Date.parse(repRow.dispatch_date) > Date.parse('2026-12-11T09:00:00Z'), 'Stored replacement timestamp must be a full ISO timestamp after re-application');

      // Cleanup check must NEVER delete REPLACEMENT_SENT:* keys
      const cleanupRes = await cleanupCorruptedDispatchedKeys();
      assert.equal(cleanupRes.count, 0);
      assert.ok(mock.dispatchedTable.has(`${REPLACEMENT_SENT_KEY_PREFIX}5001`));

      // Device B starts completely fresh (empty localStorage, empty emailTracking)
      const [permitsB, dispatchedB] = await Promise.all([
        fetchPermitsFromSupabase({ daysLimit: null }),
        fetchDispatchedFromSupabase()
      ]);
      assert.ok(permitsB && dispatchedB);

      // REPLACEMENT_SENT:* keys must NOT leak into normal dispatchedKeys / dispatchDates / dispatchBy
      assert.equal(dispatchedB.dispatchedKeys.includes(`${REPLACEMENT_SENT_KEY_PREFIX}5001`), false);
      assert.equal(dispatchedB.dispatchDates[`${REPLACEMENT_SENT_KEY_PREFIX}5001`], undefined);
      assert.deepEqual(dispatchedB.dispatchedKeys, ['5001']);
      assert.ok(dispatchedB.replacementSentAtByKey['5001'], 'fetchDispatchedFromSupabase must surface replacementSentAtByKey["5001"]');

      // Hydrate permits + emailTracking on Device B exactly as refreshDatabase does
      const hydratedPermitsB = mergeReplacementTimestampsIntoPermits(permitsB, dispatchedB.replacementSentAtByKey);
      const hydratedTrackingB = mergeSyncedReplacementEmailTracking({}, hydratedPermitsB, dispatchedB.replacementSentAtByKey);

      const origOnB = hydratedPermitsB.find((r) => r.id === '5001')!;
      const reappOnB = {
        ...hydratedPermitsB.find((r) => r.id === '5002')!,
        status: 'CANCELLED',
        isCancelled: true,
        cancellationReason: 'DUPLICATE_VRM'
      };

      assert.ok(origOnB.replacementSentAt, 'Device B must hydrate replacementSentAt onto original permit #5001');
      assert.equal(hydratedTrackingB['5001']?.status, 'SENT');
      assert.equal(hydratedTrackingB['5001']?.sentAt, origOnB.replacementSentAt);

      const isDispatchedB = (rec: CsvPermitRecord) =>
        checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedB.dispatchedKeys, []);
      const foundOrig = findOriginalSentPermit(reappOnB, [origOnB, reappOnB], dispatchedB.dispatchedKeys, [], isDispatchedB);
      assert.equal(foundOrig?.id, '5001');

      // Critical assertion: Device B (even with EMPTY local emailTracking!) sees replacement as ALREADY SENT
      assert.equal(
        hasReplacementBeenSent(origOnB, reappOnB, {}),
        true,
        'Device B must recognize replacement as sent via synced replacementSentAt even with empty local emailTracking'
      );
      const resolutionB = getCancelledNoEmailResolution(
        reappOnB,
        [origOnB, reappOnB],
        dispatchedB.dispatchedKeys,
        [],
        isDispatchedB,
        true,
        hydratedTrackingB
      );
      assert.equal(resolutionB?.reason, 'replacement_sent', 'Device B must resolve #5002 as REPLACED instead of showing amber Send replacement');
    } finally {
      setSupabaseClientOverride(null);
    }
  });

  it('preserves strict timestamp ordering across devices when a second re-application arrives AFTER the synced replacement', async () => {
    const mock = createCrossDeviceMockSupabase({
      initialPermits: [
        {
          id: '6001',
          hospital: 'Whipps Cross Hospital',
          ward: 'Acorn Ward',
          date_required: '2026-12-11',
          date_expiry: '2026-12-17',
          vrm: 'XY99ZZZ',
          driver_name: 'Bob Driver',
          email: 'bob@example.com',
          voucher_code: 'VCH_REP_1',
          original_voucher_code: 'VCH_ORIG_6001',
          replacement_sent_at: '2026-12-11T10:30:00.000Z',
          start_time: '11/12/2026 08:00:00',
          completion_time: '11/12/2026 08:00:00',
          created_at: '2026-12-11T08:00:00.000Z'
        },
        {
          id: '6002',
          hospital: 'Whipps Cross Hospital',
          ward: 'Acorn Ward',
          date_required: '2026-12-11',
          date_expiry: '2026-12-17',
          vrm: 'XY99ZZZ',
          driver_name: 'Bob Driver',
          email: 'bob@example.com',
          voucher_code: 'CANCELLED',
          start_time: '11/12/2026 10:00:00',
          completion_time: '11/12/2026 10:00:00',
          cancellation_reason: 'DUPLICATE_VRM',
          created_at: '2026-12-11T10:00:00.000Z'
        },
        {
          id: '6003',
          hospital: 'Whipps Cross Hospital',
          ward: 'Acorn Ward',
          date_required: '2026-12-11',
          date_expiry: '2026-12-17',
          vrm: 'XY99ZZZ',
          driver_name: 'Bob Driver',
          email: 'bob@example.com',
          voucher_code: 'CANCELLED',
          start_time: '11/12/2026 12:00:00',
          completion_time: '11/12/2026 12:00:00',
          cancellation_reason: 'DUPLICATE_VRM',
          created_at: '2026-12-11T12:00:00.000Z'
        }
      ],
      initialDispatched: [
        { key: '6001', dispatch_date: '2026-12-11', dispatch_by: 'User A', vrm: 'XY99ZZZ', email: 'bob@example.com' },
        { key: getReplacementSentDispatchKey('6001'), dispatch_date: '2026-12-11T10:30:00.000Z', dispatch_by: 'User A', vrm: 'XY99ZZZ', email: 'bob@example.com' }
      ]
    });

    setSupabaseClientOverride(mock.client);
    try {
      // Device B refreshes after replacement #1 (10:30Z):
      // #6002 (10:00Z) -> REPLACED; #6003 (12:00Z) -> STILL NEEDS REPLACEMENT
      const [permits1, dispatched1] = await Promise.all([
        fetchPermitsFromSupabase({ daysLimit: null }),
        fetchDispatchedFromSupabase()
      ]);
      const hydrated1 = mergeReplacementTimestampsIntoPermits(permits1!, dispatched1!.replacementSentAtByKey);
      const orig1 = hydrated1.find((r) => r.id === '6001')!;
      const reapp1 = hydrated1.find((r) => r.id === '6002')!;
      const reapp2 = hydrated1.find((r) => r.id === '6003')!;

      assert.equal(hasReplacementBeenSent(orig1, reapp1, {}), true, 'Re-app #6002 (10:00) is covered by replacement #1 (10:30)');
      assert.equal(hasReplacementBeenSent(orig1, reapp2, {}), false, 'Re-app #6003 (12:00) must NOT be marked REPLACED by earlier replacement #1 (10:30)');

      // Device A sends replacement #2 at 12:30Z -> updates REPLACEMENT_SENT:6001 in dispatched_history
      const rep2Res = await syncReplacementSentToSupabase(orig1, '2026-12-11T12:30:00.000Z', 'User A');
      assert.equal(rep2Res.success, true);

      // Device B refreshes -> picks the newer 12:30Z timestamp over older 10:30Z permits.replacement_sent_at
      const [permits2, dispatched2] = await Promise.all([
        fetchPermitsFromSupabase({ daysLimit: null }),
        fetchDispatchedFromSupabase()
      ]);
      const hydrated2 = mergeReplacementTimestampsIntoPermits(permits2!, dispatched2!.replacementSentAtByKey);
      const orig2 = hydrated2.find((r) => r.id === '6001')!;

      assert.equal(orig2.replacementSentAt, '2026-12-11T12:30:00.000Z', 'Hydration must choose the latest valid replacement timestamp');
      assert.equal(hasReplacementBeenSent(orig2, reapp2, {}), true, 'Re-app #6003 (12:00) becomes REPLACED on Device B once replacement #2 (12:30) syncs');

      // Deleting replacement marker (e.g. rollback) + pruning synced emailTracking clears remote cache cleanly
      const trackingBeforeRollback = mergeSyncedReplacementEmailTracking({}, hydrated2, dispatched2!.replacementSentAtByKey);
      assert.equal(trackingBeforeRollback['6001']?.trackingId, 'supabase_sync');

      await deleteReplacementSentFromSupabase(orig2);
      const dispatchedAfterRollback = await fetchDispatchedFromSupabase();
      assert.equal(dispatchedAfterRollback!.replacementSentAtByKey['6001'], undefined);

      const permitsWithoutRep = hydrated2.map((p) => (p.id === '6001' ? { ...p, replacementSentAt: undefined } : p));
      const trackingAfterRollback = mergeSyncedReplacementEmailTracking(
        trackingBeforeRollback,
        permitsWithoutRep,
        dispatchedAfterRollback!.replacementSentAtByKey,
        true
      );
      assert.equal(trackingAfterRollback['6001'], undefined, 'Cloud-synced emailTracking entry must be pruned when rolled back in Supabase');
    } finally {
      setSupabaseClientOverride(null);
    }
  });
});
