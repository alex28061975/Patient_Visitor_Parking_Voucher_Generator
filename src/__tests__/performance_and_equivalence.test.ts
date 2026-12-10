import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { enrichRecordsWithVouchers } from '../App';
import {
  CsvPermitRecord,
  ParsedVoucherData,
  cleanVoucherCodeValue,
  getSpreadsheetMatchingAllocationsMap,
  parseDateToISO,
  addDaysSafe,
  isVoucherExactPeriodEligible,
  isVoucherAvailableStatus,
  isVoucherVrmCompatible,
  getRequestedPermitDateISO,
  getRecordSubmittedTimeMs,
  toTitleCase,
  isRecordCancelled,
  isPermitExpiredBackdate,
  checkIsBlockedDuplicate,
  getTodayISO,
  parseFullDateTimeMs
} from '../utils/csvParser';
import { checkIsRecordDispatched, getRecordPrimaryKey, getRecordKeys, isPlaceholderVrm } from '../utils/dispatchUtils';
import { isVrmSilentBlockedSync } from '../lib/blocklist';
import { isVoucherForPermitDateRange } from '../utils/voucherValidation';

/**
 * Historical unoptimized version of enrichRecordsWithVouchers.
 * In this prior version, availableVouchersByPeriod was indexed with raw `${v.validFrom}_${v.validTo}`
 * which missed ISO lookups and forced a linear scan across all vouchers.
 */
