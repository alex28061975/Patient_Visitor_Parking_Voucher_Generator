import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { CsvPermitRecord } from "../utils/csvParser";
import {
  buildVrmHistoryIndex,
  evaluateRecordVrmCheck,
  isVrmOverSevenChars,
  normalizeEmailForVrmCheck,
  normalizePhoneForVrmCheck
} from "../utils/vrmHistoryCheck";
import {
  fetchPermitVrmHistoryFromSupabase,
  setSupabaseClientOverride
} from "../lib/supabase";

let jsdomAvailable = false;
let JSDOMClass: any = null;
try {
  const jsdomMod = await import("jsdom");
  JSDOMClass = jsdomMod.JSDOM;
  jsdomAvailable = Boolean(JSDOMClass);
} catch {
  jsdomAvailable = false;
}

function makePermit(overrides: Partial<CsvPermitRecord> = {}): CsvPermitRecord {
  return {
    id: "100",
    formId: "100",
    hospital: "Whipps Cross Hospital",
    ward: "Maternity",
    dateRequired: "2026-12-20",
    dateExpiry: "2026-12-26",
    vrm: "AB12CDE",
    driverName: "Jane Doe",
    phone: "07700900123",
    email: "jane.doe@example.org",
    voucherCode: "VOUCH1",
    submissionDate: "2026-12-20",
    completionTime: "2026-12-20 09:00:00",
    ...overrides
  };
}

