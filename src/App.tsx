import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import type { Session } from "@supabase/supabase-js";
import { PermitData, StorageMode } from "./types";
import { CheckCircle2, AlertCircle, AlertTriangle, Info, CloudUpload, X, Lock } from "lucide-react";
import { Header } from "./components/Header";
import { PermitCard } from "./components/PermitCard";
import type { PermitCardHandle } from "./components/PermitCard";
import { DispatchCentre } from "./components/DispatchCentre";
import { LoginScreen } from "./components/LoginScreen";
import { RefreshCw, Sparkles, Database } from "lucide-react";
import { safeLocalStorage } from "./utils/safeLocalStorage";
import { isMobileDevice } from "./utils/device";
import { 
  getRecordKeys, 
  getRecordPrimaryKey,
  getPrimaryDispatchKey, 
  checkIsRecordDispatched,
  markRecordAsDispatched,
  unmarkRecordAsDispatched,
  getAllDispatchedKeys,
  batchCheckIsRecordDispatched,
  isRecordMatch,
  isPlaceholderVrm,
  getNormalizedPermitKey,
  resolveEditRecordStatus,
  areSupabasePermitSnapshotsEqual,
  areReconciledPermitsEquivalent,
  mergeDispatchedSnapshotWithRecentKeys,
  type ClipboardWriteSession
} from "./utils/dispatchUtils";

// CSV Database Imports
import { INITIAL_DEMO_CSV } from "./data/defaultCsv";
import { isVrmSilentBlockedSync, isVrmBlocked, hydrateBlocklistFromServer } from "./lib/blocklist";
import { CsvPermitRecord, parsePermitCsv, parseDateToISO, addDays, formatPhoneNumber, ParsedVoucherData, addDaysSafe, parseDateRange, getDatesInRange, cleanVoucherCodeValue, exportToExcel, isVoucherCodeMatch, sortRecordsByFormIdDesc, getMatchingPermits, isDateRequiredOutsideValidWindow, isPermitExpiredBackdate, MAX_DAYS_BACKDATED, getTodayISO, checkIsBlockedDuplicate, parseFullDateTimeMs, normalizeVouchersList, isRecordCancelled, getRequestedPermitDateISO, isVoucherExactPeriodEligible, isVoucherAvailableStatus, isVoucherVrmCompatible, clearDuplicateCheckCache, extractRecordSubmissionTimeMs, extractRecordNumericFormId, isPermitFuture, isRecordDispatchedForBackdate, getOriginalSubmissionDateISO, toFastStringSet, getReplacedRowInfo, getReplacedRowBlockedMessage, isAssigningOrChangingVoucherCode, type RecipientOverride, type BackdateCheckOptions } from "./utils/csvParser";
// ⭐ FIX: Import canonical voucher validation helper
import { isVoucherForPermitDateRange, validateManualVoucherChange, getVoucherValidFromISO, getVoucherValidToISO, normalizeDateToISO, addDaysISO } from "./utils/voucherValidation";
import { reconcileVoucherUpload } from "./utils/voucherReconcile";
import { mergeRequesterContactsByFormId } from "./utils/emailTemplateUtils";
import { CsvDatabasePanel, type CsvDatabasePanelHandle } from "./components/CsvDatabasePanel";
import { BlocklistPanel } from "./components/BlocklistPanel";
import { EditRecordModal } from "./components/EditRecordModal";
import { 
  isSupabaseConfigured, 
  getSupabaseClient,
  initSupabaseConfig,
  checkSupabaseConnection,
  fetchPermitsFromSupabase, 
  syncPermitsToSupabase, 
  updatePermitInSupabase,
  getLastCloudSyncError,
  fetchVouchersFromSupabase, 
  syncVouchersToSupabase, 
  fetchDispatchedFromSupabase, 
  syncDispatchedToSupabase, 
  syncReplacementSentToSupabase,
  deleteReplacementSentFromSupabase,
  getReplacementSentDispatchKey,
  extractReplacementSentRecordKeys,
  bulkSyncDispatchedToSupabase,
  deleteDispatchedFromSupabase,
  deleteDispatchedKeysFromSupabase,
  clearSupabaseDispatches,
  cleanupCorruptedDispatchedKeys,
  subscribeToSupabaseChanges,
  clearInvalidVoucherCodes,
  resetVoucherInventory,
  clearAllVouchers,
  VoucherCodeConflictError,
  isVoucherCodeConflictError,
  type CloudSyncErrorDetail
} from "./lib/supabase";

export interface EmailTrackingInfo {
  status: "SENT" | string;
  sentAt?: string;
  openedAt?: string;
  openCount?: number;
  trackingId?: string;
}

export interface DispatchStateSnapshot {
  dispatchedKeys: string[];
  dispatchDates: Record<string, string>;
  dispatchBy: Record<string, string>;
  unsentKeys: string[];
}

function pickLatestIsoTimestamp(a?: string | null, b?: string | null): string | undefined {
  const cleanA = typeof a === "string" ? a.trim() : "";
  const cleanB = typeof b === "string" ? b.trim() : "";
  if (!cleanA && !cleanB) return undefined;
  if (!cleanA) return cleanB;
  if (!cleanB) return cleanA;
  const msA = Date.parse(cleanA);
  const msB = Date.parse(cleanB);
  if (!isNaN(msA) && !isNaN(msB)) {
    return msB > msA ? cleanB : cleanA;
  }
  if (!isNaN(msB)) return cleanB;
  return cleanA;
}

export function mergeReplacementTimestampsIntoPermits(
  permits: CsvPermitRecord[],
  replacementSentAtByKey?: Record<string, string> | null
): CsvPermitRecord[] {
  if (!Array.isArray(permits) || permits.length === 0) return permits;
  if (!replacementSentAtByKey || Object.keys(replacementSentAtByKey).length === 0) return permits;

  let anyChanged = false;
  const merged = permits.map((permit) => {
    if (!permit) return permit;
    const candidateKeys = extractReplacementSentRecordKeys(permit);
    const pk = getRecordPrimaryKey(permit);
    if (pk && !candidateKeys.includes(pk)) candidateKeys.push(pk);

    let syncedTs: string | undefined = undefined;
    for (const key of candidateKeys) {
      const ts = replacementSentAtByKey[key];
      if (ts) {
        syncedTs = pickLatestIsoTimestamp(syncedTs, ts);
      }
    }

    if (!syncedTs) return permit;
    const bestTs = pickLatestIsoTimestamp(permit.replacementSentAt, syncedTs);
    if (bestTs && bestTs !== permit.replacementSentAt) {
      anyChanged = true;
      return {
        ...permit,
        replacementSentAt: bestTs
      };
    }
    return permit;
  });

  if (!anyChanged) return permits;
  const result = merged as CsvPermitRecord[] & { totalCount?: number };
  if (typeof (permits as { totalCount?: number }).totalCount === "number") {
    result.totalCount = (permits as { totalCount?: number }).totalCount;
  }
  return result;
}

export function mergeSyncedReplacementEmailTracking(
  currentTracking: Record<string, EmailTrackingInfo>,
  permits: CsvPermitRecord[],
  replacementSentAtByKey?: Record<string, string> | null,
  pruneMissingSyncedKeys: boolean = false
): Record<string, EmailTrackingInfo> {
  const base = currentTracking || {};
  let next: Record<string, EmailTrackingInfo> | null = null;
  const activeSyncedKeys = new Set<string>();

  const upsertKeyTimestamp = (key: string, ts?: string) => {
    const cleanKey = String(key || "").trim();
    const cleanTs = typeof ts === "string" ? ts.trim() : "";
    if (!cleanKey || !cleanTs) return;
    activeSyncedKeys.add(cleanKey);
    const current = (next || base)[cleanKey];
    const currentSentAt = current?.status === "SENT" ? current.sentAt : undefined;
    const latest = pickLatestIsoTimestamp(currentSentAt, cleanTs);
    if (latest && (current?.status !== "SENT" || latest !== currentSentAt)) {
      if (!next) next = { ...base };
      next[cleanKey] = {
        ...current,
        status: "SENT",
        sentAt: latest,
        trackingId: current?.trackingId || "supabase_sync"
      };
    }
  };

  if (replacementSentAtByKey) {
    for (const [k, ts] of Object.entries(replacementSentAtByKey)) {
      upsertKeyTimestamp(k, ts);
    }
  }

  for (const permit of permits || []) {
    if (!permit || !permit.replacementSentAt) continue;
    const keys = extractReplacementSentRecordKeys(permit);
    const pk = getRecordPrimaryKey(permit);
    if (pk && !keys.includes(pk)) keys.push(pk);
    for (const k of keys) {
      upsertKeyTimestamp(k, permit.replacementSentAt);
    }
  }

  if (pruneMissingSyncedKeys) {
    for (const [k, info] of Object.entries(next || base)) {
      if (info?.trackingId === "supabase_sync" && !activeSyncedKeys.has(k)) {
        if (!next) next = { ...base };
        delete next[k];
      }
    }
  }

  return next || base;
}

export interface ReplacementResendDeps {
  getFormData: () => PermitData;
  getDatabase: () => CsvPermitRecord[];
  getVouchersDatabase: () => ParsedVoucherData[];
  getCustomVouchers: () => Record<string, string>;
  getEmailTracking: () => Record<string, EmailTrackingInfo>;
  applyEmailTracking: (next: Record<string, EmailTrackingInfo>) => void;
  applyVouchersDatabase: (next: ParsedVoucherData[]) => void;
  applyDatabase: (next: CsvPermitRecord[]) => void;
  applyCustomVouchers: (next: Record<string, string>) => void;
  applyFormData: (next: PermitData) => void;
  storageMode: StorageMode;
  isSupabaseConfigured: () => boolean;
  checkVrmBlocked?: (vrm: string, checkDate?: string) => Promise<boolean>;
  resendEmailApi: (payload: Record<string, any>) => Promise<{ ok: boolean; status?: number; voucherCode?: string; trackingId?: string; error?: string }>;
  confirmEmailApi?: (trackingId: string) => Promise<boolean>;
  revertEmailApi?: (trackingId: string) => Promise<boolean>;
  updatePermitInSupabase: (rec: CsvPermitRecord) => Promise<boolean>;
  refreshFromSupabase?: () => Promise<any>;
  markAsDispatched: (vrm?: string, email?: string, record?: CsvPermitRecord) => Promise<boolean>;
  rollbackDispatch?: (
    originalRecord: CsvPermitRecord,
    wasPreviouslyDispatched: boolean,
    previousSnapshot?: DispatchStateSnapshot
  ) => Promise<boolean>;
  isRecordCurrentlyDispatched?: (rec: CsvPermitRecord) => boolean;
  getDispatchSnapshot?: () => DispatchStateSnapshot;
  applyDispatchSnapshot?: (snap: DispatchStateSnapshot) => void;
  selectRecord: (rec: CsvPermitRecord) => void;
  sendOne: (rec: CsvPermitRecord, opts: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; recipientOverride?: RecipientOverride }) => Promise<boolean | void>;
  showToast: (msg: string, type?: "success" | "info" | "warning" | "error") => void;
  storage?: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
}

export async function executeReplacementResendTransaction(
  record: CsvPermitRecord,
  clipboardSession: ClipboardWriteSession | undefined,
  deps: ReplacementResendDeps,
  recipientOverride?: RecipientOverride
): Promise<boolean> {
  const storage = deps.storage ?? safeLocalStorage;
  const currentForm = deps.getFormData();

  // A resend is permitted only for a replacement code explicitly assigned
  // through Choose a code or EDIT. Never auto-allocate a code from this action.
  let newVoucherCode = (
    record.replacementCode ||
    (isRecordMatch(record, currentForm) ? currentForm.replacementCode : "") ||
    ""
  ).trim().toUpperCase();

  if (!newVoucherCode || newVoucherCode === "-" || newVoucherCode === "CANCELLED" || newVoucherCode === "PENDING") {
    clipboardSession?.rejectBlob(new Error("No replacement code has been explicitly assigned"));
    deps.showToast("No replacement code has been explicitly assigned. Use Choose a code or EDIT first.", "warning");
    return false;
  }

  // Step 0: Authoritative blocklist pre-check BEFORE email preparation or ANY state/database mutations
  const blockCheckDate = record.validFrom || record.dateRequired || currentForm.validFrom || getTodayISO();
  let isBlocked = false;
  try {
    isBlocked = deps.checkVrmBlocked
      ? await deps.checkVrmBlocked(record.vrm || "", blockCheckDate)
      : isVrmSilentBlockedSync(record.vrm || "", blockCheckDate);
  } catch (blockCheckErr) {
    console.warn("Central blocklist check failed; falling back to cached local blocklist:", blockCheckErr);
    isBlocked = isVrmSilentBlockedSync(record.vrm || "", blockCheckDate);
  }
  if (isBlocked) {
    clipboardSession?.rejectBlob(new Error("Vehicle registration is blocked"));
    deps.showToast("Unable to generate a QR code for this vehicle — please contact the parking admin team.", "error");
    return false;
  }

  // Snapshot ALL state and persisted localStorage keys before any mutations
  const snapshotDb = deps.getDatabase().map(item => ({ ...item }));
  const snapshotVouchers = deps.getVouchersDatabase().map(v => ({ ...v }));
  const snapshotCustomVouchers = { ...deps.getCustomVouchers() };
  const snapshotEmailTracking: Record<string, EmailTrackingInfo> = {};
  for (const [k, v] of Object.entries(deps.getEmailTracking() || {})) {
    snapshotEmailTracking[k] = { ...v };
  }
  const snapshotFormData = { ...currentForm };
  const snapshotOriginalRecord = snapshotDb.find(item => isRecordMatch(item, record)) || { ...record };
  const rawDispatchSnap = deps.getDispatchSnapshot ? deps.getDispatchSnapshot() : undefined;
  const dispatchSnapshot: DispatchStateSnapshot | undefined = rawDispatchSnap
    ? {
        dispatchedKeys: [...rawDispatchSnap.dispatchedKeys],
        dispatchDates: { ...rawDispatchSnap.dispatchDates },
        dispatchBy: { ...rawDispatchSnap.dispatchBy },
        unsentKeys: [...rawDispatchSnap.unsentKeys]
      }
    : undefined;
  const wasPreviouslyDispatched = deps.isRecordCurrentlyDispatched
    ? deps.isRecordCurrentlyDispatched(snapshotOriginalRecord)
    : Boolean(snapshotOriginalRecord.isDispatched);

  const replacedInfo = getReplacedRowInfo(
    snapshotOriginalRecord,
    snapshotDb,
    dispatchSnapshot?.dispatchedKeys,
    dispatchSnapshot?.unsentKeys,
    deps.isRecordCurrentlyDispatched,
    undefined,
    snapshotEmailTracking
  );
  if (replacedInfo) {
    const blockedMsg = getReplacedRowBlockedMessage(replacedInfo);
    clipboardSession?.rejectBlob(new Error(blockedMsg));
    deps.showToast(blockedMsg, "error");
    return false;
  }

  const storageKeys = [
    "concessions_email_tracking",
    "concessions_vouchers_db",
    "concessions_permit_db",
    "concessions_custom_vouchers",
    "concessions_dispatched_keys",
    "concessions_dispatch_dates",
    "concessions_dispatch_by",
    "concessions_unsent_keys"
  ] as const;
  const snapshotStorage: Record<string, string | null> = {};
  for (const k of storageKeys) {
    snapshotStorage[k] = storage.getItem(k);
  }

  const restoreAllSnapshots = () => {
    deps.applyEmailTracking(snapshotEmailTracking);
    deps.applyVouchersDatabase(snapshotVouchers);
    deps.applyDatabase(snapshotDb);
    deps.applyCustomVouchers(snapshotCustomVouchers);
    deps.applyFormData(snapshotFormData);
    if (dispatchSnapshot && deps.applyDispatchSnapshot) {
      deps.applyDispatchSnapshot({
        dispatchedKeys: [...dispatchSnapshot.dispatchedKeys],
        dispatchDates: { ...dispatchSnapshot.dispatchDates },
        dispatchBy: { ...dispatchSnapshot.dispatchBy },
        unsentKeys: [...dispatchSnapshot.unsentKeys]
      });
    }
    for (const k of storageKeys) {
      const prevVal = snapshotStorage[k];
      if (prevVal === null || prevVal === undefined) {
        storage.removeItem(k);
      } else {
        storage.setItem(k, prevVal);
      }
    }
  };

  const pk = getRecordPrimaryKey(record) || record.vrm || String(record.id || "");
  const normVrm = (record.vrm || "").toUpperCase().replace(/\s+/g, "");

  // Step 1: Validate replacement code & prepare tracking status; abort immediately if non-OK
  let trackingId = "";
  try {
    const resendRes = await deps.resendEmailApi({
      recordKey: pk,
      vrm: record.vrm,
      driverName: recipientOverride?.driverName ?? record.driverName,
      email: recipientOverride?.email ?? record.email,
      requestedCode: newVoucherCode,
      validFrom: record.validFrom || record.dateRequired,
      validTo: record.validTo,
      todayDate: record.todayDate || currentForm.todayDate || getTodayISO()
    });
    if (!resendRes || !resendRes.ok) {
      const errMsg = resendRes?.error || `Email registration failed${resendRes?.status ? ` (HTTP ${resendRes.status})` : ""}`;
      clipboardSession?.rejectBlob(new Error(errMsg));
      deps.showToast(`Replacement resend aborted: ${errMsg}`, "error");
      return false;
    }
    if (resendRes.voucherCode) {
      newVoucherCode = String(resendRes.voucherCode).trim().toUpperCase();
    }
    trackingId = resendRes.trackingId || "";
  } catch (e: any) {
    const errMsg = e?.message || "Email registration request failed";
    clipboardSession?.rejectBlob(e);
    deps.showToast(`Replacement resend aborted: ${errMsg}`, "error");
    return false;
  }

  const originalCode = record.originalVoucherCode || record.voucherCode || record.prePaidCode;
  const oldCode = originalCode || "";
  const sentAt = new Date().toISOString();

  const updatedRecord: CsvPermitRecord = {
    ...record,
    voucherCode: newVoucherCode,
    voucherCodesText: newVoucherCode,
    prePaidCode: newVoucherCode,
    originalVoucherCode: originalCode,
    replacementCode: undefined,
    isResend: false,
    emailType: undefined,
    emailTemplate: undefined,
    status: "SENT",
    isDispatched: true,
    dispatchedAt: sentAt,
    replacementSentAt: sentAt
  };

  // Step 2: Await permit persistence to central database before local mutations
  if (deps.storageMode === "cloud" && deps.isSupabaseConfigured()) {
    let permitUpdateOk = false;
    let conflictError: VoucherCodeConflictError | null = null;
    try {
      permitUpdateOk = await deps.updatePermitInSupabase(updatedRecord);
    } catch (err: any) {
      if (isVoucherCodeConflictError(err)) {
        conflictError = err instanceof VoucherCodeConflictError
          ? err
          : new VoucherCodeConflictError(newVoucherCode);
      } else {
        console.error("Failed to update permit record in Supabase during replacement resend:", err);
      }
      permitUpdateOk = false;
    }
    if (conflictError) {
      if (trackingId && deps.revertEmailApi) {
        await deps.revertEmailApi(trackingId).catch((revertErr) => {
          console.warn("Failed to revert email tracking after voucher conflict:", revertErr);
          return false;
        });
      }
      clipboardSession?.rejectBlob(conflictError);
      deps.showToast(conflictError.message, "warning");
      if (deps.refreshFromSupabase) {
        await deps.refreshFromSupabase().catch((refreshErr) => {
          console.error("Failed to refresh state after voucher conflict:", refreshErr);
        });
      }
      return false;
    }
    if (!permitUpdateOk) {
      if (trackingId && deps.revertEmailApi) {
        await deps.revertEmailApi(trackingId).catch((revertErr) => {
          console.warn("Failed to revert email tracking after permit update failure:", revertErr);
          return false;
        });
      }
      clipboardSession?.rejectBlob(new Error("Failed to update permit record in database"));
      deps.showToast("Failed to update permit record in database. Replacement was not sent.", "error");
      return false;
    }
  }

  // Step 3: Apply local state updates (holding email tracking at PREPARED until sendOne completes) and persist dispatch history
  const nextTrackingPrepared: Record<string, EmailTrackingInfo> = { ...snapshotEmailTracking };
  const preparedInfo: EmailTrackingInfo = {
    status: "PREPARED",
    trackingId
  };
  if (pk) nextTrackingPrepared[pk] = preparedInfo;
  if (normVrm) nextTrackingPrepared[normVrm] = preparedInfo;
  if (record.formId) nextTrackingPrepared[String(record.formId)] = preparedInfo;
  if (record.id) nextTrackingPrepared[String(record.id)] = preparedInfo;
  deps.applyEmailTracking(nextTrackingPrepared);
  storage.setItem("concessions_email_tracking", JSON.stringify(nextTrackingPrepared));

  const codesToMark = [oldCode, newVoucherCode].filter(c => c && c !== "-" && c !== "CANCELLED");
  if (codesToMark.length > 0) {
    const nextVouchers = snapshotVouchers.map(v => {
      if (!v || !v.code) return v;
      const clean = cleanVoucherCodeValue(v.code).toUpperCase();
      if (codesToMark.some(c => clean === cleanVoucherCodeValue(c).toUpperCase() || v.code.toUpperCase() === c.toUpperCase())) {
        return { ...v, isUsed: true, status: "used" };
      }
      return v;
    });
    deps.applyVouchersDatabase(nextVouchers);
    storage.setItem("concessions_vouchers_db", JSON.stringify(nextVouchers));
  }

  const nextDb = snapshotDb.map(item => isRecordMatch(item, record) ? updatedRecord : item);
  deps.applyDatabase(nextDb);
  storage.setItem("concessions_permit_db", JSON.stringify(nextDb));

  const nextCustomVouchers = { ...snapshotCustomVouchers };
  if (record.formId) nextCustomVouchers[String(record.formId)] = newVoucherCode;
  if (record.id) nextCustomVouchers[String(record.id)] = newVoucherCode;
  const dateISO = normalizeDateToISO(record.dateRequired || record.validFrom);
  if (normVrm && dateISO) {
    nextCustomVouchers[`${normVrm}_${dateISO}`] = newVoucherCode;
  }
  deps.applyCustomVouchers(nextCustomVouchers);
  storage.setItem("concessions_custom_vouchers", JSON.stringify(nextCustomVouchers));

  // Mark dispatched and verify persistence; roll back EVERYTHING on failure
  let dispatchOk = false;
  try {
    const effectiveDispatchEmail = (recipientOverride?.email ?? record.email ?? "").toLowerCase().trim();
    dispatchOk = await deps.markAsDispatched(record.vrm, effectiveDispatchEmail, updatedRecord);
  } catch (dispatchErr) {
    console.error("Failed to mark replacement record as dispatched:", dispatchErr);
    dispatchOk = false;
  }

  if (!dispatchOk) {
    restoreAllSnapshots();
    if (deps.storageMode === "cloud" && deps.isSupabaseConfigured()) {
      await deps.updatePermitInSupabase(snapshotOriginalRecord).catch((rollbackErr) => {
        console.error("Failed to roll back permit record in Supabase after dispatch failure:", rollbackErr);
        return false;
      });
    }
    if (trackingId && deps.revertEmailApi) {
      await deps.revertEmailApi(trackingId).catch((revertErr) => {
        console.warn("Failed to revert email tracking after dispatch failure:", revertErr);
        return false;
      });
    }
    clipboardSession?.rejectBlob(new Error("Mark as dispatched failed"));
    deps.showToast("Replacement dispatch failed: could not persist status. Changes rolled back.", "error");
    return false;
  }

  // Step 4: Update formData and open Outlook email composer
  deps.applyFormData({
    ...snapshotFormData,
    id: updatedRecord.id,
    formId: updatedRecord.formId,
    vrm: updatedRecord.vrm,
    voucherCodesText: newVoucherCode,
    replacementCode: undefined,
    isResend: true,
    emailType: "RESEND_CONCESSION",
    emailTemplate: "replacement",
    status: "SENT"
  });

  deps.selectRecord(updatedRecord);
  let sendResult: boolean | void = false;
  let sendErrMsg = "";
  try {
    sendResult = await deps.sendOne(updatedRecord, { skipDispatch: true, isReplacement: true, clipboardSession, recipientOverride });
  } catch (err: any) {
    sendResult = false;
    sendErrMsg = err?.message || "Email dispatch failed";
  }

  if (sendResult === false) {
    restoreAllSnapshots();
    if (deps.storageMode === "cloud" && deps.isSupabaseConfigured()) {
      await deps.updatePermitInSupabase(snapshotOriginalRecord).catch((rollbackErr) => {
        console.error("Failed to roll back permit record in Supabase after sendOne failure:", rollbackErr);
        return false;
      });
      if (deps.rollbackDispatch) {
        await deps.rollbackDispatch(snapshotOriginalRecord, wasPreviouslyDispatched, dispatchSnapshot).catch((rollbackErr) => {
          console.error("Failed to roll back dispatch status in Supabase after sendOne failure:", rollbackErr);
          return false;
        });
      }
    }
    if (trackingId && deps.revertEmailApi) {
      await deps.revertEmailApi(trackingId).catch((revertErr) => {
        console.warn("Failed to revert email tracking after sendOne failure:", revertErr);
        return false;
      });
    }
    clipboardSession?.rejectBlob(new Error(sendErrMsg || "Replacement email dispatch failed"));
    deps.showToast(`Replacement resend failed${sendErrMsg ? `: ${sendErrMsg}` : ""}. All changes rolled back.`, "error");
    return false;
  }

  // Step 5: Confirm tracking status to SENT only after sendOne completes cleanly
  if (trackingId && deps.confirmEmailApi) {
    await deps.confirmEmailApi(trackingId).catch((confirmErr) => {
      console.warn("Failed to confirm email tracking status:", confirmErr);
      return false;
    });
  }
  const nextTrackingSent: Record<string, EmailTrackingInfo> = { ...nextTrackingPrepared };
  const sentInfo: EmailTrackingInfo = {
    status: "SENT",
    sentAt,
    trackingId
  };
  if (pk) nextTrackingSent[pk] = sentInfo;
  if (normVrm) nextTrackingSent[normVrm] = sentInfo;
  if (record.formId) nextTrackingSent[String(record.formId)] = sentInfo;
  if (record.id) nextTrackingSent[String(record.id)] = sentInfo;
  deps.applyEmailTracking(nextTrackingSent);
  storage.setItem("concessions_email_tracking", JSON.stringify(nextTrackingSent));

  // Clear transient resend/replacement template flags on formData now that sendOne succeeded
  deps.applyFormData({
    ...snapshotFormData,
    id: updatedRecord.id,
    formId: updatedRecord.formId,
    vrm: updatedRecord.vrm,
    voucherCodesText: newVoucherCode,
    replacementCode: undefined,
    isResend: false,
    emailType: "SEND_CONCESSION",
    emailTemplate: "new",
    status: "SENT"
  });

  deps.showToast(`Replacement permit resent with new code ${newVoucherCode}. Status updated to SENT.`, "success");
  return true;
}

