import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { CsvPermitRecord } from "../utils/csvParser";
import { getRecordPrimaryKey, getRecordKeys } from "../utils/dispatchUtils";
import { getSendEmailContent, getReplacementEmailContent } from "../utils/emailTemplateUtils";

let jsdomAvailable = false;
let JSDOMClass: any = null;
try {
  const jsdomMod = await import("jsdom");
  JSDOMClass = jsdomMod.JSDOM;
  jsdomAvailable = Boolean(JSDOMClass);
} catch {
  jsdomAvailable = false;
}

const LONG_DOUBLE_NAME = "Muhammad Abdul-Rahman & Fatima Al-Mansoori-Smith";

function makePermit(overrides: Partial<CsvPermitRecord> = {}): CsvPermitRecord {
  return {
    id: "1000",
    formId: "1000",
    hospital: "Whipps Cross Hospital",
    ward: "Maternity",
    dateRequired: "2026-12-20",
    dateExpiry: "2026-12-26",
    validFrom: "2026-12-20",
    validTo: "2026-12-26",
    vrm: "AB12CDE",
    driverName: "Jane Doe",
    phone: "07700900123",
    email: "driver@example.org",
    voucherCode: "VOUCH1",
    submissionDate: "2026-12-20",
    completionTime: "2026-12-20 09:00:00",
    ...overrides
  };
}