describe("VRM history check matching rules", () => {
  it("normalizes email (case/spaces) and phone (spaces, +44, missing leading 0)", () => {
    assert.equal(normalizeEmailForVrmCheck("  Jane.Doe @Example.ORG "), "jane.doe@example.org");
    assert.equal(normalizePhoneForVrmCheck("07700 900 123"), "7700900123");
    assert.equal(normalizePhoneForVrmCheck("7700900123"), "7700900123");
    assert.equal(normalizePhoneForVrmCheck("+44 7700 900123"), "7700900123");
    assert.equal(normalizePhoneForVrmCheck("0044 07700 900123"), "7700900123");
  });

  it("keeps the over-7-characters rule while ignoring valid 7-char plates and placeholders", () => {
    assert.equal(isVrmOverSevenChars("AB12 CDE"), false);
    assert.equal(isVrmOverSevenChars("AB12 CDEF"), true);
    assert.equal(isVrmOverSevenChars("JOHNPETER"), true);
    assert.equal(isVrmOverSevenChars("PENDING"), false);
    assert.equal(isVrmOverSevenChars("CANCELLED"), false);
    assert.equal(isVrmOverSevenChars(""), false);
  });

  it("flags on matching email (ignoring case/spaces) when no earlier non-cancelled request used this VRM", () => {
    const earlier = makePermit({
      id: "101",
      formId: "101",
      email: "  JANE.DOE @Example.org ",
      phone: "07111111111",
      driverName: "J Smith",
      vrm: "OLD1ABC",
      completionTime: "2026-01-10 08:00:00"
    });
    const current = makePermit({
      id: "205",
      formId: "205",
      email: "jane.doe@example.org",
      phone: "07222222222",
      driverName: "Jane Doe",
      vrm: "NEW9XYZ",
      completionTime: "2026-12-20 10:00:00"
    });

    const index = buildVrmHistoryIndex([earlier, current]);
    const res = evaluateRecordVrmCheck(current, index, false);
    assert.equal(res.historyMismatch, true);
    assert.equal(res.matchedEmail, true);
    assert.equal(res.matchedPhone, false);
    assert.equal(res.matchedName, false);
    assert.deepEqual(res.previousVrms, ["OLD1ABC"]);
    assert.deepEqual(res.previousRequestIds, ["101"]);
  });

  it("flags on matching phone with missing leading 0 and exposes name match as extra detail", () => {
    const earlier = makePermit({
      id: "301",
      formId: "301",
      email: "other@example.org",
      phone: "7700 900 123",
      driverName: "Jane  Doe",
      vrm: "PREV111",
      completionTime: "2026-02-01 09:00:00"
    });
    const current = makePermit({
      id: "302",
      formId: "302",
      email: "jane@example.org",
      phone: "07700900123",
      driverName: "jane doe",
      vrm: "CURR222",
      completionTime: "2026-12-20 09:00:00"
    });

    const index = buildVrmHistoryIndex([earlier, current]);
    const res = evaluateRecordVrmCheck(current, index, false);
    assert.equal(res.historyMismatch, true);
    assert.equal(res.matchedPhone, true);
    assert.equal(res.matchedName, true);
    assert.equal(res.matchedNameDisplay.toLowerCase(), "jane  doe");
    assert.deepEqual(res.previousVrms, ["PREV111"]);
    assert.deepEqual(res.previousRequestIds, ["301"]);
  });

  it("never flags on name match alone", () => {
    const earlier = makePermit({
      id: "401",
      formId: "401",
      email: "person1@example.org",
      phone: "07000000001",
      driverName: "John Smith",
      vrm: "AAA1111",
      completionTime: "2026-03-01 09:00:00"
    });
    const current = makePermit({
      id: "402",
      formId: "402",
      email: "person2@example.org",
      phone: "07000000002",
      driverName: "John Smith",
      vrm: "BBB2222",
      completionTime: "2026-12-20 09:00:00"
    });

    const index = buildVrmHistoryIndex([earlier, current]);
    const res = evaluateRecordVrmCheck(current, index, false);
    assert.equal(res.historyMismatch, false);
    assert.equal(res.matchedName, false);
  });

  it("does not flag when an earlier non-cancelled request used this VRM, or when earlier matches were cancelled or later", () => {
    const earlierDifferent = makePermit({
      id: "501",
      formId: "501",
      vrm: "OLD1AAA",
      completionTime: "2026-01-01 09:00:00"
    });
    const earlierSame = makePermit({
      id: "502",
      formId: "502",
      vrm: "AB12 CDE",
      completionTime: "2026-06-01 09:00:00"
    });
    const currentWithMatch = makePermit({
      id: "503",
      formId: "503",
      vrm: "AB12CDE",
      completionTime: "2026-12-20 09:00:00"
    });
    const idx1 = buildVrmHistoryIndex([earlierDifferent, earlierSame, currentWithMatch]);
    assert.equal(evaluateRecordVrmCheck(currentWithMatch, idx1, false).historyMismatch, false);

    // Only cancelled earlier request and future non-cancelled request
    const cancelledEarlier = makePermit({
      id: "601",
      formId: "601",
      email: "cancelonly@example.org",
      phone: "07999111222",
      vrm: "OLD9ZZZ",
      cancellationReason: "MANUAL",
      completionTime: "2026-01-01 09:00:00"
    });
    const futureOther = makePermit({
      id: "603",
      formId: "603",
      email: "cancelonly@example.org",
      phone: "07999111222",
      vrm: "FUT9ZZZ",
      completionTime: "2027-01-01 09:00:00"
    });
    const current602 = makePermit({
      id: "602",
      formId: "602",
      email: "cancelonly@example.org",
      phone: "07999111222",
      vrm: "CUR9ZZZ",
      completionTime: "2026-12-20 09:00:00"
    });
    const idx2 = buildVrmHistoryIndex([cancelledEarlier, futureOther, current602]);
    assert.equal(evaluateRecordVrmCheck(current602, idx2, false).historyMismatch, false);
  });

  it("fetchPermitVrmHistoryFromSupabase paginates read-only across full history and reports errors cleanly", async () => {
    const operations: string[] = [];
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      id: String(i + 1),
      vrm: `OLD${i}`,
      driver_name: "Driver",
      phone: "07000000000",
      email: `d${i}@example.org`,
      voucher_code: "V1",
      date_required: "2020-01-01",
      completion_time: "2020-01-01 09:00:00",
      created_at: "2020-01-01T09:00:00Z",
      cancellation_reason: null
    }));
    const page2 = [
      {
        id: "1001",
        vrm: "HIST999",
        driver_name: "Old User",
        phone: "7700900888",
        email: "old@example.org",
        voucher_code: "V2",
        date_required: "2021-01-01",
        completion_time: "2021-01-01 09:00:00",
        created_at: "2021-01-01T09:00:00Z",
        cancellation_reason: null
      }
    ];

    setSupabaseClientOverride({
      from: (table: string) => {
        operations.push(`from:${table}`);
        return {
          select: (cols: string) => {
            operations.push(`select:${cols}`);
            return {
              range: (from: number, to: number) => ({
                order: async () => {
                  operations.push(`range:${from}-${to}`);
                  return { data: from === 0 ? page1 : page2, error: null };
                }
              })
            };
          }
        };
      }
    });

    try {
      const okRes = await fetchPermitVrmHistoryFromSupabase();
      assert.equal(okRes.error, null);
      assert.equal(okRes.records.length, 1001);
      assert.equal(okRes.records[1000].vrm, "HIST999");
      assert.ok(operations.includes("range:0-999"));
      assert.ok(operations.includes("range:1000-1999"));
      assert.ok(!operations.some(op => /insert|update|upsert|delete/i.test(op)), "History fetch must be strictly read-only");

      setSupabaseClientOverride({
        from: () => ({
          select: () => ({
            range: () => ({
              order: async () => ({ data: null, error: { message: "network down" } })
            })
          })
        })
      });

      const errRes = await fetchPermitVrmHistoryFromSupabase();
      assert.equal(errRes.records.length, 0);
      assert.equal(errRes.error, "network down");
    } finally {
      setSupabaseClientOverride(null);
    }
  });

  it("DispatchCentre shows compact warning icon button, floating popover matching the picture, dismiss persistence, and 'VRM history check unavailable' on error", { skip: !jsdomAvailable }, async () => {
    const dom = new JSDOMClass("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/"
    });
    const win = dom.window;
    globalThis.window = win as any;
    globalThis.document = win.document;
    Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
    globalThis.matchMedia = win.matchMedia || ((q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
    globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
    globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
    globalThis.MouseEvent = win.MouseEvent;
    globalThis.getComputedStyle = win.getComputedStyle;
    win.localStorage.clear();

    const { DispatchCentre } = await import("../components/DispatchCentre");

    const loadedRow = makePermit({
      id: "900",
      formId: "900",
      email: "DRIVER@EXAMPLE.ORG",
      phone: "07700 900123",
      driverName: "Alice Brown",
      vrm: "AB12CDEF", // > 7 chars AND differs from Supabase-only rows #123 & #111
      completionTime: "2026-12-20 09:00:00",
      dateRequired: "2026-12-20",
      dateExpiry: "2026-12-26"
    });
    const supabaseOnlyEarlierRow1 = makePermit({
      id: "123",
      formId: "123",
      email: "driver@example.org",
      phone: "7700900123",
      driverName: "Alice Brown",
      vrm: "OLD1234",
      completionTime: "2025-05-01 09:00:00",
      dateRequired: "2025-05-01",
      dateExpiry: "2025-05-07"
    });
    const supabaseOnlyEarlierRow2 = makePermit({
      id: "111",
      formId: "111",
      email: "driver@example.org",
      phone: "7700900123",
      driverName: "Alice Brown",
      vrm: "OLD1234",
      completionTime: "2025-01-01 09:00:00",
      dateRequired: "2025-01-01",
      dateExpiry: "2025-01-07"
    });

    let editedRecord: CsvPermitRecord | null = null;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [loadedRow],
            vouchersDatabase: [],
            dispatchedKeys: [],
            unsentKeys: [],
            dateRangeFilter: "all",
            processingDate: "2026-12-20",
            onSelectRecord: () => {},
            onEditRecord: (rec) => { editedRecord = rec; },
            vrmHistoryLoader: async () => ({ records: [supabaseOnlyEarlierRow1, supabaseOnlyEarlierRow2, loadedRow], error: null })
          })
        );
      });
      await act(async () => {
        await new Promise(r => setTimeout(r, 10));
      });

      assert.equal(container.querySelector('[data-testid="vrm-history-unavailable"]'), null);
      // Row stays compact with no inline clutter before clicking the icon button
      assert.equal(container.textContent?.includes("Over 7 chars"), false);
      assert.equal(container.textContent?.includes("Prev:"), false);
      assert.equal(document.querySelector('[data-testid="vrm-warning-popover"]'), null);

      const badgeBtn = container.querySelector('[data-testid="vrm-warning-badge"]') as HTMLButtonElement | null;
      assert.ok(badgeBtn, "Compact amber warning icon button should render next to VRM");
      await act(async () => {
        badgeBtn.click();
      });

      const popover = document.querySelector('[data-testid="vrm-warning-popover"]');
      assert.ok(popover, "Clicking the warning icon button must open the floating popover");
      const popoverText = popover.textContent || "";
      assert.ok(popoverText.includes("Check this VRM: AB12CDEF"), `Unexpected heading: ${popoverText}`);
      assert.ok(popoverText.includes("Longer than 7 characters."));
      assert.ok(popoverText.includes("✓ Same email: DRIVER@EXAMPLE.ORG"));
      assert.ok(popoverText.includes("✓ Same phone: 07700 900123"));
      assert.ok(popoverText.includes("Also same name: Alice Brown"));
      assert.ok(popoverText.includes("Used before: OLD1234 (#123, #111). AB12CDEF never used."), `Unexpected used-before text: ${popoverText}`);

      const reportBtn = popover.querySelector('[data-testid="vrm-warning-report-btn"]') as HTMLButtonElement | null;
      const editBtn = popover.querySelector('[data-testid="vrm-warning-edit-btn"]') as HTMLButtonElement | null;
      const dismissBtn = popover.querySelector('[data-testid="vrm-warning-dismiss-btn"]') as HTMLButtonElement | null;
      assert.ok(reportBtn?.textContent?.includes("Report wrong VRM"));
      assert.ok(editBtn?.textContent?.includes("Edit"));
      assert.ok(dismissBtn?.textContent?.includes("VRM is correct"));

      // Clicking Edit opens edit handler and closes popover
      await act(async () => {
        editBtn!.click();
      });
      assert.equal(editedRecord?.id, "900");
      assert.equal(document.querySelector('[data-testid="vrm-warning-popover"]'), null);

      // Re-open and click VRM is correct -> hides badge & persists to localStorage
      await act(async () => {
        (container.querySelector('[data-testid="vrm-warning-badge"]') as HTMLButtonElement).click();
      });
      await act(async () => {
        (document.querySelector('[data-testid="vrm-warning-dismiss-btn"]') as HTMLButtonElement).click();
      });
      assert.equal(document.querySelector('[data-testid="vrm-warning-popover"]'), null);
      assert.equal(container.querySelector('[data-testid="vrm-warning-badge"]'), null);
      const savedDismissed = JSON.parse(win.localStorage.getItem("parkpass_dismissed_vrm_warnings") || "[]");
      assert.equal(savedDismissed.length, 1);
      assert.ok(String(savedDismissed[0]).endsWith("|AB12CDEF"));

      // Editing VRM to a different over-7-char value re-enables the warning automatically
      const editedVrmRow = { ...loadedRow, vrm: "NEW12345" };
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [editedVrmRow],
            vouchersDatabase: [],
            dispatchedKeys: [],
            unsentKeys: [],
            dateRangeFilter: "all",
            processingDate: "2026-12-20",
            onSelectRecord: () => {},
            vrmHistoryLoader: async () => ({ records: [], error: "Supabase down" })
          })
        );
      });
      await act(async () => {
        await new Promise(r => setTimeout(r, 10));
      });

      const unavailableBanner = container.querySelector('[data-testid="vrm-history-unavailable"]');
      assert.ok(unavailableBanner, "Unavailable banner must render when lookup fails");
      assert.ok(unavailableBanner.textContent?.includes("VRM history check unavailable"));

      const retryBadge = container.querySelector('[data-testid="vrm-warning-badge"]') as HTMLButtonElement | null;
      assert.ok(retryBadge, "Over-7-chars warning badge must still render when history lookup fails");
      await act(async () => {
        retryBadge.click();
      });
      const retryPopover = document.querySelector('[data-testid="vrm-warning-popover"]');
      assert.ok(retryPopover?.textContent?.includes("Check this VRM: NEW12345"));
      assert.ok(retryPopover?.textContent?.includes("Longer than 7 characters."));
      assert.equal(retryPopover?.textContent?.includes("Used before:"), false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
