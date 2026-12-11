import { 
  formatDate, 
  parseDateToISO, 
  addDays, 
  toTitleCase,
  getTodayISO,
  checkIsBlockedDuplicate,
  isRecordCancelled,
  isPermitExpiredBackdate,
  normalizePermitDateUKFirstToISO,
  getPermitWindowISORange,
  doPermitWindowsOverlap,
  MAX_DAYS_AHEAD,
  type BackdateCheckOptions
} from "./csvParser";

export type CancellationReason = 'future' | 'expired' | 'duplicate';

export interface EmailTemplateParams {
  vrm?: string;
  driverName?: string;
  duration?: string;
  validFrom?: string;
  validTo?: string;
  todayDate?: string;
  submissionDate?: string;
  dateRequired?: string;
  activePermitExpiry?: string;
  reapplyDate?: string;
  currentExpiryDate?: string;
  earliestRenewalDate?: string;
  reason?: CancellationReason;
  cancellationReason?: string;
  trackingPixelUrl?: string;
  trackingId?: string;
}

export interface EmailContentResult {
  subject: string;
  plainText: string;
  htmlText: string;
}

export const NHS_SUPPORT_EMAIL = "parkingadminbh.bartshealth@nhs.net";

/**
 * Automatically resolves the cancellation details (reason: duplicate/expired/future,
 * currentExpiryDate, earliestRenewalDate) for a permit record based on the database.
 */
