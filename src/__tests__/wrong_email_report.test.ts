import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as XLSX from 'xlsx';
import { parsePermitExcel, type CsvPermitRecord } from '../utils/csvParser';
import {
  formatRequesterDisplayName,
  getWrongEmailReportEligibility,
  getWrongEmailReportContent,
  getCheckVrmEligibility,
  getCheckVrmContent,
  buildOutlookComposeUrl,
  REQUESTER_CONTACTS_STORAGE_KEY,
  loadRequesterContactsMap,
  mergeRequesterContactsByFormId,
  resolveRequesterContactForRecord
} from '../utils/emailTemplateUtils';
import fs from 'node:fs';
import path from 'node:path';
import { reconcileImportedPermits, preserveRequesterFieldsFromLocal } from '../App';

const require = createRequire(import.meta.url);
let JSDOMClass: any = null;
try {
  JSDOMClass = require('jsdom').JSDOM;
} catch {
  JSDOMClass = null;
}

function setupJsdom() {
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
  globalThis.matchMedia = win.matchMedia || ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false
  }) as any);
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
  globalThis.KeyboardEvent = win.KeyboardEvent;
  globalThis.getComputedStyle = win.getComputedStyle;
  globalThis.requestAnimationFrame = win.requestAnimationFrame || ((cb: FrameRequestCallback) => setTimeout(cb, 0));
  return win;
}

function buildExcelBuffer(rows: any[][]): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return out;
}