describe("DispatchCentre table column stability", () => {
  it("keeps Driver's Name at 200px (176px truncated text with full hover title) and no fixed Actions width across Send, Unsend, and Send replacement rows at 1366px and 1920px", { skip: !jsdomAvailable }, async () => {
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

    const { DispatchCentre } = await import("../components/DispatchCentre");

    // Normal pending row (Send)
    const sendRow = makePermit({
      id: "5001",
      formId: "5001",
      vrm: "SN11AAA",
      driverName: "Alice Short",
      voucherCode: "CODE5001",
      completionTime: "2026-12-20 09:00:00"
    });

    // Original sent row (Unsend) with long double driver name
    const origSentRow = makePermit({
      id: "5002",
      formId: "5002",
      vrm: "RP22BBB",
      driverName: LONG_DOUBLE_NAME,
      voucherCode: "CODE5002",
      completionTime: "2026-12-20 08:00:00",
      status: "SENT",
      isDispatched: true
    });

    // Post-cutoff cancelled duplicate row showing "Send replacement" with long double driver name
    const reappRow = makePermit({
      id: "5003",
      formId: "5003",
      vrm: "RP22BBB",
      driverName: LONG_DOUBLE_NAME,
      voucherCode: "CANCELLED",
      status: "CANCELLED",
      isCancelled: true,
      cancellationReason: "DUPLICATE_VRM",
      dateRequired: "2026-12-20",
      validFrom: "2026-12-20",
      validTo: "2026-12-26",
      completionTime: "2026-12-20 11:00:00"
    });

    // Blocked row where the ⋮ button is hidden (keeps w-[22px] empty spacer before Eye)
    const hiddenMoreRow = makePermit({
      id: "5004",
      formId: "5004",
      vrm: "BL44DDD",
      driverName: "Blocked Driver",
      voucherCode: "BLOCKED",
      status: "BLOCKED",
      completionTime: "2026-12-20 10:00:00"
    });

    const dispatchedKeys = [
      getRecordPrimaryKey(origSentRow),
      ...getRecordKeys(origSentRow)
    ];

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    const assertTableLayout = (label: string, expectSendReplacement: boolean) => {
      const ths = Array.from(container.querySelectorAll("thead th"));
      const driverTh = ths.find(th => th.textContent?.includes("DRIVER'S NAME"));
      const actionsTh = ths.find(th => th.textContent?.includes("ACTIONS"));
      assert.ok(driverTh, `${label}: DRIVER'S NAME header must exist`);
      assert.ok(actionsTh, `${label}: ACTIONS header must exist`);
      assert.ok(driverTh.className.includes("w-[200px]"), `${label}: driver header fixed 200px`);
      assert.ok(driverTh.className.includes("min-w-[200px]"), `${label}: driver header min 200px`);
      assert.ok(driverTh.className.includes("max-w-[200px]"), `${label}: driver header max 200px`);
      assert.equal(actionsTh.className.includes("w-[272px]"), false, `${label}: actions header has no fixed 272px width`);
      assert.equal(actionsTh.className.includes("min-w-[272px]"), false, `${label}: actions header has no min 272px width`);
      assert.equal(actionsTh.className.includes("max-w-[272px]"), false, `${label}: actions header has no max 272px width`);

      const rows = Array.from(container.querySelectorAll("tbody tr"));
      assert.equal(rows.length, 4, `${label}: expected 4 rows`);

      let sawSendReplacement = false;
      for (const tr of rows) {
        const tds = Array.from(tr.querySelectorAll("td"));
        const driverTd = tds[2];
        const actionsTd = tds[12];
        assert.ok(driverTd.className.includes("w-[200px]"), `${label}: driver td fixed 200px`);
        assert.ok(driverTd.className.includes("min-w-[200px]"), `${label}: driver td min 200px`);
        assert.ok(driverTd.className.includes("max-w-[200px]"), `${label}: driver td max 200px`);
        assert.ok(driverTd.className.includes("overflow-hidden"), `${label}: driver td overflow-hidden`);

        const nameSpan = driverTd.querySelector("span");
        assert.ok(nameSpan, `${label}: driver name span must exist`);
        assert.ok(nameSpan.className.includes("truncate"), `${label}: driver name span must truncate`);
        assert.ok(nameSpan.className.includes("max-w-[176px]"), `${label}: driver name span must cap width at 176px`);

        if (tr.textContent?.includes("5003") || tr.textContent?.includes("5002")) {
          assert.equal(nameSpan.getAttribute("title"), LONG_DOUBLE_NAME, `${label}: hover title must show full name`);
          assert.equal(nameSpan.textContent, LONG_DOUBLE_NAME, `${label}: full name preserved in DOM text`);
        }

        assert.equal(actionsTd.className.includes("w-[272px]"), false, `${label}: actions td has no fixed 272px width`);
        assert.equal(actionsTd.className.includes("min-w-[272px]"), false, `${label}: actions td has no min 272px width`);
        assert.equal(actionsTd.className.includes("max-w-[272px]"), false, `${label}: actions td has no max 272px width`);

        const outerFlex = actionsTd.firstElementChild as HTMLElement;
        const editBtn = outerFlex.children[0] as HTMLButtonElement;
        const actionGroup = outerFlex.children[1] as HTMLElement;
        const primaryBtn = actionGroup.children[0] as HTMLButtonElement;
        const moreSlot = actionGroup.children[1] as HTMLElement;
        const eyeBtn = actionGroup.children[2] as HTMLButtonElement;

        assert.equal(editBtn.className.includes("w-[52px]"), false, `${label}: Edit button uses natural width`);
        assert.equal(editBtn.className.includes("shrink-0"), false, `${label}: Edit button has no shrink-0`);
        assert.equal(primaryBtn.className.includes("w-[128px]"), false, `${label}: primary action button uses natural width`);
        assert.equal(moreSlot.className.includes("shrink-0"), false, `${label}: ⋮ slot/spacer has no shrink-0`);
        if (moreSlot.tagName === "BUTTON") {
          assert.equal(moreSlot.className.includes("w-[22px]"), false, `${label}: ⋮ button uses natural width`);
        } else {
          assert.ok(moreSlot.className.includes("w-[22px]"), `${label}: hidden ⋮ spacer keeps w-[22px]`);
        }
        assert.equal(eyeBtn.className.includes("w-[22px]"), false, `${label}: Eye button uses natural width`);
        assert.equal(eyeBtn.className.includes("shrink-0"), false, `${label}: Eye button has no shrink-0`);
        assert.equal(eyeBtn.getAttribute("title"), "Preview Permit Card", `${label}: Eye button stays in slot 3`);

        if (primaryBtn.textContent?.includes("Send replacement")) {
          sawSendReplacement = true;
        }
      }

      assert.equal(sawSendReplacement, expectSendReplacement, `${label}: Send replacement presence mismatch`);
    };

    try {
      for (const width of [1366, 1920]) {
        Object.defineProperty(win, "innerWidth", { value: width, configurable: true, writable: true });

        // Before sending replacement
        await act(async () => {
          root.render(
            React.createElement(DispatchCentre, {
              database: [sendRow, origSentRow, reappRow, hiddenMoreRow],
              vouchersDatabase: [],
              dispatchedKeys,
              unsentKeys: [],
              emailTracking: {},
              dateRangeFilter: "all",
              processingDate: "2026-12-20",
              onSelectRecord: () => {},
              vrmHistoryLoader: async () => ({ records: [], error: null })
            })
          );
        });
        await act(async () => {
          await new Promise(r => setTimeout(r, 10));
        });
        assertTableLayout(`${width}px before send`, true);

        // After sending replacement (replacement timestamp recorded after reappRow)
        const origSentRowAfter = {
          ...origSentRow,
          replacementSentAt: "2026-12-20T12:00:00.000Z"
        };
        await act(async () => {
          root.render(
            React.createElement(DispatchCentre, {
              database: [sendRow, origSentRowAfter, reappRow, hiddenMoreRow],
              vouchersDatabase: [],
              dispatchedKeys,
              unsentKeys: [],
              emailTracking: {
                "5002": {
                  status: "SENT",
                  sentAt: "2026-12-20T12:00:00.000Z"
                }
              },
              dateRangeFilter: "all",
              processingDate: "2026-12-20",
              onSelectRecord: () => {},
              vrmHistoryLoader: async () => ({ records: [], error: null })
            })
          );
        });
        await act(async () => {
          await new Promise(r => setTimeout(r, 10));
        });
        assertTableLayout(`${width}px after send`, false);
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("emails generated from a truncated driver name row still contain the full driver name", () => {
    const emailParams = {
      vrm: "RP22BBB",
      driverName: LONG_DOUBLE_NAME,
      validFrom: "2026-12-20",
      validTo: "2026-12-26",
      todayDate: "2026-12-20",
      dateRequired: "2026-12-20"
    };

    const sendEmail = getSendEmailContent(emailParams);
    assert.ok(sendEmail.plainText.includes(LONG_DOUBLE_NAME), "Send email plain text must include full driver name");
    assert.ok(sendEmail.htmlText.includes("Al-Mansoori-Smith"), "Send email HTML must include full driver name");
    assert.equal(sendEmail.plainText.includes("…"), false, "Send email must never truncate driver name");

    const replacementEmail = getReplacementEmailContent(emailParams);
    assert.ok(replacementEmail.plainText.includes(LONG_DOUBLE_NAME), "Replacement email plain text must include full driver name");
    assert.ok(replacementEmail.htmlText.includes("Al-Mansoori-Smith"), "Replacement email HTML must include full driver name");
    assert.equal(replacementEmail.plainText.includes("…"), false, "Replacement email must never truncate driver name");
  });
});
