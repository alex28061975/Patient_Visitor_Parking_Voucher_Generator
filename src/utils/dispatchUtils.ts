import { CsvPermitRecord, getTodayISO, parseDateToISO, cleanVoucherCodeValue, addDays, formatDateDDMM, toFastStringSet } from "./csvParser";
import {
  syncDispatchedToSupabase,
  syncReplacementSentToSupabase,
  deleteDispatchedKeysFromSupabase,
  fetchDispatchedFromSupabase,
  checkDispatchedKeysViaServer,
  testDispatchedWriteViaServer
} from "../lib/supabase";
import { safeLocalStorage } from "./safeLocalStorage";

/**
 * Helper to compute a simple 32-bit FNV-1a hash string for deterministic fallback key generation
 */
function hashString(str: string): string {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Returns the strictly unique primary key for a permit record.
 * Uses record.formId || record.id. If missing, computes a deterministic fallback key
 * based on stable record properties without mutating the input record object.
 * DO NOT use VRM alone for dispatch state checking.
 */
export function getRecordPrimaryKey(
  record?: CsvPermitRecord | null,
  fallbackVrm?: string | null,
  fallbackDate?: string | null
): string {
  if (!record) return "";

  if (record.formId !== undefined && record.formId !== null && String(record.formId).trim() !== "") {
    return String(record.formId).trim();
  }

  if (record.id !== undefined && record.id !== null && String(record.id).trim() !== "") {
    return String(record.id).trim();
  }

  // Canonical primary key without mutable driver-field hashes
  const vrm = (record.vrm || fallbackVrm || "").toString().trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const dateRequired = (record.dateRequired || record.validFrom || record.todayDate || fallbackDate || "").toString().trim();
  if (vrm && dateRequired) {
    return `${vrm}_${dateRequired}`;
  }
  if (vrm) {
    return vrm;
  }

  return "";
}

/**
 * Resolves all strict Form ID key aliases for a permit record.
 * STRICTLY ISOLATED TO FORM ID / RECORD ID ONLY — NEVER MATCHES BY VRM ALONE.
 */
export function getRecordKeys(
  record?: CsvPermitRecord | null,
  _vrm?: string | null,
  _name?: string | null,
  _dateRequired?: string | null
): string[] {
  if (!record) return [];

  const keys = new Set<string>();
  const add = (k?: string | number | null) => {
    if (k === undefined || k === null) return;
    const str = String(k).trim();
    if (str) keys.add(str);
  };

  const hasFormId = record.formId !== undefined && record.formId !== null && String(record.formId).trim() !== "";
  const hasId = record.id !== undefined && record.id !== null && String(record.id).trim() !== "";
  const hasIdOrFormId = hasFormId || hasId;

  const pk = getRecordPrimaryKey(record);
  if (pk) {
    add(pk);
    const cleanNum = pk.replace(/[^0-9]/g, "");
    if (cleanNum) {
      add(cleanNum);
      add(`FORM_${cleanNum}`);
    }
  }

  if (record.id) {
    const idStr = String(record.id).trim();
    add(idStr);
    const cleanNum = idStr.replace(/[^0-9]/g, "");
    if (cleanNum) {
      add(cleanNum);
      add(`FORM_${cleanNum}`);
    }
  }

  if (record.formId) {
    const formIdStr = String(record.formId).trim();
    add(formIdStr);
    const cleanNum = formIdStr.replace(/[^0-9]/g, "");
    if (cleanNum) {
      add(cleanNum);
      add(`FORM_${cleanNum}`);
    }
  }

  // Backwards-compatible fallback hash only for records with no id or formId
  if (!hasIdOrFormId) {
    const vrm = (record.vrm || _vrm || "").toString().trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    const email = (record.email || record.driverEmail || "").toString().trim().toLowerCase();
    const dateRequired = (record.dateRequired || record.validFrom || record.todayDate || _dateRequired || "").toString().trim();
    const driverName = (record.driverName || record.name || _name || "").toString().trim().toLowerCase();
    const stableSeed = `${vrm}_${email}_${dateRequired}_${driverName}`;
    if (stableSeed.replace(/_/g, "").length > 0) {
      add(`rec_${hashString(stableSeed)}`);
    }
  }

  return Array.from(keys);
}

/**
 * Gets the PRIMARY dispatch key for a record (Form ID based).
 * Strictly returns the unique Form ID primary key.
 */
export function getPrimaryDispatchKey(
  record?: CsvPermitRecord | any | null,
  fallbackVrm?: string | null,
  fallbackDate?: string | null
): string {
  return getRecordPrimaryKey(record, fallbackVrm, fallbackDate);
}

export function formatReappliedNoticeText(
  origSentPermit: CsvPermitRecord,
  dispatchDates?: Record<string, string>
): string {
  const origSentDate =
    dispatchDates?.[getPrimaryDispatchKey(origSentPermit)] ||
    origSentPermit.dispatchedAt ||
    origSentPermit.dateRequired ||
    origSentPermit.validFrom;
  const origValidTo =
    origSentPermit.validTo ||
    origSentPermit.dateExpiry ||
    addDays(parseDateToISO(origSentPermit.dateRequired || origSentPermit.validFrom || "") || getTodayISO(), 6);
  const origId = origSentPermit.formId || origSentPermit.id;
  return `Re-applied · original sent ${formatDateDDMM(origSentDate)}, valid until ${formatDateDDMM(origValidTo)} (#${origId})`;
}

/**
 * Synchronously check if a record is dispatched by checking against pre-fetched dispatched Form IDs
 * and unsent keys from Supabase dispatch logs.
 *
 * Strict One-by-One Derivation: Returns true ONLY if a Form ID key specific to this record exists in dispatchedKeys.
 */
export function checkIsRecordDispatched(
  record?: CsvPermitRecord | any | null,
  _vrm?: string | null,
  _name?: string | null,
  _dateRequired?: string | null,
  dispatchedKeys?: string[] | Set<string>,
  unsentKeys?: string[] | Set<string>
): boolean {
  if (!record) return false;

  const recordKeys = getRecordKeys(record, _vrm, _name, _dateRequired);
  if (recordKeys.length === 0) return false;

  const dispatchedSet = toFastStringSet(dispatchedKeys);
  const unsentSet = toFastStringSet(unsentKeys);

  // If explicitly unmarked as dispatched / marked unsent in current session
  if (unsentSet && unsentSet.size > 0) {
    for (const k of recordKeys) {
      if (unsentSet.has(k)) {
        return false;
      }
    }
  }

  // Check if any resolved Form ID key alias for this specific record exists in dispatchedSet
  if (dispatchedSet && dispatchedSet.size > 0) {
    for (const k of recordKeys) {
      if (dispatchedSet.has(k)) {
        return true;
      }
    }
  }

  // Default: unrecorded records are strictly Pending (false)
  return false;
}

export const RECENT_DISPATCH_PROTECT_MS = 15000;

/**
 * Merges a fetched dispatched_history snapshot with recently confirmed local sends
 * so an in-flight/stale read cannot flip a just-sent permit back to PENDING.
 * Explicit unsent overrides always take precedence and prune stale entries.
 */
export function mergeDispatchedSnapshotWithRecentKeys(params: {
  snapshotKeys: string[];
  snapshotDates: Record<string, string>;
  snapshotBy: Record<string, string>;
  unsentKeys: Iterable<string>;
  recentDispatchedAtByKey: Map<string, number>;
  localDates: Record<string, string>;
  localBy: Record<string, string>;
  nowMs?: number;
  ttlMs?: number;
}): {
  dispatchedKeys: string[];
  dispatchDates: Record<string, string>;
  dispatchBy: Record<string, string>;
} {
  const nowMs = params.nowMs ?? Date.now();
  const ttlMs = params.ttlMs ?? RECENT_DISPATCH_PROTECT_MS;
  const unsentSet = new Set(params.unsentKeys);
  const keySet = new Set(params.snapshotKeys.filter((k) => !unsentSet.has(k)));
  const dispatchDates = { ...params.snapshotDates };
  const dispatchBy = { ...params.snapshotBy };

  for (const [key, markedAt] of Array.from(params.recentDispatchedAtByKey.entries())) {
    if (unsentSet.has(key) || keySet.has(key) || nowMs - markedAt >= ttlMs) {
      params.recentDispatchedAtByKey.delete(key);
      continue;
    }
    keySet.add(key);
    if (!dispatchDates[key] && params.localDates[key]) dispatchDates[key] = params.localDates[key];
    if (!dispatchBy[key] && params.localBy[key]) dispatchBy[key] = params.localBy[key];
  }

  return {
    dispatchedKeys: Array.from(keySet),
    dispatchDates,
    dispatchBy
  };
}

/**
 * Async check if a record is dispatched by querying Supabase directly by Form ID
 */
export async function checkIsRecordDispatchedAsync(
  record?: CsvPermitRecord | null
): Promise<boolean> {
  if (!record) return false;

  const primaryKey = getRecordPrimaryKey(record);
  if (!primaryKey) return false;

  try {
    const recordKeys = getRecordKeys(record);
    const data = await checkDispatchedKeysViaServer(recordKeys, false);
    return Array.isArray(data) && data.length > 0;
  } catch (error) {
    console.error('Error checking dispatch status:', error);
    return false;
  }
}

/**
 * Alias for backward compatibility
 */
export const checkIsRecordDispatchedSync = checkIsRecordDispatched;

/**
 * Batch check dispatch status for multiple records by Form ID
 */
export async function batchCheckIsRecordDispatched(
  records: CsvPermitRecord[]
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();

  if (!records || records.length === 0) return result;

  const allKeysToQuery: string[] = [];
  const keyToRecordPk = new Map<string, string>();

  for (const record of records) {
    const pk = getRecordPrimaryKey(record);
    if (pk) {
      result.set(pk, false);
      const keys = getRecordKeys(record);
      for (const k of keys) {
        allKeysToQuery.push(k);
        keyToRecordPk.set(k, pk);
      }
    }
  }

  if (allKeysToQuery.length === 0) return result;

  try {
    const data = await checkDispatchedKeysViaServer(allKeysToQuery, false);
    if (data && Array.isArray(data)) {
      for (const item of data) {
        const pk = keyToRecordPk.get(item.key) || item.key;
        result.set(pk, true);
      }
    }

    return result;
  } catch (error) {
    console.error('Error batch checking dispatch status:', error);
    return result;
  }
}

/**
 * Mark a record as dispatched in Supabase by strict Form ID
 */
export async function markRecordAsDispatched(
  record: CsvPermitRecord,
  dispatchedBy?: string,
  _notes?: string,
  recipientEmailOverride?: string
): Promise<{ success: boolean; error?: string; isRlsError?: boolean }> {
  const primaryKey = getRecordPrimaryKey(record);
  if (!primaryKey) {
    return { success: false, error: 'Could not generate dispatch key from record Form ID' };
  }

  const todayISO = getTodayISO();
  const dispatchedByName = dispatchedBy || 'System User';
  const emailToLog = (recipientEmailOverride ?? record.email ?? '').toLowerCase().trim() || undefined;

  try {
    // Single consolidated write per send action using the primary Form ID dispatch key
    const syncRes = await syncDispatchedToSupabase(
      primaryKey,
      todayISO,
      dispatchedByName,
      record.vrm,
      emailToLog
    );

    if (!syncRes.success) {
      return {
        success: false,
        error: syncRes.error || 'Failed to write dispatch status to database',
        isRlsError: syncRes.isRlsError
      };
    }

    const repSentAt = typeof record.replacementSentAt === 'string' ? record.replacementSentAt.trim() : '';
    if (repSentAt) {
      const repSyncRes = await syncReplacementSentToSupabase(record, repSentAt, dispatchedByName);
      if (!repSyncRes.success) {
        return {
          success: false,
          error: repSyncRes.error || 'Failed to save replacement send timestamp to database',
          isRlsError: repSyncRes.isRlsError
        };
      }
    }

    return { success: true };
  } catch (error: any) {
    console.error('Error marking record as dispatched:', error);
    return { success: false, error: error.message || 'Unknown database error' };
  }
}

/**
 * Unmark a record as dispatched (remove from Supabase by Form ID)
 */
export async function unmarkRecordAsDispatched(
  record: CsvPermitRecord
): Promise<{ success: boolean; error?: string }> {
  const primaryKey = getRecordPrimaryKey(record);
  if (!primaryKey) {
    return { success: false, error: 'Could not generate dispatch key from record Form ID' };
  }

  try {
    const allKeys = getRecordKeys(record);
    const keysToDelete = Array.from(new Set([primaryKey, ...allKeys]));
    const deletedOk = await deleteDispatchedKeysFromSupabase(keysToDelete);
    if (!deletedOk) {
      return { success: false, error: 'Failed to remove dispatch status in database' };
    }

    return { success: true };
  } catch (error: any) {
    console.error('Error unmarking record as dispatched:', error);
    return { success: false, error: error.message || 'Unknown database error' };
  }
}

/**
 * Fetch dispatched Form IDs directly from Supabase (Source of Truth)
 */
export async function fetchDispatchedFormIdsFromSupabase(): Promise<{
  dispatchedKeys: string[];
  dispatchDates: Record<string, string>;
  dispatchBy: Record<string, string>;
  replacementSentAtByKey?: Record<string, string>;
} | null> {
  return fetchDispatchedFromSupabase();
}

/**
 * Get all dispatched keys from Supabase (for initial load)
 */
export async function getAllDispatchedKeys(): Promise<string[]> {
  try {
    const res = await fetchDispatchedFromSupabase();
    return res?.dispatchedKeys || [];
  } catch (error) {
    console.error('Error getting all dispatched keys:', error);
    return [];
  }
}

/**
 * Get dispatch history for a record by Form ID
 */
export async function getRecordDispatchHistory(
  record: CsvPermitRecord
): Promise<any[]> {
  const primaryKey = getRecordPrimaryKey(record);
  if (!primaryKey) return [];

  try {
    const allKeys = getRecordKeys(record);
    return await checkDispatchedKeysViaServer(allKeys, true);
  } catch (error) {
    console.error('Error getting dispatch history:', error);
    return [];
  }
}

/**
 * Checks if a VRM is a placeholder or unassigned string
 */
export function isPlaceholderVrm(vrm?: string | null): boolean {
  if (!vrm) return true;
  const clean = String(vrm).trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!clean || clean.length < 2) return true;
  return (
    clean === "PENDING" ||
    clean === "NONE" ||
    clean === "NULL" ||
    clean === "UNDEFINED" ||
    clean === "NA" ||
    clean === "UNKNOWN" ||
    clean === "TBC" ||
    clean === "EMPTY" ||
    clean === "NOTSET" ||
    clean === "DEFAULT"
  );
}

/**
 * Extracts a normalized, canonical permit key from id or formId, stripping '#' prefixes
 */
export function getNormalizedPermitKey(record: any): string {
  if (!record) return "";
  const clean = (v: any): string => {
    if (v === undefined || v === null) return "";
    const s = String(v).trim().replace(/^#/, "");
    if (!s || s === "-" || s.toLowerCase() === "undefined" || s.toLowerCase() === "null") return "";
    return s;
  };
  const formId = clean(record.formId);
  const id = clean(record.id);
  if (formId && !formId.startsWith("row-")) return formId;
  if (id && !id.startsWith("row-")) return id;
  return formId || id;
}

/**
 * Checks if two permit records or record-like objects match by Form ID, ID, or VRM + Date
 */
export function isRecordMatch(r1?: any, r2?: any): boolean {
  if (!r1 || !r2) return false;
  if (r1 === r2) return true;

  const clean = (v: any): string => {
    if (v === undefined || v === null) return "";
    const s = String(v).trim().replace(/^#/, "");
    if (!s || s === "-" || s.toLowerCase() === "undefined" || s.toLowerCase() === "null") return "";
    return s;
  };

  const id1 = clean(r1.id);
  const formId1 = clean(r1.formId);
  const id2 = clean(r2.id);
  const formId2 = clean(r2.formId);

  const hasId1 = Boolean(id1 || formId1);
  const hasId2 = Boolean(id2 || formId2);

  // If BOTH records have an ID or Form ID, they MUST match on ID.
  // If their IDs do not match, they are definitely DIFFERENT records.
  // Under NO circumstances should they fall through to VRM matching!
  if (hasId1 && hasId2) {
    return Boolean(
      (id1 && id2 && id1 === id2) ||
      (formId1 && formId2 && formId1 === formId2) ||
      (id1 && formId2 && id1 === formId2) ||
      (formId1 && id2 && formId1 === id2)
    );
  }

  // If one or both records lack an ID (e.g. comparing with a form input),
  // match ONLY if both have a valid, non-placeholder VRM and matching dates.
  const vrm1 = String(r1.vrm || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const vrm2 = String(r2.vrm || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (isPlaceholderVrm(vrm1) || isPlaceholderVrm(vrm2)) {
    return false;
  }

  if (vrm1 === vrm2) {
    const d1 = parseDateToISO(r1.validFrom || r1.dateRequired || r1.todayDate) || "";
    const d2 = parseDateToISO(r2.validFrom || r2.dateRequired || r2.todayDate) || "";
    if (d1 && d2 && d1 === d2) return true;
  }

  return false;
}

/**
 * Tests whether dispatched_history table is currently accepting writes from the anon client
 */
export async function testDispatchedHistoryWrite(): Promise<{ writable: boolean; isRlsError?: boolean; error?: string }> {
  return testDispatchedWriteViaServer();
}

/**
 * Gets count of dispatches waiting in the pending queue
 */
export function getPendingDispatchesCount(): number {
  try {
    const raw = safeLocalStorage.getItem("concessions_pending_dispatches");
    if (!raw) return 0;
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Syncs any pending locally-saved dispatches to Supabase
 */
export async function syncPendingDispatches(): Promise<{ synced: number; remaining: number; rlsBlocked?: boolean }> {
  try {
    const raw = safeLocalStorage.getItem("concessions_pending_dispatches");
    if (!raw) return { synced: 0, remaining: 0 };
    const list: Array<{ key: string; date: string; by: string; vrm?: string; email?: string }> = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) return { synced: 0, remaining: 0 };

    const remaining: typeof list = [];
    let synced = 0;
    let rlsBlocked = false;

    for (const item of list) {
      if (rlsBlocked) {
        remaining.push(item);
        continue;
      }
      const res = await syncDispatchedToSupabase(item.key, item.date, item.by, item.vrm, item.email);
      if (res.success) {
        synced++;
      } else {
        remaining.push(item);
        if (res.isRlsError) {
          rlsBlocked = true;
        }
      }
    }

    if (remaining.length > 0) {
      safeLocalStorage.setItem("concessions_pending_dispatches", JSON.stringify(remaining));
    } else {
      safeLocalStorage.removeItem("concessions_pending_dispatches");
    }

    return { synced, remaining: remaining.length, rlsBlocked };
  } catch (err) {
    console.error("Error syncing pending dispatches:", err);
    return { synced: 0, remaining: 0 };
  }
}

/**
 * The single canonical state transition for an explicitly assigned replacement record.
 * Preserves existing voucherCode, prePaidCode, voucherCodesText and status.
 */
export function buildReplacementRecord(record: any, selectedCode: string) {
  const currentCode = record?.voucherCode || record?.prePaidCode || record?.voucherCodesText || "";
  const cleanCurr = cleanVoucherCodeValue(currentCode).trim().toUpperCase();
  const validOrig = cleanCurr && cleanCurr !== "-" && cleanCurr !== "CANCELLED" ? cleanCurr : undefined;
  return {
    ...record,
    originalVoucherCode: record?.originalVoucherCode || validOrig,
    replacementCode: selectedCode,
    isResend: true as const,
    emailType: "RESEND_CONCESSION" as const,
    emailTemplate: "replacement" as const,
    voucherCode: record?.voucherCode,
    prePaidCode: record?.prePaidCode,
    voucherCodesText: record?.voucherCodesText,
    status: record?.status
  };
}

export function buildExplicitReplacementState(currentRec: any, selectedCode: string) {
  return buildReplacementRecord(currentRec, selectedCode);
}

/**
 * Builds the complete form update used by the Choose a code workflow.
 */
export function buildReplacementFormUpdate(currentRec: any, selectedCode: string) {
  return {
    id: currentRec?.id,
    formId: currentRec?.formId,
    vrm: currentRec?.vrm,
    ...buildExplicitReplacementState(currentRec, selectedCode),
    voucherCodesText: selectedCode,
    status: "Pending"
  };
}

export type PermitStatusType = 'BLOCKED' | 'CANCELLED' | 'REPLACEMENT' | 'SENT' | 'PENDING';
export type PermitActionLabel = 'Blocked' | 'Resend' | 'Unsend' | 'Send';

/**
 * Computes authoritative row status and action label from flag inputs
 */
export function getRowState({
  isBlocked,
  isCancelled,
  isDispatched,
  replacementPending
}: {
  isBlocked?: boolean;
  isCancelled?: boolean;
  isDispatched?: boolean;
  replacementPending?: boolean;
}): { status: PermitStatusType; actionLabel: PermitActionLabel } {
  if (isBlocked) {
    return { status: 'BLOCKED', actionLabel: 'Blocked' };
  }
  if (isCancelled) {
    return { status: 'CANCELLED', actionLabel: isDispatched ? 'Unsend' : 'Send' };
  }
  if (replacementPending) {
    return { status: 'REPLACEMENT', actionLabel: 'Resend' };
  }
  if (isDispatched) {
    return { status: 'SENT', actionLabel: 'Unsend' };
  }
  return { status: 'PENDING', actionLabel: 'Send' };
}

/**
 * Resolves authoritative status for Edit Record workflow with strict explicit UNSEND precedence over dispatched status
 */
export function resolveEditRecordStatus(
  record?: CsvPermitRecord | any | null,
  dispatchedKeys?: string[] | Set<string>,
  unsentKeys?: string[] | Set<string>
): string {
  if (!record) return "PENDING";
  const recordKeys = getRecordKeys(record);
  const unsentSet = unsentKeys ? (Array.isArray(unsentKeys) ? new Set(unsentKeys) : unsentKeys) : new Set<string>();
  const isExplicitlyUnsent = recordKeys.some(k => unsentSet.has(k));

  const isDisp = checkIsRecordDispatched(
    record,
    record.vrm,
    record.driverName,
    record.dateRequired,
    dispatchedKeys,
    unsentKeys
  );

  // FIRST: If explicitly present in unsentKeys, status must be UNSENT
  if (isExplicitlyUnsent) {
    return "UNSENT";
  }
  // SECOND: Otherwise, if checkIsRecordDispatched confirms dispatched, status must be SENT
  if (isDisp) {
    return "SENT";
  }
  // THIRD: Normaliser returning exactly one of "PENDING" | "SENT" | "UNSENT" | "CANCELLED"
  const sUpper = String(record.status ?? "").trim().toUpperCase();
  if (sUpper === "CANCELLED" || record.isCancelled === true) return "CANCELLED";
  if (sUpper === "UNSENT") return "UNSENT";
  if (sUpper === "SENT" || sUpper === "DISPATCHED" || record.isDispatched === true) return "SENT";
  return "PENDING";
}

export interface ClipboardWriteSession {
  writePromise: Promise<void> | null;
  resolveBlob: (blob: Blob) => void;
  rejectBlob: (err: unknown) => void;
}

/**
 * Synchronously initiates a clipboard PNG write on the current click tick
 * using a deferred Blob promise so browser transient user activation is preserved
 * across downstream async lookups, QR generation, and database mutations.
 */
export function startQrClipboardWrite(): ClipboardWriteSession {
  let resolveBlob: (blob: Blob) => void = () => {};
  let rejectBlob: (err: unknown) => void = () => {};

  const qrBlobPromise = new Promise<Blob>((resolve, reject) => {
    resolveBlob = resolve;
    rejectBlob = reject;
  });
  // Attach noop catch so rejecting before ClipboardItem consumes it never causes unhandled rejections
  qrBlobPromise.catch(() => {});

  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return { writePromise: null, resolveBlob, rejectBlob };
  }

  try {
    const writePromise = navigator.clipboard.write([
      new ClipboardItem({ "image/png": qrBlobPromise }),
    ]);
    writePromise.catch(() => {});
    return { writePromise, resolveBlob, rejectBlob };
  } catch (err) {
    console.warn("Clipboard write initiation error:", err);
    return { writePromise: null, resolveBlob, rejectBlob };
  }
}

const normOptStr = (val?: string | number | null): string =>
  val === undefined || val === null ? "" : String(val);

function areRawSupabasePermitFieldsEqual(a: CsvPermitRecord, b: CsvPermitRecord): boolean {
  return (
    normOptStr(a.id) === normOptStr(b.id) &&
    normOptStr(a.formId) === normOptStr(b.formId) &&
    normOptStr(a.vrm) === normOptStr(b.vrm) &&
    normOptStr(a.driverName) === normOptStr(b.driverName) &&
    normOptStr(a.dateRequired) === normOptStr(b.dateRequired) &&
    normOptStr(a.dateExpiry) === normOptStr(b.dateExpiry) &&
    normOptStr(a.voucherCode) === normOptStr(b.voucherCode) &&
    normOptStr(a.replacementCode) === normOptStr(b.replacementCode) &&
    normOptStr(a.originalVoucherCode) === normOptStr(b.originalVoucherCode) &&
    normOptStr(a.preCancelVoucherCode) === normOptStr(b.preCancelVoucherCode) &&
    normOptStr(a.replacementSentAt) === normOptStr(b.replacementSentAt) &&
    normOptStr(a.noEmailResolvedAt) === normOptStr(b.noEmailResolvedAt) &&
    normOptStr(a.cancellationReason) === normOptStr(b.cancellationReason) &&
    normOptStr(a.email) === normOptStr(b.email) &&
    normOptStr(a.phone) === normOptStr(b.phone) &&
    normOptStr(a.ward) === normOptStr(b.ward) &&
    normOptStr(a.hospital) === normOptStr(b.hospital) &&
    normOptStr(a.startTime) === normOptStr(b.startTime) &&
    normOptStr(a.completionTime) === normOptStr(b.completionTime) &&
    normOptStr(a.createdAt) === normOptStr(b.createdAt)
  );
}

/**
 * Compares two raw hydrated Supabase permit snapshots (before autoCancelDuplicates derives
 * client-only fields like status/isCancelled). Returns true only if every synced permit key
 * and authoritative Supabase field is identical.
 */
export function areSupabasePermitSnapshotsEqual(
  prevSnapshot: CsvPermitRecord[] | null | undefined,
  nextSnapshot: CsvPermitRecord[] | null | undefined
): boolean {
  if (!prevSnapshot || !nextSnapshot) return false;
  if (prevSnapshot.length !== nextSnapshot.length) return false;

  const prevByKey = new Map<string, CsvPermitRecord>();
  for (let i = 0; i < prevSnapshot.length; i++) {
    const rec = prevSnapshot[i];
    const key = getNormalizedPermitKey(rec) || `__idx_${i}`;
    prevByKey.set(key, rec);
  }
  if (prevByKey.size !== prevSnapshot.length) {
    for (let i = 0; i < prevSnapshot.length; i++) {
      if (!areRawSupabasePermitFieldsEqual(prevSnapshot[i], nextSnapshot[i])) return false;
    }
    return true;
  }

  for (let i = 0; i < nextSnapshot.length; i++) {
    const target = nextSnapshot[i];
    const key = getNormalizedPermitKey(target) || `__idx_${i}`;
    const prev = prevByKey.get(key);
    if (!prev || !areRawSupabasePermitFieldsEqual(prev, target)) {
      return false;
    }
  }

  return true;
}

/**
 * Compares two reconciled permit arrays (after autoCancelDuplicates) so unchanged refreshes
 * do not trigger redundant React state updates or synchronous multi-MB localStorage writes.
 */
export function areReconciledPermitsEquivalent(
  currentDb: CsvPermitRecord[] | null | undefined,
  nextDb: CsvPermitRecord[] | null | undefined
): boolean {
  if (!currentDb || !nextDb) return false;
  if (currentDb.length !== nextDb.length) return false;

  const currentByKey = new Map<string, CsvPermitRecord>();
  for (let i = 0; i < currentDb.length; i++) {
    const rec = currentDb[i];
    const key = getNormalizedPermitKey(rec) || `__idx_${i}`;
    currentByKey.set(key, rec);
  }
  const useIndexFallback = currentByKey.size !== currentDb.length;

  for (let i = 0; i < nextDb.length; i++) {
    const b = nextDb[i];
    const a = useIndexFallback ? currentDb[i] : currentByKey.get(getNormalizedPermitKey(b) || `__idx_${i}`);
    if (!a) return false;
    if (
      !areRawSupabasePermitFieldsEqual(a, b) ||
      Boolean(a.isCancelled) !== Boolean(b.isCancelled) ||
      normOptStr(a.status) !== normOptStr(b.status) ||
      normOptStr(a.prePaidCode) !== normOptStr(b.prePaidCode) ||
      normOptStr(a.voucherCodesText) !== normOptStr(b.voucherCodesText) ||
      normOptStr(a.validFrom) !== normOptStr(b.validFrom) ||
      normOptStr(a.validTo) !== normOptStr(b.validTo) ||
      normOptStr(a.dispatchedAt) !== normOptStr(b.dispatchedAt)
    ) {
      return false;
    }
  }

  return true;
}