// Helper to format string to Title Case (capitalize each word)
function toTitleCase(str: string): string {
  if (!str || str === "-") return str;
  return str
    .toLowerCase()
    .replace(/(?:^|\s|-)\S/g, (char) => char.toUpperCase());
}

let lastInputRef: CsvPermitRecord[] | null = null;
let lastOutputRef: CsvPermitRecord[] | null = null;
let lastSig = "";
let lastAutoCancelLoaded: boolean | undefined = undefined;
let lastAutoCancelDispatchedRef: string[] | Set<string> | undefined = undefined;
let lastAutoCancelUnsentRef: string[] | Set<string> | undefined = undefined;

export const getCurrentCode = (r: CsvPermitRecord): string | undefined => {
  const c = r.replacementCode || r.voucherCode || r.prePaidCode || "";
  if (c && c !== "-" && c !== "CANCELLED" && c !== "PENDING") {
    return cleanVoucherCodeValue(c).toUpperCase();
  }
  return undefined;
};

export const getPreservedVoucher = (r: CsvPermitRecord): string | undefined => {
  const cur = getCurrentCode(r);
  if (cur) return cur;
  if (r.replacementCode && r.replacementCode !== "-" && r.replacementCode !== "CANCELLED") {
    return cleanVoucherCodeValue(r.replacementCode).toUpperCase();
  }
  if (r.preCancelVoucherCode && r.preCancelVoucherCode !== "-" && r.preCancelVoucherCode !== "CANCELLED") {
    return cleanVoucherCodeValue(r.preCancelVoucherCode).toUpperCase();
  }
  if (r.originalVoucherCode && r.originalVoucherCode !== "-" && r.originalVoucherCode !== "CANCELLED") {
    return cleanVoucherCodeValue(r.originalVoucherCode).toUpperCase();
  }
  return undefined;
};

const mergePreservingExistingPermitFields = (
  existing: CsvPermitRecord,
  item: CsvPermitRecord
): CsvPermitRecord => {
  const merged: CsvPermitRecord = { ...item };
  for (const [field, value] of Object.entries(existing)) {
    if (value !== undefined) {
      (merged as unknown as Record<string, unknown>)[field] = value;
    }
  }
  // Keep alias fields aligned with existing authoritative fields (e.g. when hydrated from Supabase)
  if (existing.driverName !== undefined && existing.name === undefined) merged.name = existing.driverName;
  if (existing.hospital !== undefined && existing.site === undefined) merged.site = existing.hospital;
  if (existing.email !== undefined && existing.driverEmail === undefined) merged.driverEmail = existing.email;
  if (existing.dateRequired !== undefined && existing.validFrom === undefined) merged.validFrom = existing.dateRequired;
  if (existing.dateExpiry !== undefined && existing.validTo === undefined) merged.validTo = existing.dateExpiry;
  // Fill missing requester fields from fresh Excel re-upload when existing record didn't have them
  if (!existing.requesterEmail && item.requesterEmail) merged.requesterEmail = item.requesterEmail;
  if (!existing.requesterName && item.requesterName) merged.requesterName = item.requesterName;
  return merged;
};

export function preserveRequesterFieldsFromLocal(
  fetchedPermits: CsvPermitRecord[],
  localPermits: CsvPermitRecord[]
): CsvPermitRecord[] {
  const localByKey = new Map<string, CsvPermitRecord>();
  for (const rec of localPermits || []) {
    const key = getNormalizedPermitKey(rec);
    if (key) localByKey.set(key, rec);
  }
  return fetchedPermits.map((dbRec) => {
    const key = getNormalizedPermitKey(dbRec);
    const localMatch = key ? localByKey.get(key) : undefined;
    const preservedRequesterEmail = localMatch?.requesterEmail || dbRec.requesterEmail;
    const preservedRequesterName = localMatch?.requesterName || dbRec.requesterName;
    if (!preservedRequesterEmail && !preservedRequesterName) return dbRec;
    return {
      ...dbRec,
      ...(preservedRequesterEmail ? { requesterEmail: preservedRequesterEmail } : {}),
      ...(preservedRequesterName ? { requesterName: preservedRequesterName } : {})
    };
  });
}

export const reconcileImportedPermits = (
  existingDb: CsvPermitRecord[],
  incomingDb: CsvPermitRecord[],
  options?: { overwriteManualEdits?: boolean }
): CsvPermitRecord[] => {
  const incoming = Array.isArray(incomingDb) ? incomingDb : [];
  const overwriteManualEdits = options?.overwriteManualEdits === true;

  const mergedByKey = new Map<string, CsvPermitRecord>();
  const unkeyed: CsvPermitRecord[] = [];

  (existingDb || []).forEach(existing => {
    const key = getNormalizedPermitKey(existing);
    if (key) mergedByKey.set(key, { ...existing });
    else unkeyed.push({ ...existing });
  });

  incoming.forEach(item => {
    const key = getNormalizedPermitKey(item);
    if (!key) {
      unkeyed.push({ ...item });
      return;
    }

    const existing = mergedByKey.get(key);
    const existingCancelled = existing?.isCancelled === true ||
      String(existing?.status || "").trim().toUpperCase() === "CANCELLED";
    const incomingCancelled = item?.isCancelled === true ||
      String(item?.status || "").trim().toUpperCase() === "CANCELLED";

    // Preserve any existing valid voucher code so an Excel upload does not wipe it out
    const preservedVoucher = existing ? getPreservedVoucher(existing) : undefined;
    const originalVoucherCode = existing?.originalVoucherCode || preservedVoucher;

    if (!existing) {
      mergedByKey.set(key, { ...item });
    } else if (existingCancelled && !incomingCancelled) {
      // A genuinely cancelled record (MANUAL, BLOCKLIST, EXPIRED, FUTURE) must NEVER be automatically restored!
      const isGenuinelyCancelled =
        existing.cancellationReason === "MANUAL" ||
        existing.cancellationReason === "BLOCKLIST" ||
        existing.cancellationReason === "EXPIRED" ||
        existing.cancellationReason === "FUTURE" ||
        isVrmSilentBlockedSync(existing.vrm);

      if (isGenuinelyCancelled) {
        mergedByKey.set(key, {
          ...(overwriteManualEdits ? { ...existing, ...item } : mergePreservingExistingPermitFields(existing, item)),
          isCancelled: true,
          status: existing.status || "CANCELLED",
          voucherCode: existing.voucherCode || "CANCELLED",
          originalVoucherCode,
          cancellationReason: existing.cancellationReason
        });
      } else {
        // Restore duplicate/unprovenanced cancellation for re-evaluation, while STILL preserving existing
        // manually edited permit fields (e.g. corrected VRM) unless overwriteManualEdits is explicitly true.
        mergedByKey.set(key, {
          ...(overwriteManualEdits ? { ...existing, ...item } : mergePreservingExistingPermitFields(existing, item)),
          voucherCode: preservedVoucher || item.voucherCode,
          originalVoucherCode,
          status: "ACTIVE",
          isCancelled: false,
          cancellationReason: undefined
        });
      }
    } else if (overwriteManualEdits) {
      mergedByKey.set(key, {
        ...existing,
        ...item,
        ...(existing.requesterEmail && !item.requesterEmail ? { requesterEmail: existing.requesterEmail } : {}),
        ...(existing.requesterName && !item.requesterName ? { requesterName: existing.requesterName } : {}),
        voucherCode: preservedVoucher || item.voucherCode,
        originalVoucherCode
      });
    } else {
      // Retain existing edited version while merging any new fields from item
      mergedByKey.set(key, {
        ...mergePreservingExistingPermitFields(existing, item),
        voucherCode: preservedVoucher || existing.voucherCode || item.voucherCode,
        originalVoucherCode
      });
    }
  });

  return [...Array.from(mergedByKey.values()), ...unkeyed];
};

// ⭐ Auto-Cancel Duplicates - GROUP BY VRM ONLY, earliest submission timestamp wins
export const autoCancelDuplicates = (records: CsvPermitRecord[], options?: BackdateCheckOptions): CsvPermitRecord[] => {
  if (!records || records.length === 0) return records;

  const sig = `${records.length}_${records[0]?.id || records[0]?.formId}_${records[records.length - 1]?.id || records[records.length - 1]?.formId}_${records[0]?.status}_${records[records.length - 1]?.status}`;
  if (
    records === lastInputRef &&
    sig === lastSig &&
    options?.dispatchHistoryLoaded === lastAutoCancelLoaded &&
    options?.dispatchedKeys === lastAutoCancelDispatchedRef &&
    options?.unsentKeys === lastAutoCancelUnsentRef &&
    lastOutputRef
  ) {
    return lastOutputRef;
  }

  const normalizedOptions: BackdateCheckOptions | undefined = options
    ? {
        dispatchedKeys: toFastStringSet(options.dispatchedKeys) ?? undefined,
        unsentKeys: toFastStringSet(options.unsentKeys) ?? undefined,
        dispatchHistoryLoaded: options.dispatchHistoryLoaded,
      }
    : undefined;

  const results: CsvPermitRecord[] = new Array(records.length);
  const vrmMap = new Map<string, { record: CsvPermitRecord; index: number }[]>();

  const calcUtcDayDiff = (fromIso: string, refIso: string): number => {
    const [fy, fm, fd] = fromIso.split("-").map(Number);
    const [ry, rm, rd] = refIso.split("-").map(Number);
    return Math.round((Date.UTC(fy, fm - 1, fd) - Date.UTC(ry, rm - 1, rd)) / 86400000);
  };

  // ⭐ Group by VRM ONLY.
  // CRITICAL: Do NOT blindly skip records where status === "CANCELLED" or isCancelled === true.
  // An earlier valid record might have been incorrectly marked CANCELLED by previous duplicate logic.
  // ONLY skip records with no VRM, records on the blocklist, or records outside the valid date window.
  records.forEach((record, index) => {
    const vrmKey = record.vrm?.trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "";

    // If no VRM, keep as-is
    if (!vrmKey || vrmKey === "PENDING" || vrmKey === "-") {
      results[index] = record;
      return;
    }

    // Records on the blocklist can never be active concession winners
    if (isVrmSilentBlockedSync(record.vrm) || String(record.status || "").trim().toUpperCase() === "BLOCKED" || record.cancellationReason === "BLOCKLIST") {
      results[index] = record;
      return;
    }

    const isDispatchedRec = isRecordDispatchedForBackdate(record, normalizedOptions);
    const existingReason = String(record.cancellationReason || "").trim().toUpperCase();
    const hasProtectedReason =
      existingReason === "MANUAL" ||
      existingReason === "BLOCKLIST" ||
      existingReason === "DUPLICATE_VRM" ||
      existingReason === "DUPLICATE" ||
      existingReason === "FUTURE";

    // Expired backdate requests (> MAX_DAYS_BACKDATED days back) must be cancelled unless already dispatched or holding another cancellation reason
    const rawRefDate = record.todayDate || record.processingDate || record.submissionDate;
    const refDate = rawRefDate ? (parseDateToISO(String(rawRefDate)) || "") : "";
    const isBackdateExpired = !isDispatchedRec && !hasProtectedReason && isPermitExpiredBackdate(record, refDate, normalizedOptions);
    const dateRequired = record.dateRequired || record.validFrom || "";
    const reqIsoVal = parseDateToISO(dateRequired);
    const isExpiredDate = !isDispatchedRec && !hasProtectedReason && normalizedOptions?.dispatchHistoryLoaded !== false && !getOriginalSubmissionDateISO(record) && /^\d{4}-\d{2}-\d{2}$/.test(refDate) && /^\d{4}-\d{2}-\d{2}$/.test(reqIsoVal) && calcUtcDayDiff(reqIsoVal, refDate) < -MAX_DAYS_BACKDATED;
    const isExpired = isBackdateExpired || Boolean(isExpiredDate);

    if (isExpired) {
      const currentCode = getCurrentCode(record);
      const preCancelVoucherCode = currentCode || record.preCancelVoucherCode;
      const originalVoucherCode = record.originalVoucherCode || currentCode;

      results[index] = {
        ...record,
        isCancelled: true,
        status: "CANCELLED",
        cancellationReason: record.cancellationReason || "EXPIRED",
        voucherCode: "CANCELLED",
        prePaidCode: "CANCELLED",
        preCancelVoucherCode,
        originalVoucherCode
      };
      return;
    }

    if (!vrmMap.has(vrmKey)) vrmMap.set(vrmKey, []);
    vrmMap.get(vrmKey)!.push({ record, index });
  });

  const getReqDateISO = (r: CsvPermitRecord): string =>
    getRequestedPermitDateISO(r) || parseDateToISO(String(r.dateRequired || r.validFrom || "")) || "";

  const getRecordSortTimeMs = (r: CsvPermitRecord): number => {
    const timeMs = extractRecordSubmissionTimeMs(r);
    if (timeMs > 0) return timeMs;
    const formIdNum = extractRecordNumericFormId(r);
    if (formIdNum > 0) return formIdNum;
    return parseFullDateTimeMs(r.startTime || r.createdAt || r.completionTime, getReqDateISO(r)) ?? 0;
  };

  const isGenuinelyCancelled = (r: CsvPermitRecord): boolean => {
    if (r.cancellationReason === "MANUAL") return true;
    if (r.cancellationReason === "BLOCKLIST") return true;
    if (isVrmSilentBlockedSync(r.vrm) || String(r.status || "").trim().toUpperCase() === "BLOCKED") return true;

    const isDispatchedRec = isRecordDispatchedForBackdate(r, normalizedOptions);
    if (isDispatchedRec) return false;
    if (r.cancellationReason === "FUTURE" || isPermitFuture(r, normalizedOptions)) return true;
    if (r.cancellationReason === "EXPIRED") return true;

    const rawRefDate = r.todayDate || r.processingDate || r.submissionDate;
    const refDate = rawRefDate ? (parseDateToISO(String(rawRefDate)) || "") : "";
    if (isPermitExpiredBackdate(r, refDate, normalizedOptions)) return true;
    const dateRequired = r.dateRequired || r.validFrom || "";
    const reqIsoVal = parseDateToISO(dateRequired);
    if (normalizedOptions?.dispatchHistoryLoaded !== false && !getOriginalSubmissionDateISO(r) && /^\d{4}-\d{2}-\d{2}$/.test(refDate) && /^\d{4}-\d{2}-\d{2}$/.test(reqIsoVal) && calcUtcDayDiff(reqIsoVal, refDate) < -MAX_DAYS_BACKDATED) return true;

    return false;
  };

  // For each VRM group, the EARLIEST valid request by submission/completion timestamp WINS!
  // Any request within 7 days of an earlier kept request is CANCELLED as a duplicate.
  for (const [vrm, entries] of vrmMap) {
    if (entries.length === 1) {
      const entry = entries[0];
      const genuine = isGenuinelyCancelled(entry.record);
      const wasCancelled = entry.record.isCancelled === true ||
        String(entry.record.status || "").trim().toUpperCase() === "CANCELLED" ||
        entry.record.voucherCode === "CANCELLED" ||
        entry.record.prePaidCode === "CANCELLED" ||
        entry.record.voucherCodesText === "CANCELLED";

      if (genuine) {
        const currentCode = getCurrentCode(entry.record);
        const preCancelVoucherCode = currentCode || entry.record.preCancelVoucherCode;
        const originalVoucherCode = entry.record.originalVoucherCode || currentCode;

        results[entry.index] = {
          ...entry.record,
          isCancelled: true,
          status: "CANCELLED",
          cancellationReason: entry.record.cancellationReason || (isPermitFuture(entry.record, normalizedOptions) ? "FUTURE" : isPermitExpiredBackdate(entry.record, undefined, normalizedOptions) ? "EXPIRED" : "MANUAL"),
          voucherCode: "CANCELLED",
          prePaidCode: "CANCELLED",
          preCancelVoucherCode,
          originalVoucherCode
        };
        continue;
      }

      // An earlier record is restored from CANCELLED to ACTIVE ONLY when the cancellation
      // was caused by duplicate-VRM processing. Genuinely cancelled records (MANUAL, BLOCKLIST, EXPIRED) must NEVER be automatically restored!
      if (wasCancelled && !genuine) {
        const preservedVoucher = getPreservedVoucher(entry.record);
        const preCancelVoucherCode = getCurrentCode(entry.record) || entry.record.preCancelVoucherCode;
        const originalVoucherCode = entry.record.originalVoucherCode || preservedVoucher;

        results[entry.index] = {
          ...entry.record,
          isCancelled: false,
          status: "ACTIVE",
          voucherCode: preservedVoucher || (entry.record.voucherCode === "CANCELLED" ? "" : entry.record.voucherCode || ""),
          prePaidCode: preservedVoucher || (entry.record.prePaidCode === "CANCELLED" ? "" : entry.record.prePaidCode || ""),
          voucherCodesText: entry.record.voucherCodesText === "CANCELLED" ? (preservedVoucher || "") : (entry.record.voucherCodesText || preservedVoucher || ""),
          originalVoucherCode,
          preCancelVoucherCode,
          cancellationReason: undefined,
          noEmailResolvedAt: undefined
        };
      } else {
        results[entry.index] = entry.record;
      }
      continue;
    }

    // Process in chronological (submission) order so the EARLIEST request is kept
    const sorted = [...entries].sort((a, b) => {
      const timeA = getRecordSortTimeMs(a.record);
      const timeB = getRecordSortTimeMs(b.record);
      if (timeA !== timeB) return timeA - timeB;
      const idA = extractRecordNumericFormId(a.record);
      const idB = extractRecordNumericFormId(b.record);
      if (idA > 0 && idB > 0 && idA !== idB) return idA - idB;
      return a.index - b.index;
    });

    const kept: { reqTimeMs: number; entry: typeof entries[0] }[] = [];

    for (const entry of sorted) {
      const reqIso = getReqDateISO(entry.record);
      const reqTimeMs = reqIso ? new Date(`${reqIso}T00:00:00`).getTime() : NaN;

      const earlierKept = !isNaN(reqTimeMs)
        ? kept.find(k => {
            const reqToIso = entry.record.validTo ? parseDateToISO(entry.record.validTo) : (entry.record.dateExpiry ? parseDateToISO(entry.record.dateExpiry) : (reqIso ? addDaysSafe(reqIso, 6) : undefined));
            const kReqIso = getReqDateISO(k.entry.record);
            const kToIso = k.entry.record.validTo ? parseDateToISO(k.entry.record.validTo) : (k.entry.record.dateExpiry ? parseDateToISO(k.entry.record.dateExpiry) : (kReqIso ? addDaysSafe(kReqIso, 6) : undefined));
            if (reqIso && reqToIso && kReqIso && kToIso) {
              const startA = new Date(`${reqIso}T00:00:00`).getTime();
              const endA = new Date(`${reqToIso}T00:00:00`).getTime();
              const startB = new Date(`${kReqIso}T00:00:00`).getTime();
              const endB = new Date(`${kToIso}T00:00:00`).getTime();
              if (!isNaN(startA) && !isNaN(endA) && !isNaN(startB) && !isNaN(endB)) {
                // Rule 7: Inclusive date overlap: startA <= endB && startB <= endA
                // Rule 10: A record whose requested date range starts after the previous record's end date
                // must not be cancelled merely because the start dates are within 7 calendar days.
                return startA <= endB && startB <= endA;
              }
            }
            const diffDays = Math.round((reqTimeMs - k.reqTimeMs) / (1000 * 60 * 60 * 24));
            // Rule 8: Exactly 7 days apart is NOT an overlap.
            return Math.abs(diffDays) < 7;
          })
        : undefined;

      const preservedVoucher = getPreservedVoucher(entry.record);
      const preCancelVoucherCode = getCurrentCode(entry.record) || entry.record.preCancelVoucherCode;
      const originalVoucherCode = entry.record.originalVoucherCode || preservedVoucher;

      if (earlierKept) {
        // DUPLICATE DETECTED
        results[entry.index] = {
          ...entry.record,
          isCancelled: true,
          status: "CANCELLED",
          voucherCode: "CANCELLED",
          prePaidCode: "CANCELLED",
          preCancelVoucherCode,
          originalVoucherCode,
          cancellationReason: (entry.record.cancellationReason === "MANUAL" || entry.record.cancellationReason === "BLOCKLIST" || entry.record.cancellationReason === "EXPIRED" || entry.record.cancellationReason === "FUTURE")
            ? entry.record.cancellationReason
            : "DUPLICATE_VRM"
        };
        continue;
      }

      const genuine = isGenuinelyCancelled(entry.record);
      if (genuine) {
        // Genuinely cancelled records (MANUAL, BLOCKLIST, EXPIRED) must NEVER be restored and do not block other records.
        results[entry.index] = {
          ...entry.record,
          isCancelled: true,
          status: "CANCELLED",
          cancellationReason: entry.record.cancellationReason || (isPermitFuture(entry.record, normalizedOptions) ? "FUTURE" : isPermitExpiredBackdate(entry.record, undefined, normalizedOptions) ? "EXPIRED" : "MANUAL"),
          voucherCode: "CANCELLED",
          prePaidCode: "CANCELLED",
          preCancelVoucherCode,
          originalVoucherCode
        };
        continue;
      }

      // EARLIEST VALID REQUEST (or request with no active earlier request within 7 days) - WINNER!
      // Must be active and have voucher code restored or unblocked from "CANCELLED".
      const activeRecord: CsvPermitRecord = {
        ...entry.record,
        isCancelled: false,
        status: "ACTIVE",
        voucherCode: preservedVoucher || (entry.record.voucherCode === "CANCELLED" ? "" : entry.record.voucherCode || ""),
        prePaidCode: preservedVoucher || (entry.record.prePaidCode === "CANCELLED" ? "" : entry.record.prePaidCode || ""),
        voucherCodesText: entry.record.voucherCodesText === "CANCELLED" ? (preservedVoucher || "") : (entry.record.voucherCodesText || preservedVoucher || ""),
        originalVoucherCode,
        preCancelVoucherCode: entry.record.preCancelVoucherCode,
        cancellationReason: undefined,
        noEmailResolvedAt: undefined
      };

      results[entry.index] = activeRecord;
      if (!isNaN(reqTimeMs)) {
        kept.push({ reqTimeMs, entry: { ...entry, record: activeRecord } });
      }
    }
  }

  lastInputRef = records;
  lastSig = sig;
  lastAutoCancelLoaded = options?.dispatchHistoryLoaded;
  lastAutoCancelDispatchedRef = options?.dispatchedKeys;
  lastAutoCancelUnsentRef = options?.unsentKeys;
  lastOutputRef = results;
  return results;
};