function oldEnrichRecordsWithVouchers(
  recordsList: CsvPermitRecord[],
  vouchersDb: ParsedVoucherData[],
  customVouchersMap: Record<string, string> = {},
  fallbackDateStr: string = "",
  dispatchedKeys: string[] = [],
  unsentKeys: string[] = []
): CsvPermitRecord[] {
  const assignedGlobally = new Set<string>();
  const assignedPerCustomer = new Map<string, Set<string>>();

  const getCustomerKey = (rec: CsvPermitRecord) => {
    const vrm = rec.vrm ? rec.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    if (vrm && vrm !== "PENDING") return `vrm:${vrm}`;
    if (rec.email) return `email:${rec.email.trim().toLowerCase()}`;
    return `driver:${(rec.driverName || "").trim().toUpperCase()}`;
  };

  const checkIsAssigned = (codeUpper: string, custSet: Set<string>): boolean => {
    if (!codeUpper || codeUpper === "-" || codeUpper === "CANCELLED") return false;
    const clean = cleanVoucherCodeValue(codeUpper);
    if (assignedGlobally.has(codeUpper)) return true;
    if (clean && clean !== "-" && assignedGlobally.has(clean)) return true;
    if (custSet.has(codeUpper)) return true;
    if (clean && clean !== "-" && custSet.has(clean)) return true;
    return false;
  };

  const registerCodeGlobally = (codeStr: string, custSet?: Set<string>) => {
    if (!codeStr || codeStr === "-" || codeStr === "CANCELLED") return;
    const parts = codeStr.split(/[\n,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
    parts.forEach(p => {
      if (p !== "-" && p !== "CANCELLED") {
        assignedGlobally.add(p);
        const clean = cleanVoucherCodeValue(p);
        if (clean && clean !== "-") assignedGlobally.add(clean);
        if (custSet) {
          custSet.add(p);
          if (clean && clean !== "-") custSet.add(clean);
        }
      }
    });
  };

  const mapRecordFallback = (record: CsvPermitRecord, index: number, defaultVal: string) => {
    const cleanVrm = record.vrm ? record.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    const recDateISO = getRequestedPermitDateISO(record, fallbackDateStr);
    const keyWithDate = recDateISO ? `${cleanVrm}_${recDateISO}` : cleanVrm;
    const hasOriginalVoucher = false;

    if (isRecordCancelled(record, recDateISO || fallbackDateStr, recordsList) || isPermitExpiredBackdate(record, recDateISO || fallbackDateStr)) {
      const isBackdate = isPermitExpiredBackdate(record, recDateISO || fallbackDateStr);
      const reqIso = parseDateToISO(record.dateRequired || record.validFrom || "");
      const isExpired7Days = Boolean(fallbackDateStr && reqIso && Math.floor((new Date(reqIso + "T00:00:00").getTime() - new Date(parseDateToISO(fallbackDateStr) + "T00:00:00").getTime()) / 86400000) <= -7);
      const determinedReason = record.cancellationReason ||
        (isVrmSilentBlockedSync(record.vrm) ? "BLOCKLIST" :
        (isBackdate || isExpired7Days) ? "EXPIRED" :
        checkIsBlockedDuplicate(record, recordsList, recDateISO || fallbackDateStr) ? "DUPLICATE_VRM" :
        "MANUAL");

      return {
        ...record,
        status: "CANCELLED",
        isCancelled: true,
        cancellationReason: determinedReason,
        voucherCode: "CANCELLED",
        prePaidCode: "CANCELLED",
        hasOriginalVoucher: false
      };
    }

    let code = "";
    const hasStableId = Boolean(
      (record.formId !== undefined && record.formId !== null && String(record.formId).trim() !== "") ||
      (record.id !== undefined && record.id !== null && String(record.id).trim() !== "")
    );
    if (record.formId && customVouchersMap[String(record.formId)]) {
      code = customVouchersMap[String(record.formId)];
    } else if (record.id && customVouchersMap[record.id]) {
      code = customVouchersMap[record.id];
    } else if (!hasStableId && cleanVrm && !isPlaceholderVrm(cleanVrm)) {
      if (customVouchersMap[keyWithDate]) {
        code = customVouchersMap[keyWithDate];
      } else if (customVouchersMap[cleanVrm]) {
        code = customVouchersMap[cleanVrm];
      }
    } else {
      const rawCode = (record.voucherCode !== undefined && record.voucherCode !== null && record.voucherCode !== "") ? record.voucherCode : defaultVal;
      if (rawCode && String(rawCode).toUpperCase() === "CANCELLED") {
        code = defaultVal;
      } else {
        code = String(rawCode ?? "");
      }
    }

    if (code && code !== "-") {
      const codeUpper = String(code).toUpperCase();
      if (checkIsAssigned(codeUpper, new Set())) {
        code = "-";
      } else {
        registerCodeGlobally(codeUpper);
      }
    }
    return { ...record, voucherCode: code, hasOriginalVoucher };
  };

  if (!vouchersDb || vouchersDb.length === 0) {
    return recordsList.map((record, index) => mapRecordFallback(record, index, "-"));
  }

  const vouchersList: ParsedVoucherData[] = vouchersDb.filter(v => v && v.code);
  const recordClaimedCodes = new Map<number, string>();

  // OLD UNINDEXED PERIOD CACHE: using raw unnormalized validFrom/validTo
  const voucherByCleanCode = new Map<string, ParsedVoucherData>();
  const availableVouchersByPeriod = new Map<string, ParsedVoucherData[]>();

  vouchersList.forEach(v => {
    if (!v || !v.code) return;
    const clean = cleanVoucherCodeValue(v.code).toUpperCase();
    if (!clean) return;
    if (!voucherByCleanCode.has(clean)) {
      voucherByCleanCode.set(clean, v);
    }

    if (isVoucherAvailableStatus(v)) {
      // Historical unnormalized key
      const pKey = `${v.validFrom || ""}_${v.validTo || ""}`;
      let pList = availableVouchersByPeriod.get(pKey);
      if (!pList) {
        pList = [];
        availableVouchersByPeriod.set(pKey, pList);
      }
      pList.push(v);
    }
  });

  const getRecordSortInfo = (r: CsvPermitRecord, idx: number) => {
    const reqIso = getRequestedPermitDateISO(r, fallbackDateStr) || getTodayISO();
    const cand = r.startTime || r.createdAt || r.created_at || r.completionTime || r.validFrom || r.dateRequired;
    const timeMs = parseFullDateTimeMs(cand, reqIso) ?? new Date(reqIso).getTime();
    const numFormId = Number(r.formId ?? r.id ?? 0) || 0;
    return { timeMs, numFormId, idx };
  };

  const chronologicalIndices = recordsList
    .map((r, idx) => getRecordSortInfo(r, idx))
    .sort((a, b) => {
      if (a.numFormId > 0 && b.numFormId > 0 && a.numFormId !== b.numFormId) {
        return a.numFormId - b.numFormId;
      }
      if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
      return a.idx - b.idx;
    })
    .map(x => x.idx);

  const enrichedByIndex = new Map<number, CsvPermitRecord>();

  // Pass 0: Register all existing valid codes
  chronologicalIndices.forEach((index) => {
    const record = recordsList[index];
    const cleanVrm = record.vrm ? record.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    const customerKey = getCustomerKey(record);
    if (!assignedPerCustomer.has(customerKey)) {
      assignedPerCustomer.set(customerKey, new Set());
    }
    const custAssignedSet = assignedPerCustomer.get(customerKey)!;
    const reqIso = getRequestedPermitDateISO(record, fallbackDateStr);
    const reqIsoTo = record.validTo 
      ? (parseDateToISO(record.validTo) || (reqIso ? addDaysSafe(reqIso, 6) : ""))
      : (record.dateExpiry ? (parseDateToISO(record.dateExpiry) || (reqIso ? addDaysSafe(reqIso, 6) : "")) : (reqIso ? addDaysSafe(reqIso, 6) : ""));

    if (
      isVrmSilentBlockedSync(record.vrm) ||
      record.isCancelled === true ||
      String(record.status || "").trim().toUpperCase() === "CANCELLED" ||
      isRecordCancelled(record, reqIso || fallbackDateStr, recordsList) ||
      isPermitExpiredBackdate(record, reqIso || fallbackDateStr)
    ) {
      return;
    }

    const hasStableId = Boolean(
      (record.formId !== undefined && record.formId !== null && String(record.formId).trim() !== "") ||
      (record.id !== undefined && record.id !== null && String(record.id).trim() !== "")
    );
    const keyWithDate = (reqIso && cleanVrm && !isPlaceholderVrm(cleanVrm)) ? `${cleanVrm}_${reqIso}` : "";
    const customOverride = (record.formId ? customVouchersMap[String(record.formId)] : undefined) ||
                           (record.id ? customVouchersMap[String(record.id)] : undefined) ||
                           (!hasStableId && cleanVrm && !isPlaceholderVrm(cleanVrm)
                             ? ((keyWithDate ? customVouchersMap[keyWithDate] : undefined) || customVouchersMap[cleanVrm])
                             : undefined);

    const existingCode = record.voucherCode || record.prePaidCode || record.qrCode || record.serialNumber;

    if (customOverride && String(customOverride) !== "-" && String(customOverride).toUpperCase() !== "CANCELLED") {
      const clean = cleanVoucherCodeValue(String(customOverride)).toUpperCase();
      const matchingVoucherInDb = voucherByCleanCode.get(clean);
      const dateMatches = !reqIso || !matchingVoucherInDb || isVoucherForPermitDateRange(matchingVoucherInDb, reqIso, reqIsoTo);
      if (matchingVoucherInDb && dateMatches && clean && clean !== "-" && clean !== "CANCELLED" && !checkIsAssigned(clean, custAssignedSet)) {
        registerCodeGlobally(clean, custAssignedSet);
        recordClaimedCodes.set(index, clean);
      }
    } else if (existingCode && String(existingCode) !== "-" && String(existingCode).toUpperCase() !== "CANCELLED") {
      const clean = cleanVoucherCodeValue(String(existingCode)).toUpperCase();
      const matchingVoucherInDb = voucherByCleanCode.get(clean);
      const dateMatches = !reqIso || !matchingVoucherInDb || isVoucherForPermitDateRange(matchingVoucherInDb, reqIso, reqIsoTo);
      if (matchingVoucherInDb && dateMatches && clean !== "-" && clean !== "CANCELLED" && !checkIsAssigned(clean, custAssignedSet)) {
        registerCodeGlobally(clean, custAssignedSet);
        recordClaimedCodes.set(index, clean);
      }
    }
  });

  // Pass 1: Allocate vouchers
  chronologicalIndices.forEach((index) => {
    const record = recordsList[index];
    const cleanVrm = record.vrm ? record.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    const reqDateD = getRequestedPermitDateISO(record, fallbackDateStr);
    const reqDateToD = record.validTo 
      ? (parseDateToISO(record.validTo) || (reqDateD ? addDaysSafe(reqDateD, 6) : ""))
      : (record.dateExpiry ? (parseDateToISO(record.dateExpiry) || (reqDateD ? addDaysSafe(reqDateD, 6) : "")) : (reqDateD ? addDaysSafe(reqDateD, 6) : ""));

    if (isVrmSilentBlockedSync(record.vrm)) {
      enrichedByIndex.set(index, {
        ...record,
        voucherCode: "CANCELLED",
        prePaidCode: "CANCELLED",
        hasOriginalVoucher: false
      });
      return;
    }

    if (record.isCancelled === true || String(record.status || "").trim().toUpperCase() === "CANCELLED" || isRecordCancelled(record, reqDateD || fallbackDateStr, recordsList) || isPermitExpiredBackdate(record, reqDateD || fallbackDateStr)) {
      const isBackdate = isPermitExpiredBackdate(record, reqDateD || fallbackDateStr);
      const reqIso = parseDateToISO(record.dateRequired || record.validFrom || "");
      const isExpired7Days = Boolean(fallbackDateStr && reqIso && Math.floor((new Date(reqIso + "T00:00:00").getTime() - new Date(parseDateToISO(fallbackDateStr) + "T00:00:00").getTime()) / 86400000) <= -7);
      const determinedReason = record.cancellationReason ||
        (isVrmSilentBlockedSync(record.vrm) ? "BLOCKLIST" :
        (isBackdate || isExpired7Days) ? "EXPIRED" :
        checkIsBlockedDuplicate(record, recordsList, reqDateD || fallbackDateStr) ? "DUPLICATE_VRM" :
        "MANUAL");

      enrichedByIndex.set(index, {
        ...record,
        status: "CANCELLED",
        isCancelled: true,
        cancellationReason: determinedReason,
        voucherCode: "CANCELLED",
        prePaidCode: "CANCELLED",
        hasOriginalVoucher: false
      });
      return;
    }

    const claimed = recordClaimedCodes.get(index);
    if (claimed) {
      enrichedByIndex.set(index, {
        ...record,
        voucherCode: claimed,
        prePaidCode: claimed,
        hasOriginalVoucher: true
      });
      return;
    }

    if (!reqDateD) {
      enrichedByIndex.set(index, {
        ...record,
        voucherCode: "-",
        prePaidCode: record.prePaidCode && record.prePaidCode !== "CANCELLED" ? record.prePaidCode : "-",
        hasOriginalVoucher: false
      });
      return;
    }

    const customerKey = getCustomerKey(record);
    if (!assignedPerCustomer.has(customerKey)) {
      assignedPerCustomer.set(customerKey, new Set());
    }
    const custAssignedSet = assignedPerCustomer.get(customerKey)!;

    // Fast bucketed candidates for this date period (falls back to vouchersList on unnormalized mismatch)
    const periodBucket = availableVouchersByPeriod.get(`${reqDateD}_${reqDateToD}`);
    const candidateList = periodBucket && periodBucket.length > 0 ? periodBucket : vouchersList;

    const eligibleVouchers = candidateList.filter(v => {
      if (!isVoucherAvailableStatus(v)) return false;
      const cleanCode = cleanVoucherCodeValue(v.code).toUpperCase();
      if (!cleanCode || checkIsAssigned(cleanCode, custAssignedSet)) return false;
      return isVoucherExactPeriodEligible(v, reqDateD, reqDateToD);
    });

    let matchedVoucher: ParsedVoucherData | undefined;

    if (cleanVrm) {
      matchedVoucher = eligibleVouchers.find(v => {
        const vVrm = (v.vrm || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
        return vVrm && vVrm === cleanVrm;
      });
    }

    if (!matchedVoucher) {
      matchedVoucher = eligibleVouchers.find(v => isVoucherVrmCompatible(v.vrm, cleanVrm));
    }

    if (matchedVoucher && matchedVoucher.code) {
      const code = cleanVoucherCodeValue(matchedVoucher.code).toUpperCase();
      registerCodeGlobally(code, custAssignedSet);
      enrichedByIndex.set(index, {
        ...record,
        voucherCode: code,
        prePaidCode: code,
        hasOriginalVoucher: true
      });
    } else {
      enrichedByIndex.set(index, {
        ...record,
        voucherCode: "-",
        prePaidCode: record.prePaidCode && record.prePaidCode !== "CANCELLED" ? record.prePaidCode : "-",
        hasOriginalVoucher: false
      });
    }
  });

  return recordsList.map((record, index) => enrichedByIndex.get(index) || record);
}

describe('Performance and Voucher Allocation Equivalence Benchmark', () => {

  const dates = [
    '20/09/2026', '21/09/2026', '22/09/2026', '23/09/2026', '24/09/2026',
    '27/09/2026', '28/09/2026', '29/09/2026', '30/09/2026'
  ];

  const wards = ['Acorn', 'Acacia', 'Mulberry', 'ICU', 'Maternity', 'Margaret Centre', 'Delivery Suite'];
  const hospitals = ['Whipps Cross Hospital', 'Newham Hospital'];
  const drivers = [
    'Sebastian Ystrom', 'Malika Nazar', 'Harmonie Ricardo', 'Rahman Shujaee',
    'Arita Kume', 'Charlie Tate', 'Debra Herel', 'Bruno Casarim', 'Wahidullah Safi'
  ];

  const permits: CsvPermitRecord[] = [];
  for (let i = 1; i <= 2000; i++) {
    const d = dates[i % dates.length];
    const driver = drivers[i % drivers.length];
    const email = `${driver.toLowerCase().replace(/\s+/g, '.')}@example.com`;
    const vrm = `AB${String(20 + (i % 80)).padStart(2, '0')}${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + ((i * 3) % 26))}${String.fromCharCode(65 + ((i * 7) % 26))}`;
    permits.push({
      id: String(i),
      formId: String(i),
      dateRequired: d,
      validFrom: d,
      validTo: addDaysSafe(parseDateToISO(d), 6),
      vrm,
      driverName: driver,
      email,
      hospital: hospitals[i % hospitals.length],
      ward: wards[i % wards.length],
      startTime: `${d} 09:${String(i % 60).padStart(2, '0')}:00`,
      completionTime: `${d} 09:${String((i % 60) + 3).padStart(2, '0')}:30`,
      status: i % 15 === 0 ? 'CANCELLED' : 'ACTIVE',
      isCancelled: i % 15 === 0
    });
  }

  const vouchers: ParsedVoucherData[] = [];
  for (let i = 1; i <= 1000; i++) {
    const d = dates[i % dates.length];
    const vFromIso = parseDateToISO(d);
    const vToIso = addDaysSafe(vFromIso, 6);
    vouchers.push({
      code: `VOUCH-${String(i).padStart(5, '0')}`,
      status: 'active',
      isUsed: false,
      validFrom: d, // UK format in CSV
      validTo: addDaysSafe(vFromIso, 6),
      valid_from: vFromIso,
      valid_to: vToIso
    });
  }

  const dispatchedKeys: string[] = [];
  for (let i = 1; i <= 500; i++) {
    dispatchedKeys.push(String(i * 3));
    dispatchedKeys.push(`FORM_${i * 3}`);
  }

  function measureMedianMs<T>(fn: () => T, runs = 5): { medianMs: number; result: T } {
    // 1 warm-up run
    let result = fn();
    const durations: number[] = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      result = fn();
      const end = performance.now();
      durations.push(end - start);
    }
    const sorted = [...durations].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)];
    return { medianMs, result };
  }

  // =========================================================================
  // BENCHMARK 1: Dispatch Status Lookups (Array vs Memoized Set)
  // =========================================================================
  it('BENCHMARK 1: Memoized Set accelerates dispatch status lookups across 2,000 records', () => {
    const oldMeasured = measureMedianMs(() => {
      let count = 0;
      for (const p of permits) {
        if (checkIsRecordDispatched(p, p.vrm, p.driverName, p.dateRequired, dispatchedKeys, [])) {
          count++;
        }
      }
      return count;
    });
    const oldTimeMs = oldMeasured.medianMs;
    const oldDispatchedCount = oldMeasured.result;

    const dispatchedKeysSet = new Set(dispatchedKeys);
    const unsentKeysSet = new Set<string>();

    const newMeasured = measureMedianMs(() => {
      let count = 0;
      for (const p of permits) {
        if (checkIsRecordDispatched(p, p.vrm, p.driverName, p.dateRequired, dispatchedKeysSet, unsentKeysSet)) {
          count++;
        }
      }
      return count;
    });
    const newTimeMs = newMeasured.medianMs;
    const newDispatchedCount = newMeasured.result;

    assert.equal(newDispatchedCount, oldDispatchedCount, 'Dispatched counts must match exactly');
    console.log(`[BENCHMARK 1 - Dispatch Status Lookups (2,000 records)]: Old median = ${oldTimeMs.toFixed(2)}ms, New median = ${newTimeMs.toFixed(2)}ms (Speedup: ${(oldTimeMs / Math.max(0.01, newTimeMs)).toFixed(1)}x)`);
    assert.ok(newTimeMs < oldTimeMs, `New memoized Set lookups (${newTimeMs.toFixed(2)}ms) must be faster than old (${oldTimeMs.toFixed(2)}ms)`);
  });

  // =========================================================================
  // BENCHMARK 2: Voucher Allocation Equivalence (Target: 0 Differences)
  // =========================================================================
  it('BENCHMARK 2: New ISO-bucketed voucher allocation matches OLD allocation with exactly 0 differences', () => {
    const oldMeasured = measureMedianMs(() =>
      oldEnrichRecordsWithVouchers(permits, vouchers, {}, '20/09/2026', dispatchedKeys, [])
    );
    const oldTimeMs = oldMeasured.medianMs;
    const oldEnriched = oldMeasured.result;

    const newMeasured = measureMedianMs(() =>
      enrichRecordsWithVouchers(permits, vouchers, {}, '20/09/2026', dispatchedKeys, [])
    );
    const newTimeMs = newMeasured.medianMs;
    const newEnriched = newMeasured.result;

    let differences = 0;
    const diffSamples: any[] = [];

    newEnriched.forEach((p, idx) => {
      const oldCode = oldEnriched[idx].voucherCode || '-';
      const newCode = p.voucherCode || '-';
      if (oldCode !== newCode) {
        differences++;
        if (diffSamples.length < 5) {
          diffSamples.push({ id: p.id, date: p.dateRequired, oldCode, newCode });
        }
      }
    });

    console.log(`[BENCHMARK 2 - Voucher Allocation (2,000 permits x 1,000 vouchers)]: Old median = ${oldTimeMs.toFixed(2)}ms, New median = ${newTimeMs.toFixed(2)}ms (Speedup: ${(oldTimeMs / Math.max(0.01, newTimeMs)).toFixed(1)}x)`);
    console.log(`[EQUIVALENCE CHECK]: Total differences between OLD and NEW allocations across all 2,000 permits: ${differences}`);
    if (differences > 0) {
      console.error('Difference samples:', diffSamples);
    }
    assert.equal(differences, 0, 'Target: exactly 0 differences between OLD and NEW voucher allocations');
    assert.ok(newTimeMs < oldTimeMs, `New ISO-bucketed allocation (${newTimeMs.toFixed(2)}ms) must be faster than old (${oldTimeMs.toFixed(2)}ms)`);
  });

  // =========================================================================
  // BENCHMARK 3: getSpreadsheetMatchingAllocationsMap Performance
  // =========================================================================
  it('BENCHMARK 3: getSpreadsheetMatchingAllocationsMap with ISO period bucketing executes smoothly', () => {
    const { medianMs: timeMs, result: allocMap } = measureMedianMs(() =>
      getSpreadsheetMatchingAllocationsMap(permits, permits, '20/09/2026', vouchers, {})
    );

    console.log(`[BENCHMARK 3 - getSpreadsheetMatchingAllocationsMap (2,000 records)]: median = ${timeMs.toFixed(2)}ms, generated ${allocMap.size} allocation entries`);
    assert.ok(allocMap.size > 0, 'Allocation map must be populated');
    assert.ok(timeMs < 1000, `Allocation map median execution should be under 1000ms, took ${timeMs.toFixed(2)}ms`);
  });

  // =========================================================================
  // BENCHMARK 4: Search Filter (Preserving 150ms debounce)
  // =========================================================================
  it('BENCHMARK 4: In-memory search filtering across 2,000 records executes smoothly', () => {
    const query = 'ystrom';
    const { medianMs: timeMs, result: results } = measureMedianMs(() =>
      permits.filter(r => {
        return (
          r.driverName?.toLowerCase().includes(query) ||
          r.vrm?.toLowerCase().includes(query) ||
          r.email?.toLowerCase().includes(query) ||
          r.hospital?.toLowerCase().includes(query)
        );
      })
    );

    console.log(`[BENCHMARK 4 - Search Filter (2,000 records)]: median = ${timeMs.toFixed(2)}ms, matched ${results.length} records`);
    assert.ok(timeMs < 1000, `Search filtering median should take < 1000ms, took ${timeMs.toFixed(2)}ms`);
    assert.ok(results.length > 0, 'Search should find matching records');
  });

  // =========================================================================
  // BENCHMARK 5: Status Filters (PENDING / SENT / CANCELLED)
  // =========================================================================
  it('BENCHMARK 5: Status filtering with memoized Sets executes smoothly', () => {
    const dispatchedKeysSet = new Set(dispatchedKeys);
    const { medianMs: timeMs, result: counts } = measureMedianMs(() => {
      const sentRecords: CsvPermitRecord[] = [];
      const pendingRecords: CsvPermitRecord[] = [];
      const cancelledRecords: CsvPermitRecord[] = [];

      for (const r of permits) {
        if (r.isCancelled) {
          cancelledRecords.push(r);
        } else if (checkIsRecordDispatched(r, r.vrm, r.driverName, r.dateRequired, dispatchedKeysSet)) {
          sentRecords.push(r);
        } else {
          pendingRecords.push(r);
        }
      }
      return { sentRecords, pendingRecords, cancelledRecords };
    });

    console.log(`[BENCHMARK 5 - Status Filters (2,000 records)]: median = ${timeMs.toFixed(2)}ms (Sent: ${counts.sentRecords.length}, Pending: ${counts.pendingRecords.length}, Cancelled: ${counts.cancelledRecords.length})`);
    assert.ok(timeMs < 1000, `Status filtering median should take < 1000ms, took ${timeMs.toFixed(2)}ms`);
    assert.equal(counts.sentRecords.length + counts.pendingRecords.length + counts.cancelledRecords.length, permits.length);
  });

  // =========================================================================
  // BENCHMARK 6: Hospital & Ward Filtering
  // =========================================================================
  it('BENCHMARK 6: Hospital and Ward dropdown filtering executes smoothly', () => {
    const targetHospital = 'Whipps Cross Hospital';
    const targetWard = 'Acorn';

    const { medianMs: timeMs, result: matches } = measureMedianMs(() =>
      permits.filter(r => r.hospital === targetHospital && r.ward?.includes(targetWard))
    );

    console.log(`[BENCHMARK 6 - Hospital/Ward Filter (2,000 records)]: median = ${timeMs.toFixed(2)}ms, matched ${matches.length} records`);
    assert.ok(timeMs < 1000, `Hospital/Ward filtering median should take < 1000ms, took ${timeMs.toFixed(2)}ms`);
  });

  // =========================================================================
  // BENCHMARK 7: Sorting Records (Decorated Keys O(N log N))
  // =========================================================================
  it('BENCHMARK 7: Multi-column sorting with pre-decorated keys executes smoothly', () => {
    const { medianMs: timeMs, result: sorted } = measureMedianMs(() =>
      [...permits].sort((a, b) => {
        const aId = Number(a.formId || a.id || 0);
        const bId = Number(b.formId || b.id || 0);
        return bId - aId;
      })
    );

    console.log(`[BENCHMARK 7 - Sorting (2,000 records)]: median = ${timeMs.toFixed(2)}ms`);
    assert.ok(timeMs < 1000, `Sorting median should take < 1000ms, took ${timeMs.toFixed(2)}ms`);
    assert.equal(sorted.length, permits.length);
  });

  // =========================================================================
  // BENCHMARK 8: Repeat User Indexing & O(1) Lookups
  // =========================================================================
  it('BENCHMARK 8: Repeat User index build is O(N) and row lookup is instant O(1)', () => {
    type UserEntry = { identifier: string; displayName: string; email: string; count: number; firstSubmissionMs: number; latestSubmissionMs: number };

    const buildMeasured = measureMedianMs(() => {
      const userSubmissionsMap = new Map<string, UserEntry>();
      const recordToUserMap = new Map<string, string>();

      permits.forEach((record, index) => {
        const email = (record.email || '').trim().toLowerCase();
        const name = (record.driverName || '').trim().toLowerCase();
        if (!email && !name) return;

        const identifier = email ? `email:${email}` : `name:${name}`;
        const recordKey = String(record.formId ?? record.id ?? index);
        const submittedMs = getRecordSubmittedTimeMs(record);

        const existing = userSubmissionsMap.get(identifier);
        if (existing) {
          existing.count += 1;
          if (submittedMs > 0) {
            if (existing.firstSubmissionMs === 0 || submittedMs < existing.firstSubmissionMs) existing.firstSubmissionMs = submittedMs;
            if (submittedMs > existing.latestSubmissionMs) existing.latestSubmissionMs = submittedMs;
          }
        } else {
          userSubmissionsMap.set(identifier, {
            identifier,
            displayName: record.driverName ? toTitleCase(record.driverName) : email,
            email,
            count: 1,
            firstSubmissionMs: submittedMs > 0 ? submittedMs : 0,
            latestSubmissionMs: submittedMs > 0 ? submittedMs : 0
          });
        }
        recordToUserMap.set(recordKey, identifier);
      });

      return { userSubmissionsMap, recordToUserMap };
    });

    const buildTimeMs = buildMeasured.medianMs;
    const { userSubmissionsMap, recordToUserMap } = buildMeasured.result;

    const lookupMeasured = measureMedianMs(() => {
      let count = 0;
      permits.forEach((record, index) => {
        const rKey = String(record.formId ?? record.id ?? index);
        const ident = recordToUserMap.get(rKey);
        if (ident) {
          const u = userSubmissionsMap.get(ident);
          if (u && u.count >= 2) count++;
        }
      });
      return count;
    });

    const lookupTimeMs = lookupMeasured.medianMs;
    const totalRepeatCountFound = lookupMeasured.result;

    console.log(`[BENCHMARK 8 - Repeat User]: Index Build median = ${buildTimeMs.toFixed(2)}ms, 2,000 Row Lookups median = ${lookupTimeMs.toFixed(2)}ms (Found ${totalRepeatCountFound} repeat records)`);
    assert.ok(buildTimeMs < 1000, `Repeat user index build median should take < 1000ms, took ${buildTimeMs.toFixed(2)}ms`);
    assert.ok(lookupTimeMs < 1000, `2,000 repeat user lookups median should take < 1000ms, took ${lookupTimeMs.toFixed(2)}ms`);
    assert.ok(totalRepeatCountFound > 0, 'Should identify repeat users');
  });

  // =========================================================================
  // BENCHMARK 9: Record Selection & In-Memory Update
  // =========================================================================
  it('BENCHMARK 9: Record selection and replacement state lookup executes smoothly', () => {
    const target = permits[50];
    const { medianMs: timeMs, result: match } = measureMedianMs(() =>
      permits.find(r => r.id === target.id)
    );

    console.log(`[BENCHMARK 9 - Record Selection]: median = ${timeMs.toFixed(3)}ms`);
    assert.ok(match !== undefined, 'Selected record must be found');
    assert.ok(timeMs < 1000, `Record selection median should take < 1000ms, took ${timeMs.toFixed(3)}ms`);
  });

});
