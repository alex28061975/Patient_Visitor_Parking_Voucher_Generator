import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { CsvPermitRecord } from "../utils/csvParser";

let jsdomAvailable = false;
let JSDOMClass: any = null;
try {
  const jsdomMod = await import("jsdom");
  JSDOMClass = jsdomMod.JSDOM;
  jsdomAvailable = Boolean(JSDOMClass);
} catch {
  jsdomAvailable = false;
}

function setupJsdom() {
  const dom = new JSDOMClass("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/"
  });
  const win = dom.window;
  globalThis.window = win as any;
  globalThis.document = win.document;
  Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });
  globalThis.matchMedia =
    win.matchMedia ||
    ((q: string) =>
      ({
        matches: false,
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false
      }) as any);
  globalThis.ResizeObserver = win.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  globalThis.MutationObserver = win.MutationObserver || class { observe() {} disconnect() {} takeRecords() { return []; } };
  globalThis.MouseEvent = win.MouseEvent;
  globalThis.KeyboardEvent = win.KeyboardEvent;
  globalThis.getComputedStyle = win.getComputedStyle;
  globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: any) => setTimeout(cb, 0));
  globalThis.cancelAnimationFrame = win.cancelAnimationFrame || ((id: any) => clearTimeout(id));
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  if (!win.navigator.clipboard) {
    Object.defineProperty(win.navigator, "clipboard", {
      value: { writeText: async () => {}, write: async () => {} },
      configurable: true
    });
  }
  return dom;
}

function makePermitPair() {
  const originalLive: CsvPermitRecord = {
    id: "6101",
    formId: "6101",
    vrm: "RC61ABC",
    driverName: "Alex Driver",
    email: "correct@email.com",
    phone: "07700900111",
    hospital: "Whipps Cross Hospital",
    ward: "Acorn Ward",
    dateRequired: "2026-12-20",
    dateExpiry: "2026-12-26",
    validFrom: "2026-12-20",
    validTo: "2026-12-26",
    submissionDate: "2026-12-20T08:00:00.000Z",
    completionTime: "2026-12-20T08:00:00.000Z",
    voucherCode: "CODE6101",
    prePaidCode: "CODE6101",
    status: "PENDING",
    isDispatched: false
  };

  const newerDuplicate: CsvPermitRecord = {
    id: "6102",
    formId: "6102",
    vrm: "RC61ABC",
    driverName: "Alex Driver",
    email: "incorrect@email.com",
    phone: "07700900111",
    hospital: "Whipps Cross Hospital",
    ward: "Acorn Ward",
    dateRequired: "2026-12-20",
    dateExpiry: "2026-12-26",
    validFrom: "2026-12-20",
    validTo: "2026-12-26",
    submissionDate: "2026-12-20T10:00:00.000Z",
    completionTime: "2026-12-20T10:00:00.000Z",
    voucherCode: "CANCELLED",
    prePaidCode: "CANCELLED",
    status: "CANCELLED",
    isCancelled: true,
    cancellationReason: "DUPLICATE_VRM",
    noEmailResolvedAt: "2026-12-20T10:05:00.000Z"
  };

  return { originalLive, newerDuplicate };
}