// Helper to dynamically enrich database records with voucher codes from the voucher database or custom override vouchers
export function enrichRecordsWithVouchers(
  recordsList: CsvPermitRecord[],
  vouchersDb: ParsedVoucherData[],
  customVouchersMap: Record<string, string> = {},
  fallbackDateStr: string = "",
  dispatchedKeys: string[] = [],
  unsentKeys: string[] = [],
  backdateOptions?: BackdateCheckOptions
): CsvPermitRecord[] {
  const effectiveBackdateOptions: BackdateCheckOptions = {
    dispatchedKeys: toFastStringSet(backdateOptions?.dispatchedKeys ?? dispatchedKeys) ?? undefined,
    unsentKeys: toFastStringSet(backdateOptions?.unsentKeys ?? unsentKeys) ?? undefined,
    dispatchHistoryLoaded: backdateOptions?.dispatchHistoryLoaded,
  };
  const assignedGlobally = new Set<string>();
  const codeReservedByRecordIds = new Map<string, Set<string>>();
  const assignedPerCustomer = new Map<string, Set<string>>();

  const getCustomerKey = (rec: CsvPermitRecord) => {
    const vrm = rec.vrm ? rec.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    if (vrm && vrm !== "PENDING") return `vrm:${vrm}`;
    if (rec.email) return `email:${rec.email.trim().toLowerCase()}`;
    return `driver:${(rec.driverName || "").trim().toUpperCase()}`;
  };

  const registerCodeGlobally = (codeStr: string, recId?: string, custSet?: Set<string>) => {
    if (!codeStr || codeStr === "-" || codeStr === "CANCELLED") return;
    const parts = codeStr.split(/[\n,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
    parts.forEach(p => {
      if (p !== "-" && p !== "CANCELLED") {
        assignedGlobally.add(p);
        const clean = cleanVoucherCodeValue(p);
        if (clean && clean !== "-") assignedGlobally.add(clean);
        if (recId) {
          if (!codeReservedByRecordIds.has(p)) codeReservedByRecordIds.set(p, new Set());
          codeReservedByRecordIds.get(p)!.add(recId);
          if (clean && clean !== "-") {
            if (!codeReservedByRecordIds.has(clean)) codeReservedByRecordIds.set(clean, new Set());
            codeReservedByRecordIds.get(clean)!.add(recId);
          }
        }
        if (custSet) {
          custSet.add(p);
          if (clean && clean !== "-") custSet.add(clean);
        }
      }
    });
  };

  const checkIsAssigned = (codeUpper: string, custSet: Set<string>, currentRecId?: string): boolean => {
    if (!codeUpper || codeUpper === "-" || codeUpper === "CANCELLED") return false;
    const clean = cleanVoucherCodeValue(codeUpper);

    const isAssignedByOther = (code: string) => {
      const reservedSet = codeReservedByRecordIds.get(code);
      if (!reservedSet) return assignedGlobally.has(code);
      for (const id of reservedSet) {
        if (!currentRecId || id !== currentRecId) return true;
      }
      return false;
    };

    if (isAssignedByOther(codeUpper)) return true;
    if (clean && clean !== "-" && isAssignedByOther(clean)) return true;
    if (custSet.has(codeUpper)) return true;
    if (clean && clean !== "-" && custSet.has(clean)) return true;
    return false;
  };

  // Precompute cancellation/dispatch/date status ONCE per record so Loop 1, Pass 0, and Pass 1
  // never re-run duplicate/window checks multiple times per permit.
  const precomputedByIndex = new Array<{
    recDateISO: string;
    reqDateD: string;
    isSilentBlocked: boolean;
    isDispatched: boolean;
    isCancelled: boolean;
  }>(recordsList.length);

  recordsList.forEach((rec, idx) => {
    const recId = String(rec.formId || rec.id || idx);
    const recDateISO = getRequestedPermitDateISO(rec, fallbackDateStr);
    const reqDateD = normalizeDateToISO(rec.dateRequired || rec.validFrom || recDateISO);
    const refDateForCheck = reqDateD || recDateISO || fallbackDateStr;
    const isSilentBlocked = isVrmSilentBlockedSync(rec.vrm);
    const isExplicitCancelled =
      rec.isCancelled === true ||
      String(rec.status || "").trim().toUpperCase() === "CANCELLED" ||
      rec.voucherCode === "CANCELLED" ||
      rec.prePaidCode === "CANCELLED" ||
      rec.voucherCodesText === "CANCELLED";
    const isDispatched =
      rec.status === "SENT" ||
      rec.status === "sent" ||
      rec.isDispatched === true ||
      rec.emailSent === true ||
      isRecordDispatchedForBackdate(rec, effectiveBackdateOptions);
    const isCancelledRec =
      isSilentBlocked ||
      isExplicitCancelled ||
      isRecordCancelled(rec, refDateForCheck, recordsList, effectiveBackdateOptions) ||
      isPermitExpiredBackdate(rec, refDateForCheck, effectiveBackdateOptions) ||
      isPermitFuture(rec, effectiveBackdateOptions);

    precomputedByIndex[idx] = {
      recDateISO,
      reqDateD,
      isSilentBlocked,
      isDispatched,
      isCancelled: isCancelledRec,
    };

    const shouldReserveOriginal = !isCancelledRec || isDispatched;

    if (shouldReserveOriginal && rec.originalVoucherCode && rec.originalVoucherCode !== "-" && rec.originalVoucherCode !== "CANCELLED") {
      registerCodeGlobally(rec.originalVoucherCode, recId);
    }
    if (rec.replacementCode && rec.replacementCode !== "-" && rec.replacementCode !== "CANCELLED") {
      registerCodeGlobally(rec.replacementCode, recId);
    }
  });

  const mapRecordFallback = (record: CsvPermitRecord, index: number, defaultVal: string) => {
    const pre = precomputedByIndex[index];
    const cleanVrm = record.vrm ? record.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    const recDateISO = pre.recDateISO;
    const keyWithDate = recDateISO ? `${cleanVrm}_${recDateISO}` : cleanVrm;
    const hasOriginalVoucher = false;

    if (pre.isCancelled) {
      const isDispatchedRec = isRecordDispatchedForBackdate(record, effectiveBackdateOptions);
      const isBackdate = !isDispatchedRec && isPermitExpiredBackdate(record, recDateISO || fallbackDateStr, effectiveBackdateOptions);
      const isFutureOutside = !isDispatchedRec && isPermitFuture(record, effectiveBackdateOptions);
      const reqIso = parseDateToISO(record.dateRequired || record.validFrom || "");
      const isExpired7Days = Boolean(!isDispatchedRec && effectiveBackdateOptions.dispatchHistoryLoaded !== false && !getOriginalSubmissionDateISO(record) && fallbackDateStr && reqIso && Math.floor((new Date(reqIso + "T00:00:00").getTime() - new Date(parseDateToISO(fallbackDateStr) + "T00:00:00").getTime()) / 86400000) <= -7);
      const determinedReason = record.cancellationReason ||
        (pre.isSilentBlocked ? "BLOCKLIST" :
        isFutureOutside ? "FUTURE" :
        (isBackdate || isExpired7Days) ? "EXPIRED" :
        checkIsBlockedDuplicate(record, recordsList, recDateISO || fallbackDateStr, undefined, effectiveBackdateOptions) ? "DUPLICATE_VRM" :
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

  // ⭐ PERFORMANCE CACHE: Pre-index vouchers for O(1) lookups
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
      const vFrom = getVoucherValidFromISO(v);
      const vTo = getVoucherValidToISO(v);
      if (vFrom && vTo) {
        const pKey = `${vFrom}_${vTo}`;
        let pList = availableVouchersByPeriod.get(pKey);
        if (!pList) {
          pList = [];
          availableVouchersByPeriod.set(pKey, pList);
        }
        pList.push(v);
      }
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

  // Pass 0: Register all existing valid codes from database / custom overrides
  chronologicalIndices.forEach((index) => {
    const record = recordsList[index];
    const pre = precomputedByIndex[index];
    const cleanVrm = record.vrm ? record.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    const customerKey = getCustomerKey(record);
    if (!assignedPerCustomer.has(customerKey)) {
      assignedPerCustomer.set(customerKey, new Set());
    }
    const custAssignedSet = assignedPerCustomer.get(customerKey)!;
    const reqIso = pre.reqDateD;
    const reqIsoTo = normalizeDateToISO(
      record.validTo || 
      record.dateExpiry || 
      (reqIso ? addDaysISO(reqIso, 6) : "")
    );

    // Cancelled or blocked permits MUST NOT claim or consume vouchers
    if (pre.isCancelled) {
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

    const recId = String(record.formId || record.id || index);

    let resolvedExistingCode = "";
    const repCode = record.replacementCode;
    if (repCode && String(repCode) !== "-" && String(repCode).toUpperCase() !== "CANCELLED") {
      const cleanRep = cleanVoucherCodeValue(String(repCode)).toUpperCase();
      const matchingVoucher = voucherByCleanCode.get(cleanRep);
      const dateMatches = Boolean(reqIso && matchingVoucher && isVoucherForPermitDateRange(matchingVoucher, reqIso, reqIsoTo));
      const vrmMatches = !matchingVoucher || isVoucherVrmCompatible(matchingVoucher.vrm, cleanVrm);
      if (matchingVoucher && dateMatches && vrmMatches && cleanRep && cleanRep !== "-" && cleanRep !== "CANCELLED" && !checkIsAssigned(cleanRep, custAssignedSet, recId)) {
        resolvedExistingCode = cleanRep;
      }
    }

    if (!resolvedExistingCode) {
      const existingCode = record.voucherCode || record.prePaidCode || record.qrCode || record.serialNumber;
      if (existingCode && String(existingCode) !== "-" && String(existingCode).toUpperCase() !== "CANCELLED") {
        const clean = cleanVoucherCodeValue(String(existingCode)).toUpperCase();
        const matchingVoucherInDb = voucherByCleanCode.get(clean);
        const dateMatches = Boolean(reqIso && matchingVoucherInDb && isVoucherForPermitDateRange(matchingVoucherInDb, reqIso, reqIsoTo));
        const vrmMatches = !matchingVoucherInDb || isVoucherVrmCompatible(matchingVoucherInDb.vrm, cleanVrm);
        if (matchingVoucherInDb && dateMatches && vrmMatches && clean !== "-" && clean !== "CANCELLED" && !checkIsAssigned(clean, custAssignedSet, recId)) {
          resolvedExistingCode = clean;
        }
      }
    }

    // Fast O(1) check: Only accept customOverride if it exists in current vouchersDb and matches permit date
    if (customOverride && String(customOverride) !== "-" && String(customOverride).toUpperCase() !== "CANCELLED") {
      const clean = cleanVoucherCodeValue(String(customOverride)).toUpperCase();
      const matchingVoucherInDb = voucherByCleanCode.get(clean);
      const dateMatches = Boolean(reqIso && matchingVoucherInDb && isVoucherForPermitDateRange(matchingVoucherInDb, reqIso, reqIsoTo));
      const vrmMatches = !matchingVoucherInDb || isVoucherVrmCompatible(matchingVoucherInDb.vrm, cleanVrm);
      if (matchingVoucherInDb && dateMatches && vrmMatches && clean && clean !== "-" && clean !== "CANCELLED" && !checkIsAssigned(clean, custAssignedSet, recId)) {
        registerCodeGlobally(clean, recId, custAssignedSet);
        recordClaimedCodes.set(index, clean);
      }
    } else if (resolvedExistingCode) {
      registerCodeGlobally(resolvedExistingCode, recId, custAssignedSet);
      recordClaimedCodes.set(index, resolvedExistingCode);
    }
  });

  // Pass 1: Allocate vouchers using strict exact-period matching on requested permit date D:
  // Eligible if and only if voucher.validFrom === D AND voucher.validTo === addDays(D, 6).
  chronologicalIndices.forEach((index) => {
    const record = recordsList[index];
    const pre = precomputedByIndex[index];
    const cleanVrm = record.vrm ? record.vrm.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    const reqDateD = pre.reqDateD;
    const reqDateToD = normalizeDateToISO(
      record.validTo || 
      record.dateExpiry || 
      (reqDateD ? addDaysISO(reqDateD, 6) : "")
    );

    // Any VRM on the actual security blocklist is always blocked
    if (pre.isSilentBlocked) {
      enrichedByIndex.set(index, {
        ...record,
        voucherCode: "CANCELLED",
        prePaidCode: "CANCELLED",
        hasOriginalVoucher: false
      });
      return;
    }

    if (pre.isCancelled) {
      const isDispatchedRec = isRecordDispatchedForBackdate(record, effectiveBackdateOptions);
      const isBackdate = !isDispatchedRec && isPermitExpiredBackdate(record, reqDateD || fallbackDateStr, effectiveBackdateOptions);
      const isFutureOutside = !isDispatchedRec && isPermitFuture(record, effectiveBackdateOptions);
      const reqIso = normalizeDateToISO(record.dateRequired || record.validFrom || "");
      const isExpired7Days = Boolean(!isDispatchedRec && effectiveBackdateOptions.dispatchHistoryLoaded !== false && !getOriginalSubmissionDateISO(record) && fallbackDateStr && reqIso && Math.floor((new Date(reqIso + "T00:00:00").getTime() - new Date(normalizeDateToISO(fallbackDateStr) + "T00:00:00").getTime()) / 86400000) <= -7);
      const determinedReason = record.cancellationReason ||
        (pre.isSilentBlocked ? "BLOCKLIST" :
        isFutureOutside ? "FUTURE" :
        (isBackdate || isExpired7Days) ? "EXPIRED" :
        checkIsBlockedDuplicate(record, recordsList, reqDateD || fallbackDateStr, undefined, effectiveBackdateOptions) ? "DUPLICATE_VRM" :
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

    const recId = String(record.formId || record.id || index);
    const customerKey = getCustomerKey(record);
    if (!assignedPerCustomer.has(customerKey)) {
      assignedPerCustomer.set(customerKey, new Set());
    }
    const custAssignedSet = assignedPerCustomer.get(customerKey)!;

    // Fast bucketed candidates for this date period (no fallback to whole voucher list)
    const candidateList = availableVouchersByPeriod.get(`${reqDateD}_${reqDateToD}`) ?? [];

    // Filter available vouchers eligible for this EXACT requested permit date D
    const eligibleVouchers = candidateList.filter(v => {
      if (!isVoucherAvailableStatus(v)) return false;
      const cleanCode = cleanVoucherCodeValue(v.code).toUpperCase();
      if (!cleanCode || checkIsAssigned(cleanCode, custAssignedSet, recId)) return false;
      return isVoucherExactPeriodEligible(v, reqDateD, reqDateToD);
    });

    let matchedVoucher: ParsedVoucherData | undefined;

    // 1. Try exact VRM match among eligible vouchers for requested date D
    if (cleanVrm) {
      matchedVoucher = eligibleVouchers.find(v => {
        const vVrm = (v.vrm || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
        return vVrm && vVrm === cleanVrm;
      });
    }

    // 2. Try generic/unrestricted VRM voucher among eligible vouchers for requested date D
    if (!matchedVoucher) {
      matchedVoucher = eligibleVouchers.find(v => isVoucherVrmCompatible(v.vrm, cleanVrm));
    }

    if (matchedVoucher && matchedVoucher.code) {
      const code = cleanVoucherCodeValue(matchedVoucher.code).toUpperCase();
      registerCodeGlobally(code, recId, custAssignedSet);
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

// Inexpensive equality check for string arrays / sets without JSON.stringify
const areStringSetsEqual = (a: string[] | undefined, b: string[] | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  let same = true;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) { same = false; break; }
  }
  if (same) return true;
  const bSet = new Set(b);
  for (let i = 0; i < a.length; i++) {
    if (!bSet.has(a[i])) return false;
  }
  return true;
};

// Inexpensive equality check for Record<string, string> maps
const areRecordStringMapsEqual = (a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const k = aKeys[i];
    if (a[k] !== b[k]) return false;
  }
  return true;
};

interface HiddenPermitCardEngineProps {
  cardRef: React.RefObject<PermitCardHandle | null>;
  data: PermitData;
  database: CsvPermitRecord[];
  vouchersDatabase: ParsedVoucherData[];
  dispatchedKeys: string[];
  unsentKeys: string[];
  dispatchHistoryLoaded?: boolean;
  dispatchBy: Record<string, string>;
  emailTracking?: Record<string, EmailTrackingInfo>;
  markAsDispatched: (vrm?: string, email?: string, record?: CsvPermitRecord) => Promise<boolean>;
  unmarkAsDispatched: (vrm?: string, email?: string, record?: CsvPermitRecord) => Promise<boolean>;
  onSelectRecord: (record: CsvPermitRecord) => void;
  onChange: (updates: Partial<PermitData>) => void;
  onSaveRecord?: (record: CsvPermitRecord) => Promise<boolean | void>;
}

const areHiddenPermitCardEnginePropsEqual = (
  prevProps: HiddenPermitCardEngineProps,
  nextProps: HiddenPermitCardEngineProps
): boolean => {
  if (prevProps.cardRef !== nextProps.cardRef) return false;
  if (prevProps.database !== nextProps.database) return false;
  if (prevProps.vouchersDatabase !== nextProps.vouchersDatabase) return false;
  if (prevProps.dispatchHistoryLoaded !== nextProps.dispatchHistoryLoaded) return false;
  if (prevProps.emailTracking !== nextProps.emailTracking) return false;
  if (prevProps.markAsDispatched !== nextProps.markAsDispatched) return false;
  if (prevProps.unmarkAsDispatched !== nextProps.unmarkAsDispatched) return false;
  if (prevProps.onSelectRecord !== nextProps.onSelectRecord) return false;
  if (prevProps.onChange !== nextProps.onChange) return false;
  if (prevProps.onSaveRecord !== nextProps.onSaveRecord) return false;

  if (!areStringSetsEqual(prevProps.dispatchedKeys, nextProps.dispatchedKeys)) return false;
  if (!areStringSetsEqual(prevProps.unsentKeys, nextProps.unsentKeys)) return false;
  if (!areRecordStringMapsEqual(prevProps.dispatchBy, nextProps.dispatchBy)) return false;

  const p = prevProps.data;
  const n = nextProps.data;
  if (p === n) return true;
  if (
    p.id !== n.id ||
    p.formId !== n.formId ||
    p.vrm !== n.vrm ||
    p.validFrom !== n.validFrom ||
    p.validTo !== n.validTo ||
    p.todayDate !== n.todayDate ||
    p.voucherCodesText !== n.voucherCodesText ||
    p.voucherCode !== n.voucherCode ||
    p.email !== n.email ||
    p.driverName !== n.driverName ||
    p.name !== n.name ||
    p.phone !== n.phone ||
    p.replacementCode !== n.replacementCode ||
    p.isResend !== n.isResend ||
    p.emailType !== n.emailType ||
    p.emailTemplate !== n.emailTemplate ||
    p.status !== n.status ||
    p.isCancelled !== n.isCancelled ||
    p.cancellationReason !== n.cancellationReason ||
    p.site !== n.site ||
    p.ward !== n.ward ||
    p.qrOverride !== n.qrOverride
  ) {
    return false;
  }
  return true;
};

const HiddenPermitCardEngine = React.memo(({
  cardRef,
  data,
  database,
  vouchersDatabase,
  dispatchedKeys,
  unsentKeys,
  dispatchHistoryLoaded,
  dispatchBy,
  emailTracking,
  markAsDispatched,
  unmarkAsDispatched,
  onSelectRecord,
  onChange,
  onSaveRecord,
}: HiddenPermitCardEngineProps) => {
  return (
    <div id="print-card-wrapper" className="permit-card-engine" aria-hidden="true">
      <PermitCard
        ref={cardRef}
        isOffscreen={true}
        data={data}
        database={database}
        vouchersDatabase={vouchersDatabase}
        dispatchedKeys={dispatchedKeys}
        unsentKeys={unsentKeys}
        dispatchHistoryLoaded={dispatchHistoryLoaded}
        dispatchBy={dispatchBy}
        emailTracking={emailTracking}
        markAsDispatched={markAsDispatched}
        unmarkAsDispatched={unmarkAsDispatched}
        onSelectRecord={onSelectRecord}
        onChange={onChange}
        onSaveRecord={onSaveRecord}
      />
    </div>
  );
}, areHiddenPermitCardEnginePropsEqual);
HiddenPermitCardEngine.displayName = "HiddenPermitCardEngine";

export default function App() {
  const [currentUserName] = useState<string>(() => safeLocalStorage.getItem("realtime_user_name") || "Colleague_" + Math.floor(1000 + Math.random() * 9000));

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const cached = safeLocalStorage.getItem("concessions_dark_mode");
    if (cached !== null) {
      return cached === "true";
    }
    if (typeof window !== "undefined" && window.matchMedia) {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return true;
  });

  useEffect(() => {
    safeLocalStorage.setItem("concessions_dark_mode", String(darkMode));
    if (darkMode) {
      document.body.classList.add("dark");
      document.documentElement.classList.add("dark");
    } else {
      document.body.classList.remove("dark");
      document.documentElement.classList.remove("dark");
    }
  }, [darkMode]);

  const handleToggleDarkMode = useCallback(() => setDarkMode(prev => !prev), []);

  const [authSession, setAuthSession] = useState<Session | null>(null);
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(() => isSupabaseConfigured());
  const authSessionRef = useRef<Session | null>(authSession);
  useEffect(() => {
    authSessionRef.current = authSession;
  }, [authSession]);

  useEffect(() => {
    if (!isSupabaseConfigured()) {
      setIsAuthChecking(false);
      return;
    }
    const client = getSupabaseClient();
    if (!client) {
      setIsAuthChecking(false);
      return;
    }
    let cancelled = false;

    client.auth
      .getSession()
      .then(({ data }) => {
        if (cancelled) return;
        const session = data?.session ?? null;
        authSessionRef.current = session;
        setAuthSession(session);
        setIsAuthChecking(false);
      })
      .catch((err) => {
        console.error("Failed to check Supabase auth session:", err);
        if (cancelled) return;
        authSessionRef.current = null;
        setAuthSession(null);
        setIsAuthChecking(false);
      });

    const { data: authListener } = client.auth.onAuthStateChange((_event, session) => {
      if (cancelled) return;
      const nextSession = session ?? null;
      authSessionRef.current = nextSession;
      setAuthSession(nextSession);
      setIsAuthChecking(false);
    });

    return () => {
      cancelled = true;
      authListener?.subscription?.unsubscribe?.();
    };
  }, []);

  const isAuthenticated = !isSupabaseConfigured() || Boolean(authSession);

  const todayStr = getTodayISO();
  const next7DaysStr = addDays(todayStr, 6);

  const defaultState: PermitData = {
    title: "Patient & Visitor Concessions",
    site: "Main Site",
    name: "Fiona Gallagher",
    vrm: "LD68 UTX",
    validFrom: todayStr,
    validTo: next7DaysStr,
    ward: "Administration",
    qrOverride: "",
    voucherCodesText: "-",
    phone: "07700900077",
    email: "colleague@concessions-parking.com",
    todayDate: todayStr
  };

  const [formData, setFormData] = useState<PermitData>(() => {
    const tStr = getTodayISO();
    const n7DaysStr = addDays(tStr, 6);
    const cached = safeLocalStorage.getItem("concessions_permit_data");
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        // Do not restore voucher/QR fields from cache to avoid stale codes on load
        const {
          voucherCodesText,
          voucherCode,
          prePaidCode,
          qrCode,
          serialNumber,
          replacementCode: _cachedReplacementCode,
          originalVoucherCode: _cachedOriginalVoucherCode,
          isResend: _cachedIsResend,
          emailType: _cachedEmailType,
          emailTemplate: _cachedEmailTemplate,
          ...restFormData
        } = parsed;

        return {
          ...defaultState,
          ...restFormData,
          voucherCodesText: "-",
          replacementCode: undefined,
          originalVoucherCode: undefined,
          isResend: false,
          emailType: "SEND_CONCESSION",
          emailTemplate: "new",
          name: parsed.name ? toTitleCase(parsed.name) : "",
          ward: parsed.ward ? toTitleCase(parsed.ward) : "",
          vrm: parsed.vrm ? parsed.vrm.toUpperCase() : "",
          email: parsed.email ? parsed.email.toLowerCase() : "",
          phone: parsed.phone !== undefined ? parsed.phone : defaultState.phone,
          validFrom: tStr,
          validTo: n7DaysStr,
          todayDate: parsed.todayDate || tStr
        };
      } catch (e) {
        console.warn("Failed to parse cached permit form data; resetting to defaults:", e);
      }
    }
    return {
      ...defaultState,
      validFrom: tStr,
      validTo: n7DaysStr,
      todayDate: tStr
    };
  });

  const [database, setDatabase] = useState<CsvPermitRecord[]>(() => {
    const cached = safeLocalStorage.getItem("concessions_permit_db");
    try {
      if (!cached) return [];
      const parsed = JSON.parse(cached);
      const savedMode = safeLocalStorage.getItem("app_storage_mode");
      const initialLoaded = savedMode === "offline" || !isSupabaseConfigured();
      let initialDispatched: string[] = [];
      try {
        const rawDisp = safeLocalStorage.getItem("concessions_dispatched_keys");
        if (rawDisp) initialDispatched = JSON.parse(rawDisp) || [];
      } catch {
        initialDispatched = [];
      }
      return Array.isArray(parsed)
        ? autoCancelDuplicates(parsed, { dispatchedKeys: initialDispatched, dispatchHistoryLoaded: initialLoaded })
        : [];
    } catch (e) {
      console.warn("Failed to parse cached permit database; starting empty:", e);
      return [];
    }
  });
  const [vouchersDatabase, setVouchersDatabase] = useState<ParsedVoucherData[]>(() => {
    const cached = safeLocalStorage.getItem("concessions_vouchers_db") || safeLocalStorage.getItem("vouchers") || safeLocalStorage.getItem("activeCodes");
    try {
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const list = normalizeVouchersList(parsed);
          if (list.length > 0) return list;
        }
      }
    } catch (e) {
      console.warn("Failed to parse cached vouchers database; starting empty:", e);
    }
    // ⭐ No dummy/sample codes here. Real vouchers only ever come from an
    // uploaded CSV or Supabase. If neither has loaded yet, stay empty —
    // the UI should show 0 available, never fabricate codes.
    return [];
  });

  // Storage Mode: "cloud" or "offline" - persisted in localStorage under "app_storage_mode"
  const [storageMode, setStorageMode] = useState<StorageMode>(() => {
    const saved = safeLocalStorage.getItem("app_storage_mode");
    return (saved === "offline" || saved === "cloud") ? (saved as StorageMode) : "cloud";
  });
  const storageModeRef = useRef<StorageMode>(storageMode);

  useEffect(() => {
    storageModeRef.current = storageMode;
    safeLocalStorage.setItem("app_storage_mode", storageMode);
  }, [storageMode]);

  const [emailTracking, setEmailTracking] = useState<Record<string, EmailTrackingInfo>>(() => {
    try {
      const saved = safeLocalStorage.getItem("concessions_email_tracking");
      if (saved) return JSON.parse(saved);
    } catch (e) {
      console.warn("Failed to parse cached email tracking metadata:", e);
    }
    return {};
  });
  const emailTrackingRef = useRef<Record<string, EmailTrackingInfo>>(emailTracking);
  useEffect(() => {
    emailTrackingRef.current = emailTracking;
  }, [emailTracking]);

  const formDataRef = useRef(formData);
  useEffect(() => {
    formDataRef.current = formData;
  }, [formData]);

  const [isSyncing, setIsSyncing] = useState(false);
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  const [showBlocklist, setShowBlocklist] = useState<boolean>(false);
  const [syncToast, setSyncToast] = useState<{ message: string; type: "success" | "info" | "warning" | "error"; actionLabel?: string; onAction?: () => void } | null>(null);
  const [stalePermitsModalData, setStalePermitsModalData] = useState<Array<{ id: string; vrm: string; code: string; date: string }> | null>(null);
  const [editingRecord, setEditingRecord] = useState<CsvPermitRecord | null>(null);
  const [editingResolvedVoucherCode, setEditingResolvedVoucherCode] = useState<string>("");
  const [isEditModalOpen, setIsEditModalOpen] = useState<boolean>(false);
  const [isPreviewCardOpen, setIsPreviewCardOpen] = useState<boolean>(false);
  const [reappliedNotices, setReappliedNotices] = useState<string[]>([]);
  const [requestedStatusFilter, setRequestedStatusFilter] = useState<{ status: "ALL" | "PENDING" | "SENT" | "CANCELLED" | "BLOCKED" | "REPLACEMENT" | "REAPPLIED"; seq: number } | null>(null);

  const isUnmountedRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (pendingRefreshTimerRef.current) {
        clearTimeout(pendingRefreshTimerRef.current);
        pendingRefreshTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isPreviewCardOpen) {
        setIsPreviewCardOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isPreviewCardOpen]);

  const showToast = useCallback((message: string, type: "success" | "info" | "warning" | "error" = "success", actionLabel?: string, onAction?: () => void) => {
    if (isUnmountedRef.current) return;
    setSyncToast({ message, type, actionLabel, onAction });
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      if (!isUnmountedRef.current) {
        setSyncToast(prev => prev?.message === message ? null : prev);
      }
    }, 6000);
  }, []);

  useEffect(() => {
    (window as any).__showToast = (msg: string, type: any = "warning") => showToast(msg, type);
    const handleAppToast = (e: any) => {
      if (e?.detail?.message) {
        showToast(e.detail.message, e.detail.type || "warning");
      }
    };
    const handleSyncError = (e: Event) => {
      if (isUnmountedRef.current || storageModeRef.current !== "cloud") return;
      const detail = (e as CustomEvent<CloudSyncErrorDetail>)?.detail;
      if (detail?.message) {
        setCloudSyncError(detail.message);
      }
    };
    const handleSyncRecovered = () => {
      if (!isUnmountedRef.current) {
        setCloudSyncError(null);
      }
    };
    window.addEventListener('app-toast', handleAppToast);
    window.addEventListener('supabase-sync-error', handleSyncError);
    window.addEventListener('supabase-sync-recovered', handleSyncRecovered);
    return () => {
      delete (window as any).__showToast;
      window.removeEventListener('app-toast', handleAppToast);
      window.removeEventListener('supabase-sync-error', handleSyncError);
      window.removeEventListener('supabase-sync-recovered', handleSyncRecovered);
    };
  }, [showToast]);

  const databaseRef = useRef<CsvPermitRecord[]>(database);
  const vouchersDatabaseRef = useRef<ParsedVoucherData[]>(vouchersDatabase);

  useEffect(() => {
    databaseRef.current = database;
  }, [database]);

  useEffect(() => {
    vouchersDatabaseRef.current = vouchersDatabase;
  }, [vouchersDatabase]);

  const [customVouchers, setCustomVouchers] = useState<{[vrm: string]: string}>(() => {
    const cached = safeLocalStorage.getItem("concessions_custom_vouchers");
    try {
      return cached ? JSON.parse(cached) : {};
    } catch (e) {
      return {};
    }
  });

  const customVouchersRef = useRef<{[vrm: string]: string}>(customVouchers);
  useEffect(() => {
    customVouchersRef.current = customVouchers;
  }, [customVouchers]);

  const [dispatchBy, setDispatchBy] = useState<{[key: string]: string}>(() => {
    const cached = safeLocalStorage.getItem("concessions_dispatch_by");
    try { return cached ? JSON.parse(cached) : {}; } catch (e) { return {}; }
  });
  const [dispatchedKeys, setDispatchedKeys] = useState<string[]>(() => {
    const cached = safeLocalStorage.getItem("concessions_dispatched_keys");
    try { return cached ? JSON.parse(cached) : []; } catch (e) { return []; }
  });
  const [dispatchDates, setDispatchDates] = useState<{[key: string]: string}>(() => {
    const cached = safeLocalStorage.getItem("concessions_dispatch_dates");
    try { return cached ? JSON.parse(cached) : {}; } catch (e) { return {}; }
  });
  const [unsentKeys, setUnsentKeys] = useState<string[]>([]);
  const [dispatchHistoryLoaded, setDispatchHistoryLoaded] = useState<boolean>(() => {
    const savedMode = safeLocalStorage.getItem("app_storage_mode");
    return savedMode === "offline" || !isSupabaseConfigured();
  });
  const dispatchHistoryLoadedRef = useRef<boolean>(dispatchHistoryLoaded);
  const updateDispatchHistoryLoaded = useCallback((loaded: boolean) => {
    dispatchHistoryLoadedRef.current = loaded;
    setDispatchHistoryLoaded(loaded);
  }, []);

  const dispatchedKeysRef = useRef<string[]>(dispatchedKeys);
  const unsentKeysRef = useRef<string[]>(unsentKeys);
  const dispatchDatesRef = useRef<Record<string, string>>(dispatchDates);
  const dispatchByRef = useRef<Record<string, string>>(dispatchBy);

  useEffect(() => {
    dispatchedKeysRef.current = dispatchedKeys;
  }, [dispatchedKeys]);

  useEffect(() => {
    unsentKeysRef.current = unsentKeys;
  }, [unsentKeys]);

  useEffect(() => {
    dispatchDatesRef.current = dispatchDates;
  }, [dispatchDates]);

  useEffect(() => {
    dispatchByRef.current = dispatchBy;
  }, [dispatchBy]);

  useEffect(() => {
    const todayISO = getTodayISO();
    let updated = { ...dispatchDates };
    let changed = false;
    dispatchedKeys.forEach(key => {
      if (!updated[key]) {
        updated[key] = todayISO;
        changed = true;
      }
    });
    if (changed) {
      setDispatchDates(updated);
      dispatchDatesRef.current = updated;
    }
  }, [dispatchedKeys]);

  const [activeTab, setActiveTab] = useState<"dispatcher">("dispatcher");
  const permitCardRef = useRef<PermitCardHandle>(null);
  const csvPanelRef = useRef<CsvDatabasePanelHandle>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [lastProcessedDate, setLastProcessedDate] = useState<string>("");
  const [lastDbLength, setLastDbLength] = useState<number>(0);
  const refreshInFlightRef = useRef<boolean>(false);
  const refreshPendingRef = useRef<boolean>(false);
  const refreshRequestIdRef = useRef<number>(0);
  const recentDispatchedKeysRef = useRef<Map<string, number>>(new Map());
  const refreshDatabaseRef = useRef<any>(null);
  const lastOfflineDbRawRef = useRef<string | null>(null);
  const lastRefreshCompletedAtRef = useRef<number>(0);
  const lastSyncedPermitsRef = useRef<CsvPermitRecord[] | null>(null);
  const lastSyncedActionTsRef = useRef<number>(0);

  // Helper to clear replacement state and promote replacement code to primary code on successful dispatch
  const handleReplacementSuccessCleanup = (targetRecord: CsvPermitRecord) => {
    // If targetRecord is already clean and marked as dispatched SENT, nothing to clean up
    if (
      targetRecord.status === "SENT" &&
      targetRecord.isDispatched === true &&
      !targetRecord.replacementCode &&
      !targetRecord.isResend &&
      !targetRecord.emailType &&
      !targetRecord.emailTemplate
    ) {
      return;
    }

    const isTargetReplacement = Boolean(
      targetRecord.replacementCode ||
      (isRecordMatch(targetRecord, formData) && formData.replacementCode)
    );

    if (isTargetReplacement) {
      const repCode = targetRecord.replacementCode || (isRecordMatch(targetRecord, formData) ? formData.replacementCode : undefined);

      setDatabase(prevDb => {
        let matched = false;
        let needsUpdate = false;
        let updatedRecordToSync: CsvPermitRecord | null = null;
        const nextDb = prevDb.map(item => {
          if (isRecordMatch(item, targetRecord)) {
            matched = true;
            const targetVoucher = repCode || item.voucherCode;
            // Prevent redundant updates if this record was already promoted / updated
            if (
              item.voucherCode === targetVoucher &&
              item.status === "SENT" &&
              item.isDispatched === true &&
              !item.replacementCode &&
              !item.isResend &&
              !item.emailType &&
              !item.emailTemplate
            ) {
              return item;
            }

            needsUpdate = true;
            const replacementSentAtIso = new Date().toISOString();
            const updated = {
              ...item,
              voucherCode: targetVoucher,
              voucherCodesText: targetVoucher,
              prePaidCode: targetVoucher,
              originalVoucherCode: item.voucherCode || item.originalVoucherCode,
              replacementCode: undefined,
              emailType: undefined,
              isResend: false,
              emailTemplate: undefined,
              status: "SENT",
              isDispatched: true,
              dispatchedAt: replacementSentAtIso,
              replacementSentAt: replacementSentAtIso
            };
            updatedRecordToSync = updated;
            return updated;
          }
          return item;
        });

        if (!needsUpdate || !matched) {
          // Record was already updated; avoid redundant state rewrite, localStorage serialization, and DB sync
          return prevDb;
        }

        databaseRef.current = nextDb;
        safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(nextDb));
        if (storageModeRef.current === "cloud" && isSupabaseConfigured() && updatedRecordToSync) {
          const syncedRec = updatedRecordToSync;
          const syncedRepAt = syncedRec.replacementSentAt || new Date().toISOString();
          const syncedBy = currentUserName || 'System User';
          Promise.all([
            updatePermitInSupabase(syncedRec),
            syncReplacementSentToSupabase(syncedRec, syncedRepAt, syncedBy)
          ])
            .then(([permitOk, repSyncRes]) => {
              if (!permitOk || !repSyncRes.success) {
                const errMsg = !permitOk
                  ? "Failed to sync replacement permit status to Supabase."
                  : (repSyncRes.error || "Failed to sync replacement timestamp to Supabase.");
                console.error(errMsg);
                setCloudSyncError(errMsg);
                showToast(`${errMsg}`, "error");
              }
            })
            .catch((e) => {
              console.error("Targeted permit sync after replacement send failed:", e);
              if (isVoucherCodeConflictError(e)) {
                const conflictMsg = e instanceof VoucherCodeConflictError
                  ? e.message
                  : `Voucher code ${syncedRec.voucherCode || "selected"} was already assigned to another permit. Please refresh and select a different voucher.`;
                setCloudSyncError(conflictMsg);
                showToast(conflictMsg, "warning");
                refreshDatabaseRef.current?.(undefined, false);
              } else {
                const errMsg = e?.message || "Failed to sync permit update to Supabase.";
                setCloudSyncError(errMsg);
                showToast(`${errMsg}`, "error");
              }
            });
        }
        return nextDb;
      });

      if (repCode) {
        setCustomVouchers(prev => {
          const cleanVrm = targetRecord.vrm ? targetRecord.vrm.toUpperCase().replace(/\s+/g, "") : "";
          const dateISO = parseDateToISO(targetRecord.dateRequired || "") || getTodayISO();
          if (
            (!targetRecord.formId || prev[String(targetRecord.formId)] === repCode) &&
            (!targetRecord.id || prev[String(targetRecord.id)] === repCode) &&
            (!cleanVrm || prev[cleanVrm] === repCode)
          ) {
            return prev;
          }

          const next = { ...prev };
          if (targetRecord.formId) next[String(targetRecord.formId)] = repCode;
          if (targetRecord.id) next[String(targetRecord.id)] = repCode;
          if (cleanVrm) {
            next[cleanVrm] = repCode;
            if (dateISO) next[`${cleanVrm}_${dateISO}`] = repCode;
          }
          safeLocalStorage.setItem("concessions_custom_vouchers", JSON.stringify(next));
          return next;
        });
      }

      setFormData(prev => {
        if (isRecordMatch(targetRecord, prev)) {
          if (
            prev.voucherCodesText === (repCode || prev.voucherCodesText) &&
            !prev.replacementCode &&
            !prev.isResend &&
            prev.emailType === "SEND_CONCESSION" &&
            prev.emailTemplate === "new" &&
            prev.status === "SENT"
          ) {
            return prev;
          }
          return {
            ...prev,
            voucherCodesText: repCode || prev.voucherCodesText,
            replacementCode: undefined,
            isResend: false,
            emailType: "SEND_CONCESSION",
            emailTemplate: "new",
            status: "SENT"
          };
        }
        return prev;
      });
    }
  };

  // 🔥 DISPATCH STATUS HANDLER: Writes to Supabase first, then syncs React state
  const markAsDispatched = useCallback(async (vrm?: string, email?: string, record?: CsvPermitRecord): Promise<boolean> => {
    lastUserActionTimestampRef.current = Date.now();
    
    const currentDb = databaseRef.current || [];
    const targetRecord: CsvPermitRecord | undefined = record || (vrm ? currentDb.find(r => r.vrm && r.vrm.toUpperCase().replace(/\s+/g, "") === vrm.toUpperCase().replace(/\s+/g, "")) : undefined) || (vrm ? { vrm, email } : undefined);
    if (!targetRecord) {
      const errMsg = "Record not found. Cannot mark as dispatched.";
      console.error("❌", errMsg);
      showToast(`${errMsg}`, "error");
      return false;
    }

    const pk = getRecordPrimaryKey(targetRecord);
    const allKeys = getRecordKeys(targetRecord);
    const combinedKeys = Array.from(new Set([pk, ...allKeys].filter(Boolean)));

    const todayISO = getTodayISO();
    const currentUser = currentUserName || 'System User';

    const prevDispatched = [...dispatchedKeysRef.current];
    const prevDates = { ...dispatchDatesRef.current };
    const prevBy = { ...dispatchByRef.current };
    const prevUnsent = [...unsentKeysRef.current];

    const rollbackState = () => {
      dispatchedKeysRef.current = prevDispatched;
      setDispatchedKeys(prevDispatched);
      safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(prevDispatched));

      dispatchDatesRef.current = prevDates;
      setDispatchDates(prevDates);
      safeLocalStorage.setItem("concessions_dispatch_dates", JSON.stringify(prevDates));

      dispatchByRef.current = prevBy;
      setDispatchBy(prevBy);
      safeLocalStorage.setItem("concessions_dispatch_by", JSON.stringify(prevBy));

      unsentKeysRef.current = prevUnsent;
      setUnsentKeys(prevUnsent);
      safeLocalStorage.setItem("concessions_unsent_keys", JSON.stringify(prevUnsent));
    };

    // If in Offline Local Storage mode, save directly to localStorage without network calls
    if (storageModeRef.current === "offline") {
      setDispatchedKeys(prev => {
        const next = Array.from(new Set([...prev, ...combinedKeys]));
        dispatchedKeysRef.current = next;
        safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(next));
        return next;
      });
      setDispatchDates(prev => {
        const updated = { ...prev };
        combinedKeys.forEach(k => { updated[k] = todayISO; });
        dispatchDatesRef.current = updated;
        safeLocalStorage.setItem("concessions_dispatch_dates", JSON.stringify(updated));
        return updated;
      });
      setDispatchBy(prev => {
        const updated = { ...prev };
        combinedKeys.forEach(k => { updated[k] = currentUser; });
        dispatchByRef.current = updated;
        safeLocalStorage.setItem("concessions_dispatch_by", JSON.stringify(updated));
        return updated;
      });
      setUnsentKeys(prev => {
        const next = prev.filter(k => !combinedKeys.includes(k));
        if (next.length === prev.length) return prev;
        unsentKeysRef.current = next;
        safeLocalStorage.setItem("concessions_unsent_keys", JSON.stringify(next));
        return next;
      });
      handleReplacementSuccessCleanup(targetRecord);
      console.log("💾 [Offline Storage] Record marked as dispatched locally");
      return true;
    }

    // Discard any in-flight refresh started before this send so a stale snapshot cannot flip it back to PENDING
    refreshRequestIdRef.current += 1;
    const markedAtMs = Date.now();
    combinedKeys.forEach(k => { recentDispatchedKeysRef.current.set(k, markedAtMs); });

    // Optimistically update React state immediately so UI changes to Sent instantly with zero lag
    setDispatchedKeys(prev => {
      const next = Array.from(new Set([...prev, ...combinedKeys]));
      dispatchedKeysRef.current = next;
      return next;
    });
    setDispatchDates(prev => {
      const updated = { ...prev };
      combinedKeys.forEach(k => { updated[k] = todayISO; });
      dispatchDatesRef.current = updated;
      return updated;
    });
    setDispatchBy(prev => {
      const updated = { ...prev };
      combinedKeys.forEach(k => { updated[k] = currentUser; });
      dispatchByRef.current = updated;
      return updated;
    });
    setUnsentKeys(prev => {
      const next = prev.filter(k => !combinedKeys.includes(k));
      if (next.length === prev.length) return prev;
      unsentKeysRef.current = next;
      return next;
    });

    // 1. Write dispatch log to Supabase FIRST
    try {
      const effectiveDispatchEmail = (email ?? targetRecord.email ?? "").toLowerCase().trim();
      const result = await markRecordAsDispatched(
        targetRecord,
        currentUser,
        undefined,
        effectiveDispatchEmail || undefined
      );

      if (!result.success) {
        const errMsg = result.error || 'Failed to save dispatch status in database.';
        console.error("❌ [Supabase Dispatch Write Error]:", errMsg);
        combinedKeys.forEach(k => { recentDispatchedKeysRef.current.delete(k); });
        rollbackState();
        setCloudSyncError(errMsg);
        showToast(`Database Error: ${errMsg}`, "error");
        return false;
      }

      console.log("✅ [Supabase Dispatch Write Success] Record marked as dispatched in database");

      const confirmedAtMs = Date.now();
      combinedKeys.forEach(k => { recentDispatchedKeysRef.current.set(k, confirmedAtMs); });
      refreshRequestIdRef.current += 1;

      // 2. Persist local dispatch state/ref immediately (known success, avoids re-downloading entire dispatched_history)
      safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(dispatchedKeysRef.current));
      safeLocalStorage.setItem("concessions_dispatch_dates", JSON.stringify(dispatchDatesRef.current));
      safeLocalStorage.setItem("concessions_dispatch_by", JSON.stringify(dispatchByRef.current));
      safeLocalStorage.setItem("concessions_unsent_keys", JSON.stringify(unsentKeysRef.current));

      handleReplacementSuccessCleanup(targetRecord);

      return true;
    } catch (err: any) {
      const errMsg = err?.message || 'Unknown database error';
      console.error("❌ [Supabase Dispatch Exception]:", err);
      combinedKeys.forEach(k => { recentDispatchedKeysRef.current.delete(k); });
      rollbackState();
      setCloudSyncError(errMsg);
      showToast(`Dispatch Exception: ${errMsg}`, "error");
      return false;
    }
  }, [currentUserName, showToast]);

  // 🔥 UNMARK DISPATCH HANDLER: Removes from Supabase and updates state
  const unmarkAsDispatched = useCallback(async (vrm?: string, email?: string, record?: CsvPermitRecord): Promise<boolean> => {
    lastUserActionTimestampRef.current = Date.now();
    
    const currentDb = databaseRef.current || [];
    const targetRecord: CsvPermitRecord | undefined = record || (vrm ? currentDb.find(r => r.vrm && r.vrm.toUpperCase().replace(/\s+/g, "") === vrm.toUpperCase().replace(/\s+/g, "")) : undefined) || (vrm ? { vrm, email } : undefined);
    if (!targetRecord) {
      const errMsg = "Record not found. Cannot unmark as dispatched.";
      console.error("❌", errMsg);
      showToast(`${errMsg}`, "error");
      return false;
    }

    const pk = getRecordPrimaryKey(targetRecord);
    const allKeys = getRecordKeys(targetRecord);
    const combinedKeys = Array.from(new Set([pk, ...allKeys].filter(Boolean)));

    const applyLocalUnsend = () => {
      // Clear recent-send protection and discard stale in-flight refreshes on explicit Unsend
      combinedKeys.forEach(k => { recentDispatchedKeysRef.current.delete(k); });
      refreshRequestIdRef.current += 1;

      const nextDispatched = (dispatchedKeysRef.current || []).filter(k => !combinedKeys.includes(k));
      dispatchedKeysRef.current = nextDispatched;
      setDispatchedKeys(nextDispatched);
      safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(nextDispatched));

      const nextDates = { ...(dispatchDatesRef.current || {}) };
      combinedKeys.forEach(k => { delete nextDates[k]; });
      dispatchDatesRef.current = nextDates;
      setDispatchDates(nextDates);
      safeLocalStorage.setItem("concessions_dispatch_dates", JSON.stringify(nextDates));

      const nextBy = { ...(dispatchByRef.current || {}) };
      combinedKeys.forEach(k => { delete nextBy[k]; });
      dispatchByRef.current = nextBy;
      setDispatchBy(nextBy);
      safeLocalStorage.setItem("concessions_dispatch_by", JSON.stringify(nextBy));

      // Update the ref BEFORE scheduling React state so a background refresh
      // that starts immediately after Unsend can never miss the override.
      const nextUnsentKeys = Array.from(new Set([...(unsentKeysRef.current || []), ...combinedKeys]));
      unsentKeysRef.current = nextUnsentKeys;
      setUnsentKeys(nextUnsentKeys);
      safeLocalStorage.setItem("concessions_unsent_keys", JSON.stringify(nextUnsentKeys));
    };

    // If in Offline Local Storage mode, update state and storage directly
    if (storageModeRef.current === "offline") {
      applyLocalUnsend();
      console.log("💾 [Offline Storage] Record unmarked as dispatched locally");
      return true;
    }

    // 1. Remove from Supabase FIRST — change local status only after save succeeds
    try {
      const result = await unmarkRecordAsDispatched(targetRecord);
      if (!result.success) {
        const errMsg = result.error || 'Failed to remove dispatch status.';
        console.error("❌ [Supabase Unmark Error]:", errMsg);
        setCloudSyncError(errMsg);
        showToast(`Database Error: ${errMsg}`, "error");
        return false;
      }

      applyLocalUnsend();
      console.log("✅ [Supabase Unmark Success] Record unmarked as dispatched");
      return true;
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to remove dispatch status.';
      console.error("❌ [Supabase Unmark Exception]:", err);
      setCloudSyncError(errMsg);
      showToast(`Database Error: ${errMsg}`, "error");
      return false;
    }
  }, [showToast]);

  const clearDispatchedHistory = async () => {
    if (isSupabaseConfigured()) {
      const clearedOk = await clearSupabaseDispatches();
      if (!clearedOk) {
        const errMsg = "Failed to clear dispatch history in Supabase.";
        console.error("❌", errMsg);
        setCloudSyncError(errMsg);
        showToast(`Database Error: ${errMsg}`, "error");
        return;
      }
    }
    dispatchedKeysRef.current = [];
    unsentKeysRef.current = [];
    dispatchDatesRef.current = {};
    dispatchByRef.current = {};

    setDispatchedKeys([]);
    setUnsentKeys([]);
    setDispatchDates({});
    setDispatchBy({});

    safeLocalStorage.removeItem("concessions_dispatched_keys");
    safeLocalStorage.removeItem("concessions_dispatch_dates");
    safeLocalStorage.removeItem("concessions_dispatch_by");
    safeLocalStorage.removeItem("concessions_unsent_keys");
  };

  useEffect(() => {
    safeLocalStorage.setItem("concessions_permit_data", JSON.stringify(formData));
  }, [formData]);

  const initialSupabaseSyncDone = useRef(false);

  const [isSupabaseActive, setIsSupabaseActive] = useState<boolean>(() => isSupabaseConfigured());
  // ⭐ FIX: Restore default filter to "This Week" ('7days')
  const [dateRangeFilter, setDateRangeFilter] = useState<'7days' | '30days' | 'all'>('7days');
  const dateRangeFilterRef = useRef(dateRangeFilter);
  useEffect(() => {
    dateRangeFilterRef.current = dateRangeFilter;
  }, [dateRangeFilter]);

  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [hasFullHistoryLoaded, setHasFullHistoryLoaded] = useState(false);
  const [totalRecordsCount, setTotalRecordsCount] = useState<number>(0);

  const lastUserActionTimestampRef = useRef<number>(0);
  const isSilentRefetchRef = useRef<boolean>(false);

  // ⚡ Lightweight helper: Refreshes ONLY dispatched keys from Supabase without refetching permits or vouchers
  const refreshDispatchedKeysOnly = async () => {
    if (!isSupabaseConfigured() || !authSessionRef.current) return;
    try {
      const wasDispatchLoaded = dispatchHistoryLoadedRef.current;
      const dbDispatchedData = await fetchDispatchedFromSupabase();
      if (dbDispatchedData && dbDispatchedData.dispatchedKeys) {
        const isCorrupted = (k: string) => {
          if (!k || !k.trim()) return true;
          const clean = k.trim();
          if (/^\d{8}$/.test(clean)) return true;
          if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return true;
          if (clean.toUpperCase() === 'UNDEFINED' || clean.toUpperCase() === 'NULL') return true;
          return false;
        };

        const currentUnsent = new Set(unsentKeysRef.current || []);
        const validKeys = dbDispatchedData.dispatchedKeys
          .filter(k => !isCorrupted(k))
          .filter(k => !currentUnsent.has(k));
        const filteredDates = Object.fromEntries(
          Object.entries(dbDispatchedData.dispatchDates || {}).filter(([k]) => !currentUnsent.has(k))
        );
        const filteredDispatchBy = Object.fromEntries(
          Object.entries(dbDispatchedData.dispatchBy || {}).filter(([k]) => !currentUnsent.has(k))
        );

        const isDispatchedEqual = areStringSetsEqual(dispatchedKeysRef.current, validKeys);
        if (!isDispatchedEqual) {
          dispatchedKeysRef.current = validKeys;
          setDispatchedKeys(validKeys);
          safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(validKeys));
        }
        updateDispatchHistoryLoaded(true);

        if ((!wasDispatchLoaded || !isDispatchedEqual) && databaseRef.current.length > 0) {
          const reconciled = autoCancelDuplicates(databaseRef.current, {
            dispatchedKeys: validKeys,
            unsentKeys: unsentKeysRef.current,
            dispatchHistoryLoaded: true
          });
          databaseRef.current = reconciled;
          setDatabase(reconciled);
          safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(reconciled));
        }

        const isDatesEqual = areRecordStringMapsEqual(dispatchDatesRef.current, filteredDates);
        if (!isDatesEqual) {
          dispatchDatesRef.current = filteredDates;
          setDispatchDates(filteredDates);
          safeLocalStorage.setItem("concessions_dispatch_dates", JSON.stringify(filteredDates));
        }

        const isByEqual = areRecordStringMapsEqual(dispatchByRef.current, filteredDispatchBy);
        if (!isByEqual) {
          dispatchByRef.current = filteredDispatchBy;
          setDispatchBy(filteredDispatchBy);
          safeLocalStorage.setItem("concessions_dispatch_by", JSON.stringify(filteredDispatchBy));
        }
      } else {
        updateDispatchHistoryLoaded(false);
        const errMsg = "Failed to refresh dispatched status from Supabase.";
        console.error(errMsg);
        setCloudSyncError(errMsg);
      }
    } catch (err: any) {
      updateDispatchHistoryLoaded(false);
      console.error("Dispatched keys background sync error:", err);
      setCloudSyncError(err?.message || "Dispatched status background sync failed.");
    }
  };

  // 🔥 FIX: refreshDatabase - loads dispatched keys from Supabase without stale state closures
  const refreshDatabase = useCallback(async (overrideFilter?: '7days' | '30days' | 'all', silent: boolean = false, queueIfBusy: boolean = true): Promise<boolean> => {
    // If in Offline Local Storage mode, do NOT perform network calls
    if (storageModeRef.current === "offline") {
      const localDbStr = safeLocalStorage.getItem("concessions_permit_db");
      const localVouchersStr = safeLocalStorage.getItem("concessions_vouchers_db");
      const localDispatchedStr = safeLocalStorage.getItem("concessions_dispatched_keys");
      const localDatesStr = safeLocalStorage.getItem("concessions_dispatch_dates");
      const localByStr = safeLocalStorage.getItem("concessions_dispatch_by");

      let nextOfflineDispatched = dispatchedKeysRef.current;
      if (localDispatchedStr) {
        try {
          const parsed = JSON.parse(localDispatchedStr);
          if (Array.isArray(parsed)) {
            nextOfflineDispatched = parsed;
            if (!areStringSetsEqual(dispatchedKeysRef.current, parsed)) {
              dispatchedKeysRef.current = parsed;
              setDispatchedKeys(parsed);
            }
          }
        } catch (e) {
          console.warn("Failed to parse cached offline dispatched keys:", e);
        }
      }
      updateDispatchHistoryLoaded(true);

      if (localDbStr && localDbStr !== lastOfflineDbRawRef.current) {
        try {
          const parsed = JSON.parse(localDbStr);
          const reconciled = Array.isArray(parsed)
            ? autoCancelDuplicates(parsed, {
                dispatchedKeys: nextOfflineDispatched,
                unsentKeys: unsentKeysRef.current,
                dispatchHistoryLoaded: true
              })
            : [];
          databaseRef.current = reconciled;
          setDatabase(reconciled);
          setTotalRecordsCount(reconciled.length);
          lastOfflineDbRawRef.current = localDbStr;
        } catch (e) {
          console.warn("Failed to parse cached offline permit database:", e);
        }
      }
      if (localVouchersStr) {
        try {
          const parsed = JSON.parse(localVouchersStr);
          const normalized = normalizeVouchersList(parsed);
          const currentVouchers = vouchersDatabaseRef.current || [];
          const isVouchersIdentical = currentVouchers.length === normalized.length && currentVouchers.every((v, idx) => {
            const target = normalized[idx];
            return target && v.code === target.code && v.vrm === target.vrm && v.validFrom === target.validFrom && v.validTo === target.validTo && v.isUsed === target.isUsed && v.status === target.status;
          });
          if (!isVouchersIdentical) {
            vouchersDatabaseRef.current = normalized;
            setVouchersDatabase(normalized);
          }
        } catch (e) {
          console.warn("Failed to parse cached offline vouchers database:", e);
        }
      }
      if (localDatesStr) {
        try {
          const parsed = JSON.parse(localDatesStr);
          if (parsed && typeof parsed === "object" && !areRecordStringMapsEqual(dispatchDatesRef.current, parsed)) {
            dispatchDatesRef.current = parsed;
            setDispatchDates(parsed);
          }
        } catch (e) {
          console.warn("Failed to parse cached offline dispatch dates:", e);
        }
      }
      if (localByStr) {
        try {
          const parsed = JSON.parse(localByStr);
          if (parsed && typeof parsed === "object" && !areRecordStringMapsEqual(dispatchByRef.current, parsed)) {
            dispatchByRef.current = parsed;
            setDispatchBy(parsed);
          }
        } catch (e) {
          console.warn("Failed to parse cached offline dispatch-by map:", e);
        }
      }
      return true;
    }

    if (!isSupabaseConfigured() || !authSessionRef.current) return false;

    if (refreshInFlightRef.current) {
      if (queueIfBusy) {
        refreshPendingRef.current = true;
      }
      return true;
    }
    refreshInFlightRef.current = true;
    const reqId = ++refreshRequestIdRef.current;

    if (!silent) {
      setIsLoadingHistory(true);
    }
    isSilentRefetchRef.current = silent;

    try {
      // Background polling is bounded to 90 days to cover duplicate-VRM checking,
      // backdated concession windows, and monthly reconciliation with optimal performance.
      const [dbPermits, dbVouchers, dbDispatchedData] = await Promise.all([
        fetchPermitsFromSupabase({ daysLimit: 90 }),
        fetchVouchersFromSupabase(),
        fetchDispatchedFromSupabase()
      ]);

      if (reqId !== refreshRequestIdRef.current || (isSupabaseConfigured() && !authSessionRef.current)) return true;

      // 🔥 FIX: Update dispatched keys FIRST from Supabase (Source of Truth) BEFORE evaluating backdate rules
      const wasDispatchLoaded = dispatchHistoryLoadedRef.current;
      let nextDispatchedKeys = dispatchedKeysRef.current;
      let isDispatchedEqual = true;
      let nextDispatchHistoryLoaded = false;

      if (dbDispatchedData && dbDispatchedData.dispatchedKeys) {
        const isCorrupted = (k: string) => {
          if (!k || !k.trim()) return true;
          const clean = k.trim();
          if (/^\d{8}$/.test(clean)) return true;
          if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return true;
          if (clean.toUpperCase() === 'UNDEFINED' || clean.toUpperCase() === 'NULL') return true;
          return false;
        };

        const currentUnsent = new Set<string>(unsentKeysRef.current || []);
        const validKeys = dbDispatchedData.dispatchedKeys
          .filter(k => !isCorrupted(k))
          .filter(k => !currentUnsent.has(k));

        // Never let a background read undo an explicit Unsend action.
        // Supabase can briefly return a stale row after the delete, so the
        // local unsent override always wins until the user sends again.
        const filteredDates = Object.fromEntries(
          Object.entries(dbDispatchedData.dispatchDates || {}).filter(([k]) => !currentUnsent.has(k))
        );
        const filteredDispatchBy = Object.fromEntries(
          Object.entries(dbDispatchedData.dispatchBy || {}).filter(([k]) => !currentUnsent.has(k))
        );

        const mergedDispatch = mergeDispatchedSnapshotWithRecentKeys({
          snapshotKeys: validKeys,
          snapshotDates: filteredDates,
          snapshotBy: filteredDispatchBy,
          unsentKeys: currentUnsent,
          recentDispatchedAtByKey: recentDispatchedKeysRef.current,
          localDates: dispatchDatesRef.current,
          localBy: dispatchByRef.current
        });

        nextDispatchedKeys = mergedDispatch.dispatchedKeys;
        isDispatchedEqual = areStringSetsEqual(dispatchedKeysRef.current, mergedDispatch.dispatchedKeys);
        if (!isDispatchedEqual) {
          dispatchedKeysRef.current = mergedDispatch.dispatchedKeys;
          setDispatchedKeys(mergedDispatch.dispatchedKeys);
          safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(mergedDispatch.dispatchedKeys));
        }

        nextDispatchHistoryLoaded = true;
        updateDispatchHistoryLoaded(true);

        const isDatesEqual = areRecordStringMapsEqual(dispatchDatesRef.current, mergedDispatch.dispatchDates);
        if (!isDatesEqual) {
          dispatchDatesRef.current = mergedDispatch.dispatchDates;
          setDispatchDates(mergedDispatch.dispatchDates);
          safeLocalStorage.setItem("concessions_dispatch_dates", JSON.stringify(mergedDispatch.dispatchDates));
        }

        const isByEqual = areRecordStringMapsEqual(dispatchByRef.current, mergedDispatch.dispatchBy);
        if (!isByEqual) {
          dispatchByRef.current = mergedDispatch.dispatchBy;
          setDispatchBy(mergedDispatch.dispatchBy);
          safeLocalStorage.setItem("concessions_dispatch_by", JSON.stringify(mergedDispatch.dispatchBy));
        }
      } else {
        nextDispatchHistoryLoaded = false;
        updateDispatchHistoryLoaded(false);
      }

      const dispatchStateChanged = !isDispatchedEqual || wasDispatchLoaded !== nextDispatchHistoryLoaded;
      const syncedReplacementSentMap = dbDispatchedData?.replacementSentAtByKey || {};
      const hydratedDbPermits = dbPermits
        ? mergeReplacementTimestampsIntoPermits(dbPermits, syncedReplacementSentMap)
        : null;

      const hasRecentLocalAction = Date.now() - lastUserActionTimestampRef.current < 5000;
      if (hydratedDbPermits || Object.keys(syncedReplacementSentMap).length > 0) {
        const nextEmailTracking = mergeSyncedReplacementEmailTracking(
          emailTrackingRef.current || {},
          hydratedDbPermits || databaseRef.current || [],
          syncedReplacementSentMap,
          nextDispatchHistoryLoaded && !hasRecentLocalAction
        );
        if (nextEmailTracking !== emailTrackingRef.current) {
          emailTrackingRef.current = nextEmailTracking;
          setEmailTracking(nextEmailTracking);
          safeLocalStorage.setItem("concessions_email_tracking", JSON.stringify(nextEmailTracking));
        }
      }

      if (hydratedDbPermits) {
        const currentDb = databaseRef.current;
        const hasLocalMutationSinceLastSync = lastUserActionTimestampRef.current > lastSyncedActionTsRef.current;
        const isIdentical =
          !hasLocalMutationSinceLastSync &&
          currentDb.length > 0 &&
          areSupabasePermitSnapshotsEqual(lastSyncedPermitsRef.current, hydratedDbPermits);

        if (!isIdentical || dispatchStateChanged) {
          let mergedPermits: CsvPermitRecord[];
          if (!isIdentical) {
            // O(1) indexed Map merge: preserve any local records older than 90 days
            const currentDbMap = new Map<string, CsvPermitRecord>();
            for (const rec of currentDb) {
              const key = getNormalizedPermitKey(rec);
              if (key) currentDbMap.set(key, rec);
            }

            const mergedMap = new Map<string, CsvPermitRecord>(currentDbMap);

            for (const dbRec of hydratedDbPermits) {
              const key = getNormalizedPermitKey(dbRec);
              const localMatch = key ? currentDbMap.get(key) : undefined;
              const resolvedReplacementSentAt = (nextDispatchHistoryLoaded && !hasRecentLocalAction)
                ? dbRec.replacementSentAt
                : pickLatestIsoTimestamp(dbRec.replacementSentAt, localMatch?.replacementSentAt);
              const resolvedNoEmailResolvedAt = (hasRecentLocalAction && localMatch)
                ? localMatch.noEmailResolvedAt
                : dbRec.noEmailResolvedAt;
              const preservedDispatchedAt = dbRec.dispatchedAt || localMatch?.dispatchedAt;
              const preservedManualEditedAt = localMatch?.manualEditedAt || dbRec.manualEditedAt;
              const preservedEditedFields = (localMatch?.editedFields?.length || dbRec.editedFields?.length)
                ? Array.from(new Set([...(dbRec.editedFields || []), ...(localMatch?.editedFields || [])]))
                : undefined;
              const preservedRequesterEmail = localMatch?.requesterEmail || dbRec.requesterEmail;
              const preservedRequesterName = localMatch?.requesterName || dbRec.requesterName;
              const localRepClean = cleanVoucherCodeValue(String(localMatch?.replacementCode || "")).toUpperCase();
              const dbVoucherClean = cleanVoucherCodeValue(String(dbRec.voucherCode || "")).toUpperCase();
              const dbRepClean = cleanVoucherCodeValue(String(dbRec.replacementCode || "")).toUpperCase();
              const isLocalRepAlreadyPromoted = Boolean(
                localRepClean && dbVoucherClean && localRepClean === dbVoucherClean
              );
              const isDbRepAlreadySent = Boolean(
                resolvedReplacementSentAt &&
                !dbRepClean &&
                (!localMatch?.replacementSentAt || resolvedReplacementSentAt !== localMatch.replacementSentAt)
              );
              const shouldPreserveLocalReplacement = Boolean(
                localRepClean &&
                localRepClean !== "-" &&
                localRepClean !== "CANCELLED" &&
                localRepClean !== "BLOCKED" &&
                !isLocalRepAlreadyPromoted &&
                !isDbRepAlreadySent &&
                (Boolean(dbRepClean && dbRepClean === localRepClean) || hasRecentLocalAction)
              );

              if (shouldPreserveLocalReplacement && localMatch?.replacementCode) {
                mergedMap.set(key || String(dbRec.id), {
                  ...dbRec,
                  replacementCode: localMatch.replacementCode,
                  originalVoucherCode: localMatch.originalVoucherCode,
                  replacementSentAt: resolvedReplacementSentAt,
                  noEmailResolvedAt: resolvedNoEmailResolvedAt,
                  dispatchedAt: preservedDispatchedAt,
                  ...(preservedManualEditedAt ? { manualEditedAt: preservedManualEditedAt } : {}),
                  ...(preservedEditedFields ? { editedFields: preservedEditedFields } : {}),
                  ...(preservedRequesterEmail ? { requesterEmail: preservedRequesterEmail } : {}),
                  ...(preservedRequesterName ? { requesterName: preservedRequesterName } : {}),
                  isResend: true,
                  emailType: "RESEND_CONCESSION",
                  emailTemplate: "replacement"
                });
              } else {
                mergedMap.set(key || String(dbRec.id), {
                  ...dbRec,
                  ...(resolvedReplacementSentAt ? { replacementSentAt: resolvedReplacementSentAt } : {}),
                  ...(resolvedNoEmailResolvedAt ? { noEmailResolvedAt: resolvedNoEmailResolvedAt } : { noEmailResolvedAt: undefined }),
                  ...(preservedDispatchedAt ? { dispatchedAt: preservedDispatchedAt } : {}),
                  ...(preservedManualEditedAt ? { manualEditedAt: preservedManualEditedAt } : {}),
                  ...(preservedEditedFields ? { editedFields: preservedEditedFields } : {}),
                  ...(preservedRequesterEmail ? { requesterEmail: preservedRequesterEmail } : {}),
                  ...(preservedRequesterName ? { requesterName: preservedRequesterName } : {})
                });
              }
            }

            mergedPermits = Array.from(mergedMap.values());
          } else {
            mergedPermits = currentDb;
          }

          const reconciled = autoCancelDuplicates(mergedPermits, {
            dispatchedKeys: nextDispatchedKeys,
            unsentKeys: unsentKeysRef.current,
            dispatchHistoryLoaded: nextDispatchHistoryLoaded
          });
          if (!areReconciledPermitsEquivalent(currentDb, reconciled)) {
            databaseRef.current = reconciled;
            setDatabase(reconciled);
            safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(reconciled));
          }
        }
        lastSyncedPermitsRef.current = hydratedDbPermits;
        lastSyncedActionTsRef.current = lastUserActionTimestampRef.current;

        // ⭐ CRITICAL: Always synchronize active permit formData with authoritative database state
        const currentPermits = databaseRef.current;
        if (currentPermits && currentPermits.length > 0) {
          setFormData(prev => {
            const matched = currentPermits.find(r => isRecordMatch(r, prev));
            if (!matched) return prev;

            const cleanVrmMatched = (matched.vrm ? matched.vrm.toUpperCase() : "");
            const cleanNameMatched = (matched.driverName ? toTitleCase(matched.driverName) : "");
            const cleanWardMatched = (matched.ward ? toTitleCase(matched.ward) : "");
            const cleanSiteMatched = (matched.hospital || "");
            const cleanDateMatched = (matched.validFrom || matched.dateRequired || "");
            const cleanPhoneMatched = formatPhoneNumber(matched.phone || "");
            const cleanEmailMatched = (matched.email || "").toLowerCase();

            const hasRep = Boolean(matched.replacementCode || (hasRecentLocalAction && prev.replacementCode));
            const repCode = matched.replacementCode || (hasRecentLocalAction ? prev.replacementCode : undefined);
            const vCode = hasRep ? repCode : (matched.voucherCode || prev.voucherCodesText || "-");

            if (
              prev.vrm === cleanVrmMatched &&
              prev.name === cleanNameMatched &&
              prev.site === cleanSiteMatched &&
              prev.ward === cleanWardMatched &&
              prev.validFrom === cleanDateMatched &&
              prev.phone === cleanPhoneMatched &&
              prev.email === cleanEmailMatched &&
              prev.voucherCodesText === vCode &&
              prev.replacementCode === repCode &&
              prev.status === (matched.status || prev.status) &&
              prev.validTo === (matched.validTo || matched.dateExpiry || prev.validTo)
            ) {
              return prev;
            }

            return {
              ...prev,
              id: matched.id || prev.id,
              formId: matched.formId || prev.formId,
              site: cleanSiteMatched || prev.site,
              name: cleanNameMatched || prev.name,
              vrm: cleanVrmMatched || prev.vrm,
              ward: cleanWardMatched || prev.ward,
              validFrom: cleanDateMatched || prev.validFrom,
              validTo: matched.validTo || matched.dateExpiry || prev.validTo,
              phone: cleanPhoneMatched || prev.phone,
              email: cleanEmailMatched || prev.email,
              voucherCodesText: vCode,
              replacementCode: repCode,
              ...(hasRep ? {} : { isResend: false, emailType: "SEND_CONCESSION" as const, emailTemplate: "new" as const }),
              status: matched.status || prev.status,
              startTime: matched.startTime || prev.startTime,
              completionTime: matched.completionTime || prev.completionTime,
              createdAt: matched.createdAt || prev.createdAt
            };
          });
        }

        const countFromDb = (hydratedDbPermits as { totalCount?: number }).totalCount;
        const nextTotal = (typeof countFromDb === 'number' && countFromDb > 0) ? countFromDb : databaseRef.current.length;
        setTotalRecordsCount(prev => prev === nextTotal ? prev : nextTotal);
        setHasFullHistoryLoaded(prev => prev ? false : prev);
      } else if ((dispatchStateChanged || Object.keys(syncedReplacementSentMap).length > 0) && databaseRef.current.length > 0 && nextDispatchHistoryLoaded) {
        const hydratedCurrent = mergeReplacementTimestampsIntoPermits(databaseRef.current, syncedReplacementSentMap);
        const reconciled = autoCancelDuplicates(hydratedCurrent, {
          dispatchedKeys: nextDispatchedKeys,
          unsentKeys: unsentKeysRef.current,
          dispatchHistoryLoaded: true
        });
        databaseRef.current = reconciled;
        setDatabase(reconciled);
        safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(reconciled));
      }

      if (dbVouchers) {
        const currentVouchersDb = vouchersDatabaseRef.current || [];
        const isVouchersIdentical = currentVouchersDb.length === dbVouchers.length && currentVouchersDb.every((v, idx) => {
          const target = dbVouchers[idx];
          return target && v.code === target.code && v.vrm === target.vrm && v.validFrom === target.validFrom && v.validTo === target.validTo && v.isUsed === target.isUsed && v.status === target.status;
        });
        if (!isVouchersIdentical) {
          vouchersDatabaseRef.current = dbVouchers;
          setVouchersDatabase(dbVouchers);
          safeLocalStorage.setItem("concessions_vouchers_db", JSON.stringify(dbVouchers));
        }
      }

      if (dbPermits === null || dbVouchers === null || dbDispatchedData === null) {
        const failedParts = [
          dbPermits === null && "permits",
          dbVouchers === null && "vouchers",
          dbDispatchedData === null && "dispatched history"
        ].filter(Boolean).join(", ");
        const errMsg = `Failed to load ${failedParts} from Supabase.`;
        console.error(errMsg);
        setCloudSyncError(errMsg);
        return false;
      }

      setCloudSyncError(null);
      return true;
    } catch (err: any) {
      updateDispatchHistoryLoaded(false);
      console.error("Real-time database fetch error:", err);
      if (!isSupabaseConfigured() || authSessionRef.current) {
        setCloudSyncError(err?.message || "Failed to synchronize database with Supabase.");
      }
      return false;
    } finally {
      refreshInFlightRef.current = false;
      lastRefreshCompletedAtRef.current = Date.now();
      if (!silent && !isUnmountedRef.current) {
        setIsLoadingHistory(false);
      }
      if (refreshPendingRef.current && !isUnmountedRef.current && (!isSupabaseConfigured() || Boolean(authSessionRef.current))) {
        refreshPendingRef.current = false;
        if (pendingRefreshTimerRef.current) {
          clearTimeout(pendingRefreshTimerRef.current);
        }
        pendingRefreshTimerRef.current = setTimeout(() => {
          if (!isUnmountedRef.current && (!isSupabaseConfigured() || Boolean(authSessionRef.current))) {
            refreshDatabaseRef.current?.(overrideFilter, true, false);
          }
        }, 400);
      }
    }
  }, []);
  refreshDatabaseRef.current = refreshDatabase;

  // 🔥 Manual Sync Handler for Cloud Mode
  const handleManualSync = useCallback(async () => {
    if (storageModeRef.current !== "cloud") return;
    setIsSyncing(true);
    try {
      const ok = await refreshDatabase(undefined, false);
      if (ok) {
        showToast("Database successfully synced with Supabase cloud!", "success");
      } else {
        showToast("Sync failed: Could not retrieve latest data from Supabase.", "error");
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Network error';
      setCloudSyncError(errMsg);
      showToast(`Sync failed: ${errMsg}`, "error");
    } finally {
      setIsSyncing(false);
    }
  }, [refreshDatabase, showToast]);

  // 🔥 Toggle Storage Mode (Cloud <-> Offline) with automatic sync on reconnect
  const handleToggleStorageMode = useCallback(async () => {
    if (storageModeRef.current === "cloud") {
      // Switching from Cloud to Offline
      setStorageMode("offline");
      storageModeRef.current = "offline";
      updateDispatchHistoryLoaded(true);
      setCloudSyncError(null);
      safeLocalStorage.setItem("app_storage_mode", "offline");
      
      // Save current in-memory state to localStorage for offline access
      if (databaseRef.current && databaseRef.current.length > 0) {
        safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(databaseRef.current));
      }
      if (vouchersDatabaseRef.current && vouchersDatabaseRef.current.length > 0) {
        safeLocalStorage.setItem("concessions_vouchers_db", JSON.stringify(vouchersDatabaseRef.current));
      }
      if (dispatchedKeysRef.current && dispatchedKeysRef.current.length > 0) {
        safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(dispatchedKeysRef.current));
      }
      if (dispatchDatesRef.current && Object.keys(dispatchDatesRef.current).length > 0) {
        safeLocalStorage.setItem("concessions_dispatch_dates", JSON.stringify(dispatchDatesRef.current));
      }
      if (dispatchByRef.current && Object.keys(dispatchByRef.current).length > 0) {
        safeLocalStorage.setItem("concessions_dispatch_by", JSON.stringify(dispatchByRef.current));
      }

      showToast("Switched to Offline Local Storage mode. Background sync paused.", "info");
    } else {
      // Switching from Offline back to Supabase Cloud -> Trigger Auto-Re-Sync
      setStorageMode("cloud");
      storageModeRef.current = "cloud";
      updateDispatchHistoryLoaded(!isSupabaseConfigured());
      safeLocalStorage.setItem("app_storage_mode", "cloud");
      setIsSyncing(true);
      showToast("Reconnected to Cloud. Synchronizing local records to Supabase...", "info");

      try {
        const localPermitsStr = safeLocalStorage.getItem("concessions_permit_db");
        const localVouchersStr = safeLocalStorage.getItem("concessions_vouchers_db");
        const localDispatchedStr = safeLocalStorage.getItem("concessions_dispatched_keys");
        const localDatesStr = safeLocalStorage.getItem("concessions_dispatch_dates");
        const localByStr = safeLocalStorage.getItem("concessions_dispatch_by");

        let localPermits: CsvPermitRecord[] = [];
        let localVouchers: ParsedVoucherData[] = [];
        let localDispatchedKeys: string[] = [];
        let localDates: Record<string, string> = {};
        let localBy: Record<string, string> = {};

        try { if (localPermitsStr) localPermits = JSON.parse(localPermitsStr); } catch (e) { console.warn("Failed to parse offline permits during cloud re-sync:", e); }
        try { if (localVouchersStr) localVouchers = JSON.parse(localVouchersStr); } catch (e) { console.warn("Failed to parse offline vouchers during cloud re-sync:", e); }
        try { if (localDispatchedStr) localDispatchedKeys = JSON.parse(localDispatchedStr); } catch (e) { console.warn("Failed to parse offline dispatched keys during cloud re-sync:", e); }
        try { if (localDatesStr) localDates = JSON.parse(localDatesStr); } catch (e) { console.warn("Failed to parse offline dispatch dates during cloud re-sync:", e); }
        try { if (localByStr) localBy = JSON.parse(localByStr); } catch (e) { console.warn("Failed to parse offline dispatch-by map during cloud re-sync:", e); }

        // 1. Bulk sync local permits to Supabase if any exist, but NEVER overwrite newer cloud records with stale offline records
        if (localPermits.length > 0) {
          const existingCloudPermits = await fetchPermitsFromSupabase({ daysLimit: 365 });
          if (existingCloudPermits === null) {
            throw new Error("Could not verify existing cloud permits before re-sync.");
          }
          const existingCloudKeys = new Set(
            existingCloudPermits.map(r => getNormalizedPermitKey(r)).filter(Boolean)
          );

          const brandNewLocalPermits = localPermits.filter(r => {
            const key = getNormalizedPermitKey(r);
            return key && !existingCloudKeys.has(key);
          });

          if (brandNewLocalPermits.length > 0) {
            const permitsOk = await syncPermitsToSupabase(brandNewLocalPermits, false);
            if (!permitsOk) {
              throw new Error("Failed to sync offline permits to Supabase.");
            }
          }
        }

        // 2. Bulk sync local vouchers to Supabase if any exist
        if (localVouchers.length > 0) {
          const vouchersOk = await syncVouchersToSupabase(localVouchers, false);
          if (!vouchersOk) {
            throw new Error("Failed to sync offline vouchers to Supabase.");
          }
        }

        // 3. Bulk sync local dispatched keys and replacement-sent timestamps to Supabase
        const itemsToSync: Array<{ key: string; date?: string; by?: string; vrm?: string; email?: string }> = localDispatchedKeys.map(k => ({
          key: k,
          date: localDates[k] || getTodayISO(),
          by: localBy[k] || currentUserName || 'System User'
        }));
        for (const rec of localPermits) {
          if (rec?.replacementSentAt) {
            const repKey = getReplacementSentDispatchKey(getNormalizedPermitKey(rec) || getRecordPrimaryKey(rec));
            if (repKey) {
              itemsToSync.push({
                key: repKey,
                date: rec.replacementSentAt,
                by: currentUserName || 'System User',
                vrm: rec.vrm,
                email: rec.email
              });
            }
          }
        }
        if (itemsToSync.length > 0) {
          const dispatchedOk = await bulkSyncDispatchedToSupabase(itemsToSync);
          if (!dispatchedOk) {
            throw new Error("Failed to sync offline dispatched history to Supabase.");
          }
        }

        // 4. Refresh full state from cloud
        const refreshedOk = await refreshDatabase(undefined, false);
        if (!refreshedOk) {
          throw new Error("Could not refresh authoritative state from Supabase.");
        }
        showToast("Auto-sync complete! All offline records updated to Supabase Cloud.", "success");
      } catch (syncErr: any) {
        console.error("Auto-re-sync error:", syncErr);
        if (isVoucherCodeConflictError(syncErr)) {
          setCloudSyncError(syncErr.message);
          showToast(syncErr.message, "warning");
          await refreshDatabase(undefined, false);
        } else {
          const errMsg = syncErr?.message || 'Could not sync all records';
          setCloudSyncError(errMsg);
          showToast(`Auto-sync failed: ${errMsg}`, "error");
        }
      } finally {
        setIsSyncing(false);
      }
    }
  }, [currentUserName, refreshDatabase, showToast]);

  const handlePurgeCorruptedKeys = useCallback(async (): Promise<boolean> => {
    if (isSupabaseConfigured()) {
      const { count } = await cleanupCorruptedDispatchedKeys();
      console.log(`[Purge Keys] Cleaned ${count} corrupted collision keys`);
    }
    return await refreshDatabase();
  }, [refreshDatabase]);

  const handleCleanDatabase = useCallback(async () => {
    showToast("Cleaning database...", "info");
    try {
      const ok = await handlePurgeCorruptedKeys();
      if (ok) {
        showToast("Database cleaned and synchronized successfully!", "success");
      } else {
        showToast("Database cleanup finished with sync errors.", "error");
      }
    } catch (e: any) {
      console.error("Failed to clean database:", e);
      showToast("Failed to clean database.", "error");
    }
  }, [handlePurgeCorruptedKeys, showToast]);

  const handleDateRangeFilterChange = useCallback((newFilter: '7days' | '30days' | 'all') => {
    setDateRangeFilter(newFilter);
  }, []);

  const handleExportExcel = useCallback(async () => {
    let recordsToExport = databaseRef.current || database;
    if (isSupabaseConfigured() && !hasFullHistoryLoaded) {
      setIsLoadingHistory(true);
      try {
        const allPermits = await fetchPermitsFromSupabase({ daysLimit: null });
        if (allPermits && allPermits.length > 0) {
          const withRequesterFields = preserveRequesterFieldsFromLocal(allPermits, databaseRef.current || []);
          const reconciled = autoCancelDuplicates(withRequesterFields, {
            dispatchedKeys: dispatchedKeysRef.current,
            unsentKeys: unsentKeysRef.current,
            dispatchHistoryLoaded: dispatchHistoryLoadedRef.current
          });
          recordsToExport = reconciled;
          setDatabase(reconciled);
          databaseRef.current = reconciled;
          setHasFullHistoryLoaded(true);
        }
      } catch (err) {
        console.warn("Export full history fetch failed, falling back to current memory database:", err);
      } finally {
        setIsLoadingHistory(false);
      }
    }
    try {
      const enrichedExport = enrichRecordsWithVouchers(
        recordsToExport,
        vouchersDatabaseRef.current || vouchersDatabase,
        customVouchersRef.current || customVouchers,
        formDataRef.current?.todayDate || getTodayISO(),
        dispatchedKeysRef.current,
        unsentKeysRef.current,
        {
          dispatchedKeys: dispatchedKeysRef.current,
          unsentKeys: unsentKeysRef.current,
          dispatchHistoryLoaded: dispatchHistoryLoadedRef.current
        }
      );
      exportToExcel(
        enrichedExport,
        "Concessions_Permits_Export.xlsx",
        customVouchersRef.current || customVouchers,
        formDataRef.current?.todayDate || getTodayISO()
      );
    } catch (e) {
      showToast("Export failed.", "error");
    }
  }, [database, hasFullHistoryLoaded, customVouchers, showToast]);

  useEffect(() => {
    let isCancelled = false;
    let unsubscribe: (() => void) | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;

    if (isSupabaseConfigured() && !isAuthenticated) {
      return;
    }

    const initAndFetch = async () => {
      // If offline mode is active, ensure memory is hydrated and do not connect to Supabase
      if (storageModeRef.current === "offline") {
        updateDispatchHistoryLoaded(true);
        const offlineBackdateOpts: BackdateCheckOptions = {
          dispatchedKeys: dispatchedKeysRef.current,
          unsentKeys: unsentKeysRef.current,
          dispatchHistoryLoaded: true
        };
        if (!databaseRef.current || databaseRef.current.length === 0) {
          const localPermits = safeLocalStorage.getItem("concessions_permit_db");
          if (localPermits) {
            try {
              const parsed = JSON.parse(localPermits);
              const reconciled = Array.isArray(parsed) ? autoCancelDuplicates(parsed, offlineBackdateOpts) : [];
              setDatabase(reconciled);
              databaseRef.current = reconciled;
              setTotalRecordsCount(reconciled.length);
            } catch (e) {
              console.warn("Failed to parse offline permits cache on init:", e);
            }
          } else {
            const demoData = autoCancelDuplicates(parsePermitCsv(INITIAL_DEMO_CSV), offlineBackdateOpts);
            setDatabase(demoData);
            databaseRef.current = demoData;
            setTotalRecordsCount(demoData.length);
          }
        } else {
          setTotalRecordsCount(databaseRef.current.length);
        }
        setIsSupabaseActive(false);
        initialSupabaseSyncDone.current = true;
        return;
      }

      await initSupabaseConfig();
      if (isCancelled) return;
      await hydrateBlocklistFromServer().catch((err) => {
        console.error("Initial blocklist hydration failed:", err);
        return null;
      });
      if (isCancelled) return;

      // One-time startup cleanup: remove only the known voucher codes that are
      // not present in the authoritative uploaded Vouchers.csv.
      if (isSupabaseConfigured()) {
        const { cleared } = await clearInvalidVoucherCodes();
        if (isCancelled) return;
        if (cleared > 0) {
          console.log(`Cleared ${cleared} invalid voucher codes`);
          window.location.reload();
          return;
        }
      }

      const configured = isSupabaseConfigured();
      if (!configured) {
        setIsSupabaseActive(false);
        updateDispatchHistoryLoaded(true);
        initialSupabaseSyncDone.current = true;
        const localBackdateOpts: BackdateCheckOptions = {
          dispatchedKeys: dispatchedKeysRef.current,
          unsentKeys: unsentKeysRef.current,
          dispatchHistoryLoaded: true
        };
        
        // Hydrate permits from LocalStorage only if not already hydrated on mount
        if (!databaseRef.current || databaseRef.current.length === 0) {
          const localPermits = safeLocalStorage.getItem("concessions_permit_db");
          if (localPermits) {
            try {
              const parsed = JSON.parse(localPermits);
              const reconciled = Array.isArray(parsed) ? autoCancelDuplicates(parsed, localBackdateOpts) : [];
              setDatabase(reconciled);
              databaseRef.current = reconciled;
              setTotalRecordsCount(reconciled.length);
            } catch (e) {
              console.warn("Failed to parse cached permits; falling back to initial demo data:", e);
              const demoData = autoCancelDuplicates(parsePermitCsv(INITIAL_DEMO_CSV), localBackdateOpts);
              setDatabase(demoData);
              databaseRef.current = demoData;
              setTotalRecordsCount(demoData.length);
            }
          } else {
            const demoData = autoCancelDuplicates(parsePermitCsv(INITIAL_DEMO_CSV), localBackdateOpts);
            setDatabase(demoData);
            databaseRef.current = demoData;
            setTotalRecordsCount(demoData.length);
          }
        } else {
          setTotalRecordsCount(databaseRef.current.length);
        }

        // Hydrate vouchers from LocalStorage immediately
        const localVouchersStr = safeLocalStorage.getItem("concessions_vouchers_db") || safeLocalStorage.getItem("vouchers") || safeLocalStorage.getItem("activeCodes");
        if (localVouchersStr) {
          try {
            const parsedVouchers = JSON.parse(localVouchersStr);
            if (Array.isArray(parsedVouchers)) {
              const sanitized = parsedVouchers.map((item: any) => ({
                ...item,
                code: item.code || item.VoucherCode || item.Code || "",
                status: item.status || "active",
                isUsed: item.isUsed !== undefined ? item.isUsed : false,
              })).filter((item: any) => item.code);
              setVouchersDatabase(sanitized);
              vouchersDatabaseRef.current = sanitized;
            }
          } catch (e) {
            console.warn("Failed to parse cached vouchers on unconfigured fallback:", e);
          }
        }
        return;
      }

      const conn = await checkSupabaseConnection();
      if (isCancelled) return;
      setIsSupabaseActive(conn.connected);

      let removeFocusListeners: (() => void) | null = null;
      if (conn.connected) {
        cleanupCorruptedDispatchedKeys().catch(e => console.warn("Cleanup key check failed:", e));
        await refreshDatabase(undefined, false);
        if (isCancelled) return;

        unsubscribe = subscribeToSupabaseChanges(() => {
          if (isCancelled || storageModeRef.current !== "cloud") return;
          if (Date.now() - lastUserActionTimestampRef.current < 2500) {
            return;
          }
          refreshDatabase(undefined, true, true);
        });

        // Debounced cross-device refresh when returning to this tab/window (collapses visibilitychange + focus)
        let lastFocusRefreshAt = 0;
        let focusRefreshTimer: ReturnType<typeof setTimeout> | null = null;
        const triggerFocusRefresh = () => {
          if (isCancelled || storageModeRef.current !== "cloud" || !authSessionRef.current) return;
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
          if (focusRefreshTimer) {
            clearTimeout(focusRefreshTimer);
          }
          focusRefreshTimer = setTimeout(() => {
            focusRefreshTimer = null;
            if (isCancelled || storageModeRef.current !== "cloud" || !authSessionRef.current) return;
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            if (refreshInFlightRef.current) return;
            const now = Date.now();
            if (now - lastUserActionTimestampRef.current < 2500) return;
            if (now - lastFocusRefreshAt < 5000) return;
            if (now - lastRefreshCompletedAtRef.current < 5000) return;
            lastFocusRefreshAt = now;
            refreshDatabase(undefined, true, false);
          }, 350);
        };
        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", triggerFocusRefresh);
        }
        if (typeof window !== "undefined") {
          window.addEventListener("focus", triggerFocusRefresh);
        }
        removeFocusListeners = () => {
          if (focusRefreshTimer) {
            clearTimeout(focusRefreshTimer);
            focusRefreshTimer = null;
          }
          if (typeof document !== "undefined") {
            document.removeEventListener("visibilitychange", triggerFocusRefresh);
          }
          if (typeof window !== "undefined") {
            window.removeEventListener("focus", triggerFocusRefresh);
          }
        };

        // Calm safety reconciliation poll (60 seconds when visible) in case Realtime replication is unavailable or idle.
        pollInterval = setInterval(() => {
          if (isCancelled || storageModeRef.current !== "cloud" || document.visibilityState !== "visible") return;
          if (refreshInFlightRef.current) return;
          if (Date.now() - lastRefreshCompletedAtRef.current < 20000) return;
          refreshDatabase(undefined, true, false);
        }, 60000);
      } else {
        updateDispatchHistoryLoaded(false);
        const failedBackdateOpts: BackdateCheckOptions = {
          dispatchedKeys: dispatchedKeysRef.current,
          unsentKeys: unsentKeysRef.current,
          dispatchHistoryLoaded: false
        };
        if (conn.error) {
          setCloudSyncError(`Unable to connect to Supabase: ${conn.error}`);
        }
        if (!databaseRef.current || databaseRef.current.length === 0) {
          const localPermits = safeLocalStorage.getItem("concessions_permit_db");
          if (localPermits) {
            try {
              const parsed = JSON.parse(localPermits);
              const reconciled = Array.isArray(parsed) ? autoCancelDuplicates(parsed, failedBackdateOpts) : [];
              setDatabase(reconciled);
              databaseRef.current = reconciled;
            } catch (e) {
              console.warn("Failed to parse cached permits after failed connection:", e);
              setDatabase(autoCancelDuplicates(parsePermitCsv(INITIAL_DEMO_CSV), failedBackdateOpts));
            }
          } else {
            setDatabase(autoCancelDuplicates(parsePermitCsv(INITIAL_DEMO_CSV), failedBackdateOpts));
          }
        }

        const localVouchersStr = safeLocalStorage.getItem("concessions_vouchers_db") || safeLocalStorage.getItem("vouchers") || safeLocalStorage.getItem("activeCodes");
        if (localVouchersStr) {
          try {
            const parsedVouchers = JSON.parse(localVouchersStr);
            if (Array.isArray(parsedVouchers)) {
              const sanitized = parsedVouchers.map((item: any) => ({
                ...item,
                code: item.code || item.VoucherCode || item.Code || "",
                status: item.status || "active",
                isUsed: item.isUsed !== undefined ? item.isUsed : false,
              })).filter((item: any) => item.code);
              setVouchersDatabase(sanitized);
              vouchersDatabaseRef.current = sanitized;
            }
          } catch (e) {
            console.warn("Failed to parse cached vouchers after failed connection:", e);
          }
        }
      }
      initialSupabaseSyncDone.current = true;
      return removeFocusListeners;
    };

    let cleanupFocusListeners: (() => void) | null = null;
    initAndFetch().then((cleanup) => {
      if (isCancelled) {
        cleanup?.();
      } else {
        cleanupFocusListeners = cleanup || null;
      }
    });

    return () => {
      isCancelled = true;
      if (cleanupFocusListeners) {
        cleanupFocusListeners();
        cleanupFocusListeners = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    };
  }, [storageMode, isAuthenticated]);

  const dispatchedKeysSet = React.useMemo(() => new Set(dispatchedKeys), [dispatchedKeys]);
  const unsentKeysSet = React.useMemo(() => new Set(unsentKeys), [unsentKeys]);

  const enrichedDatabase = React.useMemo(() => {
    return enrichRecordsWithVouchers(
      database,
      vouchersDatabase,
      customVouchers,
      formData.todayDate || getTodayISO(),
      dispatchedKeys,
      unsentKeys,
      { dispatchedKeys: dispatchedKeysSet, unsentKeys: unsentKeysSet, dispatchHistoryLoaded }
    );
  }, [database, vouchersDatabase, customVouchers, formData.todayDate, dispatchedKeys, unsentKeys, dispatchedKeysSet, unsentKeysSet, dispatchHistoryLoaded]);

  const isManualSelectionRef = useRef(false);
  const isUserNavigationRef = useRef(false);

  useEffect(() => {
    if (isManualSelectionRef.current) {
      isManualSelectionRef.current = false;
      isUserNavigationRef.current = false;
      setLastProcessedDate(formData.todayDate || getTodayISO());
      setLastDbLength(enrichedDatabase.length);
      return;
    }

    if (isSilentRefetchRef.current) {
      isSilentRefetchRef.current = false;
      setLastProcessedDate(formData.todayDate || getTodayISO());
      setLastDbLength(enrichedDatabase.length);
      return;
    }

    const activeDateStr = formData.todayDate || getTodayISO();
    if (!activeDateStr || !enrichedDatabase || enrichedDatabase.length === 0) {
      return;
    }

    const dateChanged = activeDateStr !== lastProcessedDate;
    const dbChanged = enrichedDatabase.length !== lastDbLength;
    const userNav = isUserNavigationRef.current;
    isUserNavigationRef.current = false;

    if (dateChanged || dbChanged || userNav) {
      setLastProcessedDate(activeDateStr);
      setLastDbLength(enrichedDatabase.length);

      const matching = getMatchingPermits(enrichedDatabase, activeDateStr);

      if (matching.length > 0) {
        const currentCleanVrm = (formData.vrm || "").toUpperCase().replace(/\s+/g, "");
        const currentCleanName = (formData.name || "").toUpperCase().replace(/\s+/g, "");
        const alreadyMatched = matching.find(r => 
          currentCleanVrm && r.vrm.toUpperCase().replace(/\s+/g, "") === currentCleanVrm &&
          (!currentCleanName || (r.driverName || "").toUpperCase().replace(/\s+/g, "") === currentCleanName)
        );

        if (alreadyMatched && !userNav) {
          return;
        }

        const firstUnsent = matching.find((item) => {
          return !checkIsRecordDispatched(item, item.vrm, item.driverName, item.dateRequired, dispatchedKeys, unsentKeys);
        });

        const targetRecord = firstUnsent || matching[0];

        const fromISO = parseDateToISO(targetRecord.dateRequired) || getTodayISO();
        const toISO = addDays(fromISO, 6);

        setFormData((prev) => {
          // If already pointing to the target record, don't trigger state update
          if (
            prev.id === targetRecord.id &&
            prev.vrm === (targetRecord.vrm ? targetRecord.vrm.toUpperCase() : "") &&
            prev.validFrom === fromISO
          ) {
            return prev;
          }
          return {
            ...prev,
            id: targetRecord.id,
            formId: targetRecord.formId || targetRecord.id,
            site: targetRecord.hospital,
            name: targetRecord.driverName ? toTitleCase(targetRecord.driverName) : "",
            vrm: targetRecord.vrm ? targetRecord.vrm.toUpperCase() : "",
            ward: targetRecord.ward ? toTitleCase(targetRecord.ward) : "",
            validFrom: fromISO,
            validTo: toISO,
            phone: formatPhoneNumber(targetRecord.phone || ""),
            email: (targetRecord.email || "").toLowerCase(),
            voucherCodesText: targetRecord.voucherCode || "-",
            startTime: targetRecord.startTime,
            createdAt: targetRecord.createdAt
          };
        });
      }
    }
  }, [formData.todayDate, enrichedDatabase.length, dispatchedKeys, unsentKeys, lastProcessedDate, lastDbLength]);

  const handleUpdate = useCallback((updates: Partial<PermitData>) => {
    if (updates.voucherCodesText !== undefined || updates.replacementCode !== undefined) {
      const currentDb = databaseRef.current || [];
      const currentForm = formDataRef.current;
      const candidateTarget = {
        id: updates.id ?? currentForm.id,
        formId: updates.formId ?? currentForm.formId,
        vrm: updates.vrm ?? currentForm.vrm,
        validFrom: updates.validFrom ?? currentForm.validFrom,
        dateRequired: updates.dateRequired ?? currentForm.dateRequired,
        todayDate: updates.todayDate ?? currentForm.todayDate
      };
      const targetRec = currentDb.find(r => isRecordMatch(r, candidateTarget));
      if (targetRec) {
        const replacedInfo = getReplacedRowInfo(
          targetRec,
          currentDb,
          dispatchedKeysRef.current,
          unsentKeysRef.current,
          (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysRef.current, unsentKeysRef.current),
          undefined,
          emailTrackingRef.current
        );
        const attemptedUpdate: Partial<CsvPermitRecord> = {
          voucherCode: updates.voucherCodesText,
          voucherCodesText: updates.voucherCodesText,
          replacementCode: updates.replacementCode
        };
        if (replacedInfo && isAssigningOrChangingVoucherCode(targetRec, attemptedUpdate)) {
          showToast(getReplacedRowBlockedMessage(replacedInfo), "error");
          return;
        }
      }
    }

    setFormData((prev) => {
      let next = { ...prev, ...updates };

      // A replacement is active only when an explicit replacement code exists.
      // Historical email/resend flags are deliberately ignored.
      const isRep = Boolean(next.replacementCode);

      if (isRep) {
        next.isResend = true;
        next.emailType = "RESEND_CONCESSION";
        next.emailTemplate = "replacement";
      } else {
        // Legacy resend/template flags cannot keep replacement mode alive.
        next.replacementCode = undefined;
        next.isResend = false;
        next.emailType = "SEND_CONCESSION";
        next.emailTemplate = "new";
      }

      if (updates.phone !== undefined) {
        next.phone = formatPhoneNumber(updates.phone);
      }

      if (updates.vrm !== undefined && updates.name === undefined) {
        const cleanVrm = updates.vrm.toUpperCase().replace(/\s+/g, "");
        if (cleanVrm) {
          const activeDateISO = parseDateToISO(next.todayDate || next.validFrom || "") || getTodayISO();
          const match = enrichedDatabase.find(r => {
            const rVrm = r.vrm ? r.vrm.toUpperCase().replace(/\s+/g, "") : "";
            const rDate = parseDateToISO(r.dateRequired || r.validFrom || "") || "";
            return rVrm === cleanVrm && (!rDate || rDate === activeDateISO);
          }) || enrichedDatabase.find(r => (r.vrm || "").toUpperCase().replace(/\s+/g, "") === cleanVrm);
          if (match) {
            const fromISO = parseDateToISO(match.dateRequired) || getTodayISO();
            const toISO = addDays(fromISO, 6);
            return {
              ...next,
              id: match.id || next.id,
              formId: match.formId || next.formId,
              site: match.hospital,
              name: match.driverName ? toTitleCase(match.driverName) : "",
              ward: match.ward ? toTitleCase(match.ward) : "",
              validFrom: fromISO,
              validTo: toISO,
              phone: formatPhoneNumber(match.phone || prev.phone || ""),
              email: (match.email || prev.email || "").toLowerCase(),
              voucherCodesText: match.voucherCode || prev.voucherCodesText || ""
            };
          }
        }
      }

      return next;
    });

    if (updates.voucherCodesText !== undefined) {
      const activeVrm = updates.vrm || formDataRef.current.vrm;
      const cleanVrm = activeVrm ? activeVrm.toUpperCase().replace(/\s+/g, "") : "";
      const activeDateISO = parseDateToISO(formDataRef.current.validFrom || formDataRef.current.todayDate || "") || getTodayISO();
      const targetId = String(updates.id || formDataRef.current.id || "").trim();
      const targetFormId = String(updates.formId || formDataRef.current.formId || "").trim();

      const candidateTarget = {
        id: updates.id || formDataRef.current.id,
        formId: updates.formId || formDataRef.current.formId,
        vrm: cleanVrm,
        validFrom: updates.validFrom || formDataRef.current.validFrom,
        dateRequired: updates.dateRequired || formDataRef.current.dateRequired,
        todayDate: updates.todayDate || formDataRef.current.todayDate || activeDateISO
      };

      if (cleanVrm || targetId || targetFormId) {
        const nextCustomVouchers = { ...customVouchersRef.current };
        if (targetFormId) {
          nextCustomVouchers[targetFormId] = updates.voucherCodesText || "";
        }
        if (targetId) {
          nextCustomVouchers[targetId] = updates.voucherCodesText || "";
        }
        // Only set keyWithDate if no stable ID exists and VRM is not a placeholder, preventing voucher collisions across records
        if (!targetId && !targetFormId && cleanVrm && !isPlaceholderVrm(cleanVrm) && activeDateISO) {
          const keyWithDate = `${cleanVrm}_${activeDateISO}`;
          nextCustomVouchers[keyWithDate] = updates.voucherCodesText || "";
        }
        setCustomVouchers(nextCustomVouchers);
        customVouchersRef.current = nextCustomVouchers;
        safeLocalStorage.setItem("concessions_custom_vouchers", JSON.stringify(nextCustomVouchers));
        const nowTimestamp = Date.now();
        safeLocalStorage.setItem("concessions_custom_vouchers_last_modified", String(nowTimestamp));

        // Replacement state is created only by an explicit code assignment
        // from Choose a code or the EDIT modal. Legacy flags alone are ignored.
        const hasRep = Boolean(
          updates.replacementCode &&
          String(updates.replacementCode).trim() !== "" &&
          String(updates.replacementCode).trim() !== "-"
        );

        setDatabase((prevDb) => {
          let matchedTarget = false;
          let hasRecordChanged = false;
          const nextDb = prevDb.map((rec) => {
            // Check match using canonical isRecordMatch utility
            const isMatch = isRecordMatch(rec, candidateTarget);

            // If ID/formId matched or first single matching record
            if (isMatch && (!matchedTarget || targetId || targetFormId)) {
              matchedTarget = true;
              // Keep the currently dispatched voucher as the active code until
              // the replacement email succeeds. The new code lives only in
              // replacementCode while the replacement is pending.
              const newVoucher = hasRep ? (rec.voucherCode || "") : (updates.voucherCodesText || rec.voucherCode || "");
              const newPrePaid = hasRep ? (rec.prePaidCode || rec.voucherCode || "") : (updates.voucherCodesText || rec.prePaidCode || "");
              const newStatus = updates.status || rec.status;
              const newRepCode = hasRep ? String(updates.replacementCode).trim().toUpperCase() : rec.replacementCode;
              const newOriginalVoucherCode = hasRep
                ? (updates.originalVoucherCode || rec.originalVoucherCode || rec.voucherCode || rec.prePaidCode)
                : rec.originalVoucherCode;
              const newIsResend = hasRep ? true : rec.isResend;
              const newEmailType = hasRep ? "RESEND_CONCESSION" : rec.emailType;
              const newEmailTemplate = hasRep ? "replacement" : rec.emailTemplate;

              if (
                rec.voucherCode === newVoucher &&
                rec.prePaidCode === newPrePaid &&
                rec.status === newStatus &&
                rec.replacementCode === newRepCode &&
                rec.originalVoucherCode === newOriginalVoucherCode &&
                rec.isResend === newIsResend &&
                rec.emailType === newEmailType &&
                rec.emailTemplate === newEmailTemplate
              ) {
                return rec;
              }

              hasRecordChanged = true;
              return {
                ...rec,
                voucherCode: newVoucher,
                prePaidCode: newPrePaid,
                status: newStatus,
                replacementCode: newRepCode,
                originalVoucherCode: newOriginalVoucherCode,
                isResend: newIsResend,
                emailType: newEmailType,
                emailTemplate: newEmailTemplate
              };
            }

            return rec;
          });

          if (!hasRecordChanged || !matchedTarget) {
            return prevDb;
          }

          databaseRef.current = nextDb;
          safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(nextDb));
          return nextDb;
        });

        // When a voucher code is changed or selected from Active Date Codes, reset this permit's STATUS to Pending
        const currentDb = databaseRef.current || [];
        const targetRecord = currentDb.find(r => isRecordMatch(r, candidateTarget));

        const keysToUnsent: string[] = [];
        if (targetRecord) {
          keysToUnsent.push(...getRecordKeys(targetRecord));
          const pk = getRecordPrimaryKey(targetRecord);
          if (pk) keysToUnsent.push(pk);
        }
        if (updates.id || formDataRef.current.id) {
          keysToUnsent.push(String(updates.id || formDataRef.current.id));
        }
        if (updates.formId || formDataRef.current.formId) {
          keysToUnsent.push(String(updates.formId || formDataRef.current.formId));
        }
        if (cleanVrm) {
          keysToUnsent.push(cleanVrm);
          if (activeDateISO) {
            keysToUnsent.push(`${cleanVrm}_${activeDateISO}`);
          }
          if (formDataRef.current.name || updates.name) {
            const nameStr = (updates.name || formDataRef.current.name || "").trim();
            keysToUnsent.push(`${nameStr}_${cleanVrm}_${activeDateISO}`.toUpperCase().replace(/[^A-Z0-9]/g, ""));
          }
        }

        const uniqueKeysToUnsent = Array.from(new Set(keysToUnsent.filter(Boolean)));
        if (uniqueKeysToUnsent.length > 0) {
          setUnsentKeys(prev => {
            const next = Array.from(new Set([...prev, ...uniqueKeysToUnsent]));
            if (next.length === prev.length) return prev;
            unsentKeysRef.current = next;
            return next;
          });
          setDispatchedKeys(prev => {
            const next = prev.filter(k => !uniqueKeysToUnsent.includes(k));
            if (next.length === prev.length) return prev;
            dispatchedKeysRef.current = next;
            return next;
          });
        }
      }
    }
  }, [showToast]);

  const handleProcessingDateChange = useCallback((dateISO: string) => {
    if (dateISO) {
      setFormData(prev => ({
        ...prev,
        todayDate: dateISO
      }));
    }
  }, []);

  const handleSelectRecord = useCallback((record: CsvPermitRecord) => {
    isManualSelectionRef.current = true;
    isUserNavigationRef.current = true;
    const sId = record.id !== undefined && record.id !== null ? String(record.id).trim() : "";
    const sFormId = record.formId !== undefined && record.formId !== null ? String(record.formId).trim() : "";
    const currentDb = databaseRef.current || [];
    const enrichedRecord = currentDb.find(r => {
      const rId = r.id !== undefined && r.id !== null ? String(r.id).trim() : "";
      const rFormId = r.formId !== undefined && r.formId !== null ? String(r.formId).trim() : "";
      return Boolean(
        (sId && rId === sId) ||
        (sFormId && rFormId === sFormId) ||
        (sId && rFormId === sId) ||
        (sFormId && rId === sId)
      );
    }) || record;
    const fromISO = getRequestedPermitDateISO(enrichedRecord) || parseDateToISO(enrichedRecord.validFrom || enrichedRecord.dateRequired) || getTodayISO();
    const toISO = enrichedRecord.validTo 
      ? (parseDateToISO(enrichedRecord.validTo) || addDays(fromISO, 6)) 
      : (enrichedRecord.dateExpiry ? (parseDateToISO(enrichedRecord.dateExpiry) || addDays(fromISO, 6)) : addDays(fromISO, 6));

    setFormData((prev) => ({
      ...prev,
      id: enrichedRecord.id,
      formId: enrichedRecord.formId || enrichedRecord.id,
      site: enrichedRecord.hospital,
      name: enrichedRecord.driverName ? toTitleCase(enrichedRecord.driverName) : "",
      vrm: enrichedRecord.vrm ? enrichedRecord.vrm.toUpperCase() : "",
      ward: enrichedRecord.ward ? toTitleCase(enrichedRecord.ward) : "",
      validFrom: fromISO,
      validTo: toISO,
      dateRequired: enrichedRecord.dateRequired || fromISO,
      todayDate: prev.todayDate || enrichedRecord.todayDate || getTodayISO(),
      phone: formatPhoneNumber(enrichedRecord.phone || ""),
      email: (enrichedRecord.email || "").toLowerCase(),
      voucherCodesText: enrichedRecord.voucherCode || "-",
      startTime: enrichedRecord.startTime,
      createdAt: enrichedRecord.createdAt,
      completionTime: enrichedRecord.completionTime,
      isCancelled: enrichedRecord.isCancelled,
      cancellationReason: enrichedRecord.cancellationReason,
      status: enrichedRecord.status,
      replacementCode: undefined,
      originalVoucherCode: undefined,
      isResend: false,
      emailType: "SEND_CONCESSION",
      emailTemplate: "new"
    }));
  }, []);

  const handleSelectRecordQuickSearch = useCallback((record: CsvPermitRecord) => {
    isManualSelectionRef.current = true;
    isUserNavigationRef.current = true;
    const sId = record.id !== undefined && record.id !== null ? String(record.id).trim() : "";
    const sFormId = record.formId !== undefined && record.formId !== null ? String(record.formId).trim() : "";
    const currentDb = databaseRef.current || [];
    const enrichedRecord = currentDb.find(r => {
      const rId = r.id !== undefined && r.id !== null ? String(r.id).trim() : "";
      const rFormId = r.formId !== undefined && r.formId !== null ? String(r.formId).trim() : "";
      return Boolean(
        (sId && rId === sId) ||
        (sFormId && rFormId === sFormId) ||
        (sId && rFormId === sId) ||
        (sFormId && rId === sId)
      );
    }) || record;
    const fromISO = getRequestedPermitDateISO(enrichedRecord) || parseDateToISO(enrichedRecord.validFrom || enrichedRecord.dateRequired) || getTodayISO();
    const toISO = enrichedRecord.validTo 
      ? (parseDateToISO(enrichedRecord.validTo) || addDays(fromISO, 6)) 
      : (enrichedRecord.dateExpiry ? (parseDateToISO(enrichedRecord.dateExpiry) || addDays(fromISO, 6)) : addDays(fromISO, 6));

    setFormData((prev) => ({
      ...prev,
      id: enrichedRecord.id,
      formId: enrichedRecord.formId || enrichedRecord.id,
      site: enrichedRecord.hospital,
      name: enrichedRecord.driverName ? toTitleCase(enrichedRecord.driverName) : "",
      vrm: enrichedRecord.vrm ? enrichedRecord.vrm.toUpperCase() : "",
      ward: enrichedRecord.ward ? toTitleCase(enrichedRecord.ward) : "",
      validFrom: fromISO,
      validTo: toISO,
      dateRequired: enrichedRecord.dateRequired || fromISO,
      todayDate: prev.todayDate || enrichedRecord.todayDate || getTodayISO(),
      phone: formatPhoneNumber(enrichedRecord.phone || ""),
      email: (enrichedRecord.email || "").toLowerCase(),
      voucherCodesText: enrichedRecord.voucherCode || "-",
      startTime: enrichedRecord.startTime,
      createdAt: enrichedRecord.createdAt,
      completionTime: enrichedRecord.completionTime,
      isCancelled: enrichedRecord.isCancelled,
      cancellationReason: enrichedRecord.cancellationReason,
      status: enrichedRecord.status,
      replacementCode: undefined,
      originalVoucherCode: undefined,
      isResend: false,
      emailType: "SEND_CONCESSION",
      emailTemplate: "new"
    }));
  }, []);

  const handlePreviewRecord = useCallback((record: CsvPermitRecord) => {
    handleSelectRecord(record);
    setIsPreviewCardOpen(true);
  }, [handleSelectRecord]);

  const handleEditRecord = useCallback((record: CsvPermitRecord, resolvedCode?: string) => {
    const recId = record.id !== undefined && record.id !== null ? String(record.id).trim() : "";
    const recFormId = record.formId !== undefined && record.formId !== null ? String(record.formId).trim() : "";
    const currentDb = databaseRef.current || [];

    const target = currentDb.find(r => {
      const rId = r.id !== undefined && r.id !== null ? String(r.id).trim() : "";
      const rFormId = r.formId !== undefined && r.formId !== null ? String(r.formId).trim() : "";
      return Boolean((recFormId && rFormId === recFormId) || (recId && rId === recId));
    }) || record;

    const resolvedStatus = resolveEditRecordStatus(
      target,
      dispatchedKeysRef.current,
      unsentKeysRef.current
    );

    const isDisp = checkIsRecordDispatched(
      target,
      target.vrm,
      target.driverName,
      target.dateRequired,
      dispatchedKeysRef.current,
      unsentKeysRef.current
    );

    const replacedInfo = getReplacedRowInfo(
      target,
      databaseRef.current || [],
      dispatchedKeysRef.current,
      unsentKeysRef.current,
      (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysRef.current, unsentKeysRef.current),
      undefined,
      emailTrackingRef.current
    );
    if (replacedInfo) {
      showToast(getReplacedRowBlockedMessage(replacedInfo), "error");
      return;
    }

    handleSelectRecord(target);
    const recordToEdit: CsvPermitRecord = {
      ...target,
      voucherCode: record.voucherCode || target.voucherCode,
      prePaidCode: record.prePaidCode || target.prePaidCode,
      status: resolvedStatus,
      isDispatched: isDisp
    };
    setEditingRecord(recordToEdit);
    setEditingResolvedVoucherCode(resolvedCode || record.voucherCode || "");
    setIsEditModalOpen(true);
  }, [handleSelectRecord, showToast]);

  const handleSaveRecord = useCallback(async (updatedRecord: CsvPermitRecord) => {
    // ⭐ Browser yield point to ensure "Saving..." state renders instantly in UI before heavy duplicate checks and storage writes
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

    // Hard guard: never assign or change a voucher code on a REPLACED row.
    // Must run before any stock, state, localStorage, or Supabase mutations.
    const guardDb = databaseRef.current || [];
    const guardPreviousRecord = guardDb.find(item => isRecordMatch(item, updatedRecord)) || null;
    const isGuardCancelledNoEmailToggle = Boolean(
      guardPreviousRecord &&
      !editingRecord &&
      (guardPreviousRecord.noEmailResolvedAt || "") !== (updatedRecord.noEmailResolvedAt || "") &&
      !updatedRecord.replacementCode &&
      guardPreviousRecord.voucherCode === updatedRecord.voucherCode &&
      guardPreviousRecord.dateRequired === updatedRecord.dateRequired &&
      guardPreviousRecord.vrm === updatedRecord.vrm
    );
    if (!isGuardCancelledNoEmailToggle && isAssigningOrChangingVoucherCode(guardPreviousRecord, updatedRecord)) {
      const replacedInfo = getReplacedRowInfo(
        guardPreviousRecord || updatedRecord,
        guardDb,
        dispatchedKeysRef.current,
        unsentKeysRef.current,
        (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysRef.current, unsentKeysRef.current),
        undefined,
        emailTrackingRef.current
      );
      if (replacedInfo) {
        showToast(getReplacedRowBlockedMessage(replacedInfo), "error");
        return false;
      }
    }

    // Defense-in-depth: Validate changed voucher code using canonical Active Date Code rules
    if (editingRecord && updatedRecord.voucherCode) {
      const origCode = cleanVoucherCodeValue(
        editingResolvedVoucherCode ||
        editingRecord.voucherCode ||
        (editingRecord as any).prePaidCode ||
        ""
      ).trim().toUpperCase();

      const validation = validateManualVoucherChange({
        origCode,
        newCode: updatedRecord.voucherCode,
        permitDateRequired: updatedRecord.dateRequired || updatedRecord.validFrom || "",
        permitDateExpiry: updatedRecord.dateExpiry || updatedRecord.validTo || "",
        vouchersDatabase: vouchersDatabaseRef.current || []
      });

      if (!validation.isValid) {
        showToast(validation.error || "This voucher code is not valid for the selected permit date range.", "error");
        return;
      }
    }

    lastUserActionTimestampRef.current = Date.now();

    const currentDb = databaseRef.current || [];
    const prevDbSnapshot = currentDb.map(item => ({ ...item }));
    const prevVouchersSnapshot = (vouchersDatabaseRef.current || []).map(v => ({ ...v }));
    const prevCustomSnapshot = { ...(customVouchersRef.current || {}) };
    const prevDispatchedSnapshot = [...dispatchedKeysRef.current];
    const prevUnsentSnapshot = [...unsentKeysRef.current];
    const prevStoragePermits = safeLocalStorage.getItem("concessions_permit_db");
    const prevStoragePermitsModified = safeLocalStorage.getItem("concessions_permit_db_last_modified");
    const prevStorageVouchers = safeLocalStorage.getItem("concessions_vouchers_db");
    const prevStorageCustom = safeLocalStorage.getItem("concessions_custom_vouchers");

    const rollbackAllSavedChanges = () => {
      databaseRef.current = prevDbSnapshot;
      setDatabase(prevDbSnapshot);
      setTotalRecordsCount(prevDbSnapshot.length);

      vouchersDatabaseRef.current = prevVouchersSnapshot;
      setVouchersDatabase(prevVouchersSnapshot);

      customVouchersRef.current = prevCustomSnapshot;
      setCustomVouchers(prevCustomSnapshot);

      dispatchedKeysRef.current = prevDispatchedSnapshot;
      setDispatchedKeys(prevDispatchedSnapshot);

      unsentKeysRef.current = prevUnsentSnapshot;
      setUnsentKeys(prevUnsentSnapshot);

      if (prevStoragePermits === null) safeLocalStorage.removeItem("concessions_permit_db");
      else safeLocalStorage.setItem("concessions_permit_db", prevStoragePermits);

      if (prevStoragePermitsModified === null) safeLocalStorage.removeItem("concessions_permit_db_last_modified");
      else safeLocalStorage.setItem("concessions_permit_db_last_modified", prevStoragePermitsModified);

      if (prevStorageVouchers === null) safeLocalStorage.removeItem("concessions_vouchers_db");
      else safeLocalStorage.setItem("concessions_vouchers_db", prevStorageVouchers);

      if (prevStorageCustom === null) safeLocalStorage.removeItem("concessions_custom_vouchers");
      else safeLocalStorage.setItem("concessions_custom_vouchers", prevStorageCustom);
    };

    const previousRecord = currentDb.find(item => isRecordMatch(item, updatedRecord)) || null;
    const isCancelledNoEmailToggle = Boolean(
      previousRecord &&
      !editingRecord &&
      (previousRecord.noEmailResolvedAt || "") !== (updatedRecord.noEmailResolvedAt || "") &&
      !updatedRecord.replacementCode &&
      previousRecord.voucherCode === updatedRecord.voucherCode &&
      previousRecord.dateRequired === updatedRecord.dateRequired &&
      previousRecord.vrm === updatedRecord.vrm
    );

    if (previousRecord) {
      const oldDate = normalizeDateToISO(previousRecord.dateRequired || previousRecord.validFrom);
      const newDate = normalizeDateToISO(updatedRecord.dateRequired || updatedRecord.validFrom);
      const oldVrm = (previousRecord.vrm || "").toUpperCase().replace(/\s+/g, "");

      if (oldDate !== newDate) {
        const nextCustom = { ...customVouchersRef.current };
        if (previousRecord.formId) delete nextCustom[String(previousRecord.formId)];
        if (previousRecord.id) delete nextCustom[String(previousRecord.id)];
        if (oldVrm && oldDate) delete nextCustom[`${oldVrm}_${oldDate}`];
        setCustomVouchers(nextCustom);
        customVouchersRef.current = nextCustom;
        safeLocalStorage.setItem("concessions_custom_vouchers", JSON.stringify(nextCustom));
      }
    }

    let recordFound = false;
    const updatedDb = currentDb.map(item => {
      if (isRecordMatch(item, updatedRecord)) {
        recordFound = true;
        return { ...item, ...updatedRecord };
      }
      return item;
    });

    if (!recordFound) {
      updatedDb.push(updatedRecord);
    }

    const sorted = sortRecordsByFormIdDesc(updatedDb);
    const reconciled = autoCancelDuplicates(sorted, {
      dispatchedKeys: dispatchedKeysRef.current,
      unsentKeys: unsentKeysRef.current,
      dispatchHistoryLoaded: dispatchHistoryLoadedRef.current
    });
    setDatabase(reconciled);
    databaseRef.current = reconciled;
    setTotalRecordsCount(prev => Math.max(prev, reconciled.length));

    if (!isCancelledNoEmailToggle) {
      const oldCode = previousRecord?.originalVoucherCode || previousRecord?.voucherCode || previousRecord?.prePaidCode || "";
      const newCode = updatedRecord.replacementCode || updatedRecord.voucherCode || "";
      const oldRep = previousRecord?.replacementCode || "";
      const codesToMarkUsed = [oldCode, newCode, oldRep].filter(c => c && c !== "-" && c !== "CANCELLED");
      if (codesToMarkUsed.length > 0) {
        setVouchersDatabase(prev => {
          const next = prev.map(v => {
            if (!v || !v.code) return v;
            const clean = cleanVoucherCodeValue(v.code).toUpperCase();
            if (codesToMarkUsed.some(c => clean === cleanVoucherCodeValue(c).toUpperCase() || v.code.toUpperCase() === c.toUpperCase())) {
              return { ...v, isUsed: true, status: "used" };
            }
            return v;
          });
          vouchersDatabaseRef.current = next;
          safeLocalStorage.setItem("concessions_vouchers_db", JSON.stringify(next));
          return next;
        });
      }
    }

    safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(reconciled));
    const nowTimestamp = Date.now();
    safeLocalStorage.setItem("concessions_permit_db_last_modified", String(nowTimestamp));

    // Persist custom voucher override if edited or replacement assigned
    if (!isCancelledNoEmailToggle && (updatedRecord.replacementCode !== undefined || updatedRecord.voucherCode !== undefined)) {
      const cleanVrm = updatedRecord.vrm ? updatedRecord.vrm.toUpperCase().replace(/\s+/g, "") : "";
      const dateISO = normalizeDateToISO(updatedRecord.dateRequired || updatedRecord.validFrom);
      const codeVal = updatedRecord.replacementCode || updatedRecord.voucherCode || "-";

      const nextCustom = { ...customVouchersRef.current };
      if (updatedRecord.formId) nextCustom[String(updatedRecord.formId)] = codeVal;
      if (updatedRecord.id) nextCustom[String(updatedRecord.id)] = codeVal;
      if (cleanVrm && dateISO) nextCustom[`${cleanVrm}_${dateISO}`] = codeVal;

      setCustomVouchers(nextCustom);
      customVouchersRef.current = nextCustom;
      safeLocalStorage.setItem("concessions_custom_vouchers", JSON.stringify(nextCustom));
    }

    // ⭐ Await Supabase persistence so failed saves or 23505 voucher conflicts surface visibly and roll back cleanly
    if (storageModeRef.current === "cloud" && isSupabaseConfigured()) {
      setIsSyncing(true);
      try {
        const cloudSuccess = await updatePermitInSupabase(updatedRecord);
        if (!cloudSuccess) {
          throw new Error(getLastCloudSyncError()?.message || "Failed to save permit changes to Supabase.");
        }
        setCloudSyncError(null);
      } catch (err: any) {
        rollbackAllSavedChanges();
        if (isVoucherCodeConflictError(err)) {
          const attemptedCode =
            cleanVoucherCodeValue(
              updatedRecord.replacementCode || updatedRecord.voucherCode || (updatedRecord as any).prePaidCode || ""
            ) || "SELECTED";
          const conflictErr =
            err instanceof VoucherCodeConflictError ? err : new VoucherCodeConflictError(attemptedCode);
          console.error("Voucher code conflict (23505) on save:", conflictErr);
          setCloudSyncError(conflictErr.message);
          showToast(conflictErr.message, "warning");
          await refreshDatabase(undefined, false);
          throw conflictErr;
        }
        const errMsg = err?.message || "Failed to persist changes to Supabase.";
        console.error("Cloud persistence error on permit save:", err);
        setCloudSyncError(errMsg);
        showToast(`Failed to persist changes to Supabase: ${errMsg}. Changes rolled back.`, "error");
        throw err instanceof Error ? err : new Error(errMsg);
      } finally {
        setIsSyncing(false);
      }
    }

    if (!isCancelledNoEmailToggle) {
      // Sync status with dispatch state
      const pk = getRecordPrimaryKey(updatedRecord);
      const keys = Array.from(new Set([pk, ...getRecordKeys(updatedRecord)].filter(Boolean)));
      if (updatedRecord.status === "SENT") {
        setDispatchedKeys(prev => {
          const next = Array.from(new Set([...prev, ...keys]));
          dispatchedKeysRef.current = next;
          safeLocalStorage.setItem("concessions_dispatched_keys", JSON.stringify(next));
          return next;
        });
        setUnsentKeys(prev => {
          const next = prev.filter(k => !keys.includes(k));
          if (next.length === prev.length) return prev;
          unsentKeysRef.current = next;
          return next;
        });
      } else if (updatedRecord.status === "UNSENT") {
        setUnsentKeys(prev => {
          const next = Array.from(new Set([...prev, ...keys]));
          if (next.length === prev.length) return prev;
          unsentKeysRef.current = next;
          return next;
        });
        setDispatchedKeys(prev => {
          const next = prev.filter(k => !keys.includes(k));
          if (next.length === prev.length) return prev;
          dispatchedKeysRef.current = next;
          return next;
        });
      } else if (updatedRecord.status === "PENDING") {
        setUnsentKeys(prev => {
          const next = prev.filter(k => !keys.includes(k));
          if (next.length === prev.length) return prev;
          unsentKeysRef.current = next;
          return next;
        });
        setDispatchedKeys(prev => {
          const next = prev.filter(k => !keys.includes(k));
          if (next.length === prev.length) return prev;
          dispatchedKeysRef.current = next;
          return next;
        });
      }

      // Update active permit formData if this edited record is currently loaded
      if (isRecordMatch(updatedRecord, formDataRef.current)) {
        const hasReplacement = Boolean(updatedRecord.replacementCode);
        setFormData(prev => ({
          ...prev,
          site: updatedRecord.hospital || prev.site,
          name: updatedRecord.driverName ? toTitleCase(updatedRecord.driverName) : (prev.name || ""),
          vrm: updatedRecord.vrm ? updatedRecord.vrm.toUpperCase() : (prev.vrm || ""),
          ward: updatedRecord.ward ? toTitleCase(updatedRecord.ward) : (prev.ward || ""),
          validFrom: updatedRecord.validFrom || updatedRecord.dateRequired || prev.validFrom,
          validTo: updatedRecord.validTo || updatedRecord.dateExpiry || prev.validTo,
          phone: formatPhoneNumber(updatedRecord.phone || ""),
          email: (updatedRecord.email || "").toLowerCase(),
          voucherCodesText: hasReplacement ? (updatedRecord.replacementCode || prev.voucherCodesText) : (updatedRecord.voucherCode || prev.voucherCodesText),
          status: updatedRecord.status,
          replacementCode: hasReplacement ? updatedRecord.replacementCode : undefined,
          isResend: hasReplacement,
          emailType: hasReplacement ? "RESEND_CONCESSION" : "SEND_CONCESSION",
          emailTemplate: hasReplacement ? "replacement" : "new"
        }));
      }

      showToast("Permit record updated successfully.", "success");
      setIsEditModalOpen(false);
      setEditingRecord(null);
    } else {
      showToast(
        updatedRecord.noEmailResolvedAt
          ? "Marked cancelled – no email."
          : "Returned cancelled permit to pending.",
        "success"
      );
    }
    return true;
  }, [editingRecord, editingResolvedVoucherCode, refreshDatabase, showToast]);

  // ⭐ FIXED: reconcile incoming Excel records with the existing database BEFORE duplicate cancellation.
  // This is important when an older record was previously marked CANCELLED but a fresh Excel
  // import contains the same record in its original/active form. The earliest request must win.
  const handleDatabaseChange = useCallback(async (incomingDb: CsvPermitRecord[], options?: { overwriteManualEdits?: boolean }) => {
    safeLocalStorage.removeItem("concessions_unsent_keys");
    clearDuplicateCheckCache();

    const incoming = Array.isArray(incomingDb) ? incomingDb : [];
    mergeRequesterContactsByFormId(incoming);
    const reconciled = reconcileImportedPermits(databaseRef.current || [], incoming, options);

    // ⭐ CRITICAL: run duplicate cancellation across the FULL reconciled database, not just
    // the newly uploaded rows. This catches cases where an older request was already stored
    // and a later duplicate was created by a subsequent submission.
    const processedRecords = autoCancelDuplicates(reconciled, {
      dispatchedKeys: dispatchedKeysRef.current,
      unsentKeys: unsentKeysRef.current,
      dispatchHistoryLoaded: dispatchHistoryLoadedRef.current
    });

    const cancelledCount = processedRecords.filter(r =>
      String(r?.status || "").trim().toUpperCase() === "CANCELLED"
    ).length;

    if (cancelledCount > 0) {
      showToast(`Processed ${processedRecords.length} records. ${cancelledCount} duplicate(s) auto-cancelled.`, "success");
      console.log(`🔄 Auto-cancelled ${cancelledCount} duplicate records`);
    }

    const sorted = sortRecordsByFormIdDesc(processedRecords);

    databaseRef.current = sorted;
    setDatabase(sorted);
    setTotalRecordsCount(prev => Math.max(prev, sorted.length));

    safeLocalStorage.setItem("concessions_permit_db", JSON.stringify(sorted));
    const nowTimestamp = Date.now();
    safeLocalStorage.setItem("concessions_permit_db_last_modified", String(nowTimestamp));

    let cloudSyncOk = true;
    if (storageModeRef.current === "cloud" && isSupabaseConfigured()) {
      try {
        const syncOk = await syncPermitsToSupabase(sorted, false);
        if (!syncOk) {
          cloudSyncOk = false;
          const msg = "Import saved on this device only. Cloud save failed, please try again.";
          console.error(msg);
          setCloudSyncError(msg);
          showToast(`${msg}`, "error");
        } else {
          await refreshDatabase(undefined, true);
        }
      } catch (err: any) {
        cloudSyncOk = false;
        if (isVoucherCodeConflictError(err)) {
          setCloudSyncError(err.message);
          showToast(err.message, "warning");
        } else {
          const msg = "Import saved on this device only. Cloud save failed, please try again.";
          console.error("Permit upload cloud sync failed:", err);
          setCloudSyncError(msg);
          showToast(`${msg}`, "error");
        }
      }
    }

    if (processedRecords && processedRecords.length > 0) {
      const firstRecord = processedRecords[0];
      const fromISO = parseDateToISO(firstRecord.dateRequired) || getTodayISO();
      const toISO = addDays(fromISO, 6);

      setFormData((prev) => ({
        ...prev,
        site: firstRecord.hospital,
        name: firstRecord.driverName ? toTitleCase(firstRecord.driverName) : "",
        vrm: firstRecord.vrm ? firstRecord.vrm.toUpperCase() : "",
        ward: firstRecord.ward ? toTitleCase(firstRecord.ward) : "",
        validFrom: fromISO,
        validTo: toISO,
        phone: formatPhoneNumber(firstRecord.phone || prev.phone || ""),
        email: (firstRecord.email || prev.email || "").toLowerCase(),
        voucherCodesText: firstRecord.voucherCode || prev.voucherCodesText || ""
      }));
    }
    return cloudSyncOk;
  }, [refreshDatabase, showToast]);

  const handleVouchersDatabaseChange = useCallback(async (incomingVouchers: ParsedVoucherData[]) => {
    clearDuplicateCheckCache();
    const incomingCodes = new Set<string>();
    (incomingVouchers || []).forEach(v => {
      if (!v || !v.code) return;
      const clean = cleanVoucherCodeValue(v.code).toUpperCase();
      if (clean && clean !== "-") {
        incomingCodes.add(clean);
      }
    });

    const validCodes = incomingCodes;
    const currentCustom = customVouchersRef.current || {};
    const cleanedCustomVouchers: Record<string, string> = {};
    Object.entries(currentCustom).forEach(([key, raw]) => {
      if (raw && typeof raw === "string") {
        const clean = cleanVoucherCodeValue(raw).toUpperCase();
        if (validCodes.has(clean)) {
          cleanedCustomVouchers[key] = raw;
        }
      }
    });

    if (Object.keys(cleanedCustomVouchers).length !== Object.keys(currentCustom).length) {
      setCustomVouchers(cleanedCustomVouchers);
      customVouchersRef.current = cleanedCustomVouchers;
      safeLocalStorage.setItem("concessions_custom_vouchers", JSON.stringify(cleanedCustomVouchers));
    }

    const { merged, withdrawnCount, stalePermits } = reconcileVoucherUpload(
      vouchersDatabaseRef.current || [],
      incomingVouchers || [],
      databaseRef.current || []
    );

    setVouchersDatabase(merged);
    vouchersDatabaseRef.current = merged;

    safeLocalStorage.setItem("concessions_vouchers_db", JSON.stringify(merged));
    const nowTimestamp = Date.now();
    safeLocalStorage.setItem("concessions_vouchers_db_last_modified", String(nowTimestamp));

    if (withdrawnCount > 0 || stalePermits.length > 0) {
      const staleCount = stalePermits.length;
      const toastMsg = `${withdrawnCount} vouchers not in the latest export were withdrawn, ${staleCount} assigned permits hold codes missing from the export`;
      if (staleCount > 0) {
        showToast(toastMsg, "warning", "View permits", () => setStalePermitsModalData(stalePermits));
      } else {
        showToast(toastMsg, "success");
      }
    }

    if (storageModeRef.current === "cloud" && isSupabaseConfigured()) {
      const syncOk = await syncVouchersToSupabase(merged, false);
      if (!syncOk) {
        const msg = "Vouchers saved locally, but failed to sync vouchers to Supabase.";
        console.error(msg);
        setCloudSyncError(msg);
        showToast(`${msg}`, "error");
      } else {
        await refreshDatabase(undefined, true);
      }
    }
  }, [refreshDatabase, showToast]);

  const handleResetVouchers = useCallback(async (): Promise<{ cleared: number; error: string | null }> => {
    console.log('CLEAR ALL VOUCHERS STARTED');
    showToast("Resetting voucher inventory...", "info");

    let result = { cleared: 0, error: null as string | null };
    if (storageModeRef.current === "cloud" && isSupabaseConfigured()) {
      result = await resetVoucherInventory();
      if (result.error) {
        console.error("Failed to reset voucher inventory in Supabase:", result.error);
        setCloudSyncError(result.error);
        showToast(`Failed to reset vouchers in Supabase: ${result.error}`, "error");
        return result;
      }
    }

    setVouchersDatabase([]);
    vouchersDatabaseRef.current = [];

    safeLocalStorage.removeItem("concessions_vouchers_db");
    safeLocalStorage.removeItem("vouchers");
    safeLocalStorage.removeItem("activeCodes");
    safeLocalStorage.removeItem("concessions_vouchers_db_last_modified");
    safeLocalStorage.removeItem("concessions_uploaded_vouchers_file_name");
    try {
      sessionStorage.removeItem("concessions_vouchers_db");
      sessionStorage.removeItem("vouchers");
      sessionStorage.removeItem("activeCodes");
    } catch (e) {
      console.warn("Unable to clear voucher sessionStorage entries:", e);
    }

    showToast("Voucher inventory reset to 0.", "success");
    return result;
  }, [showToast]);

  useEffect(() => {
    (window as any).resetVoucherInventory = handleResetVouchers;
    (window as any).clearAllVouchers = handleResetVouchers;
    return () => {
      delete (window as any).resetVoucherInventory;
      delete (window as any).clearAllVouchers;
    };
  }, [handleResetVouchers]);

  const handleClear = useCallback(() => {
    setFormData({
      title: "Patient & Visitor Concessions",
      site: "",
      name: "",
      vrm: "",
      validFrom: "",
      validTo: "",
      ward: "",
      qrOverride: "",
      voucherCodesText: "",
      phone: "",
      email: "",
      todayDate: ""
    });
  }, []);

  const handleHeaderSend = useCallback(async () => {
    if (!formDataRef.current.vrm) {
      showToast("Select a permit record first.", "warning");
      return;
    }
    await permitCardRef.current?.send();
  }, [showToast]);

  const handleBulkEmail = useCallback(async () => {
    await permitCardRef.current?.bulkEmail();
  }, []);

  const handleHeaderPrint = useCallback(() => {
    if (!formDataRef.current.vrm) {
      showToast("Select a permit record first.", "warning");
      return;
    }
    permitCardRef.current?.print();
  }, [showToast]);

  const handleSelectReappliedFilter = useCallback(() => {
    setActiveTab("dispatcher");
    setRequestedStatusFilter((prev) => ({
      status: "REAPPLIED",
      seq: (prev?.seq ?? 0) + 1
    }));
  }, []);

  const handleResendRecord = useCallback(async (record: CsvPermitRecord, clipboardSession?: ClipboardWriteSession, recipientOverride?: RecipientOverride) => {
    return executeReplacementResendTransaction(record, clipboardSession, {
      getFormData: () => formDataRef.current,
      getDatabase: () => databaseRef.current || [],
      getVouchersDatabase: () => vouchersDatabaseRef.current || [],
      getCustomVouchers: () => customVouchersRef.current || {},
      getEmailTracking: () => emailTrackingRef.current || {},
      applyEmailTracking: (next) => {
        emailTrackingRef.current = next;
        setEmailTracking(next);
      },
      applyVouchersDatabase: (next) => {
        vouchersDatabaseRef.current = next;
        setVouchersDatabase(next);
      },
      applyDatabase: (next) => {
        databaseRef.current = next;
        setDatabase(next);
      },
      applyCustomVouchers: (next) => {
        customVouchersRef.current = next;
        setCustomVouchers(next);
      },
      applyFormData: (next) => {
        formDataRef.current = next;
        setFormData(next);
      },
      storageMode: storageModeRef.current,
      isSupabaseConfigured,
      checkVrmBlocked: (vrm, checkDate) => isVrmBlocked(vrm, checkDate),
      resendEmailApi: async (payload) => {
        const voucherCode = String(payload?.requestedCode || "").trim().toUpperCase();
        if (
          !voucherCode ||
          voucherCode === "-" ||
          voucherCode === "CANCELLED" ||
          voucherCode === "PENDING" ||
          voucherCode === "UNDEFINED" ||
          voucherCode === "NULL"
        ) {
          return {
            ok: false,
            status: 400,
            error: "Empty or placeholder voucher code is not permitted"
          };
        }
        return {
          ok: true,
          status: 200,
          voucherCode,
          trackingId: `trk_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 9)}`
        };
      },
      confirmEmailApi: async () => true,
      revertEmailApi: async () => true,
      updatePermitInSupabase,
      refreshFromSupabase: () => refreshDatabase(undefined, false),
      markAsDispatched,
      isRecordCurrentlyDispatched: (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysRef.current, unsentKeysRef.current),
      getDispatchSnapshot: () => ({
        dispatchedKeys: [...dispatchedKeysRef.current],
        dispatchDates: { ...dispatchDatesRef.current },
        dispatchBy: { ...dispatchByRef.current },
        unsentKeys: [...unsentKeysRef.current]
      }),
      applyDispatchSnapshot: (snap) => {
        dispatchedKeysRef.current = snap.dispatchedKeys;
        setDispatchedKeys(snap.dispatchedKeys);
        dispatchDatesRef.current = snap.dispatchDates;
        setDispatchDates(snap.dispatchDates);
        dispatchByRef.current = snap.dispatchBy;
        setDispatchBy(snap.dispatchBy);
        unsentKeysRef.current = snap.unsentKeys;
        setUnsentKeys(snap.unsentKeys);
      },
      rollbackDispatch: async (origRec, wasPrevDispatched, prevSnap) => {
        const keys = Array.from(new Set([getRecordPrimaryKey(origRec), ...getRecordKeys(origRec)].filter(Boolean)));
        let ok = true;
        if (origRec.replacementSentAt) {
          const repRestore = await syncReplacementSentToSupabase(origRec, origRec.replacementSentAt, currentUserName || 'System User');
          ok = repRestore.success && ok;
        } else {
          ok = (await deleteReplacementSentFromSupabase(origRec)) && ok;
        }
        if (keys.length === 0) return ok;
        if (!wasPrevDispatched) {
          return (await deleteDispatchedKeysFromSupabase(keys)) && ok;
        }
        const prevKeySet = new Set(prevSnap?.dispatchedKeys || []);
        const keysToRestore = keys.filter((k) => prevKeySet.has(k));
        const keysToRemove = keys.filter((k) => !prevKeySet.has(k));
        if (keysToRemove.length > 0) {
          ok = (await deleteDispatchedKeysFromSupabase(keysToRemove)) && ok;
        }
        if (keysToRestore.length > 0) {
          const items = keysToRestore.map((k) => ({
            key: k,
            date: prevSnap?.dispatchDates[k],
            by: prevSnap?.dispatchBy[k],
            vrm: origRec.vrm,
            email: origRec.email
          }));
          ok = (await bulkSyncDispatchedToSupabase(items)) && ok;
        }
        return ok;
      },
      selectRecord: handleSelectRecord,
      sendOne: async (rec, opts) => {
        if (!permitCardRef.current?.sendOne) {
          opts.clipboardSession?.rejectBlob(new Error("PermitCard sendOne unavailable"));
          return false;
        }
        return permitCardRef.current.sendOne(rec, opts);
      },
      showToast
    }, recipientOverride);
  }, [markAsDispatched, handleSelectRecord, showToast]);

  const handleDispatchRecord = useCallback(async (record: CsvPermitRecord, clipboardSession?: ClipboardWriteSession, recipientOverride?: RecipientOverride) => {
    const replacedInfo = getReplacedRowInfo(
      record,
      databaseRef.current || [],
      dispatchedKeysRef.current,
      unsentKeysRef.current,
      (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysRef.current, unsentKeysRef.current),
      undefined,
      emailTrackingRef.current
    );
    if (replacedInfo) {
      const blockedMsg = getReplacedRowBlockedMessage(replacedInfo);
      clipboardSession?.rejectBlob(new Error(blockedMsg));
      showToast(blockedMsg, "error");
      return false;
    }

    const currentForm = formDataRef.current;
    const isRep = Boolean(
      record.replacementCode ||
      (isRecordMatch(record, currentForm) && currentForm.replacementCode)
    );
    if (isRep) {
      return handleResendRecord(record, clipboardSession, recipientOverride);
    }

    handleSelectRecord(record);
    if (permitCardRef.current?.sendOne) {
      return await permitCardRef.current.sendOne(record, { clipboardSession, skipAutoNoEmail: true, recipientOverride });
    } else if (permitCardRef.current?.send) {
      return await permitCardRef.current.send(record, { clipboardSession, skipAutoNoEmail: true, recipientOverride });
    } else {
      clipboardSession?.rejectBlob(new Error("PermitCard unavailable"));
      return await markAsDispatched(record.vrm, record.email, record);
    }
  }, [handleResendRecord, handleSelectRecord, markAsDispatched, showToast]);

  const handleUnsendRecord = useCallback(async (record: CsvPermitRecord): Promise<boolean> => {
    const replacedInfo = getReplacedRowInfo(
      record,
      databaseRef.current || [],
      dispatchedKeysRef.current,
      unsentKeysRef.current,
      (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysRef.current, unsentKeysRef.current),
      undefined,
      emailTrackingRef.current
    );
    if (replacedInfo) {
      showToast(getReplacedRowBlockedMessage(replacedInfo), "error");
      return false;
    }
    handleSelectRecord(record);
    if (permitCardRef.current?.unsend) {
      const ok = await permitCardRef.current.unsend(record);
      return ok !== false;
    } else {
      return await unmarkAsDispatched(record.vrm, record.email, record);
    }
  }, [handleSelectRecord, unmarkAsDispatched, showToast]);

  const handleBrowseConcessions = useCallback(() => {
    csvPanelRef.current?.browseConcessions();
  }, []);

  const handleBrowseVouchers = useCallback(() => {
    csvPanelRef.current?.browseVouchers();
  }, []);

  const handleOpenBlocklist = useCallback(() => {
    setShowBlocklist(true);
  }, []);

  const dispatchedCount = useMemo(() => {
    return enrichedDatabase.filter(record => 
      checkIsRecordDispatched(record, record.vrm, record.driverName, record.dateRequired, dispatchedKeysSet, unsentKeysSet)
    ).length;
  }, [enrichedDatabase, dispatchedKeysSet, unsentKeysSet]);

  const handleSignOut = useCallback(async () => {
    if (pendingRefreshTimerRef.current) {
      clearTimeout(pendingRefreshTimerRef.current);
      pendingRefreshTimerRef.current = null;
    }
    refreshPendingRef.current = false;
    refreshInFlightRef.current = false;
    lastRefreshCompletedAtRef.current = 0;
    lastSyncedPermitsRef.current = null;
    lastSyncedActionTsRef.current = 0;
    initialSupabaseSyncDone.current = false;
    authSessionRef.current = null;
    setAuthSession(null);
    setIsSyncing(false);
    setIsLoadingHistory(false);
    setCloudSyncError(null);
    setIsSupabaseActive(false);
    updateDispatchHistoryLoaded(!isSupabaseConfigured() || storageModeRef.current === "offline");

    const client = getSupabaseClient();
    if (client) {
      try {
        await client.auth.signOut();
      } catch (err) {
        console.error("Failed to sign out of Supabase:", err);
      }
    }
  }, []);

  if (isSupabaseConfigured() && isAuthChecking) {
    return (
      <div className="park-app min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-[400px] rounded-2xl bg-white dark:bg-[#07152b] border border-slate-200 dark:border-[#163657] shadow-xl p-8 flex flex-col items-center text-center">
          <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-md shadow-blue-600/25 mb-4">
            <Lock className="w-5 h-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
            Checking session…
          </p>
        </div>
      </div>
    );
  }

  if (isSupabaseConfigured() && !authSession) {
    return (
      <LoginScreen
        onSignedIn={(session) => {
          authSessionRef.current = session;
          setAuthSession(session);
          setIsAuthChecking(false);
        }}
      />
    );
  }

  return (
    <div className="park-app" id="print-root-container">
      <style>{`@media print { body { background:#fff !important; } .no-print, .data-sidebar, .form-panel, .dispatch-panel, .park-view-tabs { display:none !important; } #print-card-wrapper { display:block !important; position:fixed !important; inset:0 !important; margin:auto !important; width:370px !important; height:max-content !important; } #print-card-content { box-shadow:none !important; } }`}</style>
      {syncToast && (
        <div className={`park-toast ${syncToast.type}`}>
          {syncToast.type === "success" ? (
            <CheckCircle2 aria-hidden="true" />
          ) : syncToast.type === "warning" ? (
            <AlertTriangle aria-hidden="true" />
          ) : syncToast.type === "error" ? (
            <AlertCircle aria-hidden="true" />
          ) : (
            <Info aria-hidden="true" />
          )}
          <span>{syncToast.message}</span>
          {syncToast.actionLabel && syncToast.onAction && (
            <button 
              type="button" 
              onClick={syncToast.onAction}
              className="ml-2 underline font-semibold text-white hover:text-blue-100 cursor-pointer"
            >
              {syncToast.actionLabel}
            </button>
          )}
        </div>
      )}

      {stalePermitsModalData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white dark:bg-[#061424] border border-slate-200 dark:border-[#163657] rounded-2xl p-6 max-w-lg w-full mx-4 shadow-2xl text-slate-800 dark:text-slate-100">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-amber-500" />
                <span>Assigned Permits Holding Missing Codes (Stale)</span>
              </h3>
              <button 
                type="button" 
                onClick={() => setStalePermitsModalData(null)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
              The following assigned permits hold voucher codes that are missing from the latest uploaded export file.
            </p>
            <div className="max-h-60 overflow-y-auto border border-slate-200 dark:border-[#163657] rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-[#081b30] text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-[#163657]">
                  <tr>
                    <th className="py-2.5 px-3">ID</th>
                    <th className="py-2.5 px-3">VRM</th>
                    <th className="py-2.5 px-3">Code</th>
                    <th className="py-2.5 px-3">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#102947]">
                  {stalePermitsModalData.map((p, i) => (
                    <tr key={`stale_${p.id}_${i}`} className="hover:bg-slate-50 dark:hover:bg-[#0c233d]/50">
                      <td className="py-2 px-3 font-mono">{p.id}</td>
                      <td className="py-2 px-3 font-mono font-bold">{p.vrm}</td>
                      <td className="py-2 px-3 font-mono text-amber-600 dark:text-amber-400 font-bold">{p.code}</td>
                      <td className="py-2 px-3 font-mono">{p.date}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setStalePermitsModalData(null)}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-sm cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <Header
        darkMode={darkMode}
        onToggleDarkMode={handleToggleDarkMode}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        onExportExcel={handleExportExcel}
        onCleanDatabase={handleCleanDatabase}
        onOpenBlocklist={handleOpenBlocklist}
        storageMode={storageMode}
        onToggleStorageMode={handleToggleStorageMode}
        isSyncing={isSyncing}
        onSyncNow={handleManualSync}
        totalRecordsCount={totalRecordsCount > 0 ? totalRecordsCount : enrichedDatabase.length}
        dispatchedCount={dispatchedCount}
        vouchersCount={vouchersDatabase.length}
        onOutlook={handleHeaderSend}
        onEmail={handleHeaderSend}
        onPrint={handleHeaderPrint}
        userEmail={authSession?.user?.email ?? null}
        onSignOut={isSupabaseConfigured() && authSession ? handleSignOut : undefined}
        reappliedNotices={reappliedNotices}
        onClickReappliedNotice={handleSelectReappliedFilter}
      />

      {activeTab === "dispatcher" && (
        <main className="w-full flex flex-col gap-4">
          {cloudSyncError && storageMode === "cloud" && (
            <div
              role="alert"
              className="no-print mx-auto w-full max-w-[1600px] px-4 py-2.5 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3 text-xs font-medium shadow-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate">
                  Cloud sync issue: {cloudSyncError}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleManualSync}
                  disabled={isSyncing}
                  className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-semibold cursor-pointer transition-colors"
                >
                  {isSyncing ? "Syncing..." : "Retry Sync"}
                </button>
                <button
                  type="button"
                  onClick={() => setCloudSyncError(null)}
                  className="p-1 rounded-md text-amber-700 dark:text-amber-300 hover:bg-amber-200/50 dark:hover:bg-amber-900/50 cursor-pointer"
                  title="Dismiss sync warning"
                  aria-label="Dismiss sync warning"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          <CsvDatabasePanel
            ref={csvPanelRef}
            database={enrichedDatabase}
            totalRecordsCount={totalRecordsCount > 0 ? totalRecordsCount : enrichedDatabase.length}
            onDatabaseChange={handleDatabaseChange}
            vouchersDatabase={vouchersDatabase}
            onVouchersDatabaseChange={handleVouchersDatabaseChange}
            onSelectRecord={handleSelectRecordQuickSearch}
            onRefreshDatabase={refreshDatabase}
            dispatchedKeys={dispatchedKeys}
            dispatchDates={dispatchDates}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            dateRangeFilter={dateRangeFilter}
            onDateRangeFilterChange={handleDateRangeFilterChange}
            isLoadingHistory={isLoadingHistory}
            processingDate={formData.todayDate || getTodayISO()}
            onProcessingDateChange={handleProcessingDateChange}
            customVouchersMap={customVouchers}
          />

          <DispatchCentre
            database={enrichedDatabase}
            vouchersDatabase={vouchersDatabase}
            dispatchedKeys={dispatchedKeys}
            unsentKeys={unsentKeys}
            dispatchHistoryLoaded={dispatchHistoryLoaded}
            dispatchDates={dispatchDates}
            customVouchers={customVouchers}
            processingDate={formData.todayDate || getTodayISO()}
            formData={formData}
            totalRecordsCount={totalRecordsCount > 0 ? totalRecordsCount : enrichedDatabase.length}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            onSelectRecord={handleSelectRecord}
            onSendRecord={handleDispatchRecord}
            onUnsendRecord={handleUnsendRecord}
            onResendRecord={handleResendRecord}
            emailTracking={emailTracking}
            onBulkEmail={handleBulkEmail}
            onClear={handleClear}
            onChangeFormData={handleUpdate}
            dateRangeFilter={dateRangeFilter}
            onDateRangeFilterChange={handleDateRangeFilterChange}
            isLoadingHistory={isLoadingHistory}
            onBrowseConcessions={handleBrowseConcessions}
            onBrowseVouchers={handleBrowseVouchers}
            onResetVouchers={handleResetVouchers}
            onEditRecord={handleEditRecord}
            onSaveRecord={handleSaveRecord}
            onPreviewRecord={handlePreviewRecord}
            onReappliedNoticesChange={setReappliedNotices}
            requestedStatusFilter={requestedStatusFilter}
          />

          <HiddenPermitCardEngine
            cardRef={permitCardRef}
            data={formData}
            database={enrichedDatabase}
            vouchersDatabase={vouchersDatabase}
            dispatchedKeys={dispatchedKeys}
            unsentKeys={unsentKeys}
            dispatchHistoryLoaded={dispatchHistoryLoaded}
            dispatchBy={dispatchBy}
            emailTracking={emailTracking}
            markAsDispatched={markAsDispatched}
            unmarkAsDispatched={unmarkAsDispatched}
            onSelectRecord={handleSelectRecord}
            onChange={handleUpdate}
            onSaveRecord={handleSaveRecord}
          />
        </main>
      )}

      {/* Permit Card Modal Preview */}
      {isPreviewCardOpen && (
        <div 
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-fadeIn"
          onClick={() => setIsPreviewCardOpen(false)}
        >
          <div 
            className="relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-[402px] p-4 flex flex-col items-center text-left my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="w-full flex items-center justify-between pb-3 mb-3 border-b border-slate-200 dark:border-slate-800 select-none">
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-sm text-slate-900 dark:text-white">Permit Card Preview</span>
                {formData.vrm && (
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/50 text-amber-950 dark:text-amber-300 border border-yellow-200 dark:border-yellow-900/50 uppercase">
                    {formData.vrm}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsPreviewCardOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                title="Close preview (Esc)"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* The Actual PermitCard Visual Component */}
            <div className="w-full flex justify-center">
              <PermitCard
                previewOnly={true}
                data={formData}
                database={enrichedDatabase}
                vouchersDatabase={vouchersDatabase}
                dispatchedKeys={dispatchedKeys}
                unsentKeys={unsentKeys}
                dispatchHistoryLoaded={dispatchHistoryLoaded}
                dispatchBy={dispatchBy}
                emailTracking={emailTracking}
                markAsDispatched={markAsDispatched}
                unmarkAsDispatched={unmarkAsDispatched}
                onSelectRecord={handleSelectRecord}
                onChange={handleUpdate}
              />
            </div>
          </div>
        </div>
      )}

      {/* Blocklist Management Modal Panel */}
      <BlocklistPanel 
        isOpen={showBlocklist} 
        onClose={() => setShowBlocklist(false)} 
        database={enrichedDatabase}
      />

      {/* Edit Permit Record Modal */}
      <EditRecordModal
        isOpen={isEditModalOpen}
        record={editingRecord}
        resolvedVoucherCode={editingResolvedVoucherCode}
        database={enrichedDatabase}
        vouchersDatabase={vouchersDatabase}
        dispatchedKeys={dispatchedKeys}
        unsentKeys={unsentKeys}
        dispatchHistoryLoaded={dispatchHistoryLoaded}
        emailTracking={emailTracking}
        onClose={() => {
          setIsEditModalOpen(false);
          setEditingRecord(null);
          setEditingResolvedVoucherCode("");
        }}
        onSave={handleSaveRecord}
        onChangeFormData={handleUpdate}
      />
    </div>
  );
}