import { CsvPermitRecord, getNumericFormId, getRecordSubmittedTimeMs, parseDateToISO } from "./csvParser";
import { isVrmSilentBlockedSync } from "../lib/blocklist";

const PLACEHOLDER_TEXT_VALUES = new Set([
  "",
  "-",
  "null",
  "undefined",
  "n/a",
  "na",
  "none",
  "unknown"
]);

const PLACEHOLDER_VRM_VALUES = new Set([
  "",
  "PENDING",
  "NULL",
  "UNDEFINED",
  "CANCELLED",
  "CANCELED",
  "BLOCKED",
  "REPLACED",
  "NA",
  "NONE",
  "UNKNOWN",
  "TBC",
  "TBA"
]);

export function normalizeEmailForVrmCheck(value?: string | null): string {
  const normalized = String(value || "").trim().toLowerCase().replace(/\s+/g, "");
  return PLACEHOLDER_TEXT_VALUES.has(normalized) ? "" : normalized;
}

export function normalizePhoneForVrmCheck(value?: string | null): string {
  const raw = String(value || "").trim();
  if (!raw || PLACEHOLDER_TEXT_VALUES.has(raw.toLowerCase())) return "";
  let digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0044")) {
    digits = digits.slice(4);
  } else if (digits.startsWith("44") && digits.length >= 11) {
    digits = digits.slice(2);
  }
  digits = digits.replace(/^0+/, "");
  return digits.length >= 7 ? digits : "";
}

export function normalizeNameForVrmCheck(value?: string | null): string {
  const normalized = String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
  return PLACEHOLDER_TEXT_VALUES.has(normalized) ? "" : normalized;
}

export function normalizeVrmForVrmCheck(value?: string | null): string {
  const normalized = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return PLACEHOLDER_VRM_VALUES.has(normalized) ? "" : normalized;
}

export function isVrmOverSevenChars(value?: string | null): boolean {
  const normalized = normalizeVrmForVrmCheck(value);
  if (!normalized) return false;
  return normalized.length > 7;
}

function getRecordIdentifier(record?: CsvPermitRecord | null): string {
  if (!record) return "";
  const raw = String(record.formId ?? record.id ?? "").trim().replace(/^#/, "");
  if (!raw || raw === "-" || raw.toLowerCase() === "undefined" || raw.toLowerCase() === "null") {
    return "";
  }
  return raw;
}

export function isRecordCancelledForVrmCheck(record?: CsvPermitRecord | null): boolean {
  if (!record) return true;
  if (record.isCancelled === true) return true;
  const statusUpper = String(record.status || "").trim().toUpperCase();
  if (
    statusUpper === "CANCELLED" ||
    statusUpper === "CANCELED" ||
    statusUpper === "BLOCKED" ||
    statusUpper === "REPLACED"
  ) {
    return true;
  }
  const codeUpper = String(record.voucherCode || "").trim().toUpperCase();
  if (codeUpper === "CANCELLED" || codeUpper === "CANCELED" || codeUpper === "BLOCKED") {
    return true;
  }
  const reasonUpper = String(record.cancellationReason || "").trim().toUpperCase();
  if (reasonUpper) {
    return true;
  }
  if (isVrmSilentBlockedSync(record.vrm)) {
    return true;
  }
  return false;
}

function getRecordDateISO(record?: CsvPermitRecord | null): string {
  if (!record) return "";
  const raw = record.dateRequired || record.validFrom || "";
  return raw ? parseDateToISO(String(raw)) || "" : "";
}

function isEarlierRecord(candidate: IndexedHistoryEntry, current: IndexedHistoryEntry): boolean {
  if (candidate.submittedMs > 0 && current.submittedMs > 0 && candidate.submittedMs !== current.submittedMs) {
    return candidate.submittedMs < current.submittedMs;
  }
  if (candidate.numericId > 0 && current.numericId > 0 && candidate.numericId !== current.numericId) {
    return candidate.numericId < current.numericId;
  }
  if (candidate.dateISO && current.dateISO && candidate.dateISO !== current.dateISO) {
    return candidate.dateISO < current.dateISO;
  }
  return false;
}

export interface IndexedHistoryEntry {
  record: CsvPermitRecord;
  id: string;
  idLower: string;
  numericId: number;
  vrm: string;
  email: string;
  phone: string;
  name: string;
  displayName: string;
  submittedMs: number;
  dateISO: string;
}

export interface VrmHistoryIndex {
  byEmail: Map<string, IndexedHistoryEntry[]>;
  byPhone: Map<string, IndexedHistoryEntry[]>;
}

function toIndexedEntry(record: CsvPermitRecord): IndexedHistoryEntry {
  const id = getRecordIdentifier(record);
  const rawName = String(record.driverName || record.name || "").trim();
  return {
    record,
    id,
    idLower: id.toLowerCase(),
    numericId: getNumericFormId(record),
    vrm: normalizeVrmForVrmCheck(record.vrm),
    email: normalizeEmailForVrmCheck(record.email || record.driverEmail),
    phone: normalizePhoneForVrmCheck(record.phone),
    name: normalizeNameForVrmCheck(rawName),
    displayName: rawName,
    submittedMs: getRecordSubmittedTimeMs(record),
    dateISO: getRecordDateISO(record)
  };
}

/**
 * Merges full history rows with currently loaded rows (deduped by ID, preferring loaded rows
 * so in-session edits to email/phone/VRM/cancellation status take effect immediately).
 */
export function mergePermitHistoryRecords(
  historyRecords: CsvPermitRecord[],
  loadedRecords: CsvPermitRecord[] = []
): CsvPermitRecord[] {
  const merged = new Map<string, CsvPermitRecord>();
  const withoutId: CsvPermitRecord[] = [];

  for (const rec of historyRecords) {
    if (!rec) continue;
    const id = getRecordIdentifier(rec).toLowerCase();
    if (id) {
      merged.set(id, rec);
    } else {
      withoutId.push(rec);
    }
  }

  for (const rec of loadedRecords) {
    if (!rec) continue;
    const id = getRecordIdentifier(rec).toLowerCase();
    if (id) {
      merged.set(id, rec);
    } else {
      withoutId.push(rec);
    }
  }

  return [...merged.values(), ...withoutId];
}

export function buildVrmHistoryIndex(historyRecords: CsvPermitRecord[]): VrmHistoryIndex {
  const byEmail = new Map<string, IndexedHistoryEntry[]>();
  const byPhone = new Map<string, IndexedHistoryEntry[]>();

  for (const rec of historyRecords) {
    if (!rec) continue;
    if (isRecordCancelledForVrmCheck(rec)) continue;
    const entry = toIndexedEntry(rec);
    if (!entry.vrm) continue;
    if (!entry.email && !entry.phone) continue;

    if (entry.email) {
      const list = byEmail.get(entry.email);
      if (list) list.push(entry);
      else byEmail.set(entry.email, [entry]);
    }
    if (entry.phone) {
      const list = byPhone.get(entry.phone);
      if (list) list.push(entry);
      else byPhone.set(entry.phone, [entry]);
    }
  }

  return { byEmail, byPhone };
}

export interface VrmHistoryMatchEntry {
  id: string;
  vrm: string;
  emailMatched: boolean;
  phoneMatched: boolean;
  nameMatched: boolean;
  driverName: string;
}

export interface VrmCheckResult {
  overSevenChars: boolean;
  historyMismatch: boolean;
  historyUnavailable: boolean;
  previousVrms: string[];
  previousRequestIds: string[];
  matches: VrmHistoryMatchEntry[];
  matchedEmail: boolean;
  matchedPhone: boolean;
  matchedName: boolean;
  matchedNameDisplay: string;
}

export function evaluateRecordVrmCheck(
  record: CsvPermitRecord,
  index: VrmHistoryIndex | null,
  historyUnavailable: boolean
): VrmCheckResult {
  const overSevenChars = isVrmOverSevenChars(record?.vrm);
  const emptyResult: VrmCheckResult = {
    overSevenChars,
    historyMismatch: false,
    historyUnavailable,
    previousVrms: [],
    previousRequestIds: [],
    matches: [],
    matchedEmail: false,
    matchedPhone: false,
    matchedName: false,
    matchedNameDisplay: ""
  };

  if (!record || historyUnavailable || !index) return emptyResult;
  if (isRecordCancelledForVrmCheck(record)) return emptyResult;

  const current = toIndexedEntry(record);
  if (!current.vrm || (!current.email && !current.phone)) {
    return emptyResult;
  }

  const candidates = new Map<string, IndexedHistoryEntry>();
  const addCandidate = (entry: IndexedHistoryEntry) => {
    if (entry.record === record) return;
    if (current.idLower && entry.idLower && entry.idLower === current.idLower) return;
    const dedupeKey = entry.idLower || `${entry.vrm}_${entry.submittedMs}_${entry.dateISO}`;
    if (!candidates.has(dedupeKey)) {
      candidates.set(dedupeKey, entry);
    }
  };

  if (current.email) {
    const emailMatches = index.byEmail.get(current.email);
    if (emailMatches) {
      for (const e of emailMatches) addCandidate(e);
    }
  }
  if (current.phone) {
    const phoneMatches = index.byPhone.get(current.phone);
    if (phoneMatches) {
      for (const e of phoneMatches) addCandidate(e);
    }
  }

  const earlierMatches: VrmHistoryMatchEntry[] = [];
  let matchedEmail = false;
  let matchedPhone = false;
  let matchedName = false;
  let matchedNameDisplay = "";

  for (const cand of candidates.values()) {
    if (!isEarlierRecord(cand, current)) continue;
    const emailMatched = Boolean(current.email && cand.email && current.email === cand.email);
    const phoneMatched = Boolean(current.phone && cand.phone && current.phone === cand.phone);
    // Name match alone never flags; only record it as extra detail when email or phone matched.
    if (!emailMatched && !phoneMatched) continue;

    if (cand.vrm === current.vrm) {
      // Person already used this VRM in an earlier non-cancelled request: do not flag.
      return emptyResult;
    }

    const nameMatched = Boolean(current.name && cand.name && current.name === cand.name);
    if (emailMatched) matchedEmail = true;
    if (phoneMatched) matchedPhone = true;
    if (nameMatched) {
      matchedName = true;
      if (!matchedNameDisplay && cand.displayName) {
        matchedNameDisplay = cand.displayName;
      }
    }

    earlierMatches.push({
      id: cand.id || "?",
      vrm: cand.vrm,
      emailMatched,
      phoneMatched,
      nameMatched,
      driverName: cand.displayName
    });
  }

  if (earlierMatches.length === 0) {
    return emptyResult;
  }

  // Sort newest-first by numeric ID when available for clean display
  earlierMatches.sort((a, b) => {
    const na = Number(a.id);
    const nb = Number(b.id);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
    return b.id.localeCompare(a.id);
  });

  const previousVrms = Array.from(new Set(earlierMatches.map(m => m.vrm)));
  const previousRequestIds = Array.from(new Set(earlierMatches.map(m => m.id)));

  return {
    overSevenChars,
    historyMismatch: true,
    historyUnavailable: false,
    previousVrms,
    previousRequestIds,
    matches: earlierMatches,
    matchedEmail,
    matchedPhone,
    matchedName,
    matchedNameDisplay
  };
}