describe("Alternative email recipient selection regression tests", () => {
  it("Test A – Initial email comparison: different email addresses open the recipient-selection popup", { skip: !jsdomAvailable }, async () => {
    const dom = setupJsdom();
    const { DispatchCentre } = await import("../components/DispatchCentre");
    const { originalLive, newerDuplicate } = makePermitPair();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [originalLive, newerDuplicate],
            vouchersDatabase: [],
            dispatchedKeys: ["6101"],
            unsentKeys: [],
            dateRangeFilter: "all",
            processingDate: "2026-12-20",
            onSelectRecord: () => {},
            onSendRecord: async () => {},
            vrmHistoryLoader: async () => ({ records: [], error: null })
          })
        );
      });

      const row = container.querySelector('tbody tr[data-row-id="6101"]') as HTMLElement;
      const sendOrUnsend = Array.from(row.querySelectorAll("button")).find(b => /send/i.test(b.textContent || ""))!;
      // Re-render as unsent/pending so button is Send
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [originalLive, newerDuplicate],
            vouchersDatabase: [],
            dispatchedKeys: [],
            unsentKeys: [],
            dateRangeFilter: "all",
            processingDate: "2026-12-20",
            onSelectRecord: () => {},
            onSendRecord: async () => {},
            vrmHistoryLoader: async () => ({ records: [], error: null })
          })
        );
      });
      assert.ok(sendOrUnsend);
      const sendBtn = Array.from(container.querySelector('tbody tr[data-row-id="6101"]')!.querySelectorAll("button")).find(
        b => b.textContent?.trim() === "Send"
      )!;
      await act(async () => {
        sendBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      });

      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
      assert.ok(dialog, "Recipient-selection popup must appear when email addresses differ");
      assert.ok(dialog.textContent?.includes("correct@email.com"));
      assert.ok(dialog.textContent?.includes("incorrect@email.com"));
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("Test B – Previously dispatched original/replaced candidate still triggers recipient comparison", async () => {
    const { findNewestReplacedRecipientForLiveRow } = await import("../utils/csvParser");
    const { originalLive, newerDuplicate } = makePermitPair();

    // Both records are marked dispatched (e.g., previously sent or cancellation email sent)
    const candidate = findNewestReplacedRecipientForLiveRow(
      { ...originalLive, isDispatched: true, status: "SENT" },
      [
        { ...originalLive, isDispatched: true, status: "SENT" },
        { ...newerDuplicate, isDispatched: true }
      ],
      ["6101", "6102"],
      [],
      (rec) => String(rec.formId) === "6101" || String(rec.formId) === "6102",
      {}
    );

    assert.ok(candidate, "Previously dispatched historical candidate must still be found");
    assert.equal(candidate?.liveEmail, "correct@email.com");
    assert.equal(candidate?.resolvedReplacedEmail, "incorrect@email.com");
    assert.equal(candidate?.differs, true);
  });

  it("Test C & D – Unsend and repeated retries always display the popup again with both email addresses", { skip: !jsdomAvailable }, async () => {
    const dom = setupJsdom();
    const { DispatchCentre } = await import("../components/DispatchCentre");
    const { originalLive, newerDuplicate } = makePermitPair();

    let dispatchedKeys: string[] = [];
    let unsentKeys: string[] = [];
    const sendLog: Array<{ emailOverride?: string; recordEmail?: string }> = [];

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    const renderView = async () => {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [
              {
                ...originalLive,
                status: dispatchedKeys.includes("6101") ? "SENT" : "PENDING",
                isDispatched: dispatchedKeys.includes("6101")
              },
              newerDuplicate
            ],
            vouchersDatabase: [],
            dispatchedKeys: [...dispatchedKeys],
            unsentKeys: [...unsentKeys],
            dateRangeFilter: "all",
            processingDate: "2026-12-20",
            onSelectRecord: () => {},
            onSendRecord: async (rec: any, _clip: any, override: any) => {
              sendLog.push({ emailOverride: override?.email, recordEmail: rec.email });
              dispatchedKeys = ["6101"];
              unsentKeys = [];
            },
            onUnsendRecord: async () => {
              dispatchedKeys = [];
              unsentKeys = ["6101"];
            },
            vrmHistoryLoader: async () => ({ records: [], error: null })
          })
        );
      });
    };

    try {
      await renderView();

      for (let attempt = 1; attempt <= 3; attempt++) {
        // Click Send
        const sendBtn = Array.from(container.querySelector('tbody tr[data-row-id="6101"]')!.querySelectorAll("button")).find(
          b => b.textContent?.trim() === "Send"
        ) as HTMLButtonElement;
        assert.ok(sendBtn, `Attempt ${attempt}: Send button must exist`);

        await act(async () => {
          sendBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });

        const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
        assert.ok(dialog, `Attempt ${attempt}: popup must appear on Send`);
        assert.ok(dialog.textContent?.includes("correct@email.com"), `Attempt ${attempt}: original email must be shown`);
        assert.ok(dialog.textContent?.includes("incorrect@email.com"), `Attempt ${attempt}: new email must be shown`);

        // Choose new (incorrect) email on odd attempts, original (correct) email on even attempts
        const radioValue = attempt % 2 === 1 ? "newest" : "live";
        const expectedChoice = attempt % 2 === 1 ? "incorrect@email.com" : "correct@email.com";
        const radioInput = dialog.querySelector(`input[type="radio"][value="${radioValue}"]`) as HTMLInputElement;
        const continueBtn = Array.from(dialog.querySelectorAll("button")).find(b => b.textContent?.trim() === "Continue to email") as HTMLButtonElement;
        assert.ok(radioInput && continueBtn, `Attempt ${attempt}: radio card and Continue to email button must exist`);
        assert.equal(continueBtn.disabled, true, `Attempt ${attempt}: Continue to email must start disabled`);

        await act(async () => {
          radioInput.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
        assert.equal(continueBtn.disabled, false, `Attempt ${attempt}: Continue to email must enable after selection`);
        await act(async () => {
          continueBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          await new Promise(r => setTimeout(r, 15));
        });
        assert.equal(sendLog[sendLog.length - 1].emailOverride, expectedChoice, `Attempt ${attempt}: chosen email must be passed`);
        assert.equal(sendLog[sendLog.length - 1].recordEmail, "correct@email.com", `Attempt ${attempt}: stored record email must remain unchanged`);

        await renderView();

        // Click Unsend and confirm
        const unsendBtn = Array.from(container.querySelector('tbody tr[data-row-id="6101"]')!.querySelectorAll("button")).find(
          b => b.textContent?.trim() === "Unsend"
        ) as HTMLButtonElement;
        assert.ok(unsendBtn, `Attempt ${attempt}: Unsend button must exist after send`);
        await act(async () => {
          unsendBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
        const confirmDialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
        const yesBtn = Array.from(confirmDialog.querySelectorAll("button")).find(b => b.textContent?.trim() === "Yes")!;
        await act(async () => {
          yesBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          await new Promise(r => setTimeout(r, 15));
        });
        await renderView();
      }

      assert.equal(sendLog.length, 3);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("Test E – Same email after trim and lowercase normalisation does not open the popup", async () => {
    const { findNewestReplacedRecipientForLiveRow } = await import("../utils/csvParser");
    const { originalLive, newerDuplicate } = makePermitPair();

    const candidate = findNewestReplacedRecipientForLiveRow(
      { ...originalLive, email: "  Correct@Email.COM  " },
      [
        { ...originalLive, email: "  Correct@Email.COM  " },
        { ...newerDuplicate, email: "correct@email.com" }
      ],
      [],
      ["6101"],
      undefined,
      {}
    );

    assert.ok(candidate, "Relationship should still be resolved");
    assert.equal(candidate?.differs, false, "Trimmed lowercase matching email and name must not trigger popup");
  });

  it("Test F – PermitCard and dispatch tracking record the exact selected recipient email (original or new)", { skip: !jsdomAvailable }, async () => {
    const dom = setupJsdom();
    const { PermitCard } = await import("../components/PermitCard");
    const { originalLive, newerDuplicate } = makePermitPair();
    const { executeReplacementResendTransaction } = await import("../App");

    const openedUrls: string[] = [];
    const origOpen = dom.window.open;
    dom.window.open = ((url: string) => {
      openedUrls.push(String(url));
      return null;
    }) as any;
    const origAnchorClick = dom.window.HTMLAnchorElement.prototype.click;
    dom.window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.href) openedUrls.push(String(this.href));
    };

    const dispatchedEmails: string[] = [];
    const cardRef = React.createRef<any>();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(PermitCard, {
            ref: cardRef,
            data: {
              ...originalLive,
              name: originalLive.driverName,
              site: originalLive.hospital,
              todayDate: "2026-12-20",
              duration: "7 days"
            } as any,
            database: [originalLive, newerDuplicate],
            dispatchedKeys: [],
            unsentKeys: ["6101"],
            markAsDispatched: async (_vrm?: string, email?: string) => {
              dispatchedEmails.push(String(email ?? ""));
              return true;
            },
            unmarkAsDispatched: async () => true
          } as any)
        );
      });

      // 1. Choose ORIGINAL email (correct@email.com)
      await act(async () => {
        await cardRef.current.sendOne(originalLive, {
          recipientOverride: { driverName: "Alex Driver", email: "  Correct@Email.com  " }
        });
      });
      assert.equal(dispatchedEmails[0], "correct@email.com", "Dispatch tracking must record normalized original email");
      assert.ok(openedUrls[0]?.includes(encodeURIComponent("correct@email.com")), "Compose URL must target original email");

      // 2. Choose NEW email (incorrect@email.com)
      await act(async () => {
        await cardRef.current.sendOne(originalLive, {
          recipientOverride: { driverName: "Alex Driver", email: "  INCORRECT@Email.com " }
        });
      });
      assert.equal(dispatchedEmails[1], "incorrect@email.com", "Dispatch tracking must record normalized new email");
      assert.ok(openedUrls[1]?.includes(encodeURIComponent("incorrect@email.com")), "Compose URL must target new email");

      // 3. executeReplacementResendTransaction must pass selected override email to markAsDispatched without mutating stored record
      const txDispatchedEmails: string[] = [];
      let storedEmail = "";
      await executeReplacementResendTransaction(
        { ...originalLive, replacementCode: "REP_6101", isDispatched: true, status: "SENT" },
        undefined,
        {
          getFormData: () => ({ ...originalLive, todayDate: "2026-12-20" } as any),
          getDatabase: () => [{ ...originalLive, isDispatched: true, status: "SENT" }, newerDuplicate],
          getVouchersDatabase: () => [{ code: "REP_6101", validFrom: "2026-12-20", validTo: "2026-12-26", status: "active", isUsed: false }],
          getCustomVouchers: () => ({}),
          getEmailTracking: () => ({}),
          applyEmailTracking: () => {},
          applyVouchersDatabase: () => {},
          applyDatabase: (next) => { storedEmail = next.find(r => String(r.formId) === "6101")?.email || ""; },
          applyCustomVouchers: () => {},
          applyFormData: () => {},
          storageMode: "offline",
          isSupabaseConfigured: () => false,
          checkVrmBlocked: async () => false,
          resendEmailApi: async () => ({ ok: true, status: 200 }),
          confirmEmailApi: async () => true,
          revertEmailApi: async () => true,
          updatePermitInSupabase: async () => true,
          refreshFromSupabase: async () => true,
          markAsDispatched: async (_vrm, email) => { txDispatchedEmails.push(String(email ?? "")); return true; },
          isRecordCurrentlyDispatched: (rec) => String(rec.formId) === "6101",
          getDispatchSnapshot: () => ({ dispatchedKeys: ["6101"], dispatchDates: {}, dispatchBy: {}, unsentKeys: [] }),
          selectRecord: () => {},
          sendOne: async () => true,
          showToast: () => {}
        },
        { driverName: "Alex Driver", email: "  INCORRECT@Email.com  " }
      );
      assert.equal(txDispatchedEmails[0], "incorrect@email.com", "Replacement transaction must track selected normalized email");
      assert.equal(storedEmail, "correct@email.com", "Stored permit record email must never be overwritten");
    } finally {
      dom.window.open = origOpen;
      dom.window.HTMLAnchorElement.prototype.click = origAnchorClick;
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it("Test G – Changing dispatch status between dispatched and unsent preserves the historical relationship", async () => {
    const { findNewestReplacedRecipientForLiveRow } = await import("../utils/csvParser");
    const { originalLive, newerDuplicate } = makePermitPair();

    const states: Array<{ label: string; dispatchedKeys: string[]; unsentKeys: string[] }> = [
      { label: "neither dispatched", dispatchedKeys: [], unsentKeys: [] },
      { label: "live dispatched", dispatchedKeys: ["6101"], unsentKeys: [] },
      { label: "live unsent", dispatchedKeys: [], unsentKeys: ["6101"] },
      { label: "replaced dispatched", dispatchedKeys: ["6102"], unsentKeys: ["6101"] },
      { label: "both dispatched", dispatchedKeys: ["6101", "6102"], unsentKeys: [] }
    ];

    for (const s of states) {
      const candidate = findNewestReplacedRecipientForLiveRow(
        originalLive,
        [originalLive, newerDuplicate],
        s.dispatchedKeys,
        s.unsentKeys,
        undefined,
        {}
      );
      assert.ok(candidate, `State '${s.label}': historical relationship must remain intact`);
      assert.equal(candidate?.liveRowId, "6101");
      assert.equal(candidate?.newestReplacedRowId, "6102");
      assert.equal(candidate?.liveEmail, "correct@email.com");
      assert.equal(candidate?.resolvedReplacedEmail, "incorrect@email.com");
      assert.equal(candidate?.differs, true);
    }
  });
});
