import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clearDuplicateCheckCache,
  checkIsBlockedDuplicate,
  isRecordCancelled,
  isPermitExpiredBackdate,
  isPermitFuture,
  getCancelledNoEmailResolution,
  type CsvPermitRecord,
} from "../utils/csvParser";
import {
  areSupabasePermitSnapshotsEqual,
  areReconciledPermitsEquivalent,
  checkIsRecordDispatched,
} from "../utils/dispatchUtils";
import { autoCancelDuplicates, enrichRecordsWithVouchers } from "../App";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isoDateFromOffset(baseUtcMs: number, dayOffset: number): string {
  const d = new Date(baseUtcMs + dayOffset * 86400000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

describe("Browser Freeze & Main-Thread Performance Regressions", () => {
  it("handles repeat VRM (30 applications) + 2,500 permits + 2,500 dispatchedKeys array without O(2^K) or O(N*D) freeze", () => {
    clearDuplicateCheckCache();
    const baseMs = Date.UTC(2026, 10, 1); // 2026-11-01
    const permits: CsvPermitRecord[] = [];
    const dispatchedKeys: string[] = [];

    // 30 permits for the exact same repeat VRM (previously triggered 2^29 recursion when BackdateCheckOptions was passed)
    for (let i = 0; i < 30; i++) {
      const id = String(10000 + i);
      const dayOffset = Math.floor(i / 2) * 2; // many overlapping windows
      const reqIso = isoDateFromOffset(baseMs, dayOffset);
      const subIso = `${reqIso} 09:${pad2(i % 60)}:00`;
      permits.push({
        id,
        formId: id,
        vrm: "RP26VRM",
        driverName: "Repeat Applicant",
        email: "repeat@example.com",
        phone: "07700900001",
        hospital: "Royal Hospital",
        ward: "Ward A",
        dateRequired: reqIso,
        dateExpiry: isoDateFromOffset(baseMs, dayOffset + 6),
        startTime: subIso,
        completionTime: subIso,
        voucherCode: "",
      });
      if (i % 3 === 0) {
        dispatchedKeys.push(id, `FORM_${id}`);
      }
    }

    // Add 2,470 more realistic permits across ~800 VRMs and 2,500+ dispatchedKeys
    for (let i = 0; i < 2470; i++) {
      const id = String(20000 + i);
      const vrmGroup = i % 800;
      const dayOffset = (i % 45);
      const reqIso = isoDateFromOffset(baseMs, dayOffset);
      const subIso = `${reqIso} 10:${pad2(i % 60)}:00`;
      permits.push({
        id,
        formId: id,
        vrm: `AB${pad2(vrmGroup % 99)}X${String(vrmGroup).padStart(2, "0")}`,
        driverName: `Driver ${i}`,
        email: `driver${i}@example.com`,
        phone: "07700900002",
        hospital: "Royal Hospital",
        ward: "Ward B",
        dateRequired: reqIso,
        dateExpiry: isoDateFromOffset(baseMs, dayOffset + 6),
        startTime: subIso,
        completionTime: subIso,
        voucherCode: "",
      });
      if (i % 2 === 0) {
        dispatchedKeys.push(id);
      }
    }

    // Verify asymmetric valid window boundaries (11/12/2026 submission):
    // 05/12/2026 (-6 days) -> valid
    // 13/12/2026 (+2 days) -> valid
    // 04/12/2026 (-7 days) -> EXPIRED
    // 14/12/2026 (+3 days) -> FUTURE
    // 18/12/2026 (+7 days) -> FUTURE
    const boundaryPermits: CsvPermitRecord[] = [
      {
        id: "90001",
        formId: "90001",
        vrm: "BN26OK1",
        driverName: "Boundary Valid Back",
        email: "b1@example.com",
        phone: "",
        hospital: "Royal Hospital",
        ward: "Ward C",
        dateRequired: "2026-12-05",
        dateExpiry: "2026-12-11",
        startTime: "2026-12-11 09:00:00",
        completionTime: "2026-12-11 09:01:00",
        voucherCode: "",
      },
      {
        id: "90002",
        formId: "90002",
        vrm: "BN26OK2",
        driverName: "Boundary Valid Ahead",
        email: "b2@example.com",
        phone: "",
        hospital: "Royal Hospital",
        ward: "Ward C",
        dateRequired: "2026-12-13",
        dateExpiry: "2026-12-19",
        startTime: "2026-12-11 09:00:00",
        completionTime: "2026-12-11 09:01:00",
        voucherCode: "",
      },
      {
        id: "90003",
        formId: "90003",
        vrm: "BN26EX1",
        driverName: "Boundary Expired Back",
        email: "b3@example.com",
        phone: "",
        hospital: "Royal Hospital",
        ward: "Ward C",
        dateRequired: "2026-12-04",
        dateExpiry: "2026-12-10",
        startTime: "2026-12-11 09:00:00",
        completionTime: "2026-12-11 09:01:00",
        voucherCode: "",
      },
      {
        id: "90004",
        formId: "90004",
        vrm: "BN26FU1",
        driverName: "Boundary Future 3 Days",
        email: "b4@example.com",
        phone: "",
        hospital: "Royal Hospital",
        ward: "Ward C",
        dateRequired: "2026-12-14",
        dateExpiry: "2026-12-20",
        startTime: "2026-12-11 09:00:00",
        completionTime: "2026-12-11 09:01:00",
        voucherCode: "",
      },
      {
        id: "90005",
        formId: "90005",
        vrm: "BN26FU2",
        driverName: "Boundary Future 7 Days",
        email: "b5@example.com",
        phone: "",
        hospital: "Royal Hospital",
        ward: "Ward C",
        dateRequired: "2026-12-18",
        dateExpiry: "2026-12-24",
        startTime: "2026-12-11 09:00:00",
        completionTime: "2026-12-11 09:01:00",
        voucherCode: "",
      },
    ];
    permits.push(...boundaryPermits);

    const options = {
      dispatchedKeys, // Intentionally a plain Array, matching real callers
      unsentKeys: [] as string[],
      dispatchHistoryLoaded: true,
    };

    const t0 = performance.now();
    const reconciled = autoCancelDuplicates(permits, options);
    const enriched = enrichRecordsWithVouchers(reconciled, [], {}, "2026-12-11", dispatchedKeys, [], options);

    let duplicateCount = 0;
    let dispatchedCount = 0;
    for (let i = 0; i < enriched.length; i++) {
      const r = enriched[i];
      if (checkIsBlockedDuplicate(r, enriched, "2026-12-11", undefined, options)) {
        duplicateCount++;
      }
      isRecordCancelled(r, "2026-12-11", enriched, options);
      if (checkIsRecordDispatched(r, r.vrm, r.driverName, r.dateRequired, dispatchedKeys, [])) {
        dispatchedCount++;
      }
    }
    const elapsedMs = performance.now() - t0;

    console.log(`Freeze regression full pipeline (2,504 permits, 30x repeat VRM, ${dispatchedKeys.length} keys): ${elapsedMs.toFixed(2)} ms`);
    assert.ok(elapsedMs < 1500, `Expected < 1500ms, took ${elapsedMs.toFixed(2)}ms`);
    assert.ok(duplicateCount > 0, "Expected overlapping duplicate permits to be detected");
    assert.ok(dispatchedCount > 1000, "Expected dispatched permits to be counted");

    // Verify asymmetric window (-6..+2 valid, <-6 = EXPIRED, >+2 = FUTURE)
    const byId = new Map(enriched.map((r) => [String(r.id), r]));
    assert.equal(Boolean(byId.get("90001")?.isCancelled), false, "6 days back must stay valid");
    assert.equal(Boolean(byId.get("90002")?.isCancelled), false, "2 days ahead must stay valid");
    assert.equal(byId.get("90003")?.isCancelled, true, "7 days back must be EXPIRED");
    assert.equal(byId.get("90003")?.cancellationReason, "EXPIRED");
    assert.equal(byId.get("90004")?.isCancelled, true, "3 days ahead must be FUTURE");
    assert.equal(byId.get("90004")?.cancellationReason, "FUTURE");
    assert.equal(byId.get("90005")?.isCancelled, true, "7 days ahead must be FUTURE");
    assert.equal(byId.get("90005")?.cancellationReason, "FUTURE");
    assert.equal(isPermitExpiredBackdate(boundaryPermits[0], undefined, options), false);
    assert.equal(isPermitExpiredBackdate(boundaryPermits[2], undefined, options), true);
    assert.equal(isPermitFuture(boundaryPermits[1], options), false);
    assert.equal(isPermitFuture(boundaryPermits[3], options), true);
    assert.equal(isPermitFuture(boundaryPermits[4], options), true);
  });

  it("evaluates getCancelledNoEmailResolution fast with 3,000+ dispatchedKeys and respects replacement timestamps", () => {
    const dispatchedKeys: string[] = [];
    const permits: CsvPermitRecord[] = [];
    for (let i = 0; i < 1500; i++) {
      const id = String(50000 + i);
      dispatchedKeys.push(id, `FORM_${id}`);
      permits.push({
        id,
        formId: id,
        vrm: `ZZ${pad2(i % 99)}AA${i % 10}`,
        driverName: `Driver ${i}`,
        email: `d${i}@example.com`,
        phone: "",
        hospital: "Royal Hospital",
        ward: "Ward A",
        dateRequired: "2026-12-11",
        dateExpiry: "2026-12-17",
        startTime: "2026-12-11 08:00:00",
        completionTime: "2026-12-11 08:01:00",
        voucherCode: `CODE${i}`,
      });
    }

    const orig: CsvPermitRecord = {
      id: "88001",
      formId: "88001",
      vrm: "SYNC99X",
      driverName: "Sync Driver",
      email: "sync@example.com",
      phone: "",
      hospital: "Royal Hospital",
      ward: "Ward A",
      dateRequired: "2026-12-11",
      dateExpiry: "2026-12-17",
      startTime: "2026-12-11 08:00:00",
      completionTime: "2026-12-11 08:01:00",
      voucherCode: "NEWCODE99",
      originalVoucherCode: "OLDCODE99",
      replacementSentAt: "2026-12-11T12:00:00.000Z",
    };
    const reappBeforeReplacement: CsvPermitRecord = {
      id: "88002",
      formId: "88002",
      vrm: "SYNC99X",
      driverName: "Sync Driver",
      email: "sync@example.com",
      phone: "",
      hospital: "Royal Hospital",
      ward: "Ward A",
      dateRequired: "2026-12-11",
      dateExpiry: "2026-12-17",
      startTime: "2026-12-11T10:00:00.000Z",
      completionTime: "2026-12-11T10:01:00.000Z",
      isCancelled: true,
      status: "CANCELLED",
      cancellationReason: "DUPLICATE_VRM",
      voucherCode: "CANCELLED",
    };
    const reappAfterReplacement: CsvPermitRecord = {
      ...reappBeforeReplacement,
      id: "88003",
      formId: "88003",
      startTime: "2026-12-11T14:00:00.000Z",
      completionTime: "2026-12-11T14:01:00.000Z",
    };

    dispatchedKeys.push("88001");
    permits.push(orig, reappBeforeReplacement, reappAfterReplacement);

    const t0 = performance.now();
    for (let i = 0; i < 500; i++) {
      const res1 = getCancelledNoEmailResolution(reappBeforeReplacement, permits, dispatchedKeys, []);
      assert.equal(res1?.reason, "replacement_sent");
      const res2 = getCancelledNoEmailResolution(reappAfterReplacement, permits, dispatchedKeys, []);
      assert.equal(res2, null);
    }
    const elapsedMs = performance.now() - t0;
    console.log(`getCancelledNoEmailResolution 1,000 lookups (1,503 permits, ${dispatchedKeys.length} keys): ${elapsedMs.toFixed(2)} ms`);
    assert.ok(elapsedMs < 1000, `Expected < 1000ms, took ${elapsedMs.toFixed(2)}ms`);
  });

  it("areSupabasePermitSnapshotsEqual and areReconciledPermitsEquivalent short-circuit unchanged polls but detect cross-device replacement updates", () => {
    const rawSnapshot1: CsvPermitRecord[] = [
      {
        id: "101",
        formId: "101",
        hospital: "Royal",
        ward: "Ward 1",
        dateRequired: "2026-12-11",
        dateExpiry: "2026-12-17",
        vrm: "AB12CDE",
        driverName: "Jane Doe",
        phone: "07700900000",
        email: "jane@example.com",
        voucherCode: "CODE101",
        startTime: "2026-12-11 09:00:00",
        completionTime: "2026-12-11 09:01:00",
      },
      {
        id: "102",
        formId: "102",
        hospital: "Royal",
        ward: "Ward 1",
        dateRequired: "2026-12-12",
        dateExpiry: "2026-12-18",
        vrm: "AB12CDE",
        driverName: "Jane Doe",
        phone: "07700900000",
        email: "jane@example.com",
        voucherCode: "",
        startTime: "2026-12-11 10:00:00",
        completionTime: "2026-12-11 10:01:00",
      },
    ];

    // Identical data fetched again on next poll (different object instances, reversed order)
    const rawSnapshot2: CsvPermitRecord[] = [
      { ...rawSnapshot1[1] },
      { ...rawSnapshot1[0] },
    ];
    assert.equal(areSupabasePermitSnapshotsEqual(rawSnapshot1, rawSnapshot2), true);

    // Another device clicks "Send replacement" -> updates replacementSentAt and voucherCode
    const rawSnapshotWithReplacement: CsvPermitRecord[] = [
      {
        ...rawSnapshot1[0],
        voucherCode: "NEWCODE101",
        originalVoucherCode: "CODE101",
        replacementSentAt: "2026-12-11T11:30:00.000Z",
      },
      { ...rawSnapshot1[1] },
    ];
    assert.equal(areSupabasePermitSnapshotsEqual(rawSnapshot1, rawSnapshotWithReplacement), false);

    // Reconciled permit equivalence prevents unnecessary setDatabase / localStorage writes
    const reconciledA = autoCancelDuplicates(rawSnapshot1, { dispatchedKeys: ["101"], unsentKeys: [], dispatchHistoryLoaded: true });
    const reconciledB = autoCancelDuplicates(rawSnapshot1.map((r) => ({ ...r })), { dispatchedKeys: ["101"], unsentKeys: [], dispatchHistoryLoaded: true });
    assert.equal(areReconciledPermitsEquivalent(reconciledA, reconciledB), true);

    const reconciledAfterReplacement = autoCancelDuplicates(rawSnapshotWithReplacement, { dispatchedKeys: ["101"], unsentKeys: [], dispatchHistoryLoaded: true });
    assert.equal(areReconciledPermitsEquivalent(reconciledA, reconciledAfterReplacement), false);
  });
});