describe('Report wrong email feature', () => {
  it('parsePermitExcel reads column D (Email) and column E (Name) without changing column N (Driver email)', () => {
    const header = [
      'ID',                         // A (0)
      'Start time',                 // B (1)
      'Completion time',            // C (2)
      'Email',                      // D (3) - requester email
      'Name',                       // E (4) - requester name
      'Hospital site',              // F (5)
      'Ward',                       // G (6)
      'Notes',                      // H (7)
      'Date the parking is required on', // I (8)
      'Duration',                   // J (9)
      'VRM',                        // K (10)
      "Driver's name",              // L (11)
      'Phone',                      // M (12)
      "Driver's email"              // N (13)
    ];
    const row = [
      4101,
      '20/12/2026 08:00:00',
      '20/12/2026 08:05:00',
      'john.smith@nhs.net',
      'SMITH, John (BARTS HEALTH NHS TRUST)',
      'Whipps Cross Hospital',
      'Acorn Ward',
      '',
      '22/12/2026',
      '7 days',
      'AB24WRE',
      'Jane Driver',
      '07700900123',
      'jane.typo@gmial.com'
    ];

    const records = parsePermitExcel(buildExcelBuffer([header, row]));
    assert.equal(records.length, 1);
    assert.equal(records[0].requesterEmail, 'john.smith@nhs.net');
    assert.equal(records[0].requesterName, 'SMITH, John (BARTS HEALTH NHS TRUST)');
    assert.equal(records[0].email, 'jane.typo@gmial.com', 'Column N driver email must remain unchanged');
  });

  it('reconcileImportedPermits preserves requesterEmail/requesterName across re-upload', () => {
    const existingWithoutDE: CsvPermitRecord = {
      id: '4101',
      formId: '4101',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      vrm: 'AB24WRE',
      driverName: 'Jane Driver',
      email: 'jane.typo@gmial.com',
      voucherCode: 'VCH_SECRET_4101',
      status: 'SENT'
    };
    const incomingWithDE: CsvPermitRecord = {
      ...existingWithoutDE,
      requesterEmail: 'john.smith@nhs.net',
      requesterName: 'SMITH, John (BARTS HEALTH NHS TRUST)'
    };

    const filled = reconcileImportedPermits([existingWithoutDE], [incomingWithDE]);
    assert.equal(filled[0].requesterEmail, 'john.smith@nhs.net');
    assert.equal(filled[0].requesterName, 'SMITH, John (BARTS HEALTH NHS TRUST)');

    const incomingWithoutDE: CsvPermitRecord = {
      ...existingWithoutDE,
      requesterEmail: undefined,
      requesterName: undefined
    };
    const kept = reconcileImportedPermits([incomingWithDE], [incomingWithoutDE]);
    assert.equal(kept[0].requesterEmail, 'john.smith@nhs.net');
    assert.equal(kept[0].requesterName, 'SMITH, John (BARTS HEALTH NHS TRUST)');

    const keptOnOverwrite = reconcileImportedPermits([incomingWithDE], [incomingWithoutDE], { overwriteManualEdits: true });
    assert.equal(keptOnOverwrite[0].requesterEmail, 'john.smith@nhs.net');
    assert.equal(keptOnOverwrite[0].requesterName, 'SMITH, John (BARTS HEALTH NHS TRUST)');
  });

  it('formats requester names and validates wrong-email report eligibility', () => {
    assert.equal(formatRequesterDisplayName('SMITH, John (BARTS HEALTH NHS TRUST)'), 'John Smith');
    assert.equal(formatRequesterDisplayName("O'CONNOR, Mary-Anne (NHS)"), "Mary-Anne O'Connor");
    assert.equal(formatRequesterDisplayName('Sarah Jones'), 'Sarah Jones');

    assert.equal(getWrongEmailReportEligibility({ requesterEmail: '', email: 'a@b.com' }).allowed, false);
    assert.equal(getWrongEmailReportEligibility({ requesterEmail: 'not-an-email', email: 'a@b.com' }).allowed, false);
    assert.equal(getWrongEmailReportEligibility({ requesterEmail: 'A@B.com', email: 'a@b.com' }).allowed, false);
    assert.equal(getWrongEmailReportEligibility({ requesterEmail: 'req@nhs.net', email: 'driver@gmial.com' }).allowed, true);
  });

  it('regression: Sent row with mistyped driver email & valid D/E opens Outlook email without QR/code and leaves row state unchanged', async () => {
    if (!JSDOMClass) return;
    const win = setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const capturedUrls: string[] = [];
    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          const href = el.getAttribute('href') || '';
          if (href) capturedUrls.push(href);
        };
      }
      return el;
    }) as any;

    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const sentWithValidDE: CsvPermitRecord = {
      id: '4101',
      formId: '4101',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:05:00.000Z',
      createdAt: '2026-12-20T08:05:00.000Z',
      vrm: 'AB24WRE',
      driverName: 'Jane Driver',
      email: 'jane.typo@gmial.com',
      requesterEmail: 'john.smith@nhs.net',
      requesterName: 'SMITH, John (BARTS HEALTH NHS TRUST)',
      voucherCode: 'VCH_SECRET_4101',
      prePaidCode: 'VCH_SECRET_4101',
      status: 'SENT',
      isDispatched: true
    };
    const sentMissingD: CsvPermitRecord = {
      id: '4102',
      formId: '4102',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T09:00:00.000Z',
      createdAt: '2026-12-20T09:00:00.000Z',
      vrm: 'CD24MIS',
      driverName: 'Missing Requester',
      email: 'driver@example.com',
      voucherCode: 'VCH_4102',
      status: 'SENT',
      isDispatched: true
    };
    const sentSameAsN: CsvPermitRecord = {
      id: '4103',
      formId: '4103',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T09:10:00.000Z',
      createdAt: '2026-12-20T09:10:00.000Z',
      vrm: 'EF24SAM',
      driverName: 'Same Email',
      email: 'same@nhs.net',
      requesterEmail: 'SAME@nhs.net',
      requesterName: 'JONES, Sam (BARTS)',
      voucherCode: 'VCH_4103',
      status: 'SENT',
      isDispatched: true
    };
    const cancelledRow: CsvPermitRecord = {
      id: '4104',
      formId: '4104',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T09:20:00.000Z',
      createdAt: '2026-12-20T09:20:00.000Z',
      vrm: 'GH24CAN',
      driverName: 'Cancelled Driver',
      email: 'driver.can@example.com',
      requesterEmail: 'req.can@nhs.net',
      requesterName: 'BROWN, Alex (BARTS)',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      voucherCode: 'CANCELLED'
    };
    const pendingWithValidDE: CsvPermitRecord = {
      id: '4105',
      formId: '4105',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T09:30:00.000Z',
      createdAt: '2026-12-20T09:30:00.000Z',
      vrm: 'IJ24PND',
      driverName: 'Pending Driver',
      email: 'pending.typo@gmial.com',
      requesterEmail: 'req.pending@nhs.net',
      requesterName: 'WHITE, Pat (BARTS)',
      status: 'PENDING'
    };
    const unsentWithValidDE: CsvPermitRecord = {
      id: '4106',
      formId: '4106',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T09:40:00.000Z',
      createdAt: '2026-12-20T09:40:00.000Z',
      vrm: 'KL24UNS',
      driverName: 'Unsent Driver',
      email: 'unsent.typo@gmial.com',
      requesterEmail: 'req.unsent@nhs.net',
      requesterName: 'GREEN, Jo (BARTS)',
      voucherCode: 'VCH_4106',
      status: 'PENDING'
    };
    const blockedWithValidDE: CsvPermitRecord = {
      id: '4107',
      formId: '4107',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T09:50:00.000Z',
      createdAt: '2026-12-20T09:50:00.000Z',
      vrm: 'AU67 HCZ',
      driverName: 'Blocked Driver',
      email: 'blocked.typo@gmial.com',
      requesterEmail: 'req.blocked@nhs.net',
      requesterName: 'BLACK, Sam (BARTS)',
      status: 'BLOCKED'
    };
    const vouchers = [
      { code: 'VCH_SECRET_4101', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true },
      { code: 'VCH_4102', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true },
      { code: 'VCH_4103', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true },
      { code: 'VCH_4106', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'available', isUsed: false }
    ];
    const snapshot4101 = JSON.stringify(sentWithValidDE);
    const snapshotVouchers = JSON.stringify(vouchers);
    const dispatchedKeys = ['4101', '4102', '4103', '4106'];
    const unsentKeys = ['4106'];
    const selectedIds: string[] = [];
    let mutated = false;

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [
              sentWithValidDE,
              sentMissingD,
              sentSameAsN,
              cancelledRow,
              pendingWithValidDE,
              unsentWithValidDE,
              blockedWithValidDE
            ],
            vouchersDatabase: vouchers as any,
            dispatchedKeys,
            unsentKeys,
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: (rec: any) => { selectedIds.push(String(rec?.formId || rec?.id || '')); },
            onSendRecord: () => { mutated = true; },
            onResendRecord: () => { mutated = true; return true; },
            onUnsendRecord: () => { mutated = true; },
            onSaveRecord: () => { mutated = true; }
          })
        );
      });

      const getRow = (id: string) => container.querySelector(`tbody tr[data-row-id="${id}"]`) as HTMLTableRowElement;
      const getMoreBtn = (id: string) =>
        getRow(id).querySelector('button[data-action-dropdown-trigger]') as HTMLButtonElement | null;
      const getActionButtons = (id: string) =>
        Array.from(getRow(id).querySelectorAll('td')[12].querySelectorAll('button')) as HTMLButtonElement[];

      // 1. Sent row #4101: order [Edit, Unsend, ⋮, Eye], neutral ⋮ opens menu with enabled "Report wrong email"
      const buttons4101 = getActionButtons('4101');
      assert.equal(buttons4101.length, 4, 'Sent row must render [Edit, Unsend, More, Eye]');
      assert.ok(buttons4101[1].textContent?.trim() === 'Unsend' && buttons4101[1].className.includes('rounded-md'), 'Unsend must be a normal rounded button');
      const moreBtn4101 = getMoreBtn('4101');
      assert.ok(moreBtn4101, 'Sent row must expose More actions (⋮) trigger');
      assert.equal(moreBtn4101, buttons4101[2], '⋮ button must sit between Unsend and Eye');
      assert.equal(moreBtn4101.getAttribute('title'), 'More actions');
      assert.equal(moreBtn4101.className.includes('bg-[#dc2626]'), false, '⋮ button must use neutral style, not red');
      assert.ok(moreBtn4101.className.includes('bg-white') && moreBtn4101.className.includes('border-slate-300'), '⋮ button must match neutral Edit style');
      await act(async () => {
        moreBtn4101.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu4101 = document.body.querySelector('[role="menu"]') as HTMLElement | null;
      assert.ok(menu4101, 'More actions click on Sent row must open menu');
      const reportBtn = Array.from(menu4101.querySelectorAll('button[role="menuitem"]')).find(
        b => b.textContent?.includes('Report wrong email')
      ) as HTMLButtonElement | undefined;
      assert.ok(reportBtn && !reportBtn.disabled, 'Report wrong email must be enabled for valid D != N');

      await act(async () => {
        reportBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });

      assert.equal(capturedUrls.length, 1, 'Must open exactly one Outlook mailto compose link');
      const url = capturedUrls[0];
      assert.ok(url.startsWith('mailto:john.smith%40nhs.net?'), 'Email must be addressed to column D requester email');
      const decodedUrl = decodeURIComponent(url);
      const expected = getWrongEmailReportContent({
        vrm: 'AB24WRE',
        requesterName: 'SMITH, John (BARTS HEALTH NHS TRUST)',
        driverName: 'Jane Driver',
        driverEmail: 'jane.typo@gmial.com',
        validFrom: '2026-12-22'
      });
      assert.equal(expected.subject, 'Incorrect driver email \u2013 parking concession AB24WRE');
      assert.ok(decodedUrl.includes(expected.subject), 'Subject must match template exactly');
      assert.ok(decodedUrl.includes('Dear John Smith,'), 'Requester name must be formatted First Surname');
      assert.ok(decodedUrl.includes('for Jane Driver, vehicle AB24WRE, starting 22/12/2026.'));
      assert.ok(decodedUrl.includes('Our email to jane.typo@gmial.com could not be delivered'));
      assert.equal(url.includes('VCH_SECRET_4101'), false, 'Voucher code must NOT appear in URL');
      assert.equal(decodedUrl.includes('VCH_SECRET_4101'), false, 'Voucher code must NOT appear in email');
      assert.equal(decodedUrl.includes('data:image'), false, 'No QR image data may be included');
      assert.equal(decodedUrl.includes('attachment'), false, 'No attachment parameter may be included');
      assert.equal(mutated, false, 'Reporting wrong email must not mutate/send/unsend row');
      assert.equal(JSON.stringify(sentWithValidDE), snapshot4101, 'Row object must remain unchanged');
      assert.equal(JSON.stringify(vouchers), snapshotVouchers, 'Voucher stock must remain unchanged');
      assert.deepEqual(dispatchedKeys, ['4101', '4102', '4103', '4106'], 'Dispatch keys must remain unchanged');
      assert.ok(buildOutlookComposeUrl('john.smith@nhs.net', expected.subject, expected.plainText, 'web').startsWith('https://outlook.office.com/mail/deeplink/compose?'));

      // 2. Sent row with missing column D: ⋮ opens menu with disabled item + reason
      const moreBtn4102 = getMoreBtn('4102');
      assert.ok(moreBtn4102);
      await act(async () => {
        moreBtn4102.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu4102 = document.body.querySelector('[role="menu"]') as HTMLElement | null;
      assert.ok(menu4102);
      const reportBtn4102 = Array.from(menu4102.querySelectorAll('button[role="menuitem"]')).find(
        b => b.textContent?.includes('Report wrong email')
      ) as HTMLButtonElement | undefined;
      assert.ok(reportBtn4102?.disabled, 'Missing D must disable Report wrong email');
      assert.ok(reportBtn4102.textContent?.includes('No requester email (column D)'));

      // 3. Sent row with column D same as column N: disabled with reason
      const moreBtn4103 = getMoreBtn('4103');
      assert.ok(moreBtn4103);
      await act(async () => {
        moreBtn4103.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu4103 = document.body.querySelector('[role="menu"]') as HTMLElement | null;
      assert.ok(menu4103);
      const reportBtn4103 = Array.from(menu4103.querySelectorAll('button[role="menuitem"]')).find(
        b => b.textContent?.includes('Report wrong email')
      ) as HTMLButtonElement | undefined;
      assert.ok(reportBtn4103?.disabled, 'D same as N must disable Report wrong email');
      assert.ok(reportBtn4103.textContent?.includes('Same as driver email (column N)'));

      // 4. Cancelled row: must NOT show Report wrong email
      const moreBtn4104 = getMoreBtn('4104');
      assert.ok(moreBtn4104);
      await act(async () => {
        moreBtn4104.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu4104 = document.body.querySelector('[role="menu"]') as HTMLElement | null;
      assert.ok(menu4104);
      assert.equal(menu4104.textContent?.includes('Report wrong email'), false, 'Cancelled row must NOT include Report wrong email');

      // Close menu before checking rows without menus
      await act(async () => {
        moreBtn4104.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(document.body.querySelector('[role="menu"]'), null);

      // 5. Pending row with valid D != N: Report wrong email hidden, ⋮ shown for Report wrong VRM, row click selects record
      const moreBtn4105 = getMoreBtn('4105');
      assert.ok(moreBtn4105, 'Pending row must show ⋮ for Report wrong VRM');
      assert.equal(getActionButtons('4105').length, 4, 'Pending row must render [Edit, Send, More, Eye]');
      assert.ok(getActionButtons('4105')[1].className.includes('rounded-md'), 'Send must be a normal rounded button');
      await act(async () => {
        moreBtn4105.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu4105 = document.body.querySelector('[role="menu"]') as HTMLElement | null;
      assert.ok(menu4105);
      assert.equal(menu4105.textContent?.includes('Report wrong email'), false, 'Pending row must NOT show Report wrong email');
      assert.equal(menu4105.textContent?.includes('Report wrong VRM'), true, 'Pending row must show Report wrong VRM');
      await act(async () => {
        moreBtn4105.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        getRow('4105').querySelectorAll('td')[1].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      assert.ok(selectedIds.includes('4105'), 'Clicking row must still select Pending record');

      // 6. Unsent row with valid D != N: Report wrong email hidden, ⋮ shown for Report wrong VRM, row click selects record
      const moreBtn4106 = getMoreBtn('4106');
      assert.ok(moreBtn4106, 'Unsent row must show ⋮ for Report wrong VRM');
      assert.equal(getActionButtons('4106').length, 4, 'Unsent row must render [Edit, Send, More, Eye]');
      await act(async () => {
        moreBtn4106.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu4106 = document.body.querySelector('[role="menu"]') as HTMLElement | null;
      assert.ok(menu4106);
      assert.equal(menu4106.textContent?.includes('Report wrong email'), false, 'Unsent row must NOT show Report wrong email');
      assert.equal(menu4106.textContent?.includes('Report wrong VRM'), true, 'Unsent row must show Report wrong VRM');
      await act(async () => {
        moreBtn4106.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      await act(async () => {
        getRow('4106').querySelectorAll('td')[1].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      assert.ok(selectedIds.includes('4106'), 'Clicking row must still select Unsent record');

      // 7. Blocked row with valid D != N: no ⋮ button, empty w-[22px] spacer kept, no menu
      assert.equal(getMoreBtn('4107'), null, 'Blocked row must not expose More actions trigger');
      assert.equal(getActionButtons('4107').length, 3, 'Blocked row must render [Edit, Blocked, Eye]');
      assert.ok(getRow('4107').querySelectorAll('td')[12].querySelector('span[aria-hidden="true"].w-\\[22px\\]'), 'Blocked row must keep alignment spacer');
      assert.equal(document.body.querySelector('[role="menu"]'), null);
    } finally {
      document.createElement = origCreateElement;
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('regression: handleExportExcel preserves requesterEmail and requesterName from databaseRef.current before autoCancelDuplicates', () => {
    const localRows: CsvPermitRecord[] = [
      {
        id: '4201',
        formId: '4201',
        hospital: 'Whipps Cross Hospital',
        ward: 'Acorn Ward',
        dateRequired: '22/12/2026',
        vrm: 'EX24PLT',
        driverName: 'Jane Driver',
        email: 'jane.typo@gmial.com',
        requesterEmail: 'john.smith@nhs.net',
        requesterName: 'SMITH, John (BARTS HEALTH NHS TRUST)',
        voucherCode: 'VCH_4201',
        status: 'SENT'
      }
    ];
    const fetchedFromSupabase: CsvPermitRecord[] = [
      {
        id: '4201',
        formId: '4201',
        hospital: 'Whipps Cross Hospital',
        ward: 'Acorn Ward',
        dateRequired: '22/12/2026',
        vrm: 'EX24PLT',
        driverName: 'Jane Driver',
        email: 'jane.typo@gmial.com',
        voucherCode: 'VCH_4201',
        status: 'SENT'
      },
      {
        id: '4202',
        formId: '4202',
        hospital: 'Whipps Cross Hospital',
        ward: 'Acorn Ward',
        dateRequired: '22/12/2026',
        vrm: 'NO24LOC',
        driverName: 'Other Driver',
        email: 'other@example.com',
        status: 'PENDING'
      }
    ];

    const merged = preserveRequesterFieldsFromLocal(fetchedFromSupabase, localRows);
    assert.equal(merged[0].requesterEmail, 'john.smith@nhs.net');
    assert.equal(merged[0].requesterName, 'SMITH, John (BARTS HEALTH NHS TRUST)');
    assert.equal(merged[0].email, 'jane.typo@gmial.com');
    assert.equal(merged[1].requesterEmail, undefined);
    assert.equal(merged[1].requesterName, undefined);

    // Ensure handleExportExcel invokes preserveRequesterFieldsFromLocal(allPermits, databaseRef.current || []) before autoCancelDuplicates
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const exportStart = appSrc.indexOf('const handleExportExcel = useCallback');
    assert.ok(exportStart !== -1, 'handleExportExcel must exist in src/App.tsx');
    const exportSlice = appSrc.slice(exportStart, exportStart + 1200);
    const preserveIdx = exportSlice.indexOf('preserveRequesterFieldsFromLocal(allPermits, databaseRef.current || [])');
    const autoCancelIdx = exportSlice.indexOf('autoCancelDuplicates(withRequesterFields');
    assert.ok(preserveIdx !== -1 && autoCancelIdx !== -1 && preserveIdx < autoCancelIdx, 'handleExportExcel must copy requesterEmail/requesterName from databaseRef.current before autoCancelDuplicates');
  });

  it('regression: upload, export, then reload with permit cache cleared but concessions_requester_contacts kept keeps Report wrong email enabled with the same email', async () => {
    if (!JSDOMClass) return;
    const win = setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); }
    };
    Object.defineProperty(win, 'localStorage', { value: memoryStorage, configurable: true });
    globalThis.localStorage = memoryStorage as any;

    const capturedUrls: string[] = [];
    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          const href = el.getAttribute('href') || '';
          if (href) capturedUrls.push(href);
        };
      }
      return el;
    }) as any;

    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const header = [
      'ID', 'Start time', 'Completion time', 'Email', 'Name',
      'Hospital site', 'Ward', 'Notes', 'Date the parking is required on',
      'Duration', 'VRM', "Driver's name", 'Phone', "Driver's email"
    ];
    const row4301 = [
      4301,
      '20/12/2026 08:00:00',
      '20/12/2026 08:05:00',
      'sarah.requester@nhs.net',
      'TAYLOR, Sarah (BARTS HEALTH NHS TRUST)',
      'Whipps Cross Hospital',
      'Acorn Ward',
      '',
      '22/12/2026',
      '7 days',
      'RL24KEY',
      'Driver One',
      '07700900111',
      'driver.typo@gmial.com'
    ];

    // 1. Upload: parse Excel & persist D/E by Form ID (as handleDatabaseChange does)
    const uploaded = parsePermitExcel(buildExcelBuffer([header, row4301]));
    mergeRequesterContactsByFormId(uploaded);
    memoryStorage.setItem('concessions_permit_db', JSON.stringify(uploaded));
    assert.deepEqual(loadRequesterContactsMap()['4301'], {
      requesterEmail: 'sarah.requester@nhs.net',
      requesterName: 'TAYLOR, Sarah (BARTS HEALTH NHS TRUST)'
    });

    // Blank upload for same Form ID must NOT overwrite stored values; new ID merges cleanly
    mergeRequesterContactsByFormId([
      { formId: '4301', requesterEmail: '', requesterName: undefined },
      { formId: '4302', requesterEmail: 'other@nhs.net', requesterName: 'LEE, Amy (BARTS)' }
    ]);
    assert.deepEqual(loadRequesterContactsMap()['4301'], {
      requesterEmail: 'sarah.requester@nhs.net',
      requesterName: 'TAYLOR, Sarah (BARTS HEALTH NHS TRUST)'
    });
    assert.deepEqual(loadRequesterContactsMap()['4302'], {
      requesterEmail: 'other@nhs.net',
      requesterName: 'LEE, Amy (BARTS)'
    });

    // Row values take precedence over stored key when present
    assert.deepEqual(
      resolveRequesterContactForRecord({
        formId: '4301',
        requesterEmail: 'override@nhs.net',
        requesterName: undefined
      }),
      {
        requesterEmail: 'override@nhs.net',
        requesterName: 'TAYLOR, Sarah (BARTS HEALTH NHS TRUST)'
      }
    );

    const expected = getWrongEmailReportContent({
      vrm: 'RL24KEY',
      requesterName: 'TAYLOR, Sarah (BARTS HEALTH NHS TRUST)',
      driverName: 'Driver One',
      driverEmail: 'driver.typo@gmial.com',
      validFrom: '2026-12-22'
    });
    const expectedMailto = buildOutlookComposeUrl('sarah.requester@nhs.net', expected.subject, expected.plainText, 'app');

    // 2. Export: preserve requester fields onto Supabase-fetched row without D/E
    const fetchedWithoutDE: CsvPermitRecord = {
      id: '4301',
      formId: '4301',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:05:00.000Z',
      createdAt: '2026-12-20T08:05:00.000Z',
      vrm: 'RL24KEY',
      driverName: 'Driver One',
      email: 'driver.typo@gmial.com',
      voucherCode: 'VCH_4301',
      status: 'SENT',
      isDispatched: true
    };
    const exportedRows = preserveRequesterFieldsFromLocal([fetchedWithoutDE], uploaded);
    assert.equal(exportedRows[0].requesterEmail, 'sarah.requester@nhs.net');
    assert.equal(exportedRows[0].requesterName, 'TAYLOR, Sarah (BARTS HEALTH NHS TRUST)');

    // 3. Reload with permit cache cleared, keeping concessions_requester_contacts
    memoryStorage.removeItem('concessions_permit_db');
    assert.equal(memoryStorage.getItem('concessions_permit_db'), null);
    assert.ok(memoryStorage.getItem(REQUESTER_CONTACTS_STORAGE_KEY));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [fetchedWithoutDE],
            vouchersDatabase: [{ code: 'VCH_4301', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true }] as any,
            dispatchedKeys: ['4301'],
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: () => {},
            onSendRecord: () => {},
            onResendRecord: () => true,
            onUnsendRecord: () => {},
            onSaveRecord: () => {}
          })
        );
      });

      const chevron = container.querySelector('tbody tr[data-row-id="4301"] button[data-action-dropdown-trigger]') as HTMLButtonElement | null;
      assert.ok(chevron, 'Sent row #4301 must expose chevron dropdown trigger');
      await act(async () => {
        chevron.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu = document.body.querySelector('[role="menu"]') as HTMLElement | null;
      assert.ok(menu);
      const reportBtn = Array.from(menu.querySelectorAll('button[role="menuitem"]')).find(
        b => b.textContent?.includes('Report wrong email')
      ) as HTMLButtonElement | undefined;
      assert.ok(reportBtn, 'Report wrong email item must render');
      assert.equal(reportBtn.disabled, false, 'Report wrong email must stay enabled via concessions_requester_contacts');

      await act(async () => {
        reportBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(capturedUrls.length, 1);
      assert.equal(capturedUrls[0], expectedMailto, 'Reloaded button must open the exact same email');
    } finally {
      document.createElement = origCreateElement;
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('Report wrong VRM: shows on Pending and Sent, sends to driver email only, disables when missing/invalid, hidden on cancelled/blocked/replaced', async () => {
    // Unit checks for eligibility and wording
    assert.equal(getCheckVrmEligibility({ email: '', driverEmail: '' }).allowed, false);
    assert.equal(getCheckVrmEligibility({ email: '' }).reason, 'No driver email (column N)');
    assert.equal(getCheckVrmEligibility({ email: 'not-an-email' }).allowed, false);
    assert.equal(getCheckVrmEligibility({ email: 'not-an-email' }).reason, 'Invalid driver email (column N)');
    assert.deepEqual(
      getCheckVrmEligibility({ email: 'edited.driver@example.com' }),
      { allowed: true, driverEmail: 'edited.driver@example.com' }
    );
    const expectedContent = getCheckVrmContent({
      vrm: 'ab24xyz',
      driverName: 'Jane Driver',
      validFrom: '2026-12-22'
    });
    assert.equal(expectedContent.subject, 'Please confirm your vehicle registration \u2013 AB24XYZ');
    assert.equal(
      expectedContent.plainText,
      [
        'Dear Jane Driver,',
        '',
        'A parking concession was requested for you, starting 22/12/2026.',
        '',
        'The registration we were given is AB24XYZ. Please reply to this email to confirm it is correct, or send us the right one.',
        '',
        'The concession may not work if the registration is wrong.',
        '',
        'Kind regards,',
        'Car Parking Services Team',
        'Barts Health NHS Trust'
      ].join('\n')
    );

    if (!JSDOMClass) return;
    const win = setupJsdom();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

    const capturedUrls: string[] = [];
    const origCreateElement = document.createElement.bind(document);
    document.createElement = ((tagName: string, options?: any) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === 'a') {
        el.click = () => {
          const href = el.getAttribute('href') || '';
          if (href) capturedUrls.push(href);
        };
      }
      return el;
    }) as any;

    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { act } = React;
    const { DispatchCentre } = await import('../components/DispatchCentre');

    const pendingValid: CsvPermitRecord = {
      id: '5101',
      formId: '5101',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:00:00.000Z',
      createdAt: '2026-12-20T08:00:00.000Z',
      vrm: 'ab24xyz',
      driverName: 'Jane Driver',
      email: 'edited.driver@example.com',
      requesterEmail: 'requester.do.not.use@nhs.net',
      requesterName: 'SMITH, John (BARTS)',
      voucherCode: 'VCH_SECRET_5101',
      status: 'PENDING'
    };
    const pendingNoDriverEmail: CsvPermitRecord = {
      id: '5102',
      formId: '5102',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:05:00.000Z',
      createdAt: '2026-12-20T08:05:00.000Z',
      vrm: 'CD24NOE',
      driverName: 'No Email Driver',
      email: '',
      requesterEmail: 'req@nhs.net',
      status: 'PENDING'
    };
    const pendingInvalidDriverEmail: CsvPermitRecord = {
      id: '5103',
      formId: '5103',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:10:00.000Z',
      createdAt: '2026-12-20T08:10:00.000Z',
      vrm: 'EF24INV',
      driverName: 'Invalid Email Driver',
      email: 'bad-email',
      requesterEmail: 'req@nhs.net',
      status: 'PENDING'
    };
    const sentValid: CsvPermitRecord = {
      id: '5104',
      formId: '5104',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:15:00.000Z',
      createdAt: '2026-12-20T08:15:00.000Z',
      vrm: 'GH24SNT',
      driverName: 'Sent Driver',
      email: 'sent.driver@example.com',
      requesterEmail: 'req.sent@nhs.net',
      voucherCode: 'VCH_SECRET_5104',
      status: 'SENT',
      isDispatched: true
    };
    const cancelledRow: CsvPermitRecord = {
      id: '5105',
      formId: '5105',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:20:00.000Z',
      createdAt: '2026-12-20T08:20:00.000Z',
      vrm: 'IJ24CAN',
      driverName: 'Cancelled Driver',
      email: 'can.driver@example.com',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'MANUAL',
      voucherCode: 'CANCELLED'
    };
    const blockedRow: CsvPermitRecord = {
      id: '5106',
      formId: '5106',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:25:00.000Z',
      createdAt: '2026-12-20T08:25:00.000Z',
      vrm: 'AU67 HCZ',
      driverName: 'Blocked Driver',
      email: 'blk.driver@example.com',
      status: 'BLOCKED'
    };
    const replacedRow: CsvPermitRecord = {
      id: '5107',
      formId: '5107',
      hospital: 'Whipps Cross Hospital',
      ward: 'Acorn Ward',
      dateRequired: '22/12/2026',
      validFrom: '2026-12-22',
      validTo: '2026-12-28',
      submissionDate: '2026-12-20T08:30:00.000Z',
      createdAt: '2026-12-20T08:30:00.000Z',
      vrm: 'GH24SNT',
      driverName: 'Replaced Driver',
      email: 'rep.driver@example.com',
      status: 'CANCELLED',
      isCancelled: true,
      cancellationReason: 'DUPLICATE_REAPPLICATION',
      noEmailResolvedAt: '2026-12-21T10:00:00.000Z'
    };
    const snapshot5101 = JSON.stringify(pendingValid);
    const vouchers = [
      { code: 'VCH_SECRET_5101', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'available', isUsed: false },
      { code: 'VCH_SECRET_5104', validFrom: '2026-12-22', validTo: '2026-12-28', status: 'used', isUsed: true }
    ];
    const snapshotVouchers = JSON.stringify(vouchers);
    const dispatchedKeys = ['5104'];
    let mutated = false;

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(DispatchCentre, {
            database: [
              pendingValid,
              pendingNoDriverEmail,
              pendingInvalidDriverEmail,
              sentValid,
              cancelledRow,
              blockedRow,
              replacedRow
            ],
            vouchersDatabase: vouchers as any,
            dispatchedKeys,
            unsentKeys: [],
            dateRangeFilter: 'all',
            processingDate: '2026-12-22',
            onSelectRecord: () => {},
            onSendRecord: () => { mutated = true; },
            onResendRecord: () => { mutated = true; return true; },
            onUnsendRecord: () => { mutated = true; },
            onSaveRecord: () => { mutated = true; }
          })
        );
      });

      const getMoreBtn = (id: string) =>
        container.querySelector(`tbody tr[data-row-id="${id}"] button[data-action-dropdown-trigger]`) as HTMLButtonElement | null;

      // 1. Pending row #5101: shows ⋮ even with nothing else in the menu; opens exact mailto to driver's email only
      const more5101 = getMoreBtn('5101');
      assert.ok(more5101, 'Pending row must show ⋮ for Report wrong VRM');
      await act(async () => {
        more5101.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu5101 = document.body.querySelector('[role="menu"]') as HTMLElement;
      const items5101 = Array.from(menu5101.querySelectorAll('button[role="menuitem"]')) as HTMLButtonElement[];
      assert.equal(items5101.length, 1, 'Pending row menu must contain only Report wrong VRM');
      assert.ok(items5101[0].textContent?.includes('Report wrong VRM'));
      assert.equal(items5101[0].disabled, false);

      await act(async () => {
        items5101[0].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      assert.equal(capturedUrls.length, 1);
      const expectedUrl = buildOutlookComposeUrl(
        'edited.driver@example.com',
        expectedContent.subject,
        expectedContent.plainText,
        'app'
      );
      assert.equal(capturedUrls[0], expectedUrl);
      assert.equal(capturedUrls[0].includes('requester.do.not.use'), false, 'Must NOT send to requester email');
      assert.equal(decodeURIComponent(capturedUrls[0]).includes('VCH_SECRET_5101'), false, 'Must NOT include voucher code');
      assert.equal(decodeURIComponent(capturedUrls[0]).includes('data:image'), false, 'Must NOT include QR image');
      assert.equal(decodeURIComponent(capturedUrls[0]).includes('attachment'), false, 'Must NOT include attachment');
      assert.equal(mutated, false, 'Must NOT mutate row state');
      assert.equal(JSON.stringify(pendingValid), snapshot5101);
      assert.equal(JSON.stringify(vouchers), snapshotVouchers);
      assert.deepEqual(dispatchedKeys, ['5104']);

      // 2. Pending row #5102 with no driver email: disabled with reason
      const more5102 = getMoreBtn('5102');
      assert.ok(more5102, 'Pending row with missing driver email must still show ⋮');
      await act(async () => {
        more5102.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu5102 = document.body.querySelector('[role="menu"]') as HTMLElement;
      const item5102 = menu5102.querySelector('button[role="menuitem"]') as HTMLButtonElement;
      assert.equal(item5102.disabled, true);
      assert.ok(item5102.textContent?.includes('No driver email (column N)'));

      // 3. Pending row #5103 with invalid driver email: disabled with reason
      const more5103 = getMoreBtn('5103');
      assert.ok(more5103);
      await act(async () => {
        more5103.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu5103 = document.body.querySelector('[role="menu"]') as HTMLElement;
      const item5103 = menu5103.querySelector('button[role="menuitem"]') as HTMLButtonElement;
      assert.equal(item5103.disabled, true);
      assert.ok(item5103.textContent?.includes('Invalid driver email (column N)'));

      // 4. Sent row #5104: shows BOTH Report wrong email and Report wrong VRM
      const more5104 = getMoreBtn('5104');
      assert.ok(more5104);
      await act(async () => {
        more5104.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu5104 = document.body.querySelector('[role="menu"]') as HTMLElement;
      assert.ok(menu5104.textContent?.includes('Report wrong email'));
      assert.ok(menu5104.textContent?.includes('Report wrong VRM'));

      // 5. Cancelled row #5105: hidden
      const more5105 = getMoreBtn('5105');
      assert.ok(more5105);
      await act(async () => {
        more5105.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      });
      const menu5105 = document.body.querySelector('[role="menu"]') as HTMLElement;
      assert.equal(menu5105.textContent?.includes('Report wrong VRM'), false, 'Cancelled row must hide Report wrong VRM');

      // 6. Blocked row #5106: hidden (no ⋮ button)
      assert.equal(getMoreBtn('5106'), null, 'Blocked row must hide Report wrong VRM');

      // 7. Replaced row #5107: hidden (no ⋮ button)
      assert.equal(getMoreBtn('5107'), null, 'Replaced row must hide Report wrong VRM');
    } finally {
      document.createElement = origCreateElement;
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('formats all-capitals, all-lowercase, and apostrophe names in Report wrong email and Report wrong VRM emails without changing stored names', () => {
    const capsRecord = {
      driverName: 'NICHOLAS ROBERT GARROWAY',
      requesterName: 'GARROWAY, NICHOLAS (BARTS HEALTH NHS TRUST)'
    };
    const lowerRecord = {
      driverName: 'nicholas robert garroway',
      requesterName: 'nicholas robert garroway'
    };

    const wrongEmailCaps = getWrongEmailReportContent({
      vrm: 'AB24XYZ',
      driverName: capsRecord.driverName,
      requesterName: capsRecord.requesterName,
      driverEmail: 'driver@example.com',
      validFrom: '2026-12-22'
    });
    assert.ok(wrongEmailCaps.plainText.includes('Dear Nicholas Garroway,'));
    assert.ok(wrongEmailCaps.plainText.includes('for Nicholas Robert Garroway, vehicle AB24XYZ'));

    const wrongEmailLower = getWrongEmailReportContent({
      vrm: 'AB24XYZ',
      driverName: lowerRecord.driverName,
      requesterName: lowerRecord.requesterName,
      driverEmail: 'driver@example.com',
      validFrom: '2026-12-22'
    });
    assert.ok(wrongEmailLower.plainText.includes('Dear Nicholas Robert Garroway,'));
    assert.ok(wrongEmailLower.plainText.includes('for Nicholas Robert Garroway, vehicle AB24XYZ'));

    const wrongVrmCaps = getCheckVrmContent({
      vrm: 'AB24XYZ',
      driverName: capsRecord.driverName,
      validFrom: '2026-12-22'
    });
    assert.ok(wrongVrmCaps.plainText.includes('Dear Nicholas Robert Garroway,'));

    const wrongVrmLower = getCheckVrmContent({
      vrm: 'AB24XYZ',
      driverName: lowerRecord.driverName,
      validFrom: '2026-12-22'
    });
    assert.ok(wrongVrmLower.plainText.includes('Dear Nicholas Robert Garroway,'));

    // Apostrophe names (M'Fum and O'Brien) in both all-caps and all-lowercase
    for (const [raw, expected] of [
      ["M'FUM", "M'Fum"],
      ["m'fum", "M'Fum"],
      ["O'BRIEN", "O'Brien"],
      ["o'brien", "O'Brien"],
      ["O\u2019BRIEN", "O\u2019Brien"]
    ] as const) {
      const we = getWrongEmailReportContent({
        vrm: 'AB24XYZ',
        driverName: raw,
        requesterName: raw,
        driverEmail: 'driver@example.com',
        validFrom: '2026-12-22'
      });
      assert.ok(we.plainText.includes(`Dear ${expected},`), `Expected Dear ${expected}, in wrong-email report for ${raw}`);
      assert.ok(we.plainText.includes(`for ${expected}, vehicle AB24XYZ`), `Expected for ${expected}, in wrong-email report for ${raw}`);

      const wv = getCheckVrmContent({
        vrm: 'AB24XYZ',
        driverName: raw,
        validFrom: '2026-12-22'
      });
      assert.ok(wv.plainText.includes(`Dear ${expected},`), `Expected Dear ${expected}, in wrong-VRM report for ${raw}`);
    }

    // Stored names remain unchanged
    assert.equal(capsRecord.driverName, 'NICHOLAS ROBERT GARROWAY');
    assert.equal(capsRecord.requesterName, 'GARROWAY, NICHOLAS (BARTS HEALTH NHS TRUST)');
    assert.equal(lowerRecord.driverName, 'nicholas robert garroway');
    assert.equal(lowerRecord.requesterName, 'nicholas robert garroway');
  });
});
