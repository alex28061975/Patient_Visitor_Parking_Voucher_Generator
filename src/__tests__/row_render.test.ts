import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { getRecordPrimaryKey, getRecordKeys } from '../utils/dispatchUtils';

const require = createRequire(import.meta.url);
let jsdomAvailable = false;
let JSDOMClass: any = null;
try {
  const jsdomPkg = require('jsdom');
  JSDOMClass = jsdomPkg.JSDOM;
  jsdomAvailable = true;
} catch {
  jsdomAvailable = false;
}

describe('DispatchCentre Row Render & Replacement Lock Test Suite (row_render.test.ts)', { skip: !jsdomAvailable }, () => {
  function setupJsdom() {
    try {
      const dom = new JSDOMClass('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'http://localhost/'
      });
      const win = dom.window;
      globalThis.window = win as any;
      globalThis.document = win.document;
      Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
      globalThis.localStorage = {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
        clear: () => {}
      } as any;
      globalThis.matchMedia = win.matchMedia || ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as any);
      globalThis.ResizeObserver = win.ResizeObserver || class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      globalThis.MutationObserver = win.MutationObserver || class {
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
      };
      globalThis.MouseEvent = win.MouseEvent;
      globalThis.getComputedStyle = win.getComputedStyle;
      globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));
      return dom;
    } catch (err) {
      throw new Error(`Failed to initialize jsdom setup: ${err}`);
    }
  }

  const permitBase = {
    id: '1',
    formId: '100',
    vrm: 'AB12CDE',
    driverName: 'Test Driver',
    dateRequired: '2026-11-04',
    validFrom: '2026-11-04',
    validTo: '2026-11-10',
    hospital: 'Whipps Cross Hospital',
    ward: 'Acorn Ward',
    status: 'SENT'
  };

  it('Scenario 1: Permit already SENT, in dispatchedKeys, with replacementCode set', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    let sendCalls = 0;
    let resendCalls = 0;
    const mockOnSendRecord = () => { sendCalls++; };
    const mockOnResendRecord = () => { resendCalls++; };

    const permitScenario1 = {
      ...permitBase,
      replacementCode: 'REP_CODE_1',
      isResend: true,
      emailTemplate: 'replacement' as const
    };

    const keys = [getRecordPrimaryKey(permitScenario1), ...getRecordKeys(permitScenario1)].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitScenario1],
          vouchersDatabase: [{ code: 'REP_CODE_1', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: {
            id: '1',
            formId: '100',
            vrm: 'AB12CDE',
            replacementCode: 'REP_CODE_1',
            isResend: true,
            emailTemplate: 'replacement'
          },
          onSelectRecord: () => {},
          onSendRecord: mockOnSendRecord,
          onResendRecord: mockOnResendRecord,
          onUnsendRecord: () => {},
          onEditRecord: () => {}
        })
      );
    });

    const rowBefore = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(rowBefore, 'Row for permit AB12CDE must exist');
    assert.ok(rowBefore.textContent?.includes('REPLACEMENT'), 'Scenario 1: Row must show REPLACEMENT badge before click');
    assert.ok(rowBefore.textContent?.includes('Resend'), 'Scenario 1: Row must show Resend button before click');

    await act(async () => {
      rowBefore.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });

    const rowAfter = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(rowAfter, 'Row for permit AB12CDE must exist after click');
    assert.ok(rowAfter.textContent?.includes('REPLACEMENT'), 'Scenario 1: Row must show REPLACEMENT badge after click');
    assert.ok(rowAfter.textContent?.includes('Resend'), 'Scenario 1: Row must show Resend button after click');
    assert.equal(sendCalls, 0, 'Scenario 1: send mock was never called');
    assert.equal(resendCalls, 0, 'Scenario 1: resend mock was never called');
  });

  it('Scenario 2: Flip-flop (unsent -> sent -> unsent with replacement)', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const permitScenario2 = {
      ...permitBase,
      replacementCode: 'REP_CODE_2',
      isResend: true,
      status: 'PENDING'
    };

    const keys = [getRecordPrimaryKey(permitScenario2), ...getRecordKeys(permitScenario2)].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitScenario2],
          vouchersDatabase: [{ code: 'REP_CODE_2', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: [],
          unsentKeys: keys,
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: {
            id: '1',
            formId: '100',
            vrm: 'AB12CDE',
            replacementCode: 'REP_CODE_2',
            isResend: true,
            emailTemplate: 'replacement'
          },
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    let row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.ok(row.textContent?.includes('REPLACEMENT'), 'Scenario 2a: Unsent with replacement shows REPLACEMENT');
    assert.ok(row.textContent?.includes('Resend'), 'Scenario 2a: Unsent with replacement shows Resend');

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitScenario2],
          vouchersDatabase: [{ code: 'REP_CODE_2', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.ok(row.textContent?.includes('REPLACEMENT'), 'Scenario 2b: Marked sent still shows REPLACEMENT');
    assert.ok(row.textContent?.includes('Resend'), 'Scenario 2b: Marked sent still shows Resend');

    // Re-render as unsent again (unsentKeys = keys, dispatchedKeys = [])
    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitScenario2],
          vouchersDatabase: [{ code: 'REP_CODE_2', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: [],
          unsentKeys: keys,
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.ok(row.textContent?.includes('REPLACEMENT'), 'Scenario 2c: Unsent again still shows REPLACEMENT');
    assert.ok(row.textContent?.includes('Resend'), 'Scenario 2c: Unsent again still shows Resend');
  });

  it('Scenario 3: Resend pressed and completed successfully', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    let resendCalls = 0;
    const mockOnResendRecord = () => { resendCalls++; };

    const permitScenario3Active = {
      ...permitBase,
      replacementCode: 'REP_CODE_3',
      isResend: true,
      emailTemplate: 'replacement' as const
    };

    const keys = [getRecordPrimaryKey(permitScenario3Active), ...getRecordKeys(permitScenario3Active)].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitScenario3Active],
          vouchersDatabase: [{ code: 'REP_CODE_3', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: {
            id: '1',
            formId: '100',
            vrm: 'AB12CDE',
            replacementCode: 'REP_CODE_3',
            isResend: true,
            emailTemplate: 'replacement'
          },
          onSelectRecord: () => {},
          onResendRecord: mockOnResendRecord,
          onUnsendRecord: () => {}
        })
      );
    });

    const resendBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Resend'));
    await act(async () => {
      resendBtn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(resendCalls, 1, 'Scenario 3: onResendRecord called exactly once');

    const permitScenario3Completed = {
      ...permitBase,
      voucherCode: 'REP_CODE_3',
      prePaidCode: 'REP_CODE_3',
      originalVoucherCode: 'OLD_CODE',
      replacementCode: undefined,
      isResend: false,
      emailType: undefined,
      emailTemplate: undefined,
      status: 'SENT'
    };

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitScenario3Completed],
          vouchersDatabase: [{ code: 'REP_CODE_3', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          onSelectRecord: () => {},
          onResendRecord: mockOnResendRecord,
          onUnsendRecord: () => {}
        })
      );
    });

    const row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.ok(row.textContent?.includes('SENT'), 'Scenario 3: Completed resend shows SENT');
    assert.ok(row.textContent?.includes('Unsend'), 'Scenario 3: Completed resend shows Unsend');
    assert.equal(row.textContent?.includes('REPLACEMENT'), false, 'Scenario 3: REPLACEMENT badge not shown in row');
  });

  it('Scenario D: Stale local state after a completed resend', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const permitStaleActive = {
      ...permitBase,
      replacementCode: 'NEW222',
      isResend: true,
      emailType: 'RESEND_CONCESSION',
      emailTemplate: 'replacement' as const
    };

    const keys = [getRecordPrimaryKey(permitStaleActive), ...getRecordKeys(permitStaleActive)].filter(Boolean) as string[];

    const staleFormData = {
      id: '1',
      formId: '100',
      vrm: 'AB12CDE',
      replacementCode: 'NEW222',
      isResend: true,
      emailType: 'RESEND_CONCESSION',
      emailTemplate: 'replacement'
    };

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitStaleActive],
          vouchersDatabase: [{ code: 'NEW222', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: staleFormData,
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    let row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.ok(row.textContent?.includes('REPLACEMENT'), 'Scenario D: Stale active state shows REPLACEMENT');
    assert.ok(row.textContent?.includes('Resend'), 'Scenario D: Stale active state shows Resend');

    await act(async () => {
      row?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });

    row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.ok(row.textContent?.includes('REPLACEMENT'), 'Scenario D: Selected row still shows REPLACEMENT');
    assert.ok(row.textContent?.includes('Resend'), 'Scenario D: Selected row still shows Resend');

    const permitCompleted = {
      ...permitBase,
      voucherCode: 'NEW222',
      replacementCode: undefined,
      isResend: false,
      emailType: undefined,
      emailTemplate: undefined,
      status: 'SENT'
    };

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitCompleted],
          vouchersDatabase: [{ code: 'NEW222', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: staleFormData,
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    const rowCompleted = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(rowCompleted, 'Row exists');
    assert.ok(rowCompleted.textContent?.includes('SENT'), 'Scenario D: Completed resend with stale form data shows SENT');
    assert.ok(rowCompleted.textContent?.includes('Unsend'), 'Scenario D: Completed resend with stale form data shows Unsend');
    assert.equal(rowCompleted.textContent?.includes('REPLACEMENT'), false, 'Scenario D: REPLACEMENT badge is cleared despite stale form data');
  });

  it('Scenario E: Replacement state authoritative on permit record (negative for stale formData, positive for saved record)', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const permitWithoutRep = {
      ...permitBase,
      voucherCode: 'OLD_CODE_1',
      replacementCode: undefined,
      status: 'SENT'
    };

    const keys = [getRecordPrimaryKey(permitWithoutRep), ...getRecordKeys(permitWithoutRep)].filter(Boolean) as string[];

    const staleFormData = {
      id: '1',
      formId: '100',
      vrm: 'AB12CDE',
      replacementCode: 'NEW_REP_999',
      isResend: true,
      emailType: 'RESEND_CONCESSION',
      emailTemplate: 'replacement' as const
    };

    // Negative test: stale formData replacementCode alone does NOT show REPLACEMENT when permit record has no replacementCode
    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitWithoutRep],
          vouchersDatabase: [{ code: 'NEW_REP_999', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: staleFormData,
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    let row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.equal(row.textContent?.includes('REPLACEMENT'), false, 'Scenario E (Negative): Stale formData replacement does not show REPLACEMENT');
    assert.equal(row.textContent?.includes('Resend'), false, 'Scenario E (Negative): Stale formData replacement does not show Resend');

    // Positive test: genuinely saved permit record with pending replacementCode displays REPLACEMENT + Resend
    const permitWithSavedRep = {
      ...permitWithoutRep,
      replacementCode: 'NEW_REP_999'
    };

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitWithSavedRep],
          vouchersDatabase: [{ code: 'NEW_REP_999', validFrom: '2026-11-04', validTo: '2026-11-10', status: 'active' }],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: staleFormData,
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Row exists');
    assert.ok(row.textContent?.includes('REPLACEMENT'), 'Scenario E (Positive): Saved permit record with replacementCode shows REPLACEMENT');
    assert.ok(row.textContent?.includes('Resend'), 'Scenario E (Positive): Saved permit record with replacementCode shows Resend');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Scenario F: Selecting a SENT row with stale legacy replacement flags does not activate replacement', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const staleFlagsOnly = {
      ...permitBase,
      status: 'SENT',
      isDispatched: true,
      replacementCode: undefined,
      originalVoucherCode: 'OLD_CODE',
      isResend: true,
      emailType: 'RESEND_CONCESSION',
      emailTemplate: 'replacement' as const
    };
    const keys = [getRecordPrimaryKey(staleFlagsOnly), ...getRecordKeys(staleFlagsOnly)].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [staleFlagsOnly],
          vouchersDatabase: [],
          dispatchedKeys: keys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          formData: {
            id: staleFlagsOnly.id,
            formId: staleFlagsOnly.formId,
            vrm: staleFlagsOnly.vrm,
            originalVoucherCode: 'OLD_CODE',
            replacementCode: undefined,
            isResend: true,
            emailType: 'RESEND_CONCESSION',
            emailTemplate: 'replacement'
          },
          onSelectRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    let row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Scenario F: Row exists');
    assert.ok(row.textContent?.includes('SENT'), 'Scenario F: Existing permit remains SENT');
    assert.ok(row.textContent?.includes('Unsend'), 'Scenario F: Existing permit retains Unsend');
    assert.equal(row.textContent?.includes('REPLACEMENT'), false, 'Scenario F: Legacy flags do not display REPLACEMENT');
    assert.equal(row.textContent?.includes('Resend'), false, 'Scenario F: Legacy flags do not display Resend');

    await act(async () => {
      row?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });

    row = Array.from(container.querySelectorAll('tr')).find(tr => tr.textContent?.includes('AB12CDE'));
    assert.ok(row, 'Scenario F: Row remains rendered after selection');
    assert.equal(row.textContent?.includes('REPLACEMENT'), false, 'Scenario F: Row selection cannot activate REPLACEMENT');
    assert.equal(row.textContent?.includes('Resend'), false, 'Scenario F: Row selection cannot activate Resend');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Scenario G: Top-right header renders a single clean coverage pill without a duplicate warning badge', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // 1) Active future codes -> single green pill (● Cover to DD/MM · Xd)
    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitBase],
          vouchersDatabase: [
            {
              code: 'ACTIVE_FUTURE_1',
              hospital: 'Whipps Cross Hospital',
              validFrom: '2099-12-19',
              validTo: '2099-12-25',
              status: 'active',
              isUsed: false
            }
          ],
          dispatchedKeys: [],
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          onSelectRecord: () => {}
        })
      );
    });

    let coverBadge = container.querySelector('[data-testid="voucher-cover-badge"]');
    let warningBadge = container.querySelector('[data-testid="voucher-batch-warning-badge"]');
    assert.ok(coverBadge, 'Scenario G: Single coverage badge must render for active codes');
    assert.ok(coverBadge.textContent?.includes('Cover to 19/12 ·') && !coverBadge.textContent?.includes('●'), `Expected green Cover to 19/12 tile without leading dot, got: ${coverBadge.textContent}`);
    assert.equal(warningBadge, null, 'Scenario G: No duplicate warning pill should render');

    // 1b) Active batch with validFrom 6 calendar days from today -> single amber pill (▲ Cover to DD/MM · 6d)
    const todayLocal = new Date();
    todayLocal.setHours(0, 0, 0, 0);
    const sixDaysOut = new Date(todayLocal.getTime() + 6 * 86400000);
    const twelveDaysOut = new Date(todayLocal.getTime() + 12 * 86400000);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const todayIsoLocal = `${todayLocal.getFullYear()}-${pad2(todayLocal.getMonth() + 1)}-${pad2(todayLocal.getDate())}`;
    const sixOutIso = `${sixDaysOut.getFullYear()}-${pad2(sixDaysOut.getMonth() + 1)}-${pad2(sixDaysOut.getDate())}`;
    const twelveOutIso = `${twelveDaysOut.getFullYear()}-${pad2(twelveDaysOut.getMonth() + 1)}-${pad2(twelveDaysOut.getDate())}`;
    const sixOutDDMM = `${pad2(sixDaysOut.getDate())}/${pad2(sixDaysOut.getMonth() + 1)}`;

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitBase],
          vouchersDatabase: [
            {
              code: 'ACTIVE_6D',
              hospital: 'Whipps Cross Hospital',
              validFrom: sixOutIso,
              validTo: twelveOutIso,
              status: 'active',
              isUsed: false
            }
          ],
          dispatchedKeys: [],
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: todayIsoLocal,
          onSelectRecord: () => {}
        })
      );
    });

    coverBadge = container.querySelector('[data-testid="voucher-cover-badge"]');
    assert.ok(coverBadge, 'Scenario G: Amber 6d coverage badge must render');
    assert.ok(coverBadge.textContent?.includes('▲') && coverBadge.textContent?.includes(`Cover to ${sixOutDDMM} · 6d`), `Expected ▲ Cover to ${sixOutDDMM} · 6d, got: ${coverBadge.textContent}`);
    assert.ok(coverBadge.className.includes('text-amber-800'), 'Scenario G: 6d <= 7d state must use amber warning styling');

    // 2) All codes used/exhausted in a batch starting 2099-12-19 -> single red pill (▲ Cover to 19/12 · 0d)
    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitBase],
          vouchersDatabase: [
            {
              code: 'USED_ONLY_1',
              hospital: 'Whipps Cross Hospital',
              validFrom: '2099-12-19',
              validTo: '2099-12-25',
              status: 'used',
              isUsed: true
            }
          ],
          dispatchedKeys: [],
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          onSelectRecord: () => {}
        })
      );
    });

    coverBadge = container.querySelector('[data-testid="voucher-cover-badge"]');
    warningBadge = container.querySelector('[data-testid="voucher-batch-warning-badge"]');
    assert.ok(coverBadge, 'Scenario G: Single coverage badge must remain visible when all active codes are used');
    assert.ok(coverBadge.textContent?.includes('▲') && coverBadge.textContent?.includes('Cover to 19/12 · 0d'), `Expected ▲ Cover to 19/12 · 0d, got: ${coverBadge.textContent}`);
    assert.ok(coverBadge.className.includes('text-red-700'), 'Scenario G: Exhausted state must style pill red');
    assert.equal(warningBadge, null, 'Scenario G: Duplicate second warning pill must not render');

    // 3) Completely empty vouchersDatabase -> single red pill (▲ Cover to --/-- · 0d)
    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [permitBase],
          vouchersDatabase: [],
          dispatchedKeys: [],
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-11-04',
          onSelectRecord: () => {}
        })
      );
    });

    coverBadge = container.querySelector('[data-testid="voucher-cover-badge"]');
    warningBadge = container.querySelector('[data-testid="voucher-batch-warning-badge"]');
    assert.ok(coverBadge, 'Scenario G: Single coverage badge must remain visible when vouchersDatabase is empty');
    assert.ok(coverBadge.textContent?.includes('▲') && coverBadge.textContent?.includes('Cover to --/-- · 0d'), `Expected ▲ Cover to --/-- · 0d, got: ${coverBadge.textContent}`);
    assert.equal(warningBadge, null, 'Scenario G: Duplicate second warning pill must not render when empty');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Scenario H: Split action button and adjacent chevron share unified colour, hover, focus, and border styling across Send, Unsend, Resend, and Send replacement', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const pendingSendPermit = {
      ...permitBase,
      id: '10',
      formId: '101',
      vrm: 'PEND01',
      driverName: 'Pending Send Driver',
      dateRequired: '2026-12-01',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      status: 'PENDING'
    };

    const sentUnsendPermit = {
      ...permitBase,
      id: '11',
      formId: '102',
      vrm: 'SENT02',
      driverName: 'Sent Unsend Driver',
      dateRequired: '2026-12-01',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      status: 'SENT'
    };

    const pendingResendPermit = {
      ...permitBase,
      id: '12',
      formId: '103',
      vrm: 'REP03',
      driverName: 'Pending Resend Driver',
      dateRequired: '2026-12-01',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      replacementCode: 'VCH_REP_103',
      isResend: true,
      emailTemplate: 'replacement' as const,
      status: 'SENT'
    };

    const reappliedCancelPermit = {
      ...permitBase,
      id: '13',
      formId: '104',
      vrm: 'SENT02',
      driverName: 'Reapplied Cancel Driver',
      dateRequired: '2026-12-01',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      submissionTime: '2026-12-02T10:00:00Z',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM' as const,
      status: 'CANCELLED'
    };

    const sentKeys = [
      getRecordPrimaryKey(sentUnsendPermit),
      ...getRecordKeys(sentUnsendPermit),
      getRecordPrimaryKey(pendingResendPermit),
      ...getRecordKeys(pendingResendPermit)
    ].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [pendingSendPermit, sentUnsendPermit, pendingResendPermit, reappliedCancelPermit],
          vouchersDatabase: [
            { code: 'VCH_REP_103', validFrom: '2026-12-01', validTo: '2026-12-07', status: 'active' }
          ],
          dispatchedKeys: sentKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-12-02',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    const getActionInfo = (driverName: string) => {
      const row = Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes(driverName));
      assert.ok(row, `Row for ${driverName} must exist`);
      const actionsCell = row.querySelectorAll('td')[12];
      assert.ok(actionsCell, `Actions cell for ${driverName} must exist`);
      const buttons = Array.from(actionsCell.querySelectorAll('button')) as HTMLButtonElement[];
      const mainBtn = buttons[1] as HTMLButtonElement;
      const moreBtn = actionsCell.querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement | null;
      const spacer = actionsCell.querySelector('span[aria-hidden="true"].w-\\[22px\\]') as HTMLSpanElement | null;
      assert.ok(mainBtn.className.includes('rounded-md'), `${driverName} main button must have rounded-md`);
      return { buttons, mainBtn, moreBtn, spacer };
    };

    // 1. Normal Send -> blue (#1d75f2 / hover #1565d8 / focus ring-blue-200), neutral ⋮ button (for Check vehicle registration)
    const sendInfo = getActionInfo('Pending Send Driver');
    assert.equal(sendInfo.mainBtn.textContent?.trim(), 'Send');
    assert.equal(sendInfo.buttons.length, 4);
    assert.ok(sendInfo.moreBtn);
    assert.equal(sendInfo.moreBtn, sendInfo.buttons[2]);
    assert.equal(sendInfo.moreBtn.title, 'More actions');
    assert.equal(sendInfo.moreBtn.className.includes('bg-[#1d75f2]'), false, '⋮ button must be neutral, not blue');
    for (const cls of ['bg-[#1d75f2]', 'hover:bg-[#1565d8]', 'text-white', 'focus-visible:ring-blue-200']) {
      assert.ok(sendInfo.mainBtn.className.includes(cls), `Send main button missing ${cls}`);
    }

    // 2. Normal Unsend -> red (#dc2626 / hover #b91c1c / focus ring-red-200), neutral ⋮ button
    const unsendInfo = getActionInfo('Sent Unsend Driver');
    assert.equal(unsendInfo.mainBtn.textContent?.trim(), 'Unsend');
    assert.equal(unsendInfo.buttons.length, 4);
    assert.ok(unsendInfo.moreBtn);
    assert.equal(unsendInfo.moreBtn, unsendInfo.buttons[2]);
    assert.equal(unsendInfo.moreBtn.title, 'More actions');
    assert.equal(unsendInfo.moreBtn.className.includes('bg-[#dc2626]'), false, '⋮ button must be neutral, not red');
    for (const cls of ['bg-[#dc2626]', 'hover:bg-[#b91c1c]', 'text-white', 'focus-visible:ring-red-200']) {
      assert.ok(unsendInfo.mainBtn.className.includes(cls), `Unsend main button missing ${cls}`);
    }

    // 3. Pending Resend -> solid amber (bg-amber-600 / hover:bg-amber-700 / focus ring-amber-200), no ⋮ button (spacer kept)
    const resendInfo = getActionInfo('Pending Resend Driver');
    assert.equal(resendInfo.mainBtn.textContent?.trim(), 'Resend');
    assert.equal(resendInfo.buttons.length, 3);
    assert.equal(resendInfo.moreBtn, null);
    assert.ok(resendInfo.spacer);
    for (const cls of ['bg-amber-600', 'hover:bg-amber-700', 'text-white', 'focus-visible:ring-amber-200']) {
      assert.ok(resendInfo.mainBtn.className.includes(cls), `Resend main button missing ${cls}`);
    }

    // 4. Send replacement -> solid amber + neutral ⋮ button opening fallback dropdown menu
    const sendRepInfo = getActionInfo('Reapplied Cancel Driver');
    assert.equal(sendRepInfo.mainBtn.textContent?.trim(), 'Send replacement');
    assert.equal(sendRepInfo.buttons.length, 4);
    assert.ok(sendRepInfo.moreBtn);
    assert.equal(sendRepInfo.moreBtn, sendRepInfo.buttons[2]);
    assert.equal(sendRepInfo.moreBtn.title, 'More actions');
    assert.equal(sendRepInfo.moreBtn.className.includes('bg-amber-600'), false, '⋮ button must be neutral');
    for (const cls of ['bg-amber-600', 'hover:bg-amber-700', 'text-white', 'focus-visible:ring-amber-200']) {
      assert.ok(sendRepInfo.mainBtn.className.includes(cls), `Send replacement main button missing ${cls}`);
    }

    await act(async () => {
      sendRepInfo.moreBtn!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    const dropdownMenu = document.body.querySelector('[role="menu"][aria-label="Fallback permit actions"]');
    assert.ok(dropdownMenu, 'Clicking Send replacement ⋮ button must open fallback actions dropdown menu');
    assert.ok(dropdownMenu.textContent?.includes('Send cancellation'), 'Fallback dropdown menu must keep existing Send cancellation item');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Scenario I: "Code not in latest voucher export" badge shows on PENDING permits only and is hidden on SENT, REPLACED, and CANCELLED permits', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const pendingPermit = {
      ...permitBase,
      id: '901',
      formId: '901',
      vrm: 'PND901A',
      driverName: 'Pending Missing Code Driver',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T09:00:00Z',
      voucherCode: 'STALE_PND_901',
      status: 'PENDING'
    };

    const sentPermit = {
      ...permitBase,
      id: '902',
      formId: '902',
      vrm: 'SNT902B',
      driverName: 'Sent Earlier Batch Driver',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T09:05:00Z',
      voucherCode: 'STALE_SNT_902',
      status: 'SENT'
    };

    const originalReplacedTarget = {
      ...permitBase,
      id: '903',
      formId: '903',
      vrm: 'REP903C',
      driverName: 'Original Replaced Driver',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T08:00:00Z',
      voucherCode: 'STALE_REP_903',
      originalVoucherCode: 'OLD_REP_903',
      replacementSentAt: '2026-12-11T10:30:00Z',
      status: 'SENT'
    };

    const replacedReappPermit = {
      ...permitBase,
      id: '904',
      formId: '904',
      vrm: 'REP903C',
      driverName: 'Replaced Reapplication Driver',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T10:00:00Z',
      voucherCode: 'STALE_REP_903',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM' as const,
      status: 'CANCELLED'
    };

    const cancelledPermit = {
      ...permitBase,
      id: '905',
      formId: '905',
      vrm: 'CNC905D',
      driverName: 'Cancelled Permit Driver',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T09:10:00Z',
      voucherCode: 'STALE_CNC_905',
      isCancelled: true,
      cancellationReason: 'MANUAL' as const,
      status: 'CANCELLED'
    };

    const sentKeys = [
      getRecordPrimaryKey(sentPermit),
      ...getRecordKeys(sentPermit),
      getRecordPrimaryKey(originalReplacedTarget),
      ...getRecordKeys(originalReplacedTarget)
    ].filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [pendingPermit, sentPermit, originalReplacedTarget, replacedReappPermit, cancelledPermit],
          vouchersDatabase: [
            { code: 'STALE_PND_901', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active', notInLatestExport: true },
            { code: 'STALE_SNT_902', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active', notInLatestExport: true },
            { code: 'STALE_REP_903', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active', notInLatestExport: true },
            { code: 'STALE_CNC_905', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active', notInLatestExport: true }
          ],
          dispatchedKeys: sentKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-12-11',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    const findRow = (driverName: string) =>
      Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes(driverName));

    const pendingRow = findRow('Pending Missing Code Driver');
    assert.ok(pendingRow, 'Pending row must exist');
    assert.ok(pendingRow.textContent?.includes('PENDING'), 'Pending row must show PENDING status');
    assert.ok(pendingRow.textContent?.includes('Code not in latest voucher export'), 'Pending row must show "Code not in latest voucher export" badge');

    const sentRow = findRow('Sent Earlier Batch Driver');
    assert.ok(sentRow, 'Sent row must exist');
    assert.ok(sentRow.textContent?.includes('SENT'), 'Sent row must show SENT status');
    assert.ok(sentRow.textContent?.includes('STALE_SNT_902'), 'Sent row must still display its voucher code');
    assert.equal(sentRow.textContent?.includes('Code not in latest voucher export'), false, 'Sent row must hide "Code not in latest voucher export" badge');

    const replacedRow = findRow('Replaced Reapplication Driver');
    assert.ok(replacedRow, 'Replaced row must exist');
    assert.ok(replacedRow.textContent?.includes('REPLACED'), 'Replaced row must show REPLACED status');
    assert.equal(replacedRow.textContent?.includes('Code not in latest voucher export'), false, 'Replaced row must hide "Code not in latest voucher export" badge');

    const cancelledRow = findRow('Cancelled Permit Driver');
    assert.ok(cancelledRow, 'Cancelled row must exist');
    assert.ok(cancelledRow.textContent?.includes('CANCELLED'), 'Cancelled row must show CANCELLED status');
    assert.equal(cancelledRow.textContent?.includes('Code not in latest voucher export'), false, 'Cancelled row must hide "Code not in latest voucher export" badge');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Scenario J: SENT permits with earlier-export codes or stale replacementCode stay SENT/Unsend while genuine replacements stay REPLACEMENT/Resend and REPLACED stays REPLACED', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // 1. Normal SENT permit whose voucher came from an earlier export batch
    const sentEarlierBatch = {
      ...permitBase,
      id: '951',
      formId: '951',
      vrm: 'SNT951A',
      driverName: 'Normal Sent Earlier Batch',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T08:00:00Z',
      voucherCode: 'OLD_BATCH_951',
      status: 'SENT'
    };

    // 2. SENT permit with stale replacementCode from an earlier export batch whose voucherCode was cleared
    const sentStaleEarlierRep = {
      ...permitBase,
      id: '952',
      formId: '952',
      vrm: 'SNT952B',
      driverName: 'Sent Stale Earlier Rep',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T08:05:00Z',
      voucherCode: '-',
      replacementCode: 'OLD_BATCH_952',
      status: 'SENT'
    };

    // 3. SENT permit whose replacement was already sent (replacementSentAt set) with leftover replacementCode
    const sentAlreadyReplaced = {
      ...permitBase,
      id: '953',
      formId: '953',
      vrm: 'SNT953C',
      driverName: 'Sent Already Replaced',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T08:10:00Z',
      voucherCode: 'ACTIVE_953_ORIG',
      replacementCode: 'ACTIVE_953_DONE',
      replacementSentAt: '2026-12-11T09:00:00Z',
      status: 'SENT'
    };

    // 4. Genuine pending replacement permit
    const genuinePendingRep = {
      ...permitBase,
      id: '954',
      formId: '954',
      vrm: 'GEN954D',
      driverName: 'Genuine Pending Replacement',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T08:15:00Z',
      voucherCode: 'ACTIVE_954_OLD',
      replacementCode: 'ACTIVE_954_NEW',
      isResend: true,
      emailTemplate: 'replacement' as const,
      status: 'SENT'
    };

    // 5. Re-application row that was already REPLACED by #953
    const replacedReapp = {
      ...permitBase,
      id: '955',
      formId: '955',
      vrm: 'SNT953C',
      driverName: 'Replaced Reapp Row',
      dateRequired: '2026-12-11',
      validFrom: '2026-12-11',
      validTo: '2026-12-17',
      submissionTime: '2026-12-11T08:30:00Z',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM' as const,
      status: 'CANCELLED'
    };

    const sentKeys = [
      sentEarlierBatch,
      sentStaleEarlierRep,
      sentAlreadyReplaced,
      genuinePendingRep
    ].flatMap((rec) => [getRecordPrimaryKey(rec), ...getRecordKeys(rec)]).filter(Boolean) as string[];

    await act(async () => {
      root.render(
        React.createElement(DispatchCentre, {
          database: [sentEarlierBatch, sentStaleEarlierRep, sentAlreadyReplaced, genuinePendingRep, replacedReapp],
          vouchersDatabase: [
            { code: 'OLD_BATCH_951', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active', notInLatestExport: true },
            { code: 'OLD_BATCH_952', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active', notInLatestExport: true },
            { code: 'ACTIVE_953_ORIG', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active' },
            { code: 'ACTIVE_953_DONE', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active' },
            { code: 'ACTIVE_954_OLD', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active' },
            { code: 'ACTIVE_954_NEW', validFrom: '2026-12-11', validTo: '2026-12-17', status: 'active' }
          ],
          dispatchedKeys: sentKeys,
          unsentKeys: [],
          dateRangeFilter: 'all',
          processingDate: '2026-12-11',
          onSelectRecord: () => {},
          onSendRecord: () => {},
          onResendRecord: () => {},
          onUnsendRecord: () => {}
        })
      );
    });

    const findRow = (driverName: string) =>
      Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes(driverName));

    for (const name of ['Normal Sent Earlier Batch', 'Sent Stale Earlier Rep', 'Sent Already Replaced']) {
      const row = findRow(name);
      assert.ok(row, `Row for ${name} must exist`);
      assert.ok(row.textContent?.includes('SENT'), `${name} must show SENT`);
      assert.ok(row.textContent?.includes('Unsend'), `${name} must show Unsend`);
      assert.equal(row.textContent?.includes('REPLACEMENT'), false, `${name} must NOT show REPLACEMENT`);
      assert.equal(row.textContent?.includes('Resend'), false, `${name} must NOT show Resend`);
      assert.equal(row.textContent?.includes('Code not in latest voucher export'), false, `${name} must NOT show "Code not in latest voucher export"`);
    }

    const genRow = findRow('Genuine Pending Replacement');
    assert.ok(genRow, 'Genuine replacement row must exist');
    assert.ok(genRow.textContent?.includes('REPLACEMENT'), 'Genuine replacement must show REPLACEMENT');
    assert.ok(genRow.textContent?.includes('Resend'), 'Genuine replacement must show Resend');

    const repReappRow = findRow('Replaced Reapp Row');
    assert.ok(repReappRow, 'Replaced re-application row must exist');
    assert.ok(repReappRow.textContent?.includes('REPLACED'), 'Replaced re-application must stay REPLACED');

    await act(async () => root.unmount());
    container.remove();
  });

  it('Scenario K: original_sent_after_request duplicate renders REPLACED chip, clickable → #<originalId>, and keeps disabled red Unsend button', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // Original submitted at 19:48 and dispatched at 23:00 (after duplicate was submitted at 22:31)
    const originalSentLater = {
      ...permitBase,
      id: '3130',
      formId: '3130',
      vrm: 'LATE313',
      driverName: 'Original Sent Later Driver',
      dateRequired: '2026-12-16',
      validFrom: '2026-12-16',
      validTo: '2026-12-22',
      submissionTime: '2026-12-16T19:48:00Z',
      dispatchedAt: '2026-12-16T23:00:00Z',
      voucherCode: 'VCH_LATE_3130',
      status: 'SENT'
    };

    const duplicateSubmittedEarlier = {
      ...permitBase,
      id: '3132',
      formId: '3132',
      vrm: 'LATE313',
      driverName: 'Duplicate Submitted Before Send',
      dateRequired: '2026-12-16',
      validFrom: '2026-12-16',
      validTo: '2026-12-22',
      submissionTime: '2026-12-16T22:31:00Z',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM' as const,
      status: 'CANCELLED'
    };

    const sentKeys = [
      getRecordPrimaryKey(originalSentLater),
      ...getRecordKeys(originalSentLater)
    ].filter(Boolean) as string[];

    let filterSeq = 0;
    const renderWithFilter = async (statusFilter: 'ALL' | 'REPLACED' | 'CANCELLED') => {
      filterSeq += 1;
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [originalSentLater, duplicateSubmittedEarlier],
            vouchersDatabase: [],
            dispatchedKeys: sentKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-16',
            requestedStatusFilter: { status: statusFilter, seq: filterSeq },
            onSelectRecord: () => {},
            onSendRecord: () => {},
            onResendRecord: () => {},
            onUnsendRecord: () => {}
          })
        );
      });
    };

    try {
      await renderWithFilter('ALL');

      const findDupRow = () =>
        Array.from(container.querySelectorAll('tbody tr')).find(tr => tr.textContent?.includes('Duplicate Submitted Before Send'));

      const dupRow = findDupRow();
      assert.ok(dupRow, 'Duplicate row must render in ALL view');

      const voucherCell = dupRow.querySelectorAll('td')[5];
      const arrowBtn = voucherCell.querySelector('[role="button"]') as HTMLElement;
      assert.ok(arrowBtn, 'Voucher cell must render clickable arrow link');
      assert.equal(arrowBtn.textContent?.trim(), '→ #3130');

      const statusCell = dupRow.querySelectorAll('td')[11];
      assert.equal(statusCell.textContent?.trim(), 'REPLACED');

      const actionButtons = Array.from(dupRow.querySelectorAll('td')[12].querySelectorAll('button'));
      assert.equal(actionButtons.length, 3, 'Must render [Edit, Unsend, Eye] with empty spacer when no menu items');
      const unsendBtn = actionButtons[1] as HTMLButtonElement;
      assert.equal(unsendBtn.textContent?.trim(), 'Unsend');
      assert.equal(unsendBtn.disabled, true);
      assert.equal(unsendBtn.title, 'Original #3130 was sent after this request, so no email is needed');
      assert.ok(unsendBtn.className.includes('bg-[#dc2626]'), 'Keeps solid red Unsend button');
      assert.equal(dupRow.querySelectorAll('td')[12].querySelector('[data-action-dropdown-trigger]'), null);
      assert.ok(dupRow.querySelectorAll('td')[12].querySelector('span[aria-hidden="true"].w-\\[22px\\]'));

      // Appears under REPLACED filter, excluded from CANCELLED filter
      await renderWithFilter('REPLACED');
      assert.ok(findDupRow(), 'original_sent_after_request row must appear under REPLACED filter');

      await renderWithFilter('CANCELLED');
      assert.equal(findDupRow(), undefined, 'original_sent_after_request row must be excluded from CANCELLED filter');

      // Clicking "→ #3130" filters search input by VRM
      await renderWithFilter('ALL');
      const arrowInAll = findDupRow()!.querySelectorAll('td')[5].querySelector('[role="button"]') as HTMLElement;
      await act(async () => {
        arrowInAll.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const searchInput = container.querySelector('input[placeholder*="Search"]') as HTMLInputElement | null;
      assert.equal(searchInput?.value, 'LATE313', 'Clicking → #3130 must populate search filter with VRM');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('Scenario L: Repeat User Details popup lists all user permits newest Valid From first with table-matching dates/statuses and scrollable w-80 layout', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    const repeatEmail = 'repeat.driver@example.com';

    const oldestSent = {
      ...permitBase,
      id: '4001',
      formId: '4001',
      vrm: 'RPT401A',
      driverName: 'Repeat User Test',
      email: repeatEmail,
      dateRequired: '2026-11-01',
      validFrom: '2026-11-01',
      validTo: '2026-11-07',
      submissionTime: '2026-11-01T08:00:00Z',
      dispatchedAt: '2026-11-01T09:00:00Z',
      voucherCode: 'VCH_4001',
      status: 'SENT'
    };

    const middleSent = {
      ...permitBase,
      id: '4002',
      formId: '4002',
      vrm: 'RPT402B',
      driverName: 'Repeat User Test',
      email: repeatEmail,
      dateRequired: '2026-12-01',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      submissionTime: '2026-12-01T08:00:00Z',
      dispatchedAt: '2026-12-01T09:00:00Z',
      voucherCode: 'VCH_4002',
      status: 'SENT'
    };

    const middleDupReplaced = {
      ...permitBase,
      id: '4003',
      formId: '4003',
      vrm: 'RPT402B',
      driverName: 'Repeat User Test',
      email: repeatEmail,
      dateRequired: '2026-12-01',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      submissionTime: '2026-12-01T10:00:00Z',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM' as const,
      noEmailResolvedAt: '2026-12-01T10:05:00Z',
      status: 'CANCELLED'
    };

    const newerCancelled = {
      ...permitBase,
      id: '4004',
      formId: '4004',
      vrm: 'RPT404C',
      driverName: 'Repeat User Test',
      email: repeatEmail,
      dateRequired: '2026-12-10',
      validFrom: '2026-12-10',
      validTo: '2026-12-16',
      submissionTime: '2026-12-10T08:00:00Z',
      isCancelled: true,
      cancellationReason: 'MANUAL' as const,
      status: 'CANCELLED'
    };

    const newestPending = {
      ...permitBase,
      id: '4005',
      formId: '4005',
      vrm: 'RPT405D',
      driverName: 'Repeat User Test',
      email: repeatEmail,
      dateRequired: '2026-12-18',
      validFrom: '2026-12-18',
      validTo: '2026-12-24',
      submissionTime: '2026-12-18T08:00:00Z',
      status: 'PENDING'
    };

    const sentKeys = [
      oldestSent,
      middleSent
    ].map(rec => getRecordPrimaryKey(rec)).filter(Boolean) as string[];

    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [oldestSent, middleSent, middleDupReplaced, newerCancelled, newestPending],
            vouchersDatabase: [],
            dispatchedKeys: sentKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-18',
            onSelectRecord: () => {},
            onSendRecord: () => {},
            onResendRecord: () => {},
            onUnsendRecord: () => {}
          })
        );
      });

      const firstRepeatBtn = container.querySelector('button[title^="Repeat User:"]') as HTMLButtonElement | null;
      assert.ok(firstRepeatBtn, 'Repeat user trigger button must exist');
      assert.ok(firstRepeatBtn.textContent?.includes('×5'), 'Repeat user trigger must show ×5');

      await act(async () => {
        firstRepeatBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });

      const closeBtn = document.body.querySelector('button[aria-label="Close repeat user details"]') as HTMLButtonElement | null;
      assert.ok(closeBtn, 'Close repeat user details button must exist');
      const popup = closeBtn.closest('div.fixed') as HTMLElement | null;
      assert.ok(popup, 'Repeat User Details popup portal must render');
      assert.ok(popup.className.includes('w-80'), 'Popup width must be w-80');
      assert.ok(popup.textContent?.includes('Repeat User Details'));
      assert.ok(popup.textContent?.includes('Repeat User Test'));
      assert.ok(popup.textContent?.includes(repeatEmail));
      assert.ok(popup.textContent?.includes('5 concessions'));
      assert.equal(popup.textContent?.includes('Total concessions submitted'), false, 'Total concessions submitted box must be removed');
      assert.equal(popup.textContent?.includes('First submission'), false, 'First submission row must be removed');
      assert.equal(popup.textContent?.includes('Latest submission'), false, 'Latest submission row must be removed');

      const scrollList = popup.querySelector('.max-h-60.overflow-y-auto') as HTMLElement | null;
      assert.ok(scrollList, 'Permit list must have max-h-60 overflow-y-auto');

      const items = Array.from(scrollList.children) as HTMLElement[];
      assert.equal(items.length, 5, 'Must list all 5 permits for the user');

      const texts = items.map(el => el.textContent?.replace(/\s+/g, ' ').trim() || '');
      assert.equal(texts[0], '#4005 18/12/2026 → 24/12/2026PENDING');
      assert.equal(texts[1], '#4004 10/12/2026 → 16/12/2026CANCELLED');
      assert.equal(texts[2], '#4003 01/12/2026 → 07/12/2026REPLACED');
      assert.equal(texts[3], '#4002 01/12/2026 → 07/12/2026SENT');
      assert.equal(texts[4], '#4001 01/11/2026 → 07/11/2026SENT');

      await act(async () => {
        closeBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(document.body.querySelector('button[aria-label="Close repeat user details"]'), null, 'Close button must close the popup');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('Scenario M: Repeat User count groups SB68SZE submissions via VRM+phone when email is blank or mistyped (all x3) without falsely merging same-VRM/different-phone or same-phone/different-VRM rows', async () => {
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    // SB68SZE / 07775154308:
    // #3135 SENT "Avno" (blank email)
    // #3185 REPLACED "Avni Dida" (valid email)
    // #3206 REPLACED "Avni" (mistyped email, +44 phone formatting)
    const p3135 = {
      ...permitBase,
      id: '3135',
      formId: '3135',
      vrm: 'SB68SZE',
      driverName: 'Avno',
      email: '',
      phone: '07775154308',
      dateRequired: '2026-12-12',
      validFrom: '2026-12-12',
      validTo: '2026-12-18',
      submissionTime: '2026-12-12T09:00:00Z',
      dispatchedAt: '2026-12-12T10:00:00Z',
      voucherCode: 'VCH_3135',
      status: 'SENT'
    };

    const p3185 = {
      ...permitBase,
      id: '3185',
      formId: '3185',
      vrm: 'SB68SZE',
      driverName: 'Avni Dida',
      email: 'avni.dida@example.com',
      phone: '07775 154308',
      dateRequired: '2026-12-12',
      validFrom: '2026-12-12',
      validTo: '2026-12-18',
      submissionTime: '2026-12-15T10:00:00Z',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM' as const,
      noEmailResolvedAt: '2026-12-15T10:05:00Z',
      status: 'CANCELLED'
    };

    const p3206 = {
      ...permitBase,
      id: '3206',
      formId: '3206',
      vrm: 'SB68 SZE',
      driverName: 'Avni',
      email: 'avni.typo@exmple.com',
      phone: '+44 7775 154308',
      dateRequired: '2026-12-12',
      validFrom: '2026-12-12',
      validTo: '2026-12-18',
      submissionTime: '2026-12-18T11:00:00Z',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM' as const,
      noEmailResolvedAt: '2026-12-18T11:05:00Z',
      status: 'CANCELLED'
    };

    // Unrelated person sharing ONLY the VRM (different phone & different email) -> must stay x1
    const sameVrmDifferentPhone = {
      ...permitBase,
      id: '3301',
      formId: '3301',
      vrm: 'SB68SZE',
      driverName: 'Different Car Sharer',
      email: 'sharer@example.com',
      phone: '07999111222',
      dateRequired: '2026-12-01',
      validFrom: '2026-12-01',
      validTo: '2026-12-07',
      submissionTime: '2026-12-01T08:00:00Z',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL' as const
    };

    // Unrelated person sharing ONLY the phone number (different VRM & different email) -> must stay x1
    const samePhoneDifferentVrm = {
      ...permitBase,
      id: '3302',
      formId: '3302',
      vrm: 'XY99ZZZ',
      driverName: 'Different Number User',
      email: 'other.person@example.com',
      phone: '07775154308',
      dateRequired: '2026-12-02',
      validFrom: '2026-12-02',
      validTo: '2026-12-08',
      submissionTime: '2026-12-02T08:00:00Z',
      status: 'PENDING'
    };

    const sentKeys = [getRecordPrimaryKey(p3135)].filter(Boolean) as string[];

    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [p3135, p3185, p3206, sameVrmDifferentPhone, samePhoneDifferentVrm],
            vouchersDatabase: [],
            dispatchedKeys: sentKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-18',
            onSelectRecord: () => {},
            onSendRecord: () => {},
            onResendRecord: () => {},
            onUnsendRecord: () => {}
          })
        );
      });

      const getRowByFormId = (formId: string) =>
        Array.from(container.querySelectorAll('tbody tr')).find(tr =>
          tr.textContent?.includes(formId)
        ) as HTMLTableRowElement | undefined;

      const row3135 = getRowByFormId('3135');
      const row3185 = getRowByFormId('3185');
      const row3206 = getRowByFormId('3206');
      const row3301 = getRowByFormId('3301');
      const row3302 = getRowByFormId('3302');

      assert.ok(row3135 && row3185 && row3206 && row3301 && row3302, 'All 5 rows must render');

      const btn3135 = row3135.querySelector('button[title^="Repeat User:"]') as HTMLButtonElement | null;
      const btn3185 = row3185.querySelector('button[title^="Repeat User:"]') as HTMLButtonElement | null;
      const btn3206 = row3206.querySelector('button[title^="Repeat User:"]') as HTMLButtonElement | null;
      const btn3301 = row3301.querySelector('button[title^="Repeat User:"]') as HTMLButtonElement | null;
      const btn3302 = row3302.querySelector('button[title^="Repeat User:"]') as HTMLButtonElement | null;

      assert.equal(btn3135?.textContent?.trim(), '×3', '#3135 (blank email) must show ×3');
      assert.equal(btn3185?.textContent?.trim(), '×3', '#3185 (Avni Dida) must show ×3');
      assert.equal(btn3206?.textContent?.trim(), '×3', '#3206 (mistyped email, +44 phone) must show ×3');
      assert.equal(btn3301?.textContent?.trim(), '×1', 'Same VRM with different phone/email must NOT falsely merge');
      assert.equal(btn3302?.textContent?.trim(), '×1', 'Same phone with different VRM/email must NOT falsely merge');

      // Open popover from #3135 (blank email) and verify email is preserved & all 3 submissions are listed
      await act(async () => {
        btn3135!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const closeBtn = document.body.querySelector('button[aria-label="Close repeat user details"]') as HTMLButtonElement | null;
      const popup = closeBtn?.closest('div.fixed') as HTMLElement | null;
      assert.ok(popup, 'Popover must render');
      assert.ok(popup.textContent?.includes('avni.dida@example.com') || popup.textContent?.includes('avni.typo@exmple.com'), 'Popover must preserve an email from the merged group');
      const items = popup.querySelectorAll('.max-h-60.overflow-y-auto > div');
      assert.equal(items.length, 3, 'Popover must list all 3 SB68SZE submissions');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('Scenario N: #3212 (Hassan, GF71CBX) stays SENT across stale dispatched_history snapshots, keeps pagination ordered by key, and surfaces an explicit error when onSendRecord returns false', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { mergeDispatchedSnapshotWithRecentKeys, checkIsRecordDispatched, getRecordKeys } = await import('../utils/dispatchUtils');

    const p3212 = {
      ...permitBase,
      id: '3212',
      formId: '3212',
      vrm: 'GF71CBX',
      driverName: 'Hassan',
      email: 'hassanminhal12@gmail.com',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionTime: '2026-12-22T08:50:00Z',
      voucherCode: 'VCH_3212',
      status: 'PENDING'
    };
    const sibling3213 = {
      ...permitBase,
      id: '3213',
      formId: '3213',
      vrm: 'GF71CBX',
      driverName: 'Hassan',
      email: 'hassanminhal12@gmail.com',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionTime: '2026-12-22T09:05:00Z',
      voucherCode: 'VCH_3213',
      status: 'PENDING'
    };

    // 1. Stale snapshot missing #3212 must NOT revert recently-dispatched #3212 back to PENDING
    const nowMs = Date.UTC(2026, 11, 22, 8, 58, 5);
    const recentMap = new Map<string, number>();
    for (const k of getRecordKeys(p3212)) recentMap.set(k, nowMs - 2000);
    const mergedStale = mergeDispatchedSnapshotWithRecentKeys({
      snapshotKeys: ['3200'],
      snapshotDates: { '3200': '2026-12-21' },
      snapshotBy: { '3200': 'Admin' },
      unsentKeys: [],
      recentDispatchedAtByKey: recentMap,
      localDates: { '3212': '2026-12-22' },
      localBy: { '3212': 'Admin' },
      nowMs
    });
    assert.equal(checkIsRecordDispatched(p3212, p3212.vrm, p3212.driverName, p3212.dateRequired, mergedStale.dispatchedKeys, []), true, '#3212 must remain SENT despite stale snapshot');
    assert.equal(mergedStale.dispatchDates['3212'], '2026-12-22');
    assert.equal(checkIsRecordDispatched(sibling3213, sibling3213.vrm, sibling3213.driverName, sibling3213.dateRequired, mergedStale.dispatchedKeys, []), false, 'Dispatch-key isolation: #3213 must stay PENDING');

    // 2. Once confirmed in DB snapshot, recent entry is pruned
    const confirmedMap = new Map<string, number>([['3212', nowMs - 2000]]);
    mergeDispatchedSnapshotWithRecentKeys({
      snapshotKeys: ['3212'],
      snapshotDates: { '3212': '2026-12-22' },
      snapshotBy: { '3212': 'Admin' },
      unsentKeys: [],
      recentDispatchedAtByKey: confirmedMap,
      localDates: {},
      localBy: {},
      nowMs
    });
    assert.equal(confirmedMap.has('3212'), false, 'Confirmed key must be pruned from recentDispatchedAtByKey');

    // 3. Explicit UNSEND still wins immediately over recentDispatchedAtByKey
    const unsentTestMap = new Map<string, number>([['3212', nowMs - 1000]]);
    const mergedAfterUnsend = mergeDispatchedSnapshotWithRecentKeys({
      snapshotKeys: ['3212'],
      snapshotDates: { '3212': '2026-12-22' },
      snapshotBy: { '3212': 'Admin' },
      unsentKeys: ['3212'],
      recentDispatchedAtByKey: unsentTestMap,
      localDates: {},
      localBy: {},
      nowMs
    });
    assert.equal(checkIsRecordDispatched(p3212, p3212.vrm, p3212.driverName, p3212.dateRequired, mergedAfterUnsend.dispatchedKeys, ['3212']), false, 'Explicit Unsend must override recent dispatch');
    assert.equal(unsentTestMap.has('3212'), false);

    // 4. Deterministic dispatched_history pagination ordering check in src/lib/supabase.ts
    const supaSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
    const orderMatches = supaSrc.match(/\.from\('dispatched_history'\)[\s\S]*?\.range\(from, to\)\s*\.order\('key', \{ ascending: true \}\)/g) || [];
    assert.ok(orderMatches.length >= 2, 'Both primary and fallback dispatched_history queries must order by key ascending');

    // 5. Failed/partial save (onSendRecord returning false) surfaces explicit visible error banner in DispatchCentre
    setupJsdom();
    const React = await import('react');
    const ReactDOMClient = await import('react-dom/client');
    const { act } = await import('react');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = ReactDOMClient.createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [p3212],
            vouchersDatabase: [{ code: 'VCH_3212', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'active' }] as any,
            dispatchedKeys: [],
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: () => {},
            onSendRecord: async () => false,
            onResendRecord: () => {},
            onUnsendRecord: () => {}
          })
        );
      });

      const sendBtn = Array.from(container.querySelectorAll('tbody tr button')).find(
        b => b.textContent?.trim() === 'Send'
      ) as HTMLButtonElement | undefined;
      assert.ok(sendBtn, 'Blue Send button must render for unsent #3212');

      await act(async () => {
        sendBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        await new Promise(r => setTimeout(r, 20));
      });

      assert.ok(
        container.textContent?.includes('Dispatch status was not saved for #3212'),
        'DispatchCentre must display an explicit inline error when onSendRecord returns false'
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('Scenario O: REPLACED row #3243 ("→ #3225") opens in-app popup on Edit, Go to #3225 reveals/scrolls/highlights live row, blocks code changes across all routes without consuming stock, and live row #3225 remains editable', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const {
      getReplacedRowInfo,
      getReplacedRowBlockedMessage,
      isAssigningOrChangingVoucherCode
    } = await import('../utils/csvParser');
    const { executeReplacementResendTransaction } = await import('../App');
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { EditRecordModal } = await import('../components/EditRecordModal');

    setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const p3225: any = {
      id: '3225',
      formId: '3225',
      vrm: 'AB25XYZ',
      driverName: 'Jane Live',
      email: 'jane@example.com',
      phone: '07700900123',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T08:00:00.000Z',
      createdAt: '2026-12-22T08:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'SENT',
      isDispatched: true,
      voucherCode: 'LIVE_CODE_1',
      prePaidCode: 'LIVE_CODE_1'
    };

    const p3243: any = {
      id: '3243',
      formId: '3243',
      vrm: 'AB25XYZ',
      driverName: 'Jane Live',
      email: 'jane@example.com',
      phone: '07700900123',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T09:00:00.000Z',
      createdAt: '2026-12-22T09:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      noEmailResolvedAt: '2026-12-22T09:05:00.000Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED'
    };

    const vouchers: any[] = [
      { code: 'LIVE_CODE_1', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true },
      { code: 'FREE_CODE_99', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'active', isUsed: false }
    ];

    const expectedMsg = '#3243 was replaced by #3225. A new code here will not work and will be wasted. Change the code on #3225 instead.';

    // 1. Canonical helpers: #3243 is replaced by #3225; live #3225 is NOT replaced
    const info3243 = getReplacedRowInfo(p3243, [p3225, p3243], ['3225'], [], undefined, undefined, {});
    assert.ok(info3243, '#3243 must be detected as a REPLACED row');
    assert.equal(info3243?.rowId, '3243');
    assert.equal(info3243?.replacedById, '3225');
    assert.equal(getReplacedRowBlockedMessage(info3243!), expectedMsg);
    assert.equal(
      getReplacedRowInfo(p3225, [p3225, p3243], ['3225'], [], undefined, undefined, {}),
      null,
      'Live row #3225 must NOT be detected as replaced'
    );
    assert.equal(
      isAssigningOrChangingVoucherCode(p3243, { ...p3243, noEmailResolvedAt: undefined }),
      false,
      'Undo Cancel – no email toggle must not be treated as a voucher code change'
    );
    assert.equal(
      isAssigningOrChangingVoucherCode(p3243, { ...p3243, replacementCode: 'FREE_CODE_99' }),
      true,
      'Setting replacementCode on #3243 must be detected as a voucher code change'
    );

    // 2. executeReplacementResendTransaction refuses #3243 with zero API calls and unchanged stock
    let resendApiCalled = false;
    let resendToast = '';
    let stockAfterRefusedResend = vouchers.map(v => ({ ...v }));
    const resendOk = await executeReplacementResendTransaction(
      { ...p3243, replacementCode: 'FREE_CODE_99' },
      undefined,
      {
        getFormData: () => ({ ...p3243, todayDate: '2026-12-22' } as any),
        getDatabase: () => [p3225, p3243],
        getVouchersDatabase: () => stockAfterRefusedResend,
        getCustomVouchers: () => ({}),
        getEmailTracking: () => ({}),
        applyEmailTracking: () => {},
        applyVouchersDatabase: (next) => { stockAfterRefusedResend = next; },
        applyDatabase: () => { throw new Error('Database must not be mutated for REPLACED row'); },
        applyCustomVouchers: () => { throw new Error('Custom vouchers must not be mutated for REPLACED row'); },
        applyFormData: () => {},
        storageMode: 'offline',
        isSupabaseConfigured: () => false,
        checkVrmBlocked: async () => false,
        resendEmailApi: async () => { resendApiCalled = true; return { ok: true, status: 200 }; },
        confirmEmailApi: async () => true,
        revertEmailApi: async () => true,
        updatePermitInSupabase: async () => true,
        refreshFromSupabase: async () => true,
        markAsDispatched: async () => true,
        isRecordCurrentlyDispatched: (rec) => String(rec.formId) === '3225',
        getDispatchSnapshot: () => ({ dispatchedKeys: ['3225'], dispatchDates: {}, dispatchBy: {}, unsentKeys: [] }),
        selectRecord: () => {},
        sendOne: async () => { throw new Error('sendOne must not be called for REPLACED row'); },
        showToast: (msg) => { resendToast = msg; }
      }
    );
    assert.equal(resendOk, false, 'executeReplacementResendTransaction must refuse REPLACED row #3243');
    assert.equal(resendApiCalled, false, 'resendEmailApi must NOT be called for REPLACED row #3243');
    assert.equal(resendToast, expectedMsg);
    assert.equal(
      stockAfterRefusedResend.find(v => v.code === 'FREE_CODE_99')?.isUsed,
      false,
      'FREE_CODE_99 stock must remain unused after refused resend'
    );

    // 3. DispatchCentre Edit popup, filter-clear + scroll + highlight on Go to #3225, Choose Code blocked, live row #3225 editable
    const editedRecords: any[] = [];
    const savedRecords: any[] = [];
    const scrolledRows: string[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [p3243, p3225],
            vouchersDatabase: vouchers,
            dispatchedKeys: ['3225'],
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: () => {},
            onSendRecord: async () => {},
            onResendRecord: async () => {},
            onUnsendRecord: async () => {},
            onSaveRecord: async (rec: any) => { savedRecords.push(rec); },
            onEditRecord: (rec: any) => { editedRecords.push(rec); }
          })
        );
      });

      const getRowById = (id: string) =>
        container.querySelector(`tbody tr[data-row-id="${id}"]`) as HTMLTableRowElement | null;

      // Stub scrollIntoView on #3225
      const row3225Initial = getRowById('3225');
      assert.ok(row3225Initial, 'Live row #3225 should render');
      (row3225Initial as any).scrollIntoView = () => { scrolledRows.push('3225'); };

      // Filter table to Status: REPLACED so #3225 is hidden
      const statusSelect = Array.from(container.querySelectorAll('select')).find(sel =>
        Array.from(sel.options).some(o => o.value === 'REPLACED')
      ) as HTMLSelectElement | undefined;
      assert.ok(statusSelect, 'Status filter dropdown must exist');
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(statusSelect, 'REPLACED');
        statusSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
      assert.equal(getRowById('3225'), null, '#3225 should be hidden when filtered to REPLACED');
      const row3243 = getRowById('3243');
      assert.ok(row3243, '#3243 should be visible when filtered to REPLACED');

      // Select #3243; top Choose Code dropdown has been removed
      await act(async () => {
        row3243.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(
        container.querySelector('input[role="combobox"]'),
        null,
        'Top Choose Code VoucherCodePicker must be removed from DispatchCentre header row'
      );
      assert.equal(savedRecords.length, 0, 'Selecting REPLACED row #3243 must not call onSaveRecord');

      // Click Edit on #3243 -> opens popup instead of editor
      const editBtn3243 = Array.from(row3243.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Edit'
      ) as HTMLButtonElement | undefined;
      assert.ok(editBtn3243, 'Edit button must exist on #3243');
      await act(async () => {
        editBtn3243.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(editedRecords.length, 0, 'Clicking Edit on REPLACED row #3243 must NOT call onEditRecord');
      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
      assert.ok(dialog, 'In-app replaced-row popup must open when clicking Edit on #3243');
      assert.ok(dialog.textContent?.includes(expectedMsg), 'Popup must contain exact replacement warning text');

      // Cancel closes popup cleanly
      const cancelBtn = Array.from(dialog.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Cancel') as HTMLButtonElement | undefined;
      assert.ok(cancelBtn, 'Popup must have Cancel button');
      await act(async () => {
        cancelBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(document.body.querySelector('[role="dialog"]'), null, 'Cancel must close the popup');

      // Reopen Edit popup and click "Go to #3225" -> clears filter, scrolls to #3225, highlights #3225
      await act(async () => {
        editBtn3243.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const dialog2 = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
      assert.ok(dialog2, 'Popup must reopen on second Edit click');
      const goToBtn = Array.from(dialog2.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Go to #3225') as HTMLButtonElement | undefined;
      assert.ok(goToBtn, 'Popup must have "Go to #3225" button');

      // Intercept scrollIntoView on newly mounted tr elements
      const origScrollIntoView = (window.HTMLElement.prototype as any).scrollIntoView;
      (window.HTMLElement.prototype as any).scrollIntoView = function (this: HTMLElement) {
        const id = this.getAttribute?.('data-row-id');
        if (id) scrolledRows.push(id);
      };
      try {
        await act(async () => {
          goToBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        });
        await act(async () => {
          await new Promise(r => setTimeout(r, 20));
        });
      } finally {
        (window.HTMLElement.prototype as any).scrollIntoView = origScrollIntoView;
      }

      const row3225After = getRowById('3225');
      assert.ok(row3225After, 'Live row #3225 must be shown after clicking Go to #3225');
      assert.equal(row3225After.getAttribute('data-highlighted'), 'true', 'Live row #3225 must be highlighted after Go to #3225');
      assert.ok(scrolledRows.includes('3225'), 'Go to #3225 must scroll to row #3225');

      // (b) Live row #3225 can still be edited normally
      const editBtn3225 = Array.from(row3225After.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Edit'
      ) as HTMLButtonElement | undefined;
      assert.ok(editBtn3225, 'Edit button must exist on live row #3225');
      await act(async () => {
        editBtn3225.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(editedRecords.length, 1, 'Clicking Edit on live row #3225 must call onEditRecord');
      assert.equal(String(editedRecords[0].formId), '3225');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }

    // 4. EditRecordModal defense-in-depth: refuses code change on #3243, allows on #3225
    const modalSaves: any[] = [];
    const modalContainer = document.createElement('div');
    document.body.appendChild(modalContainer);
    const modalRoot = createRoot(modalContainer);
    try {
      await act(async () => {
        modalRoot.render(
          React.createElement(EditRecordModal, {
            isOpen: true,
            record: p3243,
            database: [p3225, p3243],
            vouchersDatabase: vouchers,
            dispatchedKeys: ['3225'],
            unsentKeys: [],
            onClose: () => {},
            onSave: (rec: any) => { modalSaves.push(rec); }
          })
        );
      });
      const voucherInput = modalContainer.querySelector('input[placeholder*="5X7B"]') as HTMLInputElement | null;
      assert.ok(voucherInput, 'Voucher input must render in EditRecordModal');
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        setter?.call(voucherInput, 'FREE_CODE_99');
        voucherInput.dispatchEvent(new window.Event('input', { bubbles: true }));
        voucherInput.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
      const form = modalContainer.querySelector('form') as HTMLFormElement | null;
      await act(async () => {
        form?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      });
      assert.equal(modalSaves.length, 0, 'EditRecordModal must refuse saving a new code on REPLACED row #3243');
      assert.ok(modalContainer.textContent?.includes(expectedMsg), 'EditRecordModal must show blocked error text');

      // Live row #3225 saves normally
      await act(async () => {
        modalRoot.render(
          React.createElement(EditRecordModal, {
            isOpen: true,
            record: p3225,
            database: [p3225, p3243],
            vouchersDatabase: vouchers,
            dispatchedKeys: ['3225'],
            unsentKeys: [],
            onClose: () => {},
            onSave: (rec: any) => { modalSaves.push(rec); }
          })
        );
      });
      const liveForm = modalContainer.querySelector('form') as HTMLFormElement | null;
      await act(async () => {
        liveForm?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      });
      assert.equal(modalSaves.length, 1, 'EditRecordModal must allow saving live row #3225');
      assert.equal(String(modalSaves[0].formId), '3225');
    } finally {
      await act(async () => modalRoot.unmount());
      modalContainer.remove();
    }

    // 5. Verify all backend/save/shortcut routes carry the shared REPLACED-row guard
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const permitCardSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PermitCard.tsx'), 'utf8');
    const permitFormSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PermitForm.tsx'), 'utf8');
    assert.ok(appSrc.includes('isGuardCancelledNoEmailToggle && isAssigningOrChangingVoucherCode'), 'handleSaveRecord must guard REPLACED rows before mutating state/stock');
    assert.ok(appSrc.includes('executeReplacementResendTransaction') && appSrc.includes('getReplacedRowBlockedMessage(replacedInfo)'), 'App.tsx must guard all code/send/edit routes');
    assert.ok(permitCardSrc.includes('getReplacedRowBlockedMessage(replacedInfo)'), 'PermitCard.handleSendWithOutlook must block REPLACED rows (covers send, sendOne, bulkEmail, Enter/Space shortcuts)');
    assert.ok(permitFormSrc.includes('getReplacedRowBlockedMessage(replacedInfo)'), 'PermitForm must guard voucher input and dropdown against REPLACED rows');
  });

  it('Scenario P: Live row (#3225) send/resend uses newest REPLACED row (#3243) recipient details with diff popup, same-email skip, Cancel no-op, blank fallback, email-only override, unchanged stock, and REPLACED row still blocked', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const {
      findNewestReplacedRecipientForLiveRow,
      getReplacedRowInfo,
      getReplacedRowBlockedMessage
    } = await import('../utils/csvParser');
    const { executeReplacementResendTransaction } = await import('../App');
    const { DispatchCentre } = await import('../components/DispatchCentre');

    setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const live3225: any = {
      id: '3225',
      formId: '3225',
      vrm: 'AB25XYZ',
      driverName: 'Jane Live',
      email: 'jane.live@example.com',
      phone: '07700900123',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T08:00:00.000Z',
      createdAt: '2026-12-22T08:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'SENT',
      isDispatched: true,
      voucherCode: 'LIVE_CODE_1',
      prePaidCode: 'LIVE_CODE_1',
      replacementCode: 'PENDING_REP_1',
      isResend: true,
      emailTemplate: 'replacement'
    };

    const replaced3240Older: any = {
      id: '3240',
      formId: '3240',
      vrm: 'AB25XYZ',
      driverName: 'Older Driver',
      email: 'older@example.com',
      phone: '07700900123',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T08:30:00.000Z',
      createdAt: '2026-12-22T08:30:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      noEmailResolvedAt: '2026-12-22T08:35:00.000Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED'
    };

    const replaced3243NewestDiff: any = {
      id: '3243',
      formId: '3243',
      vrm: 'AB25XYZ',
      driverName: 'Janet Corrected',
      email: 'janet.corrected@example.com',
      phone: '07700900123',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T09:00:00.000Z',
      createdAt: '2026-12-22T09:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      noEmailResolvedAt: '2026-12-22T09:05:00.000Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED'
    };

    const replaced3243Same: any = {
      ...replaced3243NewestDiff,
      driverName: '  jane   live ',
      email: 'JANE.LIVE@EXAMPLE.COM'
    };

    const replaced3243BlankName: any = {
      ...replaced3243NewestDiff,
      driverName: '   ',
      email: ''
    };

    const vouchers: any[] = [
      { code: 'LIVE_CODE_1', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true },
      { code: 'PENDING_REP_1', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'active', isUsed: false },
      { code: 'FREE_STOCK_2', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'active', isUsed: false }
    ];

    // 1. Helper: picks newest (#3243 over #3240), detects diff, falls back on blanks, returns null for REPLACED row
    const diffCandidate = findNewestReplacedRecipientForLiveRow(
      live3225,
      [live3225, replaced3240Older, replaced3243NewestDiff],
      ['3225'],
      [],
      (rec) => String(rec.formId) === '3225',
      {}
    );
    assert.ok(diffCandidate, 'Should detect newest replaced row pointing to #3225');
    assert.equal(diffCandidate?.replacedCount, 2);
    assert.equal(diffCandidate?.newestReplacedRowId, '3243', 'Must pick newest replaced row by submissionDate');
    assert.equal(diffCandidate?.liveRowId, '3225');
    assert.equal(diffCandidate?.liveRecord.voucherCode, 'LIVE_CODE_1', 'Voucher code must stay from live row #3225');
    assert.equal(diffCandidate?.liveRecord.vrm, 'AB25XYZ');
    assert.equal(diffCandidate?.resolvedReplacedName, 'Janet Corrected');
    assert.equal(diffCandidate?.resolvedReplacedEmail, 'janet.corrected@example.com');
    assert.equal(diffCandidate?.differs, true);

    const sameCandidate = findNewestReplacedRecipientForLiveRow(
      live3225,
      [live3225, replaced3243Same],
      ['3225'],
      [],
      (rec) => String(rec.formId) === '3225',
      {}
    );
    assert.ok(sameCandidate);
    assert.equal(sameCandidate?.differs, false, 'Normalized matching name/email must not trigger diff popup');

    const blankCandidate = findNewestReplacedRecipientForLiveRow(
      live3225,
      [live3225, replaced3243BlankName],
      ['3225'],
      [],
      (rec) => String(rec.formId) === '3225',
      {}
    );
    assert.ok(blankCandidate);
    assert.equal(blankCandidate?.resolvedReplacedName, 'Jane Live', 'Blank replaced name must fall back to live row');
    assert.equal(blankCandidate?.resolvedReplacedEmail, 'jane.live@example.com', 'Blank replaced email must fall back to live row');
    assert.equal(blankCandidate?.differs, false, 'Fallback to live values must not show diff popup');

    assert.equal(
      findNewestReplacedRecipientForLiveRow(
        replaced3243NewestDiff,
        [live3225, replaced3243NewestDiff],
        ['3225'],
        [],
        (rec) => String(rec.formId) === '3225',
        {}
      ),
      null,
      'REPLACED row must not resolve as a live row recipient candidate'
    );

    // 2. DispatchCentre: different email opens popup, Cancel changes nothing, choosing #3243 passes override only, same email skips popup
    const resendCalls: Array<{ record: any; override: any }> = [];
    const sendCalls: Array<{ record: any; override: any }> = [];
    const saveCalls: any[] = [];
    const stockSnapshot = JSON.stringify(vouchers);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [live3225, replaced3240Older, replaced3243NewestDiff],
            vouchersDatabase: vouchers,
            dispatchedKeys: ['3225'],
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: () => {},
            onSendRecord: async (rec: any, _clip: any, override: any) => { sendCalls.push({ record: rec, override }); },
            onResendRecord: async (rec: any, _clip: any, override: any) => { resendCalls.push({ record: rec, override }); },
            onUnsendRecord: async () => {},
            onSaveRecord: async (rec: any) => { saveCalls.push(rec); }
          })
        );
      });

      const getResendBtn3225 = () => {
        const row = container.querySelector('tbody tr[data-row-id="3225"]') as HTMLElement | null;
        assert.ok(row, 'Live row #3225 must render');
        const btn = Array.from(row.querySelectorAll('button')).find(b =>
          /resend|send/i.test(b.textContent || '')
        ) as HTMLButtonElement | undefined;
        assert.ok(btn, 'Action send/resend button must exist on #3225');
        return btn;
      };

      // Different email -> opens popup
      await act(async () => {
        getResendBtn3225().dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
      assert.ok(dialog, 'RecipientChoiceModal must open when newest replaced row has different email');
      assert.equal(dialog.querySelector('#recipient-choice-modal-title')?.textContent?.trim(), 'Choose email recipient');
      assert.ok(dialog.textContent?.includes('NEW'), 'Newest card must show NEW badge');
      assert.ok(dialog.textContent?.includes('You will be asked again on the next Send if they still differ. Stored addresses are not changed.'));
      assert.ok(dialog.textContent?.includes('Janet Corrected'));
      assert.ok(dialog.textContent?.includes('janet.corrected@example.com'));
      assert.ok(dialog.textContent?.includes('Jane Live'));
      assert.ok(dialog.textContent?.includes('jane.live@example.com'));

      const newestRadio = dialog.querySelector('input[type="radio"][value="newest"]') as HTMLInputElement | null;
      const liveRadio = dialog.querySelector('input[type="radio"][value="live"]') as HTMLInputElement | null;
      const btnCancel = Array.from(dialog.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Cancel') as HTMLButtonElement | undefined;
      const btnContinue = Array.from(dialog.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Continue to email') as HTMLButtonElement | undefined;
      const btnClose = dialog.querySelector('button[aria-label="Close"]') as HTMLButtonElement | null;
      assert.ok(newestRadio && liveRadio && btnCancel && btnContinue && btnClose, 'Radio cards, close button, Cancel and Continue to email buttons must render');
      assert.equal(newestRadio.checked, false, 'Nothing should be preselected');
      assert.equal(liveRadio.checked, false, 'Nothing should be preselected');
      assert.equal(btnContinue.disabled, true, 'Continue to email must stay disabled until one is chosen');
      assert.ok(btnCancel.className.includes('w-full') && btnCancel.className.includes('sm:w-auto'), 'Cancel must be full-width on small screens');
      assert.ok(btnContinue.className.includes('w-full') && btnContinue.className.includes('sm:w-auto'), 'Continue to email must be full-width on small screens');

      // Cancel must change nothing
      await act(async () => {
        btnCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(document.body.querySelector('[role="dialog"]'), null, 'Cancel must close popup');
      assert.equal(resendCalls.length, 0, 'Cancel must not call onResendRecord');
      assert.equal(sendCalls.length, 0, 'Cancel must not call onSendRecord');
      assert.equal(saveCalls.length, 0, 'Cancel must not overwrite any saved row');
      assert.equal(JSON.stringify(vouchers), stockSnapshot, 'Cancel must leave voucher stock unchanged');

      // Reopen and choose #3243 (newest)
      await act(async () => {
        getResendBtn3225().dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const dialog2 = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
      const newestRadio2 = dialog2!.querySelector('input[type="radio"][value="newest"]') as HTMLInputElement;
      const continueBtn2 = Array.from(dialog2!.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Continue to email') as HTMLButtonElement;
      await act(async () => {
        newestRadio2.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(continueBtn2.disabled, false, 'Continue to email must enable once an option is chosen');
      await act(async () => {
        continueBtn2.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        await new Promise(r => setTimeout(r, 15));
      });
      assert.equal(resendCalls.length, 1, 'Choosing #3243 must invoke onResendRecord once');
      assert.deepEqual(resendCalls[0].override, {
        driverName: 'Janet Corrected',
        email: 'janet.corrected@example.com'
      });
      assert.equal(resendCalls[0].record.driverName, 'Jane Live', 'Live record passed in must retain saved driverName');
      assert.equal(resendCalls[0].record.email, 'jane.live@example.com', 'Live record passed in must retain saved email');
      assert.equal(live3225.driverName, 'Jane Live');
      assert.equal(live3225.email, 'jane.live@example.com');
      assert.equal(replaced3243NewestDiff.driverName, 'Janet Corrected');
      assert.equal(replaced3243NewestDiff.email, 'janet.corrected@example.com');
      assert.equal(saveCalls.length, 0, 'Choosing recipient must not save/overwrite either row');
      assert.equal(JSON.stringify(vouchers), stockSnapshot, 'Choosing recipient must not alter stock');

      // Same email & name -> no popup, sends immediately
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [live3225, replaced3243Same],
            vouchersDatabase: vouchers,
            dispatchedKeys: ['3225'],
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: () => {},
            onSendRecord: async (rec: any, _clip: any, override: any) => { sendCalls.push({ record: rec, override }); },
            onResendRecord: async (rec: any, _clip: any, override: any) => { resendCalls.push({ record: rec, override }); },
            onUnsendRecord: async () => {},
            onSaveRecord: async (rec: any) => { saveCalls.push(rec); }
          })
        );
      });
      await act(async () => {
        getResendBtn3225().dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        await new Promise(r => setTimeout(r, 15));
      });
      assert.equal(document.body.querySelector('[role="dialog"]'), null, 'Same email/name must NOT open popup');
      assert.equal(resendCalls.length, 2, 'Same email/name must proceed immediately to onResendRecord');
      assert.equal(saveCalls.length, 0);
      assert.equal(JSON.stringify(vouchers), stockSnapshot);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }

    // 3. executeReplacementResendTransaction: override applies to email/sendOne ONLY, never saved record; stock unchanged
    let apiPayload: any = null;
    let sendOneArgs: any = null;
    let persistedDbRecord: any = null;
    let persistedSupabasePatch: any = null;
    let txStock = vouchers.map(v => ({ ...v }));
    const txOk = await executeReplacementResendTransaction(
      { ...live3225, replacementCode: 'PENDING_REP_1' },
      undefined,
      {
        getFormData: () => ({ ...live3225, todayDate: '2026-12-22' } as any),
        getDatabase: () => [live3225, replaced3243NewestDiff],
        getVouchersDatabase: () => txStock,
        getCustomVouchers: () => ({}),
        getEmailTracking: () => ({}),
        applyEmailTracking: () => {},
        applyVouchersDatabase: (next) => { txStock = next; },
        applyDatabase: (next) => { persistedDbRecord = next.find(r => String(r.formId) === '3225'); },
        applyCustomVouchers: () => {},
        applyFormData: () => {},
        storageMode: 'offline',
        isSupabaseConfigured: () => false,
        checkVrmBlocked: async () => false,
        resendEmailApi: async (payload) => { apiPayload = payload; return { ok: true, status: 200 }; },
        confirmEmailApi: async () => true,
        revertEmailApi: async () => true,
        updatePermitInSupabase: async (rec) => { persistedSupabasePatch = rec; return true; },
        refreshFromSupabase: async () => true,
        markAsDispatched: async () => true,
        isRecordCurrentlyDispatched: (rec) => String(rec.formId) === '3225',
        getDispatchSnapshot: () => ({ dispatchedKeys: ['3225'], dispatchDates: {}, dispatchBy: {}, unsentKeys: [] }),
        selectRecord: () => {},
        sendOne: async (rec, opts) => { sendOneArgs = { rec, opts }; return true; },
        showToast: () => {}
      },
      { driverName: 'Janet Corrected', email: 'janet.corrected@example.com' }
    );
    assert.equal(txOk, true);
    assert.equal(apiPayload?.driverName, 'Janet Corrected', 'resendEmailApi must receive overridden driverName');
    assert.equal(apiPayload?.email, 'janet.corrected@example.com', 'resendEmailApi must receive overridden email');
    assert.deepEqual(sendOneArgs?.opts?.recipientOverride, {
      driverName: 'Janet Corrected',
      email: 'janet.corrected@example.com'
    });
    assert.equal(persistedDbRecord?.driverName, 'Jane Live', 'Saved DB driverName must remain unchanged');
    assert.equal(persistedDbRecord?.email, 'jane.live@example.com', 'Saved DB email must remain unchanged');
    assert.equal(persistedSupabasePatch, null);
    assert.equal(
      txStock.find(v => v.code === 'FREE_STOCK_2')?.isUsed,
      false,
      'Unrelated voucher stock FREE_STOCK_2 must remain untouched'
    );

    // 4. REPLACED row #3243 remains blocked from sending/changing codes
    const info3243 = getReplacedRowInfo(
      replaced3243NewestDiff,
      [live3225, replaced3243NewestDiff],
      ['3225'],
      [],
      (rec) => String(rec.formId) === '3225',
      undefined,
      {}
    );
    assert.ok(info3243, '#3243 must stay detected as REPLACED');
    let blockedToast = '';
    const blockedOk = await executeReplacementResendTransaction(
      { ...replaced3243NewestDiff, replacementCode: 'FREE_STOCK_2' },
      undefined,
      {
        getFormData: () => ({ ...replaced3243NewestDiff, todayDate: '2026-12-22' } as any),
        getDatabase: () => [live3225, replaced3243NewestDiff],
        getVouchersDatabase: () => vouchers,
        getCustomVouchers: () => ({}),
        getEmailTracking: () => ({}),
        applyEmailTracking: () => {},
        applyVouchersDatabase: () => {},
        applyDatabase: () => { throw new Error('Must not mutate DB for REPLACED row'); },
        applyCustomVouchers: () => {},
        applyFormData: () => {},
        storageMode: 'offline',
        isSupabaseConfigured: () => false,
        checkVrmBlocked: async () => false,
        resendEmailApi: async () => { throw new Error('Must not call resendEmailApi for REPLACED row'); },
        confirmEmailApi: async () => true,
        revertEmailApi: async () => true,
        updatePermitInSupabase: async () => true,
        refreshFromSupabase: async () => true,
        markAsDispatched: async () => true,
        isRecordCurrentlyDispatched: (rec) => String(rec.formId) === '3225',
        getDispatchSnapshot: () => ({ dispatchedKeys: ['3225'], dispatchDates: {}, dispatchBy: {}, unsentKeys: [] }),
        selectRecord: () => {},
        sendOne: async () => { throw new Error('Must not call sendOne for REPLACED row'); },
        showToast: (msg) => { blockedToast = msg; }
      }
    );
    assert.equal(blockedOk, false);
    assert.equal(blockedToast, getReplacedRowBlockedMessage(info3243!));

    // 5. All send routes (button, menu, keyboard, replacement) wired cleanly
    const permitCardSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PermitCard.tsx'), 'utf8');
    const dispatchSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/DispatchCentre.tsx'), 'utf8');
    assert.equal(
      (permitCardSrc.match(/findNewestReplacedRecipientForLiveRow\(/g) || []).length,
      2,
      'PermitCard must check recipient choice in both handleSendClick and handleSendWithOutlook (Enter/Space)'
    );
    assert.ok(
      permitCardSrc.includes('if (showPendingModal || showUnsendConfirm || recipientChoiceModal || replacedPopupInfo)'),
      'PermitCard keyboard shortcut handler must pause while RecipientChoiceModal or REPLACED popup is open'
    );
    assert.equal(
      (dispatchSrc.match(/findNewestReplacedRecipientForLiveRow\(/g) || []).length,
      2,
      'DispatchCentre must check recipient choice in both handleAction (button/menu) and handleSendReplacement (before allocating stock)'
    );
  });

  it('Scenario Q: Red confirmation popups (REPLACED Edit/Unsend, SENT Unsend, CANCELLED Unsend & Undo Cancel - no email), default focus, Escape, failed save leaves row unchanged, unchanged code stock, and dispatched_history loaded ordered by key', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const { DispatchCentre } = await import('../components/DispatchCentre');

    setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const liveSent: any = {
      id: '3301',
      formId: '3301',
      vrm: 'RED01AB',
      driverName: 'Live Sent',
      email: 'live@example.com',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T08:00:00.000Z',
      createdAt: '2026-12-22T08:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'SENT',
      isDispatched: true,
      voucherCode: 'CODE_LIVE_3301',
      prePaidCode: 'CODE_LIVE_3301'
    };

    const replacedRow: any = {
      id: '3302',
      formId: '3302',
      vrm: 'RED01AB',
      driverName: 'Replaced Dup',
      email: 'dup@example.com',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T09:00:00.000Z',
      createdAt: '2026-12-22T09:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      noEmailResolvedAt: '2026-12-22T09:05:00.000Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED'
    };

    const cancelledSent: any = {
      id: '3303',
      formId: '3303',
      vrm: 'CAN03CD',
      driverName: 'Cancelled Emailed',
      email: 'cancel@example.com',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T10:00:00.000Z',
      createdAt: '2026-12-22T10:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED'
    };

    const cancelledNoEmail: any = {
      id: '3304',
      formId: '3304',
      vrm: 'NOE04EF',
      driverName: 'Cancelled NoEmail',
      email: 'noemail@example.com',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T11:00:00.000Z',
      createdAt: '2026-12-22T11:00:00.000Z',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      noEmailResolvedAt: '2026-12-22T11:05:00.000Z',
      voucherCode: 'CANCELLED',
      prePaidCode: 'CANCELLED'
    };

    const vouchers: any[] = [
      { code: 'CODE_LIVE_3301', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true },
      { code: 'STOCK_FREE_9', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'active', isUsed: false }
    ];
    const stockBefore = JSON.stringify(vouchers);

    let unsendReturn: boolean = true;
    let saveReturn: boolean = true;
    let db: any[] = [liveSent, replacedRow, cancelledSent, cancelledNoEmail];
    let dispatchedKeys: string[] = ['3301', '3303'];
    const unsendCalls: any[] = [];
    const saveCalls: any[] = [];

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const renderTable = async () => {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: db,
            vouchersDatabase: vouchers,
            dispatchedKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: () => {},
            onSendRecord: async () => {},
            onUnsendRecord: async (rec: any) => {
              unsendCalls.push(rec);
              if (!unsendReturn) return false;
              dispatchedKeys = dispatchedKeys.filter(k => k !== String(rec.formId));
              return true;
            },
            onSaveRecord: async (rec: any) => {
              saveCalls.push(rec);
              if (!saveReturn) return false;
              db = db.map(r => (String(r.formId) === String(rec.formId) ? rec : r));
              return true;
            }
          })
        );
      });
    };

    const getDialog = () => document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    const getBtnIn = (rootEl: Element, label: string) =>
      Array.from(rootEl.querySelectorAll('button')).find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
    const getRow = (id: string) => container.querySelector(`tbody tr[data-row-id="${id}"]`) as HTMLTableRowElement;

    try {
      await renderTable();

      // --- 1. REPLACED row #3302: Unsend opens red popup, Go to #3301 default focus, Cancel/Escape no-op, Go to scrolls & highlights ---
      await act(async () => {
        getBtnIn(getRow('3302'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const repDialog = getDialog()!;
      assert.ok(repDialog, 'REPLACED Unsend must open popup');
      assert.ok(repDialog.innerHTML.includes('bg-red-700') && repDialog.innerHTML.includes('text-white'), 'Popup must have red background and white text');
      assert.ok(repDialog.textContent?.includes('#3302 was replaced by #3301. A new code here will not work and will be wasted. Change the code on #3301 instead.'));
      const goToBtn = getBtnIn(repDialog, 'Go to #3301')!;
      const repCancelBtn = getBtnIn(repDialog, 'Cancel')!;
      assert.ok(goToBtn.className.includes('bg-white') && goToBtn.className.includes('text-red-800'), 'Go to button must be solid white with dark red text');
      assert.ok(repCancelBtn.className.includes('border-white'), 'Cancel button must be outlined white');
      assert.equal(document.activeElement, goToBtn, 'Go to #<live> must receive default focus');

      // Escape closes popup with no changes
      await act(async () => {
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      assert.equal(getDialog(), null, 'Escape must dismiss REPLACED popup');
      assert.equal(unsendCalls.length, 0);
      assert.equal(saveCalls.length, 0);

      // Cancel button closes popup with no changes
      await act(async () => {
        getBtnIn(getRow('3302'), 'Edit')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.ok(getDialog()?.textContent?.includes('#3302 was replaced by #3301'));
      await act(async () => {
        getBtnIn(getDialog()!, 'Cancel')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(getDialog(), null);
      assert.equal(unsendCalls.length, 0);
      assert.equal(saveCalls.length, 0);

      // Go to #3301 highlights live row and scrolls without touching stock
      const scrolledIds: string[] = [];
      const origScroll = (window.HTMLElement.prototype as any).scrollIntoView;
      (window.HTMLElement.prototype as any).scrollIntoView = function (this: HTMLElement) {
        const id = this.getAttribute?.('data-row-id');
        if (id) scrolledIds.push(id);
      };
      try {
        await act(async () => {
          getBtnIn(getRow('3302'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        });
        await act(async () => {
          getBtnIn(getDialog()!, 'Go to #3301')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        });
        await act(async () => { await new Promise(r => setTimeout(r, 15)); });
      } finally {
        (window.HTMLElement.prototype as any).scrollIntoView = origScroll;
      }
      assert.equal(getRow('3301').getAttribute('data-highlighted'), 'true');
      assert.ok(scrolledIds.includes('3301'));
      assert.equal(JSON.stringify(vouchers), stockBefore);

      // --- 2. SENT row #3301: exact text, Yes/No only, No default focus, Escape/No no-op, failed save leaves row unchanged, Yes succeeds ---
      await act(async () => {
        getBtnIn(getRow('3301'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const sentDialog = getDialog()!;
      assert.ok(sentDialog.innerHTML.includes('bg-red-700') && sentDialog.innerHTML.includes('text-white'));
      assert.ok(sentDialog.textContent?.includes('Mark #3301 as not sent? The email cannot be recalled, so the driver still has the code. The row will go back to Send with the same code.'));
      const sentButtons = Array.from(sentDialog.querySelectorAll('button')).map(b => b.textContent?.trim());
      assert.deepEqual(sentButtons.sort(), ['No', 'Yes'], 'SENT popup must have Yes and No only');
      const sentNoBtn = getBtnIn(sentDialog, 'No')!;
      const sentYesBtn = getBtnIn(sentDialog, 'Yes')!;
      assert.ok(sentNoBtn.className.includes('bg-white') && sentNoBtn.className.includes('text-red-800'));
      assert.ok(sentYesBtn.className.includes('border-white'));
      assert.equal(document.activeElement, sentNoBtn, 'No must receive default focus on SENT popup');

      // Escape = No
      await act(async () => {
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      assert.equal(getDialog(), null);
      assert.equal(unsendCalls.length, 0);

      // No button = no-op
      await act(async () => {
        getBtnIn(getRow('3301'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        getBtnIn(getDialog()!, 'No')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(getDialog(), null);
      assert.equal(unsendCalls.length, 0);

      // Failed save on Yes -> shows error and leaves row SENT
      unsendReturn = false;
      await act(async () => {
        getBtnIn(getRow('3301'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        getBtnIn(getDialog()!, 'Yes')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await new Promise(r => setTimeout(r, 15));
      });
      assert.equal(unsendCalls.length, 1);
      assert.ok(container.textContent?.includes('Could not unsend #3301'), 'Failed save must display error');
      assert.ok(dispatchedKeys.includes('3301'), 'Failed save must leave #3301 dispatched');
      // Dismiss open dialog with No before next step
      if (getDialog()) {
        await act(async () => {
          getBtnIn(getDialog()!, 'No')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        });
      }

      // Successful save on Yes -> unsends #3301
      unsendReturn = true;
      await act(async () => {
        getBtnIn(getRow('3301'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        getBtnIn(getDialog()!, 'Yes')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await new Promise(r => setTimeout(r, 15));
      });
      await renderTable();
      assert.equal(getDialog(), null);
      assert.equal(dispatchedKeys.includes('3301'), false);
      assert.equal(JSON.stringify(vouchers), stockBefore, 'Unsend must never touch voucher stock');

      // --- 3a. CANCELLED (not REPLACED) cancellation email sent #3303 ---
      await act(async () => {
        getBtnIn(getRow('3303'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const canDialog = getDialog()!;
      assert.ok(canDialog.innerHTML.includes('bg-red-700') && canDialog.innerHTML.includes('text-white'));
      assert.ok(canDialog.textContent?.includes('Mark the cancellation on #3303 as not sent? Any email already received cannot be recalled.'));
      assert.equal(document.activeElement, getBtnIn(canDialog, 'No'));
      await act(async () => {
        document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      assert.equal(dispatchedKeys.includes('3303'), true, 'Escape must leave #3303 unchanged');
      await act(async () => {
        getBtnIn(getRow('3303'), 'Unsend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        getBtnIn(getDialog()!, 'Yes')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await new Promise(r => setTimeout(r, 15));
      });
      await renderTable();
      assert.equal(dispatchedKeys.includes('3303'), false);

      // --- 3b. CANCELLED (not REPLACED) Cancel - no email #3304 ---
      const row3304 = getRow('3304');
      assert.equal(row3304.querySelector('[data-testid="no-email-label"]'), null, '#3304 must not show No email label');
      assert.equal(row3304.querySelectorAll('td')[11].textContent?.trim(), 'CANCELLED', '#3304 status cell must show CANCELLED only');
      const unsend3304Btn = getBtnIn(row3304, 'Unsend')!;
      assert.ok(unsend3304Btn, '#3304 must show Unsend button instead of Undo');
      assert.ok(unsend3304Btn.className.includes('bg-[#dc2626]'), '#3304 Unsend button must use red style');
      assert.equal(getBtnIn(row3304, 'Undo'), undefined, '#3304 must not show Undo button');
      assert.equal(row3304.querySelectorAll('td')[12].querySelector('[data-action-dropdown-trigger]'), null, '#3304 must not expose More actions button that could bypass the popup');
      assert.ok(row3304.querySelectorAll('td')[12].querySelector('span[aria-hidden="true"].w-\\[22px\\]'), '#3304 must keep alignment spacer');
      assert.equal(document.body.querySelector('[role="menu"]'), null, '#3304 must not open a menu that bypasses the popup');

      saveReturn = false;
      const unsendCallsBefore3304 = unsendCalls.length;
      await act(async () => {
        unsend3304Btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
      const noEmailDialog = getDialog()!;
      assert.ok(noEmailDialog.innerHTML.includes('bg-red-700') && noEmailDialog.innerHTML.includes('text-white'));
      assert.ok(noEmailDialog.textContent?.includes('Unsend #3304? No email was sent. The permit will return to pending.'));
      assert.equal(document.activeElement, getBtnIn(noEmailDialog, 'No'));
      await act(async () => {
        getBtnIn(noEmailDialog, 'Yes')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await new Promise(r => setTimeout(r, 15));
      });
      assert.ok(container.textContent?.includes('Failed to undo'), 'Failed Unsend save must show error');
      assert.ok(db.find(r => r.id === '3304').noEmailResolvedAt, 'Failed Unsend save must leave row unchanged');

      saveReturn = true;
      await act(async () => {
        getBtnIn(getDialog()!, 'Yes')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        await new Promise(r => setTimeout(r, 15));
      });
      await renderTable();
      assert.equal(db.find(r => r.id === '3304').noEmailResolvedAt, undefined);
      assert.equal(unsendCalls.length, unsendCallsBefore3304, 'No-email Unsend must not trigger email/onUnsendRecord');
      assert.equal(JSON.stringify(vouchers), stockBefore, 'No popup button may consume stock');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }

    // --- 4. Verify save-before-status-change in App.tsx unmarkAsDispatched ---
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const unmarkBlock = appSrc.slice(appSrc.indexOf('const unmarkAsDispatched'), appSrc.indexOf('const clearDispatchedHistory'));
    const awaitIdx = unmarkBlock.indexOf('await unmarkRecordAsDispatched(targetRecord)');
    const applyIdx = unmarkBlock.indexOf('applyLocalUnsend()', awaitIdx);
    assert.ok(awaitIdx > 0 && applyIdx > awaitIdx, 'unmarkAsDispatched must await Supabase delete BEFORE applying local status change');

    // --- 5. dispatched_history loading ordered by key ascending ---
    const supaSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
    const orderMatches = supaSrc.match(/\.from\('dispatched_history'\)[\s\S]*?\.range\(from, to\)\s*\.order\('key', \{ ascending: true \}\)/g) || [];
    assert.ok(orderMatches.length >= 2, 'Primary and column-fallback dispatched_history queries must order by key ascending');
    const { fetchDispatchedFromSupabase, setSupabaseClientOverride } = await import('../lib/supabase');
    const queryCalls: Array<{ selectCols: string; from: number; to: number; orderCol: string; asc: boolean }> = [];
    const mockRows = [
      { key: '100', dispatch_date: '2026-12-20', dispatch_by: 'Alice' },
      { key: '200', dispatch_date: '2026-12-21', dispatch_by: 'Bob' },
      { key: '300', dispatch_date: '2026-12-22', dispatch_by: 'Carol' }
    ];
    if (typeof setSupabaseClientOverride === 'function') {
      const mockClient: any = {
        from: (table: string) => {
          assert.equal(table, 'dispatched_history');
          let selectCols = '';
          let from = 0;
          let to = 0;
          return {
            select: (cols: string) => {
              selectCols = cols;
              return {
                range: (f: number, t: number) => {
                  from = f;
                  to = t;
                  return {
                    order: async (col: string, opts: { ascending: boolean }) => {
                      queryCalls.push({ selectCols, from, to, orderCol: col, asc: opts.ascending });
                      return { data: mockRows.slice(from, to + 1), error: null };
                    }
                  };
                }
              };
            }
          };
        }
      };
      setSupabaseClientOverride(mockClient);
      try {
        const res = await fetchDispatchedFromSupabase();
        assert.deepEqual(res?.dispatchedKeys, ['100', '200', '300']);
        assert.equal(queryCalls.length, 1);
        assert.equal(queryCalls[0].orderCol, 'key');
        assert.equal(queryCalls[0].asc, true);
      } finally {
        setSupabaseClientOverride(null);
      }
    }
  });

  it('Scenario R: E2E #3248/#3273 replacement resend through real executeReplacementResendTransaction and real PermitCard sendOne (newest, live, Cancel, same details, no popup on skipDispatch+isReplacement, rollback on real failure)', async () => {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const { DispatchCentre } = await import('../components/DispatchCentre');
    const { PermitCard } = await import('../components/PermitCard');
    const { executeReplacementResendTransaction } = await import('../App');

    setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    // Stub clipboard & window.open & mailto anchor capture
    const mailtoUrls: string[] = [];
    const origClipboard = (globalThis as any).navigator?.clipboard;
    const origClipboardItem = (globalThis as any).ClipboardItem;
    const origWindowOpen = (window as any).open;
    const origCreateElement = document.createElement.bind(document);
    const origRaf = (globalThis as any).requestAnimationFrame;
    const origFetch = globalThis.fetch;
    const origEvent = (globalThis as any).Event;
    const origCustomEvent = (globalThis as any).CustomEvent;

    // Prevent jsdom blocklist Event/fetch errors & slow network requests
    (globalThis as any).Event = (window as any).Event;
    (globalThis as any).CustomEvent = (window as any).CustomEvent;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ entries: [] }),
      text: async () => JSON.stringify({ entries: [] })
    })) as any;

    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async () => {},
        writeText: async () => {}
      }
    });
    (globalThis as any).ClipboardItem = class {
      constructor(public items: Record<string, any>) {}
    };
    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
    (window as any).requestAnimationFrame = (globalThis as any).requestAnimationFrame;
    (window as any).focus = () => {};
    (window as any).open = (url: string) => {
      mailtoUrls.push(String(url));
      return null;
    };
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          const href = el.getAttribute('href') || '';
          if (href) mailtoUrls.push(href);
        };
      }
      return el;
    }) as any;

    const makeHarness = async (reappOverrides: Record<string, any> = {}, options?: { simulateCardFailure?: boolean }) => {
      mailtoUrls.length = 0;
      (window as any).__styledEmailBody = '';

      const live3248: any = {
        id: '3248',
        formId: '3248',
        vrm: 'AB24XYZ',
        driverName: 'Alice Live',
        email: 'alice.live@example.com',
        phone: '07700900111',
        dateRequired: '2026-12-20',
        validFrom: '2026-12-20',
        validTo: '2026-12-26',
        todayDate: '2026-12-20',
        submissionDate: '2026-12-20T08:00:00.000Z',
        createdAt: '2026-12-20T08:00:00.000Z',
        hospital: 'Whipps Cross Hospital',
        ward: 'Acorn Ward',
        status: 'SENT',
        isDispatched: true,
        voucherCode: 'ORIG_3248',
        prePaidCode: 'ORIG_3248',
        voucherCodesText: 'ORIG_3248',
        replacementCode: 'REP_3248'
      };
      const reapp3273: any = {
        id: '3273',
        formId: '3273',
        vrm: 'AB24XYZ',
        driverName: 'Alicia Reapp',
        email: 'alicia.reapp@example.com',
        phone: '07700900111',
        dateRequired: '2026-12-20',
        validFrom: '2026-12-20',
        validTo: '2026-12-26',
        todayDate: '2026-12-21',
        submissionDate: '2026-12-21T09:00:00.000Z',
        createdAt: '2026-12-21T09:00:00.000Z',
        hospital: 'Whipps Cross Hospital',
        ward: 'Acorn Ward',
        status: 'CANCELLED',
        isCancelled: true,
        cancellationReason: 'DUPLICATE_VRM',
        voucherCode: 'CANCELLED',
        prePaidCode: 'CANCELLED',
        ...reappOverrides
      };

      let db: any[] = [live3248, reapp3273];
      let vouchers: any[] = [
        { code: 'ORIG_3248', validFrom: '2026-12-20', validTo: '2026-12-26', status: 'used', isUsed: true },
        { code: 'REP_3248', validFrom: '2026-12-20', validTo: '2026-12-26', status: 'active', isUsed: false },
        { code: 'UNUSED_STOCK_1', validFrom: '2026-12-20', validTo: '2026-12-26', status: 'active', isUsed: false }
      ];
      let dispatchedKeys: string[] = ['3248'];
      let emailTracking: Record<string, any> = {};
      let formData: any = {
        title: 'Whipps Cross Concession',
        site: 'Whipps Cross Hospital',
        id: '3248',
        formId: '3248',
        name: live3248.driverName,
        driverName: live3248.driverName,
        phone: live3248.phone,
        vrm: live3248.vrm,
        validFrom: live3248.validFrom,
        validTo: live3248.validTo,
        dateRequired: live3248.dateRequired,
        todayDate: live3248.todayDate,
        ward: live3248.ward,
        email: live3248.email,
        voucherCodesText: 'ORIG_3248',
        replacementCode: 'REP_3248',
        qrOverride: ''
      };

      const apiCalls: any[] = [];
      const markDispatchedCalls: any[] = [];
      const revertCalls: any[] = [];
      const confirmCalls: any[] = [];
      const toasts: string[] = [];
      const popupSeenDuringSendOne: boolean[] = [];
      let txResult: boolean | undefined;

      const cardRef: { current: any } = { current: null };
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      const renderAll = async () => {
        await act(async () => {
          root.render(
            React.createElement(
              React.Fragment,
              null,
              React.createElement(DispatchCentre, {
                database: db,
                vouchersDatabase: vouchers,
                dispatchedKeys,
                unsentKeys: [],
                emailTracking,
                formData,
                dateRangeFilter: 'all',
                processingDate: '2026-12-22',
                onSelectRecord: (rec: any) => {
                  formData = {
                    ...formData,
                    ...rec,
                    name: rec.driverName ?? rec.name ?? formData.name,
                    site: rec.hospital ?? formData.site
                  };
                },
                onChangeFormData: (patch: any) => { formData = { ...formData, ...patch }; },
                onSaveRecord: async (rec: any) => {
                  db = db.map(r => (String(r.formId) === String(rec.formId) ? { ...rec } : r));
                  await renderAll();
                  return true;
                },
                onSendRecord: async () => true,
                onResendRecord: async (record: any, clipboardSession: any, recipientOverride: any) => {
                  txResult = await executeReplacementResendTransaction(
                    record,
                    clipboardSession,
                    {
                      getFormData: () => formData,
                      getDatabase: () => db,
                      getVouchersDatabase: () => vouchers,
                      getCustomVouchers: () => ({}),
                      getEmailTracking: () => emailTracking,
                      applyEmailTracking: (next) => { emailTracking = next; },
                      applyVouchersDatabase: (next) => { vouchers = next; },
                      applyDatabase: (next) => { db = next; },
                      applyCustomVouchers: () => {},
                      applyFormData: (next) => { formData = next; },
                      storageMode: 'offline',
                      isSupabaseConfigured: () => false,
                      checkVrmBlocked: async () => false,
                      resendEmailApi: async (payload) => {
                        apiCalls.push(payload);
                        return { ok: true, status: 200, trackingId: 'trk-3248' };
                      },
                      confirmEmailApi: async (id) => { confirmCalls.push(id); return true; },
                      revertEmailApi: async (id) => { revertCalls.push(id); return true; },
                      updatePermitInSupabase: async () => true,
                      refreshFromSupabase: async () => true,
                      markAsDispatched: async (_vrm, _email, rec) => {
                        markDispatchedCalls.push(rec);
                        const k = String(rec?.formId ?? rec?.id ?? '');
                        if (k && !dispatchedKeys.includes(k)) dispatchedKeys = [...dispatchedKeys, k];
                        return true;
                      },
                      isRecordCurrentlyDispatched: (rec) => dispatchedKeys.includes(String(rec?.formId ?? rec?.id ?? '')),
                      getDispatchSnapshot: () => ({ dispatchedKeys: [...dispatchedKeys], dispatchDates: {}, dispatchBy: {}, unsentKeys: [] }),
                      selectRecord: (rec) => {
                        formData = {
                          ...formData,
                          ...rec,
                          name: rec.driverName ?? rec.name ?? formData.name,
                          site: rec.hospital ?? formData.site
                        };
                      },
                      sendOne: async (rec, opts) => {
                        await renderAll();
                        if (options?.simulateCardFailure) {
                          throw new Error('Simulated card send failure');
                        }
                        const res = await cardRef.current.sendOne(rec, opts);
                        popupSeenDuringSendOne.push(Boolean(document.body.querySelector('[role="dialog"]')));
                        return res;
                      },
                      showToast: (msg) => { toasts.push(msg); }
                    },
                    recipientOverride
                  );
                  await renderAll();
                  return txResult;
                }
              }),
              React.createElement(PermitCard, {
                ref: cardRef,
                data: formData,
                database: db,
                vouchersDatabase: vouchers,
                dispatchedKeys,
                unsentKeys: [],
                emailTracking,
                onSelectRecord: (rec: any) => {
                  formData = {
                    ...formData,
                    ...rec,
                    name: rec.driverName ?? rec.name ?? formData.name,
                    site: rec.hospital ?? formData.site
                  };
                }
              })
            )
          );
        });
      };

      await renderAll();
      const getRow = (id: string) => container.querySelector(`tbody tr[data-row-id="${id}"]`) as HTMLTableRowElement;
      const getBtnIn = (rootEl: Element, label: string) =>
        Array.from(rootEl.querySelectorAll('button')).find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
      const getDialog = () => document.body.querySelector('[role="dialog"]') as HTMLElement | null;

      return {
        container,
        root,
        cardRef,
        renderAll,
        getRow,
        getBtnIn,
        getDialog,
        getState: () => ({ db, vouchers, dispatchedKeys, emailTracking, formData, apiCalls, markDispatchedCalls, revertCalls, confirmCalls, toasts, popupSeenDuringSendOne, txResult }),
        cleanup: async () => {
          await act(async () => root.unmount());
          container.remove();
        }
      };
    };

    try {
      // 1. Newest choice ("Use #3273 (newest)")
      {
        const h = await makeHarness();
        try {
          const initialStock = JSON.stringify(h.getState().vouchers);
          assert.equal((h.getRow('3273').textContent || '').includes('REPLACED'), false, '#3273 must NOT be REPLACED before Resend');
          await act(async () => {
            h.getBtnIn(h.getRow('3248'), 'Resend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          const dialog = h.getDialog();
          assert.ok(dialog, 'Popup must open BEFORE starting transaction when #3273 differs from #3248');
          assert.equal(h.getState().apiCalls.length, 0, 'resendEmailApi must NOT be called before popup choice');
          assert.equal(h.getState().markDispatchedCalls.length, 0, 'markAsDispatched must NOT be called before popup choice');
          assert.equal(JSON.stringify(h.getState().vouchers), initialStock, 'Stock must NOT change before popup choice');
          assert.ok(dialog.textContent?.includes('Alicia Reapp') && dialog.textContent?.includes('alicia.reapp@example.com'));
          assert.ok(dialog.textContent?.includes('Alice Live') && dialog.textContent?.includes('alice.live@example.com'));

          const waitForTx = async (harness: typeof h) => {
            for (let i = 0; i < 80; i++) {
              if (harness.getState().txResult !== undefined) return;
              await act(async () => { await new Promise(r => setTimeout(r, 25)); });
            }
          };

          await act(async () => {
            (dialog.querySelector('input[type="radio"][value="newest"]') as HTMLInputElement).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          await act(async () => {
            h.getBtnIn(dialog, 'Continue to email')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          await waitForTx(h);
          await h.renderAll();

          const st = h.getState();
          assert.equal(st.txResult, true, 'Transaction must succeed when choosing #3273');
          assert.deepEqual(st.popupSeenDuringSendOne, [false], 'PermitCard must NOT open a second popup during sendOne');
          assert.equal(h.getDialog(), null);
          assert.equal(st.apiCalls.length, 1);
          assert.equal(st.apiCalls[0].driverName, 'Alicia Reapp');
          assert.equal(st.apiCalls[0].email, 'alicia.reapp@example.com');
          assert.ok(mailtoUrls.some(u => decodeURIComponent(u).includes('alicia.reapp@example.com')), 'Draft mailto must target alicia.reapp@example.com');
          assert.ok(mailtoUrls.some(u => decodeURIComponent(u).includes('Alicia Reapp')), 'Draft mailto body must address Alicia Reapp');
          assert.ok(String((window as any).__styledEmailBody || '').includes('Alicia Reapp'), 'Styled email body must address Alicia Reapp');
          assert.ok(h.getRow('3248').textContent?.includes('SENT'), '#3248 must show SENT');
          const row3273Text = h.getRow('3273').textContent || '';
          assert.ok(row3273Text.includes('REPLACED') && row3273Text.includes('#3248'), '#3273 must show REPLACED -> #3248');
          assert.equal(st.db.find(r => r.formId === '3248').driverName, 'Alice Live', 'Saved #3248 name must remain unchanged');
          assert.equal(st.db.find(r => r.formId === '3248').email, 'alice.live@example.com', 'Saved #3248 email must remain unchanged');
          assert.equal(st.db.find(r => r.formId === '3273').driverName, 'Alicia Reapp', 'Saved #3273 name must remain unchanged');
          assert.equal(st.vouchers.find(v => v.code === 'UNUSED_STOCK_1').isUsed, false, 'Unrelated stock must remain unused');
          assert.equal(st.confirmCalls.length, 1);
        } finally {
          await h.cleanup();
        }
      }

      // 2. Live row choice ("Use #3248")
      {
        const h = await makeHarness();
        try {
          await act(async () => {
            h.getBtnIn(h.getRow('3248'), 'Resend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          const dialog = h.getDialog();
          assert.ok(dialog);
          await act(async () => {
            (dialog.querySelector('input[type="radio"][value="live"]') as HTMLInputElement).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          await act(async () => {
            h.getBtnIn(dialog, 'Continue to email')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          for (let i = 0; i < 80 && h.getState().txResult === undefined; i++) {
            await act(async () => { await new Promise(r => setTimeout(r, 25)); });
          }
          await h.renderAll();

          const st = h.getState();
          assert.equal(st.txResult, true);
          assert.deepEqual(st.popupSeenDuringSendOne, [false]);
          assert.equal(st.apiCalls.length, 1);
          assert.equal(st.apiCalls[0].driverName, 'Alice Live');
          assert.equal(st.apiCalls[0].email, 'alice.live@example.com');
          assert.ok(mailtoUrls.some(u => decodeURIComponent(u).includes('alice.live@example.com')));
          assert.ok(String((window as any).__styledEmailBody || '').includes('Alice Live'));
          assert.ok(h.getRow('3248').textContent?.includes('SENT'));
          const row3273Text = h.getRow('3273').textContent || '';
          assert.ok(row3273Text.includes('REPLACED') && row3273Text.includes('#3248'));
          assert.equal(st.vouchers.find(v => v.code === 'UNUSED_STOCK_1').isUsed, false);
        } finally {
          await h.cleanup();
        }
      }

      // 3. Cancel changes nothing
      {
        const h = await makeHarness();
        try {
          const initialStock = JSON.stringify(h.getState().vouchers);
          await act(async () => {
            h.getBtnIn(h.getRow('3248'), 'Resend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          const dialog = h.getDialog();
          assert.ok(dialog);
          await act(async () => {
            h.getBtnIn(dialog, 'Cancel')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
            await new Promise(r => setTimeout(r, 40));
          });
          await h.renderAll();

          const st = h.getState();
          assert.equal(h.getDialog(), null);
          assert.equal(st.apiCalls.length, 0);
          assert.equal(st.markDispatchedCalls.length, 0);
          assert.equal(mailtoUrls.length, 0);
          assert.equal(st.db.find(r => r.formId === '3248').replacementSentAt, undefined);
          assert.equal(st.db.find(r => r.formId === '3248').replacementCode, 'REP_3248');
          assert.equal((h.getRow('3273').textContent || '').includes('REPLACED'), false, '#3273 must NOT be REPLACED after Cancel');
          assert.equal(JSON.stringify(st.vouchers), initialStock);
        } finally {
          await h.cleanup();
        }
      }

      // 4. Same details skips popup and completes cleanly
      {
        const h = await makeHarness({ driverName: 'Alice Live', email: 'alice.live@example.com' });
        try {
          await act(async () => {
            h.getBtnIn(h.getRow('3248'), 'Resend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          for (let i = 0; i < 80 && h.getState().txResult === undefined; i++) {
            await act(async () => { await new Promise(r => setTimeout(r, 25)); });
          }
          await h.renderAll();

          const st = h.getState();
          assert.equal(h.getDialog(), null, 'Same details must NOT open popup');
          assert.equal(st.txResult, true);
          assert.deepEqual(st.popupSeenDuringSendOne, [false]);
          assert.equal(st.apiCalls.length, 1);
          assert.equal(st.apiCalls[0].driverName, 'Alice Live');
          assert.equal(st.apiCalls[0].email, 'alice.live@example.com');
          assert.ok(h.getRow('3248').textContent?.includes('SENT'));
          const row3273Text = h.getRow('3273').textContent || '';
          assert.ok(row3273Text.includes('REPLACED') && row3273Text.includes('#3248'));
          assert.equal(st.vouchers.find(v => v.code === 'UNUSED_STOCK_1').isUsed, false);
        } finally {
          await h.cleanup();
        }
      }

      // 5. PermitCard sendOne with skipDispatch + isReplacement and NO recipientOverride must NEVER open popup
      {
        const h = await makeHarness();
        try {
          const recWithSentAt = {
            ...h.getState().db.find(r => r.formId === '3248'),
            voucherCode: 'REP_3248',
            prePaidCode: 'REP_3248',
            voucherCodesText: 'REP_3248',
            originalVoucherCode: 'ORIG_3248',
            replacementCode: undefined,
            replacementSentAt: new Date().toISOString()
          };
          let sendRes: any;
          await act(async () => {
            sendRes = await h.cardRef.current.sendOne(recWithSentAt, {
              skipDispatch: true,
              isReplacement: true
            });
          });
          assert.notEqual(sendRes, false, 'Internal skipDispatch+isReplacement sendOne must not bail out for recipient popup');
          assert.equal(h.getDialog(), null, 'PermitCard must NEVER open recipient popup for skipDispatch + isReplacement');
          assert.equal(mailtoUrls.length > 0, true, 'Internal replacement sendOne must proceed to build outgoing draft');
        } finally {
          await h.cleanup();
        }
      }

      // 6. Real send failure still rolls back state and stock
      {
        const h = await makeHarness({}, { simulateCardFailure: true });
        try {
          const initialStock = JSON.stringify(h.getState().vouchers);
          await act(async () => {
            h.getBtnIn(h.getRow('3248'), 'Resend')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          const dialog = h.getDialog();
          assert.ok(dialog);
          await act(async () => {
            (dialog.querySelector('input[type="radio"][value="newest"]') as HTMLInputElement).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          await act(async () => {
            h.getBtnIn(dialog, 'Continue to email')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
          });
          for (let i = 0; i < 80 && h.getState().txResult === undefined; i++) {
            await act(async () => { await new Promise(r => setTimeout(r, 25)); });
          }
          await h.renderAll();

          const st = h.getState();
          assert.equal(st.txResult, false, 'Transaction must fail and roll back on sendOne failure');
          assert.equal(st.db.find(r => r.formId === '3248').replacementSentAt, undefined, 'replacementSentAt must be rolled back');
          assert.equal(st.db.find(r => r.formId === '3248').voucherCode, 'ORIG_3248', 'voucherCode must be rolled back');
          assert.equal(st.db.find(r => r.formId === '3248').replacementCode, 'REP_3248', 'replacementCode must be rolled back');
          assert.equal((h.getRow('3273').textContent || '').includes('REPLACED'), false, '#3273 must NOT show REPLACED after rollback');
          assert.equal(JSON.stringify(st.vouchers), initialStock, 'Voucher stock must be rolled back');
          assert.equal(st.revertCalls.length, 1, 'Email tracking must be reverted on rollback');
          assert.ok(st.toasts.some(t => t.includes('rolled back')));
        } finally {
          await h.cleanup();
        }
      }
    } finally {
      if (origClipboard) {
        Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: origClipboard });
      }
      (globalThis as any).ClipboardItem = origClipboardItem;
      (window as any).open = origWindowOpen;
      document.createElement = origCreateElement;
      (globalThis as any).requestAnimationFrame = origRaf;
      (window as any).requestAnimationFrame = origRaf;
      globalThis.fetch = origFetch;
      (globalThis as any).Event = origEvent;
      (globalThis as any).CustomEvent = origCustomEvent;
    }
  });

  it('Scenario S: Permit Card Preview (previewOnly) for REPLACED rows shows live permit QR code, voucher code, dates, Replaced label, and REPLACED status without mutating data', async () => {
    setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const { PermitCard } = await import('../components/PermitCard');

    const live3225: any = {
      id: '3225',
      formId: '3225',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T08:00:00.000Z',
      createdAt: '2026-12-22T08:00:00.000Z',
      vrm: 'RP24LVE',
      driverName: 'Live Driver',
      email: 'live@example.com',
      phone: '07700900001',
      voucherCode: 'LIVE_CODE_3225',
      prePaidCode: 'LIVE_CODE_3225',
      status: 'SENT',
      isDispatched: true
    };
    const replaced3243: any = {
      id: '3243',
      formId: '3243',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '2026-12-23',
      validFrom: '2026-12-23',
      validTo: '2026-12-29',
      submissionDate: '2026-12-22T09:00:00.000Z',
      createdAt: '2026-12-22T09:00:00.000Z',
      vrm: 'RP24LVE',
      driverName: 'Reapplied Driver',
      email: 'new@example.com',
      phone: '07700900002',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_VRM',
      noEmailResolvedAt: '2026-12-22T09:05:00.000Z'
    };
    const standaloneCancelled: any = {
      id: '3299',
      formId: '3299',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '2026-12-22',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-22T08:00:00.000Z',
      createdAt: '2026-12-22T08:00:00.000Z',
      vrm: 'CN24STD',
      driverName: 'Cancelled Driver',
      email: 'can@example.com',
      voucherCode: 'CANCELLED',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL'
    };
    const liveNoCode: any = {
      ...live3225,
      id: '3226',
      formId: '3226',
      vrm: 'NC24LVE',
      voucherCode: '',
      prePaidCode: ''
    };
    const replacedLiveNoCode: any = {
      ...replaced3243,
      id: '3244',
      formId: '3244',
      vrm: 'NC24LVE'
    };

    const formDataShapeFor = (rec: any) => ({
      id: rec.id,
      formId: rec.formId,
      site: rec.hospital,
      name: rec.driverName,
      vrm: rec.vrm,
      ward: rec.ward,
      validFrom: rec.validFrom,
      validTo: rec.validTo,
      dateRequired: rec.dateRequired,
      todayDate: '2026-12-22',
      phone: rec.phone || '',
      email: rec.email,
      voucherCodesText: rec.voucherCode || '-',
      createdAt: rec.createdAt,
      isCancelled: rec.isCancelled,
      cancellationReason: rec.cancellationReason,
      status: rec.status
    });

    const db = [live3225, replaced3243, standaloneCancelled, liveNoCode, replacedLiveNoCode];
    const vouchers = [{ code: 'LIVE_CODE_3225', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true }];
    const dispatchedKeys = ['3225', '3226'];
    const dbSnapshot = JSON.stringify(db);
    const vouchersSnapshot = JSON.stringify(vouchers);
    const keysSnapshot = JSON.stringify(dispatchedKeys);

    const renderCard = async (rec: any, previewOnly: boolean) => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(
          React.createElement(PermitCard, {
            previewOnly,
            data: formDataShapeFor(rec),
            database: db,
            vouchersDatabase: vouchers as any,
            dispatchedKeys,
            unsentKeys: [],
            dispatchHistoryLoaded: true,
            emailTracking: {}
          })
        );
      });
      // Allow async QRCode.toDataURL to resolve
      for (let i = 0; i < 20 && !container.querySelector('img[alt="QR Code Ticket"]'); i++) {
        await act(async () => { await new Promise(r => setTimeout(r, 20)); });
      }
      return {
        container,
        cleanup: async () => {
          await act(async () => root.unmount());
          container.remove();
        }
      };
    };

    // 1. REPLACED row in previewOnly=true -> shows live #3225 QR, code, dates, label, and REPLACED status
    const replacedPreview = await renderCard(replaced3243, true);
    try {
      const text = replacedPreview.container.textContent || '';
      const qrImg = replacedPreview.container.querySelector('img[alt="QR Code Ticket"]') as HTMLImageElement | null;
      assert.ok(qrImg && qrImg.src.startsWith('data:image/png;base64,'), 'Must render live permit QR code image');
      assert.ok(text.includes('LIVE_CODE_3225'), 'Must show live permit voucher code');
      assert.ok(text.includes('Replaced \u2013 showing code from #3225'), 'Must show exact Replaced label');
      assert.ok(text.includes('REPLACED'), 'Card status must read REPLACED');
      assert.equal(text.includes('CANCELLED'), false, 'Card must NOT display CANCELLED for replaced row preview');
      assert.ok(text.includes('22/12/2026'), 'Must show live permit Valid From date');
      assert.ok(text.includes('28/12/2026'), 'Must show live permit Expires date');
      assert.equal(text.includes('29/12/2026'), false, 'Must NOT show replaced row expiry date');
    } finally {
      await replacedPreview.cleanup();
    }

    // 2. REPLACED row when live permit has NO code -> keeps CANCELLED box
    const noCodePreview = await renderCard(replacedLiveNoCode, true);
    try {
      const text = noCodePreview.container.textContent || '';
      assert.equal(noCodePreview.container.querySelector('img[alt="QR Code Ticket"]'), null);
      assert.ok(text.includes('CANCELLED'), 'Must keep CANCELLED when live permit has no code');
      assert.equal(text.includes('Replaced \u2013 showing code from'), false);
    } finally {
      await noCodePreview.cleanup();
    }

    // 3. Non-replaced CANCELLED row in previewOnly=true -> keeps CANCELLED box
    const cancelledPreview = await renderCard(standaloneCancelled, true);
    try {
      const text = cancelledPreview.container.textContent || '';
      assert.equal(cancelledPreview.container.querySelector('img[alt="QR Code Ticket"]'), null);
      assert.ok(text.includes('CANCELLED'), 'Non-replaced cancelled row must stay CANCELLED');
      assert.equal(text.includes('Replaced \u2013 showing code from'), false);
    } finally {
      await cancelledPreview.cleanup();
    }

    // 4. REPLACED row with previewOnly=false -> unchanged (still CANCELLED)
    const nonPreview = await renderCard(replaced3243, false);
    try {
      const text = nonPreview.container.textContent || '';
      assert.ok(text.includes('CANCELLED'), 'Non-preview mode must remain unchanged');
      assert.equal(text.includes('Replaced \u2013 showing code from'), false);
    } finally {
      await nonPreview.cleanup();
    }

    // View-only: zero mutations
    assert.equal(JSON.stringify(db), dbSnapshot);
    assert.equal(JSON.stringify(vouchers), vouchersSnapshot);
    assert.equal(JSON.stringify(dispatchedKeys), keysSnapshot);
  });

});