export function resolveCancellationDetails(
  record?: { 
    vrm?: string; 
    name?: string; 
    driverName?: string; 
    validFrom?: string; 
    dateRequired?: string; 
    todayDate?: string; 
    id?: string | number; 
    formId?: string | number; 
    isCancelled?: boolean; 
    voucherCode?: string;
    status?: string;
    isDispatched?: boolean;
    startTime?: string;
    start_time?: string;
    createdAt?: string;
    created_at?: string;
    completionTime?: string;
    completion_time?: string;
    submissionDate?: string;
    validTo?: string;
    cancellationReason?: "DUPLICATE_VRM" | "BLOCKLIST" | "EXPIRED" | "MANUAL" | string;
  },
  database?: any[],
  refDateStr?: string,
  backdateOptions?: BackdateCheckOptions
): {
  reason: CancellationReason;
  currentExpiryDate: string;
  earliestRenewalDate: string;
} {
  if (!record) {
    return { reason: 'future', currentExpiryDate: '', earliestRenewalDate: '' };
  }

  const toIsoUKFirst = (val?: string | null): string => {
    if (!val) return "";
    const s = String(val).trim();
    return normalizePermitDateUKFirstToISO(s) || parseDateToISO(s) || "";
  };

  // Submission / processing reference date resolution:
  const rawSubTime = (record as any).submissionDate || record.completionTime || (record as any).completion_time || record.startTime || (record as any).start_time || record.createdAt || (record as any).created_at;
  let subISO = "";
  if (rawSubTime) {
    subISO = toIsoUKFirst(String(rawSubTime));
  }
  let refDateISO = subISO;
  if (!refDateISO && refDateStr) {
    refDateISO = toIsoUKFirst(refDateStr);
  }
  if (!refDateISO && record.todayDate) {
    const tdISO = toIsoUKFirst(record.todayDate);
    if (tdISO && tdISO !== toIsoUKFirst(record.validFrom || record.dateRequired || "")) {
      refDateISO = tdISO;
    }
  }
  if (!refDateISO) {
    refDateISO = getTodayISO();
  }

  const cleanVrm = (record.vrm || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const canonicalReason = String(record.cancellationReason || "").trim().toUpperCase();

  // Helper to extract active permit details for duplicate email presentation
  const getActivePermitDates = (): { currentExpiryDate: string; earliestRenewalDate: string; activePermitFound: boolean } => {
    let currentExpiryDate = "";
    let earliestRenewalDate = "";
    let activePermitFound = false;

    const getPermitExpiryIso = (permit: any): string => {
      const pReq = toIsoUKFirst(permit.dateRequired || "");
      const pValidTo = toIsoUKFirst(permit.validTo || "");
      const pValidFrom = toIsoUKFirst(permit.validFrom || "");
      const pDateExpiry = toIsoUKFirst(permit.dateExpiry || "");
      if (pValidTo) return pValidTo;
      if (pValidFrom) return addDays(pValidFrom, 6);
      if (pReq) return addDays(pReq, 6);
      if (pDateExpiry) return pDateExpiry;
      const fallbackStart = toIsoUKFirst(permit.startTime || permit.createdAt || "");
      return fallbackStart ? addDays(fallbackStart, 6) : "";
    };

    if (cleanVrm && cleanVrm !== "PENDING" && cleanVrm !== "-" && database && database.length > 0) {
      const cleanRecordId = (val: any) => String(val || "").replace(/^#/, "").trim();
      const recFormId = cleanRecordId(record.formId ?? record.id);

      const matchingRecords = database.filter(r => {
        const rVrm = (r.vrm || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (rVrm !== cleanVrm) return false;
        const rFormId = cleanRecordId(r.formId ?? r.id);
        if (recFormId && rFormId && recFormId === rFormId) return false;
        return true;
      });

      if (matchingRecords.length > 0) {
        const activeMatches = matchingRecords.filter(r => {
          if (r.isCancelled === true || String(r.status || '').trim().toUpperCase() === 'CANCELLED' || String(r.status || '').toLowerCase().includes('cancel')) return false;
          if (r.cancellationReason && r.cancellationReason !== '') return false;
          if (r.voucherCode === 'CANCELLED' || r.voucherCode === '-') {
            if (r.status !== 'ACTIVE' && r.status !== 'sent' && r.status !== 'SENT' && !r.isDispatched) return false;
          }
          const isActiveStatus = (r.status === 'sent' || r.status === 'SENT' || r.isDispatched === true || r.status === 'ACTIVE' ||
            (r.voucherCode && r.voucherCode !== '-' && r.voucherCode !== 'CANCELLED' && r.voucherCode !== 'Cancelled'));
          if (!isActiveStatus) return false;

          // If the permit expired 7 or more days before reference date, it is completely expired in the past and cannot be an active permit
          let rExpiry = "";
          const rReq = toIsoUKFirst(r.dateRequired || "");
          const rTo = toIsoUKFirst(r.validTo || "");
          const rFrom = toIsoUKFirst(r.validFrom || "");
          const rExp = toIsoUKFirst(r.dateExpiry || "");
          if (rReq) {
            const calc = addDays(rReq, 7);
            rExpiry = (rTo && rTo > calc) ? rTo : calc;
          } else if (rTo) {
            rExpiry = rTo;
          } else if (rFrom) {
            rExpiry = addDays(rFrom, 7);
          } else if (rExp) {
            rExpiry = rExp;
          }
          if (rExpiry && refDateISO) {
            const [ey, em, ed] = rExpiry.split("-").map(Number);
            const [ry, rm, rd] = refDateISO.split("-").map(Number);
            const diffDays = Math.floor((new Date(ey, em - 1, ed).getTime() - new Date(ry, rm - 1, rd).getTime()) / (1000 * 60 * 60 * 24));
            if (diffDays <= -7) return false;
          }

          return true;
        });

        let activePermit = activeMatches.length > 0 ? activeMatches[0] : undefined;
        if (activeMatches.length > 1) {
          const targetWindow = getPermitWindowISORange(record);
          const overlappingMatches = targetWindow
            ? activeMatches.filter(m => doPermitWindowsOverlap(targetWindow, getPermitWindowISORange(m)))
            : activeMatches;
          const pool = overlappingMatches.length > 0 ? overlappingMatches : activeMatches;
          activePermit = [...pool].sort((a, b) => getPermitExpiryIso(b).localeCompare(getPermitExpiryIso(a)))[0];
        }
        if (activeMatches.length > 0 && activePermit) {
          activePermitFound = true;
          const expiryIso = getPermitExpiryIso(activePermit);

          if (expiryIso) {
            currentExpiryDate = formatDate(expiryIso);
            const renewalIso = addDays(expiryIso, 1);
            if (renewalIso) {
              earliestRenewalDate = formatDate(renewalIso);
            }
          }
        }
      }
    }

    return { currentExpiryDate, earliestRenewalDate, activePermitFound };
  };

  const isBackdate = isPermitExpiredBackdate(record, refDateISO, backdateOptions);
  const validFromStr = record.validFrom || record.dateRequired || "";
  const validFromISO = toIsoUKFirst(validFromStr);
  let daysDiff = 0;
  if (validFromISO && refDateISO && /^\d{4}-\d{2}-\d{2}$/.test(validFromISO) && /^\d{4}-\d{2}-\d{2}$/.test(refDateISO)) {
    const [vy, vm, vd] = validFromISO.split("-").map(Number);
    const [ry, rm, rd] = refDateISO.split("-").map(Number);
    daysDiff = Math.round((Date.UTC(vy, vm - 1, vd) - Date.UTC(ry, rm - 1, rd)) / 86400000);
  }

  // 1. Future concession requested more than MAX_DAYS_AHEAD (6) days in advance (outside 7-day inclusive window)
  if (canonicalReason === "FUTURE" || (validFromISO && daysDiff > MAX_DAYS_AHEAD)) {
    return {
      reason: 'future',
      currentExpiryDate: '',
      earliestRenewalDate: ''
    };
  }

  // 2. Expired validity period: explicit EXPIRED canonical reason, backdate where 7-day validity ended, or date requested 7+ days in past
  if (canonicalReason === "EXPIRED" || isBackdate || (validFromISO && daysDiff <= -7)) {
    return {
      reason: 'expired',
      currentExpiryDate: '',
      earliestRenewalDate: ''
    };
  }

  const { currentExpiryDate, earliestRenewalDate, activePermitFound } = getActivePermitDates();

  // 2. Explicit canonical duplicate cancellation reason takes precedence over future check for duplicates
  if (canonicalReason === "DUPLICATE_VRM" || canonicalReason === "DUPLICATE") {
    return {
      reason: 'duplicate',
      currentExpiryDate,
      earliestRenewalDate
    };
  }

  // 3. Check if an active permit for this VRM exists in the database
  if (cleanVrm && cleanVrm !== "PENDING" && cleanVrm !== "-" && database && database.length > 0) {
    if (activePermitFound || checkIsBlockedDuplicate(record, database, refDateISO, undefined, backdateOptions)) {
      return {
        reason: 'duplicate',
        currentExpiryDate,
        earliestRenewalDate
      };
    }
  }

  // 5. Fallback within normal window (-6 to +MAX_DAYS_AHEAD days)
  if (validFromISO) {
    if (cleanVrm && cleanVrm !== "PENDING" && cleanVrm !== "-" && database && database.length > 0) {
      const cleanRecordId = (val: any) => String(val || "").replace(/^#/, "").trim();
      const recFormId = cleanRecordId(record.formId ?? record.id);
      const hasAnySameVrm = database.some(r => {
        const rVrm = (r.vrm || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (rVrm !== cleanVrm) return false;
        const rFormId = cleanRecordId(r.formId ?? r.id);
        return !(recFormId && rFormId && recFormId === rFormId);
      });
      if (hasAnySameVrm) {
        return {
          reason: 'duplicate',
          currentExpiryDate,
          earliestRenewalDate
        };
      }
    }

    return {
      reason: 'expired',
      currentExpiryDate: '',
      earliestRenewalDate: ''
    };
  }

  return {
    reason: 'expired',
    currentExpiryDate: '',
    earliestRenewalDate: ''
  };
}

/**
 * Normalizes VRM for email display (Upper-case, e.g., FY21CVX)
 */
export function formatVrmForEmail(vrm?: string | null): string {
  if (!vrm || vrm.trim() === "" || vrm.trim() === "-") {
    return "[VRM]";
  }
  return vrm.trim().toUpperCase().replace(/\s+/g, "");
}

/**
 * Normalizes driver name for email display (Title-case, e.g., Shakil Uddin)
 */
export function formatDriverNameForEmail(name?: string | null): string {
  if (!name || name.trim() === "" || name.trim() === "-") {
    return "Driver";
  }
  return toTitleCase(name.trim());
}

/**
 * Derives formatted validFrom and validExpiry date strings (DD/MM/YYYY)
 */
export function deriveDateRangeForEmail(params: EmailTemplateParams): {
  validFrom: string;
  validExpiry: string;
} {
  const rawFrom = params.validFrom || params.dateRequired || params.todayDate || "";
  const rawFromIso = parseDateToISO(rawFrom);

  const rawTo = params.validTo || "";
  const rawToIso = parseDateToISO(rawTo);

  let formattedFrom = "[Valid From]";
  if (rawFrom && rawFrom !== "-" && rawFrom !== "—" && rawFrom !== "[Valid From]") {
    const f = formatDate(rawFrom);
    if (f && f !== "-") formattedFrom = f;
  }

  let formattedExpiry = "";
  if (rawTo && rawTo !== "-" && rawTo !== "—" && rawTo !== "[Valid Expiry]") {
    const f = formatDate(rawTo);
    if (f && f !== "-") {
      if (!rawFromIso || !rawToIso || rawToIso >= rawFromIso) {
        formattedExpiry = f;
      }
    }
  }
  if (!formattedExpiry && rawFromIso) {
    const calculatedExpiryIso = addDays(rawFromIso, 6);
    if (calculatedExpiryIso) {
      formattedExpiry = formatDate(calculatedExpiryIso);
    }
  }
  if (!formattedExpiry) {
    formattedExpiry = "[Valid Expiry]";
  }

  return {
    validFrom: formattedFrom,
    validExpiry: formattedExpiry,
  };
}

/**
 * Template 1: Send Concession QR Code
 */
export function getSendEmailContent(params: EmailTemplateParams): EmailContentResult {
  const vrm = formatVrmForEmail(params.vrm);
  const driverName = formatDriverNameForEmail(params.driverName);
  const duration = params.duration || "7 days";
  const { validFrom, validExpiry } = deriveDateRangeForEmail(params);

  const subject = `Your Parking Concession – ${vrm}`;

  const plainText = `
Dear ${driverName},

Please find attached your parking concession QR code for vehicle ${vrm}.

On your first day of parking, please take your QR code to the pay machine, select Concession, and enter your vehicle registration number ${vrm}.

When prompted to scan a Blue Badge or concession, please scan your QR code.

Your QR code only needs to be scanned once when you first pay. After it has been scanned successfully, your payment covers the whole validity period of your concession, so you do not need to scan it again or pay again when you leave and return during that time.

Your concession is valid for ${duration}, from ${validFrom} to ${validExpiry}.

Please note that concession payments are non-refundable.

If you have any queries, please contact: ${NHS_SUPPORT_EMAIL}

Kind regards,
Car Parking Services Team
Barts Health NHS Trust`;

  const htmlText = `<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #000000; line-height: 1.35;">
<br/>
Dear ${driverName},<br/><br/>
Please find attached your parking concession QR code for vehicle <strong>${vrm}</strong>.<br/><br/>
On your first day of parking, please take your QR code to the pay machine, select Concession, and enter your vehicle registration number <strong>${vrm}</strong>.<br/><br/>
When prompted to scan a Blue Badge or concession, please scan your QR code.<br/><br/>
Your QR code only needs to be scanned once when you first pay. After it has been scanned successfully, your payment covers the whole validity period of your concession, so you do not need to scan it again or pay again when you leave and return during that time.<br/><br/>
Your concession is valid for ${duration}, from ${validFrom} to ${validExpiry}.<br/><br/>
Please note that concession payments are <span style="color: #C00000; font-weight: bold;">non-refundable</span>.<br/><br/>
If you have any queries, please contact: <a href="mailto:${NHS_SUPPORT_EMAIL}" style="color: #005EB8; text-decoration: underline;">${NHS_SUPPORT_EMAIL}</a><br/><br/>
Kind regards,<br/>
Car Parking Services Team<br/>
Barts Health NHS Trust
</div>`;

  return { subject, plainText, htmlText };
}

/**
 * Template 2: Replacement / Resent Concession QR Code (RESEND_CONCESSION)
 */
export function getReplacementEmailContent(params: EmailTemplateParams): EmailContentResult {
  const vrm = formatVrmForEmail(params.vrm);
  const driverName = formatDriverNameForEmail(params.driverName);
  const duration = params.duration || "7 days";
  const { validFrom, validExpiry } = deriveDateRangeForEmail(params);

  const subject = `Replacement Parking Concession – ${vrm}`;

  const plainText = `
Dear ${driverName},

Please find attached your replacement parking concession QR code for vehicle ${vrm}.

We apologise for any inconvenience caused by the previous code.

Please use this replacement QR code instead of your previous QR code.

On your next visit, please take your replacement QR code to the pay machine, select Concession, and enter your vehicle registration number ${vrm}.

When prompted to scan a Blue Badge or concession, please scan your replacement QR code.

Your replacement QR code only needs to be scanned once when you first pay. After it has been scanned successfully, your payment covers the whole validity period of your concession, so you do not need to scan it again or pay again when you leave and return during that time.

Your concession is valid for ${duration}, from ${validFrom} to ${validExpiry}.

Please note that concession payments are non-refundable.

If you continue to experience any issues or have any further queries, please contact: ${NHS_SUPPORT_EMAIL}

Kind regards,
Car Parking Services Team
Barts Health NHS Trust`;

  const trackingPixel = params.trackingPixelUrl
    ? `<img src="${params.trackingPixelUrl}" width="1" height="1" alt="" style="display:none;width:1px;height:1px;border:0;" />`
    : "";

  const htmlText = `<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #000000; line-height: 1.35;">
<br/>
Dear ${driverName},<br/><br/>
Please find attached your replacement parking concession QR code for vehicle <strong>${vrm}</strong>.<br/><br/>
We apologise for any inconvenience caused by the previous code.<br/><br/>
Please use this replacement QR code instead of your previous QR code.<br/><br/>
On your next visit, please take your replacement QR code to the pay machine, select Concession, and enter your vehicle registration number <strong>${vrm}</strong>.<br/><br/>
When prompted to scan a Blue Badge or concession, please scan your replacement QR code.<br/><br/>
Your replacement QR code only needs to be scanned once when you first pay. After it has been scanned successfully, your payment covers the whole validity period of your concession, so you do not need to scan it again or pay again when you leave and return during that time.<br/><br/>
Your concession is valid for ${duration}, from ${validFrom} to ${validExpiry}.<br/><br/>
Please note that concession payments are <span style="color: #C00000; font-weight: bold;">non-refundable</span>.<br/><br/>
If you continue to experience any issues or have any further queries, please contact: <a href="mailto:${NHS_SUPPORT_EMAIL}" style="color: #005EB8; text-decoration: underline;">${NHS_SUPPORT_EMAIL}</a><br/><br/>
Kind regards,<br/>
Car Parking Services Team<br/>
Barts Health NHS Trust
${trackingPixel}
</div>`;

  return { subject, plainText, htmlText };
}

export const getResendConcessionEmailContent = getReplacementEmailContent;

/**
 * Template 3: Cancellation Notice
 * Generates specific cancellation messages for the 3 scenarios:
 * 1. Date Invalid (Future): more than MAX_DAYS_AHEAD days ahead
 * 2. Expired (Too Old): 7+ days ago
 * 3. Duplicate (Same VRM): active permit exists
 */
export function getCancellationEmailContent(
  params: EmailTemplateParams,
  reasonOverride?: CancellationReason
): EmailContentResult {
  const vrm = formatVrmForEmail(params.vrm);
  const driverName = formatDriverNameForEmail(params.driverName);
  const { validFrom } = deriveDateRangeForEmail(params);

  const toIsoUKFirst = (val?: string | null): string => {
    if (!val) return "";
    const s = String(val).trim();
    return normalizePermitDateUKFirstToISO(s) || parseDateToISO(s) || "";
  };

  // Determine effective cancellation reason
  let reason: CancellationReason = reasonOverride || params.reason || 'future';
  if (!reasonOverride && !params.reason) {
    const rawReason = String(params.cancellationReason || "").trim().toUpperCase();
    if (rawReason === "DUPLICATE_VRM" || rawReason === "DUPLICATE") {
      reason = "duplicate";
    } else if (rawReason === "EXPIRED") {
      reason = "expired";
    } else if (rawReason === "FUTURE") {
      reason = "future";
    } else if (params.currentExpiryDate || params.activePermitExpiry) {
      reason = "duplicate";
    } else {
      const validFromIso = toIsoUKFirst(params.validFrom || params.dateRequired || "");
      const refIso = toIsoUKFirst(params.submissionDate || params.todayDate) || getTodayISO();
      if (validFromIso && refIso) {
        const [vy, vm, vd] = validFromIso.split("-").map(Number);
        const [ry, rm, rd] = refIso.split("-").map(Number);
        const daysDiff = Math.round((Date.UTC(vy, vm - 1, vd) - Date.UTC(ry, rm - 1, rd)) / 86400000);
        if (daysDiff > MAX_DAYS_AHEAD) {
          reason = 'future';
        } else if (daysDiff <= -7) {
          reason = 'expired';
        } else {
          reason = 'duplicate';
        }
      } else {
        reason = 'expired';
      }
    }
  }

  // Guard: If active permit dates exist and reason is not explicitly provided, it is a duplicate
  if (!reasonOverride && !params.reason && (params.currentExpiryDate || params.activePermitExpiry)) {
    const rawReason = String(params.cancellationReason || "").trim().toUpperCase();
    if (rawReason === "DUPLICATE_VRM" || rawReason === "DUPLICATE" || rawReason === "" || rawReason === "MANUAL" || reason === 'future' || reason === 'expired') {
      const validFromIso = toIsoUKFirst(params.validFrom || params.dateRequired || "");
      const refIso = toIsoUKFirst(params.submissionDate || params.todayDate) || getTodayISO();
      if (validFromIso && refIso) {
        const [vy, vm, vd] = validFromIso.split("-").map(Number);
        const [ry, rm, rd] = refIso.split("-").map(Number);
        const daysDiff = Math.round((Date.UTC(vy, vm - 1, vd) - Date.UTC(ry, rm - 1, rd)) / 86400000);
        if (daysDiff <= MAX_DAYS_AHEAD && daysDiff > -7) {
          reason = 'duplicate';
        }
      } else {
        reason = 'duplicate';
      }
    }
  }

  // Guard: a past date or date within normal window can NEVER be "in the future" (Category 1: > MAX_DAYS_AHEAD days ahead)
  if (reason === 'future') {
    const validFromIso = toIsoUKFirst(params.validFrom || params.dateRequired || "");
    const refIso = toIsoUKFirst(params.submissionDate || params.todayDate) || getTodayISO();
    if (validFromIso && refIso) {
      const [vy, vm, vd] = validFromIso.split("-").map(Number);
      const [ry, rm, rd] = refIso.split("-").map(Number);
      const daysDiff = Math.round((Date.UTC(vy, vm - 1, vd) - Date.UTC(ry, rm - 1, rd)) / 86400000);
      if (daysDiff <= MAX_DAYS_AHEAD) {
        if (daysDiff <= -7) {
          reason = 'expired';
        } else {
          reason = (params.currentExpiryDate || params.activePermitExpiry) ? 'duplicate' : 'expired';
        }
      }
    }
  }

  // Guard: a date that is NOT 7+ days old can NEVER be "expired" if an active permit for this VRM exists (Category 2: 7+ days ago)
  if (reason === 'expired') {
    const validFromIso = toIsoUKFirst(params.validFrom || params.dateRequired || "");
    const refIso = toIsoUKFirst(params.submissionDate || params.todayDate) || getTodayISO();
    if (validFromIso && refIso) {
      const [vy, vm, vd] = validFromIso.split("-").map(Number);
      const [ry, rm, rd] = refIso.split("-").map(Number);
      const daysDiff = Math.round((Date.UTC(vy, vm - 1, vd) - Date.UTC(ry, rm - 1, rd)) / 86400000);
      if (daysDiff > -7 && (params.currentExpiryDate || params.activePermitExpiry || String(params.cancellationReason || "").trim().toUpperCase().includes("DUPLICATE"))) {
        reason = 'duplicate';
      }
    }
  }

  const subject = `Cancelled: Parking Concession – ${vrm}`;

  let plainText = "";
  let htmlText = "";

  if (reason === 'duplicate') {
    // Format Current Expiry Date
    let currentExpiry = "[Current Expiry Date]";
    const rawExpiry = params.currentExpiryDate || params.activePermitExpiry || "";
    const expiryIso = toIsoUKFirst(rawExpiry);
    if (expiryIso) {
      const f = formatDate(expiryIso);
      if (f && f !== "-") {
        currentExpiry = f;
      }
    } else if (rawExpiry) {
      const f = formatDate(rawExpiry);
      if (f && f !== "-") {
        currentExpiry = f;
      }
    }

    // Format Earliest Renewal Date
    let earliestRenewal = "[Earliest Renewal Date]";
    const rawRenewal = params.earliestRenewalDate || params.reapplyDate || "";
    const renewalIso = toIsoUKFirst(rawRenewal);
    if (renewalIso) {
      const f = formatDate(renewalIso);
      if (f && f !== "-") {
        earliestRenewal = f;
      }
    } else if (rawRenewal) {
      const f = formatDate(rawRenewal);
      if (f && f !== "-") {
        earliestRenewal = f;
      }
    } else if (expiryIso) {
      const nextDayIso = addDays(expiryIso, 1);
      if (nextDayIso) {
        const f = formatDate(nextDayIso);
        if (f && f !== "-") {
          earliestRenewal = f;
        }
      }
    }

    plainText = `Dear ${driverName},

We have received your parking concession request for vehicle ${vrm}.

Our records indicate that this vehicle already has an active parking concession valid until ${currentExpiry}. Your new request has therefore been cancelled.

If you still require parking after your current concession expires, you can submit a new concession request from ${earliestRenewal}.

If you have any queries, please contact: ${NHS_SUPPORT_EMAIL}

Kind regards,
Car Parking Services Team
Barts Health NHS Trust`;

    htmlText = `<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #000000; line-height: 1.35;">
Dear ${driverName},<br/><br/>
We have received your parking concession request for vehicle <strong>${vrm}</strong>.<br/><br/>
Our records indicate that this vehicle already has an active parking concession valid until ${currentExpiry}. Your new request has therefore been cancelled.<br/><br/>
If you still require parking after your current concession expires, you can submit a new concession request from ${earliestRenewal}.<br/><br/>
If you have any queries, please contact: <a href="mailto:${NHS_SUPPORT_EMAIL}" style="color: #005EB8; text-decoration: underline;">${NHS_SUPPORT_EMAIL}</a><br/><br/>
Kind regards,<br/>
Car Parking Services Team<br/>
Barts Health NHS Trust
</div>`;
  } else if (reason === 'expired') {
    plainText = `Dear ${driverName},

We have received your parking concession request for vehicle ${vrm}.

The start date on your application was ${validFrom}, and the 7-day validity period for this concession has now ended. As the concession can no longer be issued for this period, your request has been cancelled.

If you still require parking, please contact your ward or department to submit a new concession request with the correct start date.

If you have any queries, please contact: ${NHS_SUPPORT_EMAIL}

Kind regards,
Car Parking Services Team
Barts Health NHS Trust`;

    htmlText = `<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #000000; line-height: 1.35;">
Dear ${driverName},<br/><br/>
We have received your parking concession request for vehicle <strong>${vrm}</strong>.<br/><br/>
The start date on your application was ${validFrom}, and the 7-day validity period for this concession has now ended. As the concession can no longer be issued for this period, your request has been cancelled.<br/><br/>
If you still require parking, please contact your ward or department to submit a new concession request with the correct start date.<br/><br/>
If you have any queries, please contact: <a href="mailto:${NHS_SUPPORT_EMAIL}" style="color: #005EB8; text-decoration: underline;">${NHS_SUPPORT_EMAIL}</a><br/><br/>
Kind regards,<br/>
Car Parking Services Team<br/>
Barts Health NHS Trust
</div>`;
  } else {
    // Default / 'future': Date Invalid (Future)
    plainText = `Dear ${driverName},

We have received your parking concession request for vehicle ${vrm}.

The start date on your application was set to ${validFrom}, which is outside the permitted advance booking period. To prevent an invalid concession from being issued and to reduce the risk of a Parking Charge Notice (PCN), this request has been cancelled.

If you still require parking, please contact your ward or department to submit a new concession request with the correct start date.

If you have any queries, please contact: ${NHS_SUPPORT_EMAIL}

Kind regards,
Car Parking Services Team
Barts Health NHS Trust`;

    htmlText = `<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #000000; line-height: 1.35;">
Dear ${driverName},<br/><br/>
We have received your parking concession request for vehicle <strong>${vrm}</strong>.<br/><br/>
The start date on your application was set to ${validFrom}, which is outside the permitted advance booking period. To prevent an invalid concession from being issued and to reduce the risk of a Parking Charge Notice (PCN), this request has been cancelled.<br/><br/>
If you still require parking, please contact your ward or department to submit a new concession request with the correct start date.<br/><br/>
If you have any queries, please contact: <a href="mailto:${NHS_SUPPORT_EMAIL}" style="color: #005EB8; text-decoration: underline;">${NHS_SUPPORT_EMAIL}</a><br/><br/>
Kind regards,<br/>
Car Parking Services Team<br/>
Barts Health NHS Trust
</div>`;
  }

  return { subject, plainText, htmlText };
}