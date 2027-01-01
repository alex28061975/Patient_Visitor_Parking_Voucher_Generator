import React, { useMemo, useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { useTableVirtualizer } from "../utils/useTableVirtualizer";
import { 
  ChevronDown, 
  ChevronLeft,
  ChevronRight,
  Mail, 
  Send, 
  Archive, 
  Zap, 
  XSquare, 
  Calendar, 
  Building2, 
  Database, 
  CheckCircle,
  CheckCircle2, 
  XCircle,
  Lock, 
  RefreshCw,
  RotateCcw,
  Undo2,
  Download,
  QrCode,
  Search,
  X,
  Filter,
  Upload,
  Pencil,
  Eye,
  User,
  TrendingUp,
  Hourglass,
  MoreVertical,
  ShieldCheck,
  Car,
  Clock,
  AlertTriangle
} from "lucide-react";
import { 
  CsvPermitRecord, 
  ParsedVoucherData, 
  parseDateToISO, 
  parseDateRange,
  addDays, 
  getSpreadsheetMatchingAllocationsMap, 
  isDateRequiredOutsideValidWindow, 
  checkIsBlockedDuplicate,
  exportToExcel,
  isRecordCancelled,
  sortRecordsByFormIdDesc,
  getNumericFormId,
  extractRecordSubmissionTimeMs,
  getRequestedPermitDateISO,
  getRecordSubmittedDateISO,
  getTodayISO,
  formatSubmittedDateTime,
  getRecordSubmittedTimeMs,
  getUnusedVouchersForDate,
  getSpreadsheetMatchingAssignedCodes,
  getVoucherDateISO,
  cleanVoucherCodeValue,
  isVoucherCodeMatch,
  isVoucherInValidityPeriod,
  isVoucherAvailableStatus,
  toTitleCase,
  isValidVRM,
  isLikelyDriverName,
  cleanVrm,
  safeParseDateToTimestamp,
  safeParseDMYToISO,
  parseFullDateTimeMs,
  findOriginalSentPermit,
  findOriginalSentCandidate,
  findAutoNoEmailDuplicatesForSentPermit,
  findEarlierUnsentPermit,
  hasReplacementBeenSent,
  isSubmittedBeforeReplacementCutoff,
  getCancelledNoEmailResolution,
  getReplacedRowInfo,
  getReplacedRowBlockedMessage,
  findNewestReplacedRecipientForLiveRow,
  type RecipientOverride,
  type ReplacedRecipientCandidate
} from "../utils/csvParser";
import { checkIsRecordDispatched, isRecordMatch, isPlaceholderVrm, getPrimaryDispatchKey, getRecordPrimaryKey, getRecordKeys, buildReplacementFormUpdate, getRowState, startQrClipboardWrite, ClipboardWriteSession, formatReappliedNoticeText } from "../utils/dispatchUtils";
import { safeLocalStorage } from "../utils/safeLocalStorage";
import { isVrmSilentBlockedSync } from "../lib/blocklist";
import { fetchPermitVrmHistoryFromSupabase, type PermitVrmHistoryResult } from "../lib/supabase";
import { buildVrmHistoryIndex, evaluateRecordVrmCheck, mergePermitHistoryRecords, normalizeVrmForVrmCheck } from "../utils/vrmHistoryCheck";
import { RecipientChoiceModal } from "./RecipientChoiceModal";
import { RedConfirmModal } from "./RedConfirmModal";
import {
  isVoucherForPermitDateRange,
  getVoucherValidFromISO,
  getVoucherValidToISO,
  normalizeDateToISO,
  addDaysISO,
  computeVoucherBatchExpiryBadge,
  getSelectableActiveDateCodes,
  buildAssignedCodeSet,
  getPermitVoucherWindow,
  formatDateUK,
  getVoucherInventorySummary,
  getStockLevel,
  excludeRecordOwnCodes
} from "../utils/voucherValidation";
import {
  getWrongEmailReportEligibility,
  getWrongEmailReportContent,
  getCheckVrmEligibility,
  getCheckVrmContent,
  buildOutlookComposeUrl,
  resolveRequesterContactForRecord
} from "../utils/emailTemplateUtils";

export { isVoucherForPermitDateRange, getSelectableActiveDateCodes };

interface DispatchCentreProps {
  database: CsvPermitRecord[];
  vouchersDatabase: ParsedVoucherData[];
  dispatchedKeys: string[];
  unsentKeys?: string[];
  dispatchHistoryLoaded?: boolean;
  dispatchDates?: Record<string, string>;
  customVouchers?: Record<string, string>;
  processingDate: string;
  formData?: {
    todayDate?: string;
    validFrom?: string;
    validTo?: string;
    ward?: string;
    hospitalSite?: string;
    [key: string]: any;
  };
  totalRecordsCount?: number;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  onSelectRecord: (record: CsvPermitRecord) => void;
  onSendRecord?: (record: CsvPermitRecord, clipboardSession?: ClipboardWriteSession, recipientOverride?: RecipientOverride) => Promise<void> | void;
  onUnsendRecord?: (record: CsvPermitRecord) => Promise<boolean | void> | boolean | void;
  onSaveRecord?: (record: CsvPermitRecord) => Promise<boolean | void> | boolean | void;
  onBulkEmail?: () => void;
  onClear?: () => void;
  onChangeFormData?: (updates: any) => void;
  dateRangeFilter?: '7days' | '30days' | 'all';
  onDateRangeFilterChange?: (filter: '7days' | '30days' | 'all') => void;
  isLoadingHistory?: boolean;
  onBrowseConcessions?: () => void;
  onBrowseVouchers?: () => void;
  onResetVouchers?: () => Promise<any> | void;
  onEditRecord?: (record: CsvPermitRecord, resolvedCode?: string) => void;
  onResendRecord?: (record: CsvPermitRecord, clipboardSession?: ClipboardWriteSession, recipientOverride?: RecipientOverride) => Promise<void> | void;
  onPreviewRecord?: (record: CsvPermitRecord) => void;
  emailTracking?: Record<string, { status: "SENT"; sentAt?: string; trackingId?: string }>;
  onReappliedNoticesChange?: (notices: string[]) => void;
  requestedStatusFilter?: { status: "ALL" | "PENDING" | "SENT" | "CANCELLED" | "REPLACED" | "BLOCKED" | "REPLACEMENT" | "REAPPLIED"; seq: number } | null;
  vrmHistoryLoader?: () => Promise<PermitVrmHistoryResult>;
}

const formatDate = (dateStr?: any) => {
  if (!dateStr) return "-";
  const s = String(dateStr).trim();
  if (!s || s === "-" || s === "—" || s.toLowerCase() === "null" || s.toLowerCase() === "undefined") return "-";
  const iso = parseDateToISO(s);
  if (!iso) return s;
  const parts = iso.split("-");
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return s;
};

export type AvgPerDayPeriod = 7 | 14 | 30;

const AVG_PERIOD_STORAGE_KEY = "parkpass_avg_codes_period_days";

const isValidUsedVoucherCode = (raw?: unknown): string => {
  if (raw === null || raw === undefined) return "";
  const cleaned = cleanVoucherCodeValue(String(raw)).toUpperCase();
  if (
    !cleaned ||
    cleaned === "-" ||
    cleaned === "CANCELLED" ||
    cleaned === "PENDING" ||
    cleaned === "BLOCKED" ||
    cleaned === "N/A" ||
    cleaned === "NA" ||
    cleaned === "NONE" ||
    cleaned === "NULL" ||
    cleaned === "UNDEFINED"
  ) {
    return "";
  }
  return cleaned;
};

export function computeAverageCodesPerDay({
  database,
  periodDays,
  dispatchedKeysSet,
  unsentKeysSet,
  dispatchDates,
  customVouchers,
  processingDate,
  referenceDate
}: {
  database: CsvPermitRecord[];
  periodDays: AvgPerDayPeriod;
  dispatchedKeysSet: Set<string>;
  unsentKeysSet: Set<string>;
  dispatchDates?: Record<string, string>;
  customVouchers?: Record<string, string>;
  processingDate?: string;
  referenceDate?: Date;
}): number {
  if (!database || database.length === 0 || periodDays <= 0) return 0;

  const now = referenceDate ? new Date(referenceDate.getTime()) : new Date();
  // Window ends at the end of yesterday
  const windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
  // Window starts at the start of the day N days before today (where N = periodDays)
  const windowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - periodDays, 0, 0, 0, 0);
  const windowStartMs = windowStart.getTime();
  const windowEndMs = windowEnd.getTime();

  let totalCodesUsed = 0;

  for (const rec of database) {
    if (!rec) continue;

    const reqDate = getRequestedPermitDateISO(rec, processingDate);
    if (
      rec.isCancelled === true ||
      (typeof rec.status === "string" && rec.status.trim().toLowerCase().includes("cancel")) ||
      isRecordCancelled(rec, reqDate, database, { dispatchedKeys: dispatchedKeysSet, unsentKeys: unsentKeysSet })
    ) {
      continue;
    }

    const recKeys = getRecordKeys(rec);
    const isExplicitlyUnsent = unsentKeysSet.size > 0 && recKeys.some((k) => unsentKeysSet.has(k));
    if (isExplicitlyUnsent) continue;

    const dispatchedByFlag =
      rec.isDispatched === true ||
      Boolean(
        rec.dispatchedAt &&
          String(rec.dispatchedAt).trim() &&
          String(rec.dispatchedAt).trim() !== "-" &&
          String(rec.dispatchedAt).trim().toLowerCase() !== "null" &&
          String(rec.dispatchedAt).trim().toLowerCase() !== "undefined"
      ) ||
      (typeof rec.status === "string" && ["SENT", "DISPATCHED"].includes(rec.status.trim().toUpperCase()));

    const isDispatched =
      dispatchedByFlag ||
      checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysSet, unsentKeysSet);
    if (!isDispatched) continue;

    const primaryKey = getRecordPrimaryKey(rec);
    const customCodeRaw = customVouchers
      ? (primaryKey ? customVouchers[primaryKey] : undefined) ||
        (rec.formId !== undefined && rec.formId !== null ? customVouchers[String(rec.formId)] : undefined) ||
        (rec.id !== undefined && rec.id !== null ? customVouchers[String(rec.id)] : undefined)
      : undefined;

    const primaryCode =
      isValidUsedVoucherCode(rec.voucherCode) ||
      isValidUsedVoucherCode(rec.prePaidCode) ||
      isValidUsedVoucherCode(rec.voucherCodesText) ||
      isValidUsedVoucherCode(customCodeRaw);

    if (!primaryCode) continue;

    const usedCodes = new Set<string>([primaryCode]);
    const origCode = isValidUsedVoucherCode(rec.originalVoucherCode);
    if (origCode) usedCodes.add(origCode);
    const repCode = isValidUsedVoucherCode(rec.replacementCode);
    if (repCode) usedCodes.add(repCode);

    let eventMs: number | null = null;

    if (rec.dispatchedAt !== undefined && rec.dispatchedAt !== null) {
      const rawDisp = String(rec.dispatchedAt).trim();
      if (rawDisp && rawDisp !== "-" && rawDisp.toLowerCase() !== "null" && rawDisp.toLowerCase() !== "undefined") {
        eventMs = parseFullDateTimeMs(rawDisp);
      }
    }

    if ((eventMs === null || eventMs <= 0) && dispatchDates) {
      for (const k of recKeys) {
        const dVal = dispatchDates[k];
        if (dVal && String(dVal).trim() && String(dVal).trim() !== "-") {
          const parsed = parseFullDateTimeMs(String(dVal).trim());
          if (parsed !== null && parsed > 0) {
            eventMs = parsed;
            break;
          }
        }
      }
    }

    if (eventMs === null || eventMs <= 0) {
      const subMs = getRecordSubmittedTimeMs(rec);
      if (subMs > 0) {
        eventMs = subMs;
      }
    }

    if (eventMs === null || eventMs <= 0) {
      const fallbackCandidates = [
        (rec as any).submittedAt,
        (rec as any).submitted_at,
        (rec as any).submissionTime,
        (rec as any).submission_time,
        rec.submissionDate,
        (rec as any).submission_date,
        rec.todayDate,
        rec.processingDate
      ];
      const fallbackDateISO = parseDateToISO(rec.dateRequired || rec.validFrom || rec.todayDate || "") || "";
      for (const cand of fallbackCandidates) {
        if (cand !== undefined && cand !== null) {
          const s = String(cand).trim();
          if (!s || s === "-" || s.toLowerCase() === "null" || s.toLowerCase() === "undefined") continue;
          const parsed = parseFullDateTimeMs(s, fallbackDateISO);
          if (parsed !== null && parsed > 0) {
            eventMs = parsed;
            break;
          }
        }
      }
    }

    if (eventMs === null || isNaN(eventMs) || eventMs < windowStartMs || eventMs > windowEndMs) {
      continue;
    }

    totalCodesUsed += usedCodes.size;
  }

  return totalCodesUsed / periodDays;
}

export function computeUnusedStockCount({
  vouchersDatabase,
  database,
  dispatchedKeysSet,
  referenceDate
}: {
  vouchersDatabase: ParsedVoucherData[];
  database: CsvPermitRecord[];
  dispatchedKeysSet?: Set<string>;
  referenceDate?: Date;
}): number {
  if (!vouchersDatabase || vouchersDatabase.length === 0) return 0;

  const now = referenceDate ? new Date(referenceDate.getTime()) : new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const assignedSet = buildAssignedCodeSet(database, null, dispatchedKeysSet);

  let count = 0;
  for (const v of vouchersDatabase) {
    if (!isVoucherAvailableStatus(v)) continue;
    if ((v as any).isWithdrawn === true) continue;

    const status = String(v.status || "").toLowerCase().trim();
    if (
      status === "dispatched" ||
      status === "cancelled" ||
      status === "canceled" ||
      status === "expired"
    ) {
      continue;
    }

    const codeUpper = cleanVoucherCodeValue(v.code).toUpperCase();
    if (
      !codeUpper ||
      codeUpper === "-" ||
      codeUpper === "CANCELLED" ||
      codeUpper === "PENDING" ||
      codeUpper === "BLOCKED" ||
      codeUpper === "EXPIRED" ||
      codeUpper === "N/A"
    ) {
      continue;
    }

    if (assignedSet.has(codeUpper)) continue;

    const vFrom = getVoucherValidFromISO(v);
    const vTo = getVoucherValidToISO(v) || (vFrom ? addDaysISO(vFrom, 6) : "");
    if (vTo && /^\d{4}-\d{2}-\d{2}$/.test(vTo) && vTo < todayIso) {
      continue;
    }

    count++;
  }

  return count;
}

export type SortKey = 
  | "id" 
  | "submitted"
  | "qr" 
  | "driverName" 
  | "vrm" 
  | "voucherCode" 
  | "validFrom" 
  | "validTo" 
  | "ward" 
  | "hospital" 
  | "status" 
  | "actions";

export type SortDirection = "asc" | "desc" | null;

function DispatchCentreComponent({ 
  database, 
  vouchersDatabase, 
  dispatchedKeys, 
  unsentKeys = [], 
  dispatchHistoryLoaded = true,
  dispatchDates,
  customVouchers,
  processingDate, 
  formData,
  totalRecordsCount,
  searchQuery: searchQueryProp,
  onSearchQueryChange,
  onSelectRecord, 
  onSendRecord, 
  onUnsendRecord, 
  onSaveRecord,
  onBulkEmail,
  onClear,
  onChangeFormData,
  dateRangeFilter,
  onDateRangeFilterChange,
  isLoadingHistory,
  onBrowseConcessions,
  onBrowseVouchers,
  onResetVouchers,
  onEditRecord,
  onResendRecord,
  onPreviewRecord,
  emailTracking = {},
  onReappliedNoticesChange,
  requestedStatusFilter,
  vrmHistoryLoader
}: DispatchCentreProps) {
  const HEADER_BOX = "inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-mono font-semibold leading-none whitespace-nowrap bg-slate-100 dark:bg-[#07152b] border border-slate-200 dark:border-[#132A4A] text-slate-800 dark:text-slate-200";
  const isControlled = searchQueryProp !== undefined;
  const initialSearch = isControlled ? (searchQueryProp || "") : "";
  const [localSearchInput, setLocalSearchInput] = useState(initialSearch);
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(initialSearch);

  const dispatchedKeysSet = useMemo(
    () => new Set(dispatchedKeys || []),
    [dispatchedKeys]
  );

  const unsentKeysSet = useMemo(
    () => new Set(unsentKeys || []),
    [unsentKeys]
  );

  const backdateCheckOptions = useMemo(
    () => ({
      dispatchedKeys: dispatchedKeysSet,
      unsentKeys: unsentKeysSet,
      dispatchHistoryLoaded
    }),
    [dispatchedKeysSet, unsentKeysSet, dispatchHistoryLoaded]
  );

  useEffect(() => {
    if (searchQueryProp !== undefined && searchQueryProp !== localSearchInput) {
      setLocalSearchInput(searchQueryProp);
      setDebouncedSearchQuery(searchQueryProp);
    }
  }, [searchQueryProp]);

  useEffect(() => {
    if (localSearchInput === debouncedSearchQuery) return;
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(localSearchInput);
      if (isControlled && onSearchQueryChange) {
        if (searchQueryProp !== localSearchInput) {
          onSearchQueryChange(localSearchInput);
        }
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [localSearchInput, debouncedSearchQuery, isControlled, onSearchQueryChange, searchQueryProp]);

  const handleSearchChange = (val: string) => {
    setLocalSearchInput(val);
    if (!val) {
      setDebouncedSearchQuery("");
      if (isControlled && onSearchQueryChange) {
        onSearchQueryChange("");
      }
    }
  };

  const searchQuery = debouncedSearchQuery;

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [wardDropdownOpen, setWardDropdownOpen] = useState(false);
  const [selectedRowRecord, setSelectedRowRecord] = useState<CsvPermitRecord | null>(null);
  const [isReplacingCode, setIsReplacingCode] = useState(false);
  const [replacementDraftsByRecord, setReplacementDraftsByRecord] = useState<Record<string, { code: string; originalCode?: string }>>({});

  const getReplacementDraftKey = useCallback((record?: CsvPermitRecord | null) => {
    if (!record) return "";
    const key = getRecordPrimaryKey(record) || record.formId || record.id || record.vrm;
    return key === undefined || key === null ? "" : String(key);
  }, []);

  useEffect(() => {
    if (selectedRowRecord && database) {
      const updated = database.find(r => isRecordMatch(r, selectedRowRecord));
      if (updated) {
        setSelectedRowRecord(prev => {
          if (!prev) return null;
          const {
            replacementCode: _ignoredReplacementCode,
            originalVoucherCode: _ignoredOriginalVoucherCode,
            isResend: _ignoredIsResend,
            emailType: _ignoredEmailType,
            emailTemplate: _ignoredEmailTemplate,
            ...updatedWithoutReplacementState
          } = updated as any;
          return {
            ...prev,
            ...updatedWithoutReplacementState
          };
        });
      }
    }
  }, [database, dispatchedKeysSet, unsentKeysSet]);

  const handleRowClick = (record: CsvPermitRecord) => {
    setSelectedRowRecord(record);
    onSelectRecord(record);
  };

  const targetIso = useMemo(() => {
    if (formData) {
      const permitIso = getRequestedPermitDateISO(formData as any);
      if (permitIso && /^\d{4}-\d{2}-\d{2}$/.test(permitIso)) {
        return permitIso;
      }
      const formDateIso = formData.todayDate ? parseDateToISO(String(formData.todayDate)) : "";
      if (formDateIso && /^\d{4}-\d{2}-\d{2}$/.test(formDateIso)) {
        return formDateIso;
      }
    }
    const procIso = processingDate ? parseDateToISO(processingDate) : "";
    if (procIso && /^\d{4}-\d{2}-\d{2}$/.test(procIso)) {
      return procIso;
    }
    return getTodayISO();
  }, [formData?.validFrom, formData?.dateRequired, formData?.startTime, formData?.createdAt, formData?.todayDate, processingDate]);

  const [blocklistVersion, setBlocklistVersion] = useState<number>(0);
  useEffect(() => {
    const handleBlocklistUpdate = () => {
      setBlocklistVersion(v => v + 1);
    };
    window.addEventListener("blocklist_updated", handleBlocklistUpdate);
    return () => window.removeEventListener("blocklist_updated", handleBlocklistUpdate);
  }, []);

  const baseRecords = useMemo(() => {
    return sortRecordsByFormIdDesc(database);
  }, [database]);

  const recordCancellationMap = useMemo(() => {
    const map = new WeakMap<object, boolean>();
    (database || []).forEach(record => {
      if (!record || typeof record !== "object") return;
      if (record.isCancelled === true) {
        map.set(record, true);
        return;
      }
      if (typeof record.status === "string" && record.status.trim().toLowerCase().includes("cancel")) {
        map.set(record, true);
        return;
      }
      if (record.isCancelled === false && String(record.status || "").trim().toUpperCase() === "ACTIVE") {
        // Explicitly active
      } else if (
        record.voucherCode === "CANCELLED" ||
        record.voucherCodesText === "CANCELLED" ||
        record.prePaidCode === "CANCELLED" ||
        (typeof record.voucherCode === "string" && record.voucherCode.trim().toUpperCase() === "CANCELLED") ||
        (typeof record.voucherCodesText === "string" && record.voucherCodesText.trim().toUpperCase() === "CANCELLED") ||
        (typeof record.prePaidCode === "string" && record.prePaidCode.trim().toUpperCase() === "CANCELLED")
      ) {
        map.set(record, true);
        return;
      }
      const reqDate = getRequestedPermitDateISO(record, processingDate);
      const isCancelled = isRecordCancelled(record, reqDate, database, backdateCheckOptions);
      map.set(record, isCancelled);
    });
    return map;
  }, [database, processingDate, backdateCheckOptions]);

  const recordTimestampMap = useMemo(() => {
    const map = new WeakMap<object, number | null>();

    const toLocalTimestamp = (rawValue: unknown): number | null => {
      if (rawValue === undefined || rawValue === null || rawValue === "") return null;
      if (rawValue instanceof Date) {
        const t = rawValue.getTime();
        return !isNaN(t) && t > 0 ? t : null;
      }
      if (typeof rawValue === "number") {
        if (isNaN(rawValue) || rawValue <= 0) return null;
        if (rawValue > 30000 && rawValue < 60000) {
          const ms = (rawValue - 25569) * 86400 * 1000;
          return isNaN(ms) ? null : ms;
        }
        return rawValue;
      }
      const rawStr = String(rawValue).trim();
      if (!rawStr || rawStr === "-" || rawStr === "—" || rawStr.toLowerCase() === "null" || rawStr.toLowerCase() === "undefined") {
        return null;
      }
      const canonicalISO = parseDateToISO(rawStr) || safeParseDMYToISO(rawStr);
      if (canonicalISO && /^\d{4}-\d{2}-\d{2}$/.test(canonicalISO)) {
        const [yStr, mStr, dStr] = canonicalISO.split("-");
        const year = parseInt(yStr, 10);
        const month = parseInt(mStr, 10);
        const day = parseInt(dStr, 10);
        let hours = 0;
        let minutes = 0;
        let seconds = 0;
        const timeMatch = rawStr.match(/(?:[ T]|^)(\d{1,2}):(\d{2})(?::(\d{2}))?/);
        if (timeMatch) {
          hours = parseInt(timeMatch[1], 10);
          minutes = parseInt(timeMatch[2], 10);
          seconds = timeMatch[3] ? parseInt(timeMatch[3], 10) : 0;
        }
        if (!isNaN(year) && !isNaN(month) && !isNaN(day) && !isNaN(hours) && !isNaN(minutes) && !isNaN(seconds)) {
          const localDate = new Date(year, month - 1, day, hours, minutes, seconds);
          const localTime = localDate.getTime();
          if (!isNaN(localTime) && localTime > 0) return localTime;
        }
      }
      return safeParseDateToTimestamp(rawStr);
    };

    (database || []).forEach(record => {
      if (!record || typeof record !== "object") return;
      let subTs: number | null = null;
      const rawSubDate = record?.completionTime ?? 
                         (record as any)?.completion_time ?? 
                         record?.startTime ?? 
                         (record as any)?.start_time ?? 
                         record?.createdAt ?? 
                         (record as any)?.created_at;
      if (rawSubDate !== undefined && rawSubDate !== null && rawSubDate !== "") {
        subTs = toLocalTimestamp(rawSubDate);
      }
      if (subTs === null) {
        const subMs = getRecordSubmittedTimeMs(record);
        if (subMs > 0) subTs = subMs;
      }
      let reqTs: number | null = null;
      const rawReqDate = record?.dateRequired ?? 
                         record?.validFrom ?? 
                         record?.todayDate ?? 
                         record?.["Date Required"] ?? 
                         record?.["Valid From"];
      reqTs = toLocalTimestamp(rawReqDate);
      if (reqTs === null) {
        const iso = getRequestedPermitDateISO(record, processingDate);
        if (iso) reqTs = toLocalTimestamp(iso);
      }
      let targetTs = subTs !== null ? subTs : reqTs;
      if (targetTs === null) {
        const recDateISO = 
          getRecordSubmittedDateISO(record) ||
          getRequestedPermitDateISO(record, processingDate) ||
          parseDateToISO(record?.completionTime || record?.startTime || record?.createdAt || (record as any)?.created_at || "") ||
          safeParseDMYToISO(record?.completionTime ?? record?.startTime ?? record?.createdAt ?? (record as any)?.created_at ?? null);
        if (recDateISO) {
          targetTs = toLocalTimestamp(recDateISO);
        }
      }
      map.set(record, targetTs);
    });

    return map;
  }, [database, processingDate]);

  const recordCodeMap = useMemo(() => {
    return getSpreadsheetMatchingAllocationsMap(
      baseRecords,
      database,
      processingDate,
      vouchersDatabase,
      customVouchers,
      backdateCheckOptions
    );
  }, [baseRecords, database, processingDate, vouchersDatabase, customVouchers, blocklistVersion, backdateCheckOptions]);

  const assignedVoucherCodesSet = useMemo(() => {
    const set = new Set<string>();

    if (recordCodeMap) {
      recordCodeMap.forEach((code) => {
        if (code && typeof code === "string") {
          const clean = cleanVoucherCodeValue(code).toUpperCase();
          if (clean && clean !== "-" && clean !== "CANCELLED" && clean !== "PENDING" && clean !== "BLOCKED") {
            set.add(clean);
          }
        }
      });
    }

    const dbRecordByIdMap = new Map<string, CsvPermitRecord>();
    (database || []).forEach(rec => {
      if (rec.formId !== undefined && rec.formId !== null) dbRecordByIdMap.set(String(rec.formId), rec);
      if (rec.id !== undefined && rec.id !== null) dbRecordByIdMap.set(String(rec.id), rec);

      const isBlocked = isVrmSilentBlockedSync(rec.vrm);
      const isCancelled = recordCancellationMap.has(rec)
        ? recordCancellationMap.get(rec)!
        : (rec.isCancelled === true ||
           (typeof rec.status === "string" && rec.status.toLowerCase().includes("cancel")) ||
           rec.voucherCode === "CANCELLED" ||
           rec.prePaidCode === "CANCELLED");
      if (isBlocked || isCancelled) {
        return;
      }

      if (rec.replacementCode && typeof rec.replacementCode === "string") {
        const clean = cleanVoucherCodeValue(rec.replacementCode).toUpperCase();
        if (clean && clean !== "-" && clean !== "CANCELLED" && clean !== "PENDING" && clean !== "N/A" && clean !== "BLOCKED") {
          set.add(clean);
        }
      }

      const assignedCodeFields = [
        rec.originalVoucherCode,
        rec.voucherCode,
        rec.prePaidCode
      ];

      assignedCodeFields.forEach((raw) => {
        if (raw === null || raw === undefined || raw === "") return;

        const clean = cleanVoucherCodeValue(String(raw)).toUpperCase();
        if (clean && clean !== "-" && clean !== "CANCELLED" && clean !== "PENDING" && clean !== "N/A" && clean !== "BLOCKED") {
          set.add(clean);
        }
      });
    });

    [formData?.originalVoucherCode, formData?.replacementCode].forEach((raw) => {
      if (raw === null || raw === undefined || raw === "") return;

      const clean = cleanVoucherCodeValue(String(raw)).toUpperCase();
      if (clean && clean !== "-" && clean !== "CANCELLED" && clean !== "PENDING" && clean !== "N/A" && clean !== "BLOCKED") {
        set.add(clean);
      }
    });

    if (customVouchers) {
      Object.entries(customVouchers).forEach(([key, raw]) => {
        if (raw && typeof raw === "string") {
          const clean = cleanVoucherCodeValue(raw).toUpperCase();
          if (clean && clean !== "-" && clean !== "CANCELLED" && clean !== "PENDING" && clean !== "N/A" && clean !== "BLOCKED") {
            const matchingRec = dbRecordByIdMap.get(key);
            if (matchingRec) {
              const reqDate = getRequestedPermitDateISO(matchingRec, processingDate);
              const isCancelled = recordCancellationMap.has(matchingRec)
                ? recordCancellationMap.get(matchingRec)!
                : isRecordCancelled(matchingRec, reqDate, database, backdateCheckOptions);
              if (isVrmSilentBlockedSync(matchingRec.vrm) || isCancelled) {
                return;
              }
            }
            set.add(clean);
          }
        }
      });
    }

    return set;
  }, [database, customVouchers, processingDate, recordCodeMap, formData?.replacementCode, formData?.originalVoucherCode, backdateCheckOptions, recordCancellationMap]);

  const activeRecord = useMemo<CsvPermitRecord | null>(() => {
    if (selectedRowRecord) {
      const updated = (database || []).find(r => isRecordMatch(r, selectedRowRecord));
      if (updated) {
        return updated;
      }
      return selectedRowRecord;
    }
    if (formData) {
      const match = (database || []).find(r => isRecordMatch(r, formData));
      if (match) {
        if (formData.replacementCode) {
          return {
            ...match,
            replacementCode: formData.replacementCode
          };
        }
        return match;
      }
    }
    return database?.[0] || null;
  }, [selectedRowRecord, formData, database, dispatchedKeysSet, unsentKeysSet]);

  const voucherWindow = useMemo(() => {
    return getPermitVoucherWindow(activeRecord);
  }, [activeRecord]);

  const currentPermitValidFromIso = voucherWindow.fromISO;
  const currentPermitValidToIso = voucherWindow.toISO;

  const voucherIndex = useMemo(() => {
    const codeMap = new Map<string, ParsedVoucherData[]>();
    const periodMap = new Map<string, ParsedVoucherData[]>();
    const undatedList: ParsedVoucherData[] = [];

    (vouchersDatabase || []).forEach(v => {
      if (!v || !v.code) return;
      const clean = cleanVoucherCodeValue(v.code).toUpperCase();
      if (!clean) return;

      let cList = codeMap.get(clean);
      if (!cList) {
        cList = [];
        codeMap.set(clean, cList);
      }
      cList.push(v);

      if (clean === "-" || clean === "CANCELLED" || clean === "PENDING" || clean === "BLOCKED") return;

      const vFrom = getVoucherValidFromISO(v);
      const vTo = getVoucherValidToISO(v);
      if (vFrom && vTo) {
        const key = `${vFrom}_${vTo}`;
        let pList = periodMap.get(key);
        if (!pList) {
          pList = [];
          periodMap.set(key, pList);
        }
        pList.push(v);
      } else {
        undatedList.push(v);
      }
    });

    const getVouchersForDateRange = (permitFromISO: string, permitToISO?: string): ParsedVoucherData[] => {
      if (!permitFromISO) return [];
      const normFrom = normalizeDateToISO(permitFromISO);
      if (!normFrom) return [];
      const normTo = permitToISO ? normalizeDateToISO(permitToISO) : addDaysISO(normFrom, 6);
      const exact = periodMap.get(`${normFrom}_${normTo}`) || [];
      if (undatedList.length === 0) return exact;
      return [...exact, ...undatedList.filter(v => isVoucherForPermitDateRange(v, normFrom, normTo))];
    };

    return { codeMap, periodMap, undatedList, getVouchersForDateRange };
  }, [vouchersDatabase]);

  const hasDatedVouchersForDate = useMemo(() => {
    if (!vouchersDatabase || vouchersDatabase.length === 0 || !currentPermitValidFromIso) return false;
    return voucherIndex.getVouchersForDateRange(currentPermitValidFromIso, currentPermitValidToIso).length > 0;
  }, [voucherIndex, vouchersDatabase, currentPermitValidFromIso, currentPermitValidToIso]);

  const isVoucherMatchingPeriod = useCallback((v: ParsedVoucherData | undefined | null): boolean => {
    return isVoucherForPermitDateRange(v, currentPermitValidFromIso, currentPermitValidToIso);
  }, [currentPermitValidFromIso, currentPermitValidToIso]);

  const unusedVouchersForDay = useMemo<ParsedVoucherData[]>(() => {
    if (!currentPermitValidFromIso || !vouchersDatabase || vouchersDatabase.length === 0) {
      return [];
    }
    const validTo = currentPermitValidToIso || currentPermitValidFromIso;
    return getSelectableActiveDateCodes({
      vouchersDatabase,
      database,
      permitDateRequired: currentPermitValidFromIso,
      permitDateExpiry: validTo,
      currentRecord: selectedRowRecord || activeRecord,
      extraExcludedCodes: activeRecord ? [activeRecord.voucherCode, activeRecord.prePaidCode, activeRecord.voucherCodesText, activeRecord.replacementCode] : []
    });
  }, [
    vouchersDatabase,
    database,
    currentPermitValidFromIso,
    currentPermitValidToIso,
    selectedRowRecord,
    activeRecord
  ]);

  const filteredUnusedVouchers = useMemo(() => {
    return excludeRecordOwnCodes(unusedVouchersForDay, activeRecord || selectedRowRecord);
  }, [unusedVouchersForDay, activeRecord, selectedRowRecord]);

  const totalForThisRange = useMemo(() => {
    if (!currentPermitValidFromIso || !vouchersDatabase || vouchersDatabase.length === 0) {
      return 0;
    }
    const validTo = currentPermitValidToIso || currentPermitValidFromIso;
    return voucherIndex.getVouchersForDateRange(currentPermitValidFromIso, validTo).length;
  }, [voucherIndex, vouchersDatabase, currentPermitValidFromIso, currentPermitValidToIso]);

  const remainingForThisRange = filteredUnusedVouchers.length;
  const percentRemaining = totalForThisRange > 0
    ? (remainingForThisRange / totalForThisRange) * 100
    : 0;
  const isRangeStockLow = totalForThisRange === 0 || remainingForThisRange <= 5 || percentRemaining <= 5;

  const voucherSummary = useMemo(() => {
    const todayIso = new Date().toISOString().substring(0, 10);
    const w = getPermitVoucherWindow(activeRecord);
    return getVoucherInventorySummary(vouchersDatabase, assignedVoucherCodesSet, w.fromISO, w.toISO, todayIso);
  }, [vouchersDatabase, assignedVoucherCodesSet, activeRecord]);

  const handleActiveDateCodeSelect = useCallback(async (codeStr: string, targetRecord?: CsvPermitRecord): Promise<CsvPermitRecord | null> => {
    const selectedCode = cleanVoucherCodeValue(codeStr).toUpperCase();
    if (!selectedCode || selectedCode === "-" || selectedCode === "CANCELLED") {
      return null;
    }

    const currentRec = targetRecord || activeRecord || selectedRowRecord;
    if (!currentRec) {
      setAssignmentError("Select a permit row before choosing a replacement code");
      setTimeout(() => setAssignmentError(null), 4000);
      return null;
    }

    const replacedInfo = getReplacedRowInfo(
      currentRec,
      database,
      dispatchedKeysSet,
      unsentKeysSet,
      (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysSet, unsentKeysSet),
      undefined,
      emailTracking
    );
    if (replacedInfo) {
      setAssignmentError(getReplacedRowBlockedMessage(replacedInfo));
      setTimeout(() => setAssignmentError(null), 6000);
      return null;
    }

    const assignedSet = buildAssignedCodeSet(database, currentRec);
    if (assignedSet.has(selectedCode)) {
      setAssignmentError(`${selectedCode} is no longer available`);
      setTimeout(() => setAssignmentError(null), 4000);
      return null;
    }

    setAssignmentError(null);
    setIsReplacingCode(true);

    const draftKey = getReplacementDraftKey(currentRec);
    const previousDraft = draftKey ? replacementDraftsByRecord[draftKey] : undefined;
    const originalVoucherCode = currentRec.originalVoucherCode || previousDraft?.originalCode || currentRec.voucherCode || currentRec.prePaidCode;

    if (draftKey) {
      setReplacementDraftsByRecord(prev => ({
        ...prev,
        [draftKey]: { code: selectedCode, originalCode: originalVoucherCode || undefined }
      }));
    }

    const updatedRecord = {
      ...currentRec,
      originalVoucherCode: originalVoucherCode || currentRec.originalVoucherCode,
      replacementCode: selectedCode,
      voucherCodesText: selectedCode,
      status: currentRec.status,
      isResend: true,
      emailType: "RESEND_CONCESSION",
      emailTemplate: "replacement"
    };

    setSelectedRowRecord(updatedRecord);

    try {
      const saveRes = await onSaveRecord?.(updatedRecord);
      if (saveRes === false) {
        setSelectedRowRecord(currentRec);
        if (draftKey) {
          setReplacementDraftsByRecord(prev => {
            const next = { ...prev };
            if (previousDraft) {
              next[draftKey] = previousDraft;
            } else {
              delete next[draftKey];
            }
            return next;
          });
        }
        return null;
      }
      return updatedRecord;
    } catch (err: any) {
      console.error("Failed to save replacement record:", err);
      setSelectedRowRecord(currentRec);
      if (draftKey) {
        setReplacementDraftsByRecord(prev => {
          const next = { ...prev };
          if (previousDraft) {
            next[draftKey] = previousDraft;
          } else {
            delete next[draftKey];
          }
          return next;
        });
      }
      setAssignmentError(err?.message || "Failed to save replacement code");
      setTimeout(() => setAssignmentError(null), 6000);
      return null;
    } finally {
      setIsReplacingCode(false);
    }
  }, [activeRecord, selectedRowRecord, database, dispatchedKeysSet, unsentKeysSet, emailTracking, onChangeFormData, getReplacementDraftKey, replacementDraftsByRecord, onSaveRecord]);

  const handleActiveDateCodeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    handleActiveDateCodeSelect(e.target.value);
  };

  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>(null);

  const [statusFilter, setStatusFilter] = useState<"ALL" | "PENDING" | "SENT" | "CANCELLED" | "REPLACED" | "BLOCKED" | "REPLACEMENT" | "REAPPLIED">("ALL");
  const [hospitalFilter, setHospitalFilter] = useState<string>("ALL");
  const [wardFilter, setWardFilter] = useState<string>("ALL");
  const [dateFilter, setDateFilter] = useState<"ALL" | "TODAY" | "THIS_WEEK" | "THIS_MONTH" | "CUSTOM">("THIS_WEEK");

  const vrmIndexMap = useMemo(() => {
    const map = new Map<string, CsvPermitRecord[]>();
    for (const r of database) {
      const cv = (r.vrm || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (cv) {
        let arr = map.get(cv);
        if (!arr) {
          arr = [];
          map.set(cv, arr);
        }
        arr.push(r);
      }
    }
    return map;
  }, [database]);

  const reappliedNotices = useMemo(() => {
    const notices: string[] = [];
    for (const r of baseRecords) {
      if (isSubmittedBeforeReplacementCutoff(r)) continue;
      if (r?.noEmailResolvedAt && String(r.noEmailResolvedAt).trim() !== "") continue;
      const orig = findOriginalSentPermit(
        r,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysSet, unsentKeysSet),
        emailTracking
      );
      if (orig && !hasReplacementBeenSent(orig, r, emailTracking)) {
        notices.push(formatReappliedNoticeText(orig, dispatchDates));
      }
    }
    return notices;
  }, [baseRecords, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, dispatchDates, emailTracking]);

  const [vrmHistoryState, setVrmHistoryState] = useState<{
    status: "loading" | "ready" | "unavailable";
    records: CsvPermitRecord[];
  }>({ status: "loading", records: [] });

  useEffect(() => {
    let cancelled = false;
    const loader = vrmHistoryLoader ?? fetchPermitVrmHistoryFromSupabase;
    setVrmHistoryState({ status: "loading", records: [] });
    Promise.resolve()
      .then(() => loader())
      .then((res) => {
        if (cancelled) return;
        if (!res || res.error) {
          setVrmHistoryState({ status: "unavailable", records: [] });
        } else {
          setVrmHistoryState({
            status: "ready",
            records: Array.isArray(res.records) ? res.records : []
          });
        }
      })
      .catch(() => {
        if (cancelled) return;
        setVrmHistoryState({ status: "unavailable", records: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [vrmHistoryLoader]);

  const vrmHistoryIndex = useMemo(() => {
    if (vrmHistoryState.status !== "ready") return null;
    const merged = mergePermitHistoryRecords(vrmHistoryState.records, database);
    return buildVrmHistoryIndex(merged);
  }, [vrmHistoryState, database]);

  const reappliedCount = reappliedNotices.length;

  const lastReportedNoticesRef = useRef<string>("");
  useEffect(() => {
    if (!onReappliedNoticesChange) return;
    const serialized = JSON.stringify(reappliedNotices);
    if (serialized === lastReportedNoticesRef.current) return;
    lastReportedNoticesRef.current = serialized;
    onReappliedNoticesChange(reappliedNotices);
  }, [reappliedNotices, onReappliedNoticesChange]);

  useEffect(() => {
    if (requestedStatusFilter?.status) {
      setStatusFilter(requestedStatusFilter.status);
    }
  }, [requestedStatusFilter]);

  useEffect(() => {
    if (dateFilter === "TODAY" || dateFilter === "CUSTOM") return;
    if (dateRangeFilter === "7days") setDateFilter("THIS_WEEK");
    else if (dateRangeFilter === "30days") setDateFilter("THIS_MONTH");
    else if (dateRangeFilter === "all") setDateFilter("ALL");
  }, [dateRangeFilter]);
  const [customStartDate, setCustomStartDate] = useState<string>("");
  const [customEndDate, setCustomEndDate] = useState<string>("");

  const [pageSize, setPageSize] = useState<number>(50);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [goToPageInput, setGoToPageInput] = useState<string>("");
  const tableContainerRef = useRef<HTMLDivElement>(null);

  const isSameSelectedRecord = useCallback((record: CsvPermitRecord) => {
    if (selectedRowRecord) {
      return isRecordMatch(record, selectedRowRecord);
    }
    if (formData) {
      return isRecordMatch(record, formData);
    }
    return false;
  }, [selectedRowRecord, formData]);

  const getPendingReplacementCode = useCallback((record: CsvPermitRecord) => {
    if (!record) return "";

    const draftKey = getReplacementDraftKey(record);
    const localDraft = draftKey ? replacementDraftsByRecord[draftKey] : undefined;

    // 1. An explicit in-session local replacement draft is always pending until sent.
    if (localDraft?.code) {
      const draftCandidate = cleanVoucherCodeValue(String(localDraft.code)).toUpperCase();
      if (
        draftCandidate &&
        draftCandidate !== "-" &&
        draftCandidate !== "CANCELLED" &&
        draftCandidate !== "BLOCKED" &&
        draftCandidate !== "PENDING" &&
        draftCandidate !== "N/A"
      ) {
        return draftCandidate;
      }
    }

    // 2. Persisted replacementCode on the record itself
    const rawRep = record.replacementCode;
    if (rawRep === null || rawRep === undefined || rawRep === "") {
      return "";
    }
    const candidate = cleanVoucherCodeValue(String(rawRep)).toUpperCase();
    if (
      !candidate ||
      candidate === "-" ||
      candidate === "CANCELLED" ||
      candidate === "BLOCKED" ||
      candidate === "PENDING" ||
      candidate === "N/A"
    ) {
      return "";
    }

    // Check if an active resend/replacement workflow is explicitly flagged on this record
    const isResendActive = Boolean(
      record.isResend ||
      record.emailTemplate === "replacement"
    );

    if (!isResendActive) {
      // If a replacement has already been sent (synced via permits.replacement_sent_at or dispatched_history),
      // any leftover replacementCode without an active resend workflow is stale.
      if (record.replacementSentAt || (record as any).replacement_sent_at) {
        return "";
      }

      // Skip if candidate already matches any active or original code recorded on the permit
      const existingCodes = [
        record.voucherCode,
        record.prePaidCode,
        record.voucherCodesText,
        record.originalVoucherCode
      ]
        .filter((v) => v !== null && v !== undefined && v !== "")
        .map((v) => cleanVoucherCodeValue(String(v)).toUpperCase())
        .filter((c) => c && c !== "-" && c !== "CANCELLED" && c !== "BLOCKED");

      if (existingCodes.includes(candidate)) {
        return "";
      }

      // If vouchersDatabase is loaded and candidate is missing from the latest voucher export
      // or flagged withdrawn/notInLatestExport, treat it as a stale earlier-batch code rather than
      // a newly chosen pending replacement.
      if (vouchersDatabase && vouchersDatabase.length > 0) {
        const matchedVouchers = voucherIndex.codeMap.get(candidate);
        if (
          !matchedVouchers ||
          matchedVouchers.length === 0 ||
          matchedVouchers.some(
            (v) =>
              String(v.status || "").toLowerCase() === "withdrawn" ||
              v.notInLatestExport === true
          )
        ) {
          return "";
        }
      }
    }

    return candidate;
  }, [getReplacementDraftKey, replacementDraftsByRecord, vouchersDatabase, voucherIndex]);

  const isReplacementPending = useCallback((record: CsvPermitRecord) => {
    if (!record) return false;
    return Boolean(getPendingReplacementCode(record));
  }, [getPendingReplacementCode]);

  const getHospital = useCallback((record: CsvPermitRecord) => {
    const raw = String(record?.hospital ?? "").trim();
    if (raw && !raw.toLowerCase().includes("royal london")) {
      return raw;
    }
    const ward = (record?.ward || "").toLowerCase();
    return (
      ward.includes("acorn") || 
      ward.includes("acacia") || 
      ward.includes("mulberry")
    ) ? "Whipps Cross Hospital" : "Newham Hospital";
  }, []);

  const selectedHospital = useMemo(() => {
    if (hospitalFilter && hospitalFilter !== "ALL") {
      return hospitalFilter;
    }
    if (formData?.hospitalSite) {
      return formData.hospitalSite;
    }
    if (formData?.hospital) {
      return formData.hospital;
    }
    if (activeRecord) {
      return getHospital(activeRecord);
    }
    return "";
  }, [hospitalFilter, formData?.hospitalSite, formData?.hospital, activeRecord]);

  const voucherBatchBadge = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return computeVoucherBatchExpiryBadge({
      vouchersDatabase,
      assignedVoucherCodesSet,
      selectedHospital,
      referenceDate: today
    });
  }, [
    vouchersDatabase,
    assignedVoucherCodesSet,
    selectedHospital
  ]);

  const [avgPeriodDays, setAvgPeriodDays] = useState<AvgPerDayPeriod>(() => {
    const saved = safeLocalStorage.getItem(AVG_PERIOD_STORAGE_KEY);
    if (saved === "14") return 14;
    if (saved === "30") return 30;
    return 7;
  });

  const handleCycleAvgPeriod = useCallback(() => {
    setAvgPeriodDays((prev) => {
      const next: AvgPerDayPeriod = prev === 7 ? 14 : prev === 14 ? 30 : 7;
      safeLocalStorage.setItem(AVG_PERIOD_STORAGE_KEY, String(next));
      return next;
    });
  }, []);

  const avgCodesPerDay = useMemo(() => {
    return computeAverageCodesPerDay({
      database,
      periodDays: avgPeriodDays,
      dispatchedKeysSet,
      unsentKeysSet,
      dispatchDates,
      customVouchers,
      processingDate
    });
  }, [
    database,
    avgPeriodDays,
    dispatchedKeysSet,
    unsentKeysSet,
    dispatchDates,
    customVouchers,
    processingDate
  ]);

  const stockRunway = useMemo(() => {
    const stock = computeUnusedStockCount({
      vouchersDatabase,
      database,
      dispatchedKeysSet
    });

    if (!avgCodesPerDay || avgCodesPerDay <= 0) {
      return {
        stock,
        days: null as number | null,
        label: "--",
        colorClass: "text-slate-400 dark:text-slate-500",
        title: `${stock} codes in stock · Need dispatch history to estimate days. Amber under 14 days, red under 7.`
      };
    }

    const days = Math.floor(stock / avgCodesPerDay);
    const colorClass =
      days >= 14
        ? "text-emerald-600 dark:text-emerald-400"
        : days >= 7
          ? "text-amber-600 dark:text-amber-400"
          : "text-rose-600 dark:text-rose-400";

    return {
      stock,
      days,
      label: `~${days}d`,
      colorClass,
      title: `${stock} codes in stock ÷ ${avgCodesPerDay.toFixed(1)} per day = about ${days} days. Amber under 14 days, red under 7.`
    };
  }, [vouchersDatabase, database, dispatchedKeysSet, avgCodesPerDay]);

  const getIsCancelled = useCallback((record: CsvPermitRecord, idx?: number) => {
    if (!record) return false;
    if (recordCancellationMap.has(record)) {
      return recordCancellationMap.get(record)!;
    }
    if (record.cancellationReason === "MANUAL" || record.cancellationReason === "BLOCKLIST") return true;
    if (record.cancellationReason !== "DUPLICATE_VRM") {
      if (record.isCancelled === true) return true;
      if (typeof record.status === "string" && record.status.trim().toLowerCase().includes("cancel")) return true;
      if (record.isCancelled === false && String(record.status || "").trim().toUpperCase() === "ACTIVE") {
        // Explicitly active record
      } else if (
        record.voucherCode === "CANCELLED" ||
        record.voucherCodesText === "CANCELLED" ||
        record.prePaidCode === "CANCELLED" ||
        (typeof record.voucherCode === "string" && record.voucherCode.trim().toUpperCase() === "CANCELLED") ||
        (typeof record.voucherCodesText === "string" && record.voucherCodesText.trim().toUpperCase() === "CANCELLED") ||
        (typeof record.prePaidCode === "string" && record.prePaidCode.trim().toUpperCase() === "CANCELLED")
      ) {
        return true;
      }
    }
    const reqDate = getRequestedPermitDateISO(record, processingDate);
    return isRecordCancelled(record, reqDate, database, backdateCheckOptions);
  }, [recordCancellationMap, processingDate, database, backdateCheckOptions]);

  const getStatusStr = useCallback((record: CsvPermitRecord, idx?: number) => {
    if (!record) return "PENDING";
    if (isVrmSilentBlockedSync(record.vrm)) return "BLOCKED";
    if (getIsCancelled(record, idx)) return "CANCELLED";
    const isDispatched = checkIsRecordDispatched(record, record.vrm, record.driverName, record.dateRequired, dispatchedKeysSet, unsentKeysSet);
    return getRowState({ isBlocked: false, isCancelled: false, isDispatched, replacementPending: isReplacementPending(record) }).status;
  }, [getIsCancelled, dispatchedKeysSet, unsentKeysSet, isReplacementPending]);

  const customIsDispatchedLookup = useCallback((rec: CsvPermitRecord) => {
    return checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysSet, unsentKeysSet);
  }, [dispatchedKeysSet, unsentKeysSet]);

  const getNoEmailReplacedOriginalPermit = useCallback((record: CsvPermitRecord): CsvPermitRecord | null => {
    if (!record) return null;
    const resolvedAt = record.noEmailResolvedAt || (record as any).no_email_resolved_at;
    if (!resolvedAt || String(resolvedAt).trim() === "") return null;
    if (String(record.cancellationReason || "").trim().toUpperCase() !== "DUPLICATE_VRM") return null;
    return findOriginalSentCandidate(
      record,
      vrmIndexMap,
      dispatchedKeysSet,
      customIsDispatchedLookup
    );
  }, [vrmIndexMap, dispatchedKeysSet, customIsDispatchedLookup]);

  const isReplacedRow = useCallback((record: CsvPermitRecord, idx?: number): boolean => {
    if (!record) return false;
    if (customIsDispatchedLookup(record)) return false;
    const statusStr = getStatusStr(record, idx).toUpperCase();
    const isCancelledStatus = statusStr === "CANCELLED" || (
      !isVrmSilentBlockedSync(record.vrm) &&
      String(record.status || "").trim().toUpperCase() === "CANCELLED"
    );
    if (!isCancelledStatus) return false;
    if (getNoEmailReplacedOriginalPermit(record)) return true;
    if (statusStr !== "CANCELLED") return false;
    const noEmailResolution = getCancelledNoEmailResolution(
      record,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      customIsDispatchedLookup,
      true,
      emailTracking
    );
    return noEmailResolution?.reason === "replacement_sent" || noEmailResolution?.reason === "original_sent_after_request";
  }, [getStatusStr, customIsDispatchedLookup, getNoEmailReplacedOriginalPermit, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, emailTracking]);

  const rowVoucherStatsCache = useMemo(() => {
    return new Map<string, { total: number; remaining: number }>();
  }, [vouchersDatabase, assignedVoucherCodesSet]);

  const getRowVoucherStats = useCallback((permitFromISO: string, permitToISO: string, recordVrm?: string) => {
    if (!permitFromISO || !vouchersDatabase || vouchersDatabase.length === 0) {
      return { total: 0, remaining: 0 };
    }
    const validTo = permitToISO || (permitFromISO ? addDays(permitFromISO, 6) : permitFromISO);
    const recordVrmClean = (recordVrm || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const cacheKey = `${permitFromISO}_${validTo}_${recordVrmClean}`;
    const cached = rowVoucherStatsCache.get(cacheKey);
    if (cached) return cached;

    const rangeVouchers = voucherIndex.getVouchersForDateRange(permitFromISO, validTo);
    const matchingRangeVouchers = recordVrmClean
      ? rangeVouchers.filter(v => {
          const vVrmClean = (v.vrm || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
          return !vVrmClean || vVrmClean === recordVrmClean;
        })
      : rangeVouchers;

    const total = matchingRangeVouchers.length;
    let remaining = 0;
    matchingRangeVouchers.forEach(v => {
      if (v.isUsed === true || v.status === "used" || v.status === "dispatched") return;
      const codeUpper = cleanVoucherCodeValue(v.code).toUpperCase();
      if (!codeUpper || codeUpper === "-" || codeUpper === "CANCELLED" || codeUpper === "PENDING") return;
      if (!assignedVoucherCodesSet.has(codeUpper)) {
        remaining++;
      }
    });

    const result = { total, remaining };
    rowVoucherStatsCache.set(cacheKey, result);
    return result;
  }, [rowVoucherStatsCache, voucherIndex, vouchersDatabase, assignedVoucherCodesSet]);

  const todayISO = useMemo(() => getTodayISO(), []);

  const localDateBounds = useMemo(() => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const currentDate = now.getDate();

    const todayStartDate = new Date(currentYear, currentMonth, currentDate, 0, 0, 0, 0);
    const todayEndDate = new Date(currentYear, currentMonth, currentDate, 23, 59, 59, 999);

    const thisWeekStartDate = new Date(currentYear, currentMonth, currentDate - 6, 0, 0, 0, 0);
    const thisWeekEndDate = new Date(currentYear, currentMonth, currentDate, 23, 59, 59, 999);

    const thisMonthStartDate = new Date(currentYear, currentMonth, currentDate - 29, 0, 0, 0, 0);
    const thisMonthEndDate = new Date(currentYear, currentMonth, currentDate, 23, 59, 59, 999);

    let customStartDateObj: Date | null = null;
    if (customStartDate) {
      const parsedStart = safeParseDateToTimestamp(customStartDate);
      if (parsedStart !== null) {
        const d = new Date(parsedStart);
        customStartDateObj = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
      }
    }

    let customEndDateObj: Date | null = null;
    if (customEndDate) {
      const parsedEnd = safeParseDateToTimestamp(customEndDate);
      if (parsedEnd !== null) {
        const d = new Date(parsedEnd);
        customEndDateObj = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
      }
    }

    return {
      todayStartDate,
      todayEndDate,
      startOfToday: todayStartDate.getTime(),
      endOfToday: todayEndDate.getTime(),

      thisWeekStartDate,
      thisWeekEndDate,
      startOfThisWeek: thisWeekStartDate.getTime(),
      endOfThisWeek: thisWeekEndDate.getTime(),

      thisMonthStartDate,
      thisMonthEndDate,
      startOfThisMonth: thisMonthStartDate.getTime(),
      endOfThisMonth: thisMonthEndDate.getTime(),

      customStartDateObj,
      customEndDateObj,
      customStartMs: customStartDateObj ? customStartDateObj.getTime() : null,
      customEndMs: customEndDateObj ? customEndDateObj.getTime() : null
    };
  }, [customStartDate, customEndDate]);

  const allHospitalsList = useMemo(() => {
    const standardHospitals = ["Newham Hospital", "Whipps Cross Hospital"];
    const set = new Set<string>(standardHospitals);
    database.forEach(r => {
      const h = (r?.hospital || "").trim();
      if (h && !h.toLowerCase().includes("royal london")) {
        set.add(h);
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [database]);

  const allWardsList = useMemo(() => {
    const standardWards = [
      "Maternity",
      "Labour Ward",
      "Mulberry",
      "Acorn",
      "Acacia",
      "ICU",
      "Antenatal",
      "Postnatal"
    ];
    const set = new Set<string>(standardWards);
    database.forEach(r => {
      const w = (r?.ward || "").trim();
      if (w) set.add(w);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [database]);

  const { userSubmissionsMap, recordToUserMap } = useMemo(() => {
    type UserSubmissionEntry = {
      identifier: string;
      displayName: string;
      email: string;
      count: number;
      firstSubmissionMs: number;
      latestSubmissionMs: number;
      records: CsvPermitRecord[];
    };

    const userSubmissionsMap = new Map<string, UserSubmissionEntry>();
    const recordToUserMap = new Map<string, string>();

    const cleanEmail = (value?: string) => {
      const normalized = (value || "").trim().toLowerCase();
      return !normalized || normalized === "-" || normalized === "null" || normalized === "undefined"
        ? ""
        : normalized;
    };

    const cleanName = (value?: string) => {
      const normalized = (value || "").trim().toLowerCase().replace(/\s+/g, " ");
      return !normalized || normalized === "-" || normalized === "null" || normalized === "undefined" || normalized === "unknown"
        ? ""
        : normalized;
    };

    const cleanVrm = (value?: string) => {
      const normalized = (value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      return !normalized || normalized === "PENDING" || normalized === "NULL" || normalized === "UNDEFINED"
        ? ""
        : normalized;
    };

    const cleanPhone = (value?: string) => {
      const raw = (value || "").trim();
      if (!raw || raw === "-" || raw.toLowerCase() === "null" || raw.toLowerCase() === "undefined") return "";
      let digits = raw.replace(/\D/g, "");
      if (!digits) return "";
      if (digits.startsWith("0044")) digits = "0" + digits.slice(4);
      else if (digits.startsWith("44") && digits.length >= 12) digits = "0" + digits.slice(2);
      return digits.length >= 7 ? digits : "";
    };

    // Union-Find over record link keys:
    // - normalized email (falling back to normalized driver name when email is missing)
    // - matching VRM + phone together (never VRM alone or phone alone)
    const parent = new Map<string, string>();
    const findRoot = (key: string): string => {
      let root = key;
      while (parent.get(root) !== root) {
        root = parent.get(root) ?? root;
      }
      let curr = key;
      while (curr !== root) {
        const next = parent.get(curr) ?? root;
        parent.set(curr, root);
        curr = next;
      }
      return root;
    };
    const ensureKey = (key: string) => {
      if (!parent.has(key)) parent.set(key, key);
    };
    const unionKeys = (a: string, b: string) => {
      const ra = findRoot(a);
      const rb = findRoot(b);
      if (ra !== rb) parent.set(rb, ra);
    };

    type ParsedItem = {
      record: CsvPermitRecord;
      recordKey: string;
      primaryKey: string;
      email: string;
      displayNameRaw: string;
      submittedMs: number;
    };
    const parsedItems: ParsedItem[] = [];

    database.forEach((record, index) => {
      if (!record) return;

      const email = cleanEmail(record.email || record.driverEmail);
      const normalizedName = cleanName(record.driverName || record.name);
      const vrm = cleanVrm(record.vrm);
      const phone = cleanPhone(record.phone);

      const keys: string[] = [];
      if (email) {
        keys.push(`email:${email}`);
      } else if (normalizedName) {
        keys.push(`name:${normalizedName}`);
      }
      if (vrm && phone) {
        keys.push(`vrmphone:${vrm}|${phone}`);
      }
      if (keys.length === 0) return;

      keys.forEach(ensureKey);
      for (let i = 1; i < keys.length; i++) {
        unionKeys(keys[0], keys[i]);
      }

      parsedItems.push({
        record,
        recordKey: String(record.formId ?? record.id ?? `${record.vrm}_${record.dateRequired}_${index}`),
        primaryKey: keys[0],
        email,
        displayNameRaw: (record.driverName || record.name || "").trim(),
        submittedMs: getRecordSubmittedTimeMs(record)
      });
    });

    const latestEmailMsByGroup = new Map<string, number>();
    for (const item of parsedItems) {
      const identifier = findRoot(item.primaryKey);
      const existing = userSubmissionsMap.get(identifier);
      if (existing) {
        existing.count += 1;
        existing.records.push(item.record);
        if (!existing.displayName && item.displayNameRaw) existing.displayName = toTitleCase(item.displayNameRaw);
        if (item.email) {
          const prevEmailMs = latestEmailMsByGroup.get(identifier) ?? -1;
          if (!existing.email || (item.submittedMs > 0 && item.submittedMs >= prevEmailMs)) {
            existing.email = item.email;
            latestEmailMsByGroup.set(identifier, item.submittedMs);
          }
        }
        if (item.submittedMs > 0) {
          if (existing.firstSubmissionMs === 0 || item.submittedMs < existing.firstSubmissionMs) existing.firstSubmissionMs = item.submittedMs;
          if (item.submittedMs > existing.latestSubmissionMs) existing.latestSubmissionMs = item.submittedMs;
        }
      } else {
        userSubmissionsMap.set(identifier, {
          identifier,
          displayName: item.displayNameRaw ? toTitleCase(item.displayNameRaw) : (item.email || cleanVrm(item.record.vrm)),
          email: item.email,
          count: 1,
          firstSubmissionMs: item.submittedMs > 0 ? item.submittedMs : 0,
          latestSubmissionMs: item.submittedMs > 0 ? item.submittedMs : 0,
          records: [item.record]
        });
        if (item.email) {
          latestEmailMsByGroup.set(identifier, item.submittedMs);
        }
      }

      recordToUserMap.set(item.recordKey, identifier);
    }

    return { userSubmissionsMap, recordToUserMap };
  }, [database]);

  const [activeUserPopoverKey, setActiveUserPopoverKey] = useState<string | null>(null);
  const [popoverAnchorRect, setPopoverAnchorRect] = useState<DOMRect | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [openActionDropdownKey, setOpenActionDropdownKey] = useState<string | null>(null);
  const [actionDropdownAnchorRect, setActionDropdownAnchorRect] = useState<DOMRect | null>(null);
  const actionDropdownRef = useRef<HTMLDivElement>(null);
  const [openVrmWarningKey, setOpenVrmWarningKey] = useState<string | null>(null);
  const [vrmWarningAnchorRect, setVrmWarningAnchorRect] = useState<DOMRect | null>(null);
  const vrmWarningPopoverRef = useRef<HTMLDivElement>(null);
  const [dismissedVrmWarnings, setDismissedVrmWarnings] = useState<Set<string>>(() => {
    try {
      const raw = safeLocalStorage.getItem("parkpass_dismissed_vrm_warnings");
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === "string")) : new Set();
    } catch {
      return new Set();
    }
  });
  const dismissVrmWarning = useCallback((dismissKey: string) => {
    if (dismissKey) {
      setDismissedVrmWarnings((prev) => {
        const next = new Set(prev);
        next.add(dismissKey);
        try {
          safeLocalStorage.setItem("parkpass_dismissed_vrm_warnings", JSON.stringify(Array.from(next)));
        } catch {
          // Ignore storage quota/availability errors
        }
        return next;
      });
    }
    setOpenVrmWarningKey(null);
    setVrmWarningAnchorRect(null);
  }, []);
  const [replacedEditModalInfo, setReplacedEditModalInfo] = useState<{
    rowId: string;
    replacedById: string;
    targetRecord: CsvPermitRecord | null;
  } | null>(null);
  const [unsendConfirmModal, setUnsendConfirmModal] = useState<{
    kind: "sent_unsend" | "cancelled_unsend" | "undo_no_email";
    record: CsvPermitRecord;
    rowId: string;
  } | null>(null);
  const [unsendConfirmBusy, setUnsendConfirmBusy] = useState<boolean>(false);
  const [recipientChoiceModal, setRecipientChoiceModal] = useState<{
    candidate: ReplacedRecipientCandidate;
    mode: "action" | "sendReplacement";
    record: CsvPermitRecord;
    sent: boolean;
    replacement: boolean;
    cancelled: boolean;
  } | null>(null);
  const [highlightedRowKey, setHighlightedRowKey] = useState<string | null>(null);
  const [pendingScrollToTarget, setPendingScrollToTarget] = useState<{
    rowKey: string;
    record: CsvPermitRecord;
  } | null>(null);
  const rowElementsRef = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setActiveUserPopoverKey(null);
        setPopoverAnchorRect(null);
      }
    }
    if (activeUserPopoverKey) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [activeUserPopoverKey]);

  useEffect(() => {
    if (!openActionDropdownKey) return;
    function handleActionOutside(event: MouseEvent) {
      const target = event.target as Node | null;
      if (
        actionDropdownRef.current &&
        !actionDropdownRef.current.contains(target) &&
        !(target instanceof Element && target.closest("[data-action-dropdown-trigger]"))
      ) {
        setOpenActionDropdownKey(null);
        setActionDropdownAnchorRect(null);
      }
    }
    function handleEscapeKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenActionDropdownKey(null);
        setActionDropdownAnchorRect(null);
      }
    }
    document.addEventListener("mousedown", handleActionOutside);
    document.addEventListener("keydown", handleEscapeKey);
    return () => {
      document.removeEventListener("mousedown", handleActionOutside);
      document.removeEventListener("keydown", handleEscapeKey);
    };
  }, [openActionDropdownKey]);

  useEffect(() => {
    if (!openVrmWarningKey) return;
    function handleVrmWarningOutside(event: MouseEvent) {
      const target = event.target as Node | null;
      if (
        vrmWarningPopoverRef.current &&
        !vrmWarningPopoverRef.current.contains(target) &&
        !(target instanceof Element && target.closest("[data-vrm-warning-trigger]"))
      ) {
        setOpenVrmWarningKey(null);
        setVrmWarningAnchorRect(null);
      }
    }
    function handleEscapeKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenVrmWarningKey(null);
        setVrmWarningAnchorRect(null);
      }
    }
    document.addEventListener("mousedown", handleVrmWarningOutside);
    document.addEventListener("keydown", handleEscapeKey);
    return () => {
      document.removeEventListener("mousedown", handleVrmWarningOutside);
      document.removeEventListener("keydown", handleEscapeKey);
    };
  }, [openVrmWarningKey]);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    searchQuery,
    statusFilter,
    hospitalFilter,
    wardFilter,
    dateFilter,
    customStartDate,
    customEndDate,
    pageSize
  ]);

  const formDataReplacementKey = `${formData?.id || formData?.formId || formData?.vrm || ''}_${formData?.replacementCode || ''}_${formData?.emailType || ''}_${formData?.isResend || ''}_${formData?.emailTemplate || ''}`;

  const filteredRecords = useMemo(() => {
    const cleanSearchQuery = (searchQuery && searchQuery.trim()) ? searchQuery.trim().toLowerCase() : "";
    const cleanHospitalFilter = hospitalFilter !== "ALL" ? hospitalFilter.toLowerCase().trim() : "";
    const cleanWardFilter = wardFilter !== "ALL" ? wardFilter.toLowerCase() : "";

    let dateRangeStart = 0;
    let dateRangeEnd = 0;
    let isDateFiltering = dateFilter !== "ALL";

    if (isDateFiltering) {
      if (dateFilter === "TODAY") {
        dateRangeStart = localDateBounds.todayStartDate.getTime();
        dateRangeEnd = localDateBounds.todayEndDate.getTime();
      } else if (dateFilter === "THIS_WEEK") {
        dateRangeStart = localDateBounds.thisWeekStartDate.getTime();
        dateRangeEnd = localDateBounds.thisWeekEndDate.getTime();
      } else if (dateFilter === "THIS_MONTH") {
        dateRangeStart = localDateBounds.thisMonthStartDate.getTime();
        dateRangeEnd = localDateBounds.thisMonthEndDate.getTime();
      } else if (dateFilter === "CUSTOM") {
        if (localDateBounds.customStartDateObj === null && localDateBounds.customEndDateObj === null) {
          isDateFiltering = false;
        } else {
          dateRangeStart = localDateBounds.customStartDateObj ? localDateBounds.customStartDateObj.getTime() : 0;
          dateRangeEnd = localDateBounds.customEndDateObj ? localDateBounds.customEndDateObj.getTime() : Number.MAX_SAFE_INTEGER;
        }
      }
    }

    return baseRecords.filter((record, idx) => {
      if (!record) return false;

      if (cleanSearchQuery) {
        const cleanFormId = String(record?.formId ?? record?.id ?? "");
        const matchesSearch = (
          cleanFormId.toLowerCase().includes(cleanSearchQuery) ||
          (record?.driverName || "").toLowerCase().includes(cleanSearchQuery) ||
          (record?.vrm || "").toLowerCase().includes(cleanSearchQuery) ||
          (record?.hospital || "").toLowerCase().includes(cleanSearchQuery) ||
          (record?.ward || "").toLowerCase().includes(cleanSearchQuery) ||
          (record?.email || "").toLowerCase().includes(cleanSearchQuery) ||
          (record?.voucherCode || "").toLowerCase().includes(cleanSearchQuery)
        );
        if (!matchesSearch) return false;
      }

      if (statusFilter !== "ALL") {
        const status = getStatusStr(record, idx);
        if (statusFilter === "PENDING" && status !== "PENDING") return false;
        if (statusFilter === "SENT" && status !== "SENT") return false;
        if (statusFilter === "CANCELLED" && (status.toUpperCase() !== "CANCELLED" || isReplacedRow(record, idx))) return false;
        if (statusFilter === "REPLACED" && !isReplacedRow(record, idx)) return false;
        if (statusFilter === "BLOCKED" && status !== "BLOCKED") return false;
        if (statusFilter === "REPLACEMENT" && status !== "REPLACEMENT") return false;
        if (statusFilter === "REAPPLIED") {
          if (isSubmittedBeforeReplacementCutoff(record)) return false;
          if (record.noEmailResolvedAt && String(record.noEmailResolvedAt).trim() !== "") return false;
          const orig = findOriginalSentPermit(record, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, customIsDispatchedLookup, emailTracking);
          if (!orig || hasReplacementBeenSent(orig, record, emailTracking)) return false;
        }
      }

      if (cleanHospitalFilter) {
        const hosp = getHospital(record);
        if (hosp.toLowerCase().trim() !== cleanHospitalFilter) {
          return false;
        }
      }

      if (cleanWardFilter) {
        const w = (record?.ward || "").toLowerCase();
        if (!w.includes(cleanWardFilter) && w !== cleanWardFilter) {
          return false;
        }
      }

      if (isDateFiltering) {
        const targetTs = recordTimestampMap.has(record) ? recordTimestampMap.get(record)! : null;
        if (targetTs === null || isNaN(targetTs)) {
          return false;
        }
        if (targetTs < dateRangeStart || targetTs > dateRangeEnd) {
          return false;
        }
      }

      return true;
    });
  }, [
    baseRecords,
    searchQuery,
    statusFilter,
    hospitalFilter,
    wardFilter,
    dateFilter,
    localDateBounds,
    recordCancellationMap,
    recordTimestampMap,
    dispatchedKeysSet,
    unsentKeysSet,
    formDataReplacementKey,
    getStatusStr,
    customIsDispatchedLookup,
    isReplacedRow,
    replacementDraftsByRecord
  ]);

  const sortedRecords = useMemo(() => {
    if (!sortKey || !sortDirection) {
      return filteredRecords;
    }

    const decorated = filteredRecords.map((r, i) => {
      let keyVal: string | number = 0;
      if (!r) {
        return { r, keyVal: 0, numId: i + 1, submittedTime: 0 };
      }

      switch (sortKey) {
        case "id":
          keyVal = getNumericFormId(r) || (i + 1);
          break;
        case "submitted":
        case "qr":
          keyVal = getRecordSubmittedTimeMs(r) || 0;
          break;
        case "driverName":
          keyVal = (r?.driverName || "").trim().toLowerCase();
          break;
        case "vrm":
          keyVal = (r?.vrm || "").trim().toUpperCase();
          break;
        case "voucherCode": {
          const isBlk = isVrmSilentBlockedSync(r?.vrm);
          const isCanc = getIsCancelled(r, i);
          keyVal = isBlk ? "BLOCKED" : (isCanc ? "CANCELLED" : (recordCodeMap.get(String(r?.formId ?? r?.id ?? i)) || r?.voucherCode || ""));
          break;
        }
        case "validFrom":
          keyVal = parseDateToISO(r?.dateRequired || r?.validFrom) || "";
          break;
        case "validTo": {
          const iso = parseDateToISO(r?.dateRequired || r?.validFrom);
          keyVal = r?.validTo ? (parseDateToISO(r.validTo) || "") : (iso ? addDays(iso, 6) : "");
          break;
        }
        case "ward":
          keyVal = (r?.ward || "").trim().toLowerCase();
          break;
        case "hospital":
          keyVal = getHospital(r).toLowerCase();
          break;
        case "status":
          keyVal = getStatusStr(r, i);
          break;
        case "actions": {
          const isCanc = getIsCancelled(r, i);
          const isDisp = checkIsRecordDispatched(r, r?.vrm, r?.driverName, r?.dateRequired, dispatchedKeysSet, unsentKeysSet);
          const isNoEmail = Boolean(isCanc && !isDisp && r?.noEmailResolvedAt && String(r.noEmailResolvedAt).trim() !== "" && !getNoEmailReplacedOriginalPermit(r));
          keyVal = isNoEmail ? "Unsend" : (isCanc ? "Unsend" : (isReplacementPending(r) ? "Resend" : (isDisp ? "Unsend" : "Send")));
          break;
        }
        default:
          keyVal = 0;
      }
      return {
        r,
        keyVal,
        numId: getNumericFormId(r) || (i + 1),
        submittedTime: getRecordSubmittedTimeMs(r) || 0
      };
    });

    decorated.sort((a, b) => {
      let comp = 0;
      if (typeof a.keyVal === "string" && typeof b.keyVal === "string") {
        comp = a.keyVal.localeCompare(b.keyVal, undefined, { sensitivity: "base", numeric: true });
      } else if (typeof a.keyVal === "number" && typeof b.keyVal === "number") {
        comp = (Number.isFinite(a.keyVal) ? a.keyVal : 0) - (Number.isFinite(b.keyVal) ? b.keyVal : 0);
      }
      if (comp === 0) {
        const numA = Number.isFinite(a.numId) ? a.numId : 0;
        const numB = Number.isFinite(b.numId) ? b.numId : 0;
        const subA = Number.isFinite(a.submittedTime) ? a.submittedTime : 0;
        const subB = Number.isFinite(b.submittedTime) ? b.submittedTime : 0;
        comp = (numA - numB) || (subA - subB);
      }
      return sortDirection === "asc" ? comp : -comp;
    });

    return decorated.map(d => d.r);
  }, [
    filteredRecords,
    sortKey,
    sortDirection,
    database,
    processingDate,
    recordCodeMap,
    dispatchedKeysSet,
    unsentKeysSet,
    formDataReplacementKey,
    isReplacementPending,
    replacementDraftsByRecord,
    getNoEmailReplacedOriginalPermit
  ]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      if (sortDirection === "desc") {
        setSortDirection("asc");
      } else if (sortDirection === "asc") {
        setSortKey(null);
        setSortDirection(null);
      } else {
        setSortDirection("desc");
      }
    } else {
      setSortKey(key);
      setSortDirection(key === "id" ? "desc" : "asc");
    }
  };

  const renderSortIndicator = (key: SortKey) => {
    if (sortKey === key) {
      return (
        <span className="inline-flex items-center ml-1 text-[#38bdf8] font-bold text-[11px] animate-pulse">
          {sortDirection === "asc" ? "▲" : "▼"}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center ml-1 text-slate-500/40 group-hover:text-slate-300 text-[9px] transition-colors">
        ▲▼
      </span>
    );
  };

  const activeFilters = useMemo(() => {
    const chips: { id: string; label: string; onRemove: () => void }[] = [];

    if (searchQuery && searchQuery.trim()) {
      chips.push({
        id: "search",
        label: `Search: "${searchQuery.trim()}"`,
        onRemove: () => handleSearchChange("")
      });
    }

    if (statusFilter !== "ALL") {
      chips.push({
        id: "status",
        label: `Status: ${statusFilter}`,
        onRemove: () => setStatusFilter("ALL")
      });
    }

    if (hospitalFilter !== "ALL") {
      chips.push({
        id: "hospital",
        label: `Hospital: ${hospitalFilter}`,
        onRemove: () => setHospitalFilter("ALL")
      });
    }

    if (wardFilter !== "ALL") {
      chips.push({
        id: "ward",
        label: `Ward: ${wardFilter}`,
        onRemove: () => setWardFilter("ALL")
      });
    }

    if (dateFilter !== "ALL") {
      let dateLabel = "Date";
      if (dateFilter === "TODAY") dateLabel = `Date: Today (${formatDate(todayISO)})`;
      else if (dateFilter === "THIS_WEEK") dateLabel = "Date: This Week (Last 7 Days)";
      else if (dateFilter === "THIS_MONTH") dateLabel = "Date: This Month (Last 30 Days)";
      else if (dateFilter === "CUSTOM") {
        dateLabel = `Date: ${customStartDate ? formatDate(customStartDate) : "Start"} → ${customEndDate ? formatDate(customEndDate) : "End"}`;
      }
      chips.push({
        id: "date",
        label: dateLabel,
        onRemove: () => {
          setDateFilter("ALL");
          setCustomStartDate("");
          setCustomEndDate("");
        }
      });
    }

    return chips;
  }, [searchQuery, statusFilter, hospitalFilter, wardFilter, dateFilter, customStartDate, customEndDate, todayISO]);

  const handleClearAllFilters = () => {
    handleSearchChange("");
    setStatusFilter("ALL");
    setHospitalFilter("ALL");
    setWardFilter("ALL");
    setDateFilter("ALL");
    setCustomStartDate("");
    setCustomEndDate("");
    setCurrentPage(1);
  };

  const totalFilteredCount = sortedRecords.length;
  const totalOriginalCount = totalRecordsCount && totalRecordsCount > 0 ? totalRecordsCount : (database.length || 0);
  const isFiltered = activeFilters.length > 0 || totalFilteredCount !== totalOriginalCount;

  const effectivePageSize = pageSize === 0 ? (totalFilteredCount || 50) : pageSize;
  const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(totalFilteredCount / effectivePageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);

  const startIndex = totalFilteredCount === 0 ? 0 : (safePage - 1) * effectivePageSize;
  const endIndex = Math.min(startIndex + effectivePageSize, totalFilteredCount);

  const isAllMode = pageSize === 0;
  const virtualizer = useTableVirtualizer({
    totalCount: sortedRecords.length,
    estimateRowHeight: 48,
    overscan: 20,
    containerRef: tableContainerRef,
    enabled: isAllMode && sortedRecords.length > 50
  });

  const paginatedRecords = useMemo(() => {
    if (virtualizer.isVirtual) {
      return sortedRecords.slice(virtualizer.startIndex, virtualizer.endIndex);
    }
    if (pageSize === 0) {
      return sortedRecords;
    }
    return sortedRecords.slice(startIndex, endIndex);
  }, [virtualizer.isVirtual, virtualizer.startIndex, virtualizer.endIndex, sortedRecords, pageSize, startIndex, endIndex]);

  const pageNumbers = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages: (number | string)[] = [];
    if (safePage <= 4) {
      for (let i = 1; i <= 5; i++) pages.push(i);
      pages.push("...");
      pages.push(totalPages);
    } else if (safePage >= totalPages - 3) {
      pages.push(1);
      pages.push("...");
      for (let i = totalPages - 4; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      pages.push("...");
      pages.push(safePage - 1);
      pages.push(safePage);
      pages.push(safePage + 1);
      pages.push("...");
      pages.push(totalPages);
    }
    return pages;
  }, [totalPages, safePage]);

  const count = filteredRecords.length;
  const totalDbCount = totalRecordsCount && totalRecordsCount > 0 ? totalRecordsCount : database.length;
  const totalVouchersCount = vouchersDatabase.length;
  const unusedVouchersCount = unusedVouchersForDay.length;
  const remainingVoucherPercent = totalVouchersCount > 0 
    ? (unusedVouchersCount / totalVouchersCount) * 100 
    : 0;
  const isVoucherStockLow = remainingVoucherPercent <= 5;

  const validFromDisplay = formData?.validFrom || processingDate || "07/07/2026";
  const validToDisplay = formData?.validTo || (processingDate ? addDays(processingDate, 6) : "13/07/2026");
  const selectedWard = formData?.ward || "Acorn Ward";

  const availableWards = allWardsList;

  const handleAction = async (
    record: CsvPermitRecord,
    sent: boolean,
    replacement = false,
    cancelled = false,
    existingClipboardSession?: ClipboardWriteSession,
    recipientOverride?: RecipientOverride
  ) => {
    const isCancelledForAction = Boolean(cancelled || recordCancellationMap.get(record) || record.isCancelled || (record.status && String(record.status).trim().toUpperCase() === "CANCELLED"));
    const actionReplacedInfo = getReplacedRowInfo(
      record,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      customIsDispatchedLookup,
      isCancelledForAction,
      emailTracking
    );
    if (sent && !replacement) {
      existingClipboardSession?.rejectBlob(new Error("Confirmation required"));
      if (actionReplacedInfo) {
        setReplacedEditModalInfo({
          rowId: actionReplacedInfo.rowId || String(record.formId ?? record.id ?? "").trim(),
          replacedById: actionReplacedInfo.replacedById,
          targetRecord: actionReplacedInfo.replacedByPermit || null
        });
        return;
      }
      setUnsendConfirmModal({
        kind: isCancelledForAction ? "cancelled_unsend" : "sent_unsend",
        record,
        rowId: String(record.formId ?? record.id ?? "").trim()
      });
      return;
    }
    if (!sent) {
      if (actionReplacedInfo && (replacement || !isCancelledForAction || actionReplacedInfo.reason === "manual_no_email")) {
        const blockedMsg = getReplacedRowBlockedMessage(actionReplacedInfo);
        existingClipboardSession?.rejectBlob(new Error(blockedMsg));
        setReplacedEditModalInfo({
          rowId: actionReplacedInfo.rowId || String(record.formId ?? record.id ?? "").trim(),
          replacedById: actionReplacedInfo.replacedById,
          targetRecord: actionReplacedInfo.replacedByPermit || null
        });
        return;
      }
      const noEmailVal = record?.noEmailResolvedAt || (record as any)?.no_email_resolved_at;
      if (isCancelledForAction && noEmailVal && String(noEmailVal).trim() !== "") {
        existingClipboardSession?.rejectBlob(new Error("Confirmation required"));
        setUnsendConfirmModal({
          kind: "undo_no_email",
          record,
          rowId: String(record.formId ?? record.id ?? "").trim()
        });
        return;
      }
    }
    if (!sent && isCancelledForAction) {
      const noEmailResolution = getCancelledNoEmailResolution(
        record,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysSet, unsentKeysSet),
        true,
        emailTracking
      );
      if (noEmailResolution) {
        existingClipboardSession?.rejectBlob(new Error(noEmailResolution.toastMessage));
        setAssignmentError(noEmailResolution.toastMessage);
        setTimeout(() => setAssignmentError(null), 6000);
        return;
      }
      const earlierUnsentPermit = findEarlierUnsentPermit(
        record,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        (rec) => checkIsRecordDispatched(rec, rec.vrm, rec.driverName, rec.dateRequired, dispatchedKeysSet, unsentKeysSet)
      );
      if (earlierUnsentPermit) {
        const earlierId = String(earlierUnsentPermit.formId || earlierUnsentPermit.id || "").trim();
        const blockMessage = earlierId
          ? `Send permit #${earlierId} first before sending this duplicate cancellation email.`
          : "Send the earlier overlapping permit first before sending this duplicate cancellation email.";
        existingClipboardSession?.rejectBlob(new Error(blockMessage));
        setAssignmentError(blockMessage);
        setTimeout(() => setAssignmentError(null), 6000);
        return;
      }
    }

    // Initiate clipboard write synchronously on the click tick before any awaits
    const isBlockedRow = isVrmSilentBlockedSync(record?.vrm);
    const isCancelledRow = Boolean(cancelled || recordCancellationMap.get(record));
    let effectiveRecipientOverride = recipientOverride;
    if ((!sent || replacement) && !isBlockedRow && !isCancelledForAction && !effectiveRecipientOverride) {
      const recipientCandidate = findNewestReplacedRecipientForLiveRow(
        record,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        customIsDispatchedLookup,
        emailTracking,
        replacement ? new Date().toISOString() : undefined
      );
      if (recipientCandidate) {
        if (recipientCandidate.differs) {
          existingClipboardSession?.rejectBlob(new Error("Awaiting recipient confirmation"));
          setRecipientChoiceModal({
            candidate: recipientCandidate,
            mode: "action",
            record,
            sent,
            replacement,
            cancelled
          });
          return;
        }
        effectiveRecipientOverride = {
          driverName: recipientCandidate.resolvedReplacedName,
          email: recipientCandidate.resolvedReplacedEmail
        };
      }
    }

    const shouldCopyQr = !isBlockedRow && !isCancelledRow && (replacement || !sent);
    const clipboardSession = shouldCopyQr
      ? (existingClipboardSession ?? startQrClipboardWrite())
      : undefined;
    if (!shouldCopyQr && existingClipboardSession) {
      existingClipboardSession.rejectBlob(new Error("Clipboard copy not applicable"));
    }

    const key = String(record.formId ?? record.id ?? record.vrm);
    setBusyKey(key);
    try {
      if (replacement) {
        const replacementCode = getPendingReplacementCode(record);
        const draftKey = getReplacementDraftKey(record);
        const localDraft = draftKey ? replacementDraftsByRecord[draftKey] : undefined;
        const matchesForm = Boolean(formData && isRecordMatch(record, formData));
        const resendRecord = {
          ...record,
          replacementCode: replacementCode || record.replacementCode,
          originalVoucherCode: record.originalVoucherCode || localDraft?.originalCode || (matchesForm ? formData?.originalVoucherCode : undefined),
          voucherCodesText: replacementCode || record.voucherCodesText,
          isResend: true,
          emailType: "RESEND_CONCESSION",
          emailTemplate: "replacement"
        } as CsvPermitRecord;

        let success = true;
        if (onResendRecord) {
          const res: any = await onResendRecord(resendRecord, clipboardSession, effectiveRecipientOverride);
          if (res === false) success = false;
        } else if (onSendRecord) {
          const res: any = await onSendRecord(resendRecord, clipboardSession, effectiveRecipientOverride);
          if (res === false) success = false;
        } else {
          clipboardSession?.rejectBlob(new Error("No resend handler available"));
          success = false;
        }
        if (!success) return;

        if (draftKey) {
          setReplacementDraftsByRecord(prev => {
            if (!prev[draftKey]) return prev;
            const next = { ...prev };
            delete next[draftKey];
            return next;
          });
        }
        setSelectedRowRecord(prev => {
          if (!prev || !isRecordMatch(prev, record)) return prev;
          return {
            ...prev,
            replacementCode: undefined,
            originalVoucherCode: undefined,
            isResend: false,
            emailType: undefined,
            emailTemplate: undefined,
            status: "SENT",
            isDispatched: true
          };
        });
        if (formData && isRecordMatch(record, formData)) {
          onChangeFormData?.({
            replacementCode: undefined,
            originalVoucherCode: undefined,
            isResend: false,
            emailType: undefined,
            emailTemplate: undefined,
            status: "SENT"
          });
        }
      }
      else if (sent) await onUnsendRecord?.(record);
      else if (onSendRecord) {
        const wasAlreadyDispatchedBeforeSend = checkIsRecordDispatched(
          record,
          record.vrm,
          record.driverName,
          record.dateRequired,
          dispatchedKeysSet,
          unsentKeysSet
        );
        const sendRes: any = await onSendRecord(record, clipboardSession, effectiveRecipientOverride);
        if (sendRes === false) {
          const label = String(record.formId || record.id || record.vrm || "permit").trim();
          setAssignmentError(`Dispatch status was not saved for #${label}. Please refresh or retry before sending again.`);
          setTimeout(() => setAssignmentError(null), 8000);
        } else if (!isCancelledForAction && !isBlockedRow && onSaveRecord) {
          const autoDuplicates = findAutoNoEmailDuplicatesForSentPermit(
            record,
            vrmIndexMap,
            dispatchedKeysSet,
            unsentKeysSet,
            customIsDispatchedLookup,
            Date.now(),
            wasAlreadyDispatchedBeforeSend
          );
          for (const dup of autoDuplicates) {
            await handleCancelNoEmail(dup);
          }
        }
      }
      else clipboardSession?.rejectBlob(new Error("No send handler available"));
    } catch (err: any) {
      clipboardSession?.rejectBlob(err);
      setAssignmentError(err?.message || "Failed to send replacement email");
      setTimeout(() => setAssignmentError(null), 6000);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendReplacement = async (origPermit: CsvPermitRecord, recipientOverride?: RecipientOverride) => {
    const replacedOrigInfo = getReplacedRowInfo(
      origPermit,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      customIsDispatchedLookup,
      undefined,
      emailTracking
    );
    if (replacedOrigInfo) {
      setAssignmentError(getReplacedRowBlockedMessage(replacedOrigInfo));
      setTimeout(() => setAssignmentError(null), 6000);
      return;
    }

    let effectiveRecipientOverride = recipientOverride;
    if (!effectiveRecipientOverride) {
      const recipientCandidate = findNewestReplacedRecipientForLiveRow(
        origPermit,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        customIsDispatchedLookup,
        emailTracking,
        new Date().toISOString()
      );
      if (recipientCandidate) {
        if (recipientCandidate.differs) {
          setRecipientChoiceModal({
            candidate: recipientCandidate,
            mode: "sendReplacement",
            record: origPermit,
            sent: true,
            replacement: true,
            cancelled: false
          });
          return;
        }
        effectiveRecipientOverride = {
          driverName: recipientCandidate.resolvedReplacedName,
          email: recipientCandidate.resolvedReplacedEmail
        };
      }
    }

    const clipboardSession = startQrClipboardWrite();
    setSelectedRowRecord(origPermit);
    onSelectRecord(origPermit);

    const pendingCode = getPendingReplacementCode(origPermit);
    if (pendingCode) {
      await handleAction(origPermit, true, true, false, clipboardSession, effectiveRecipientOverride);
      return;
    }

    const w = getPermitVoucherWindow(origPermit);
    const selectableForOrig = getSelectableActiveDateCodes({
      vouchersDatabase,
      database,
      permitDateRequired: w.fromISO,
      permitDateExpiry: w.toISO || w.fromISO,
      currentRecord: origPermit,
      extraExcludedCodes: [
        origPermit.voucherCode,
        origPermit.prePaidCode,
        origPermit.voucherCodesText,
        origPermit.replacementCode
      ]
    });
    const availableForOrig = excludeRecordOwnCodes(selectableForOrig, origPermit);
    if (availableForOrig.length > 0) {
      const nextCode = cleanVoucherCodeValue(availableForOrig[0].code).toUpperCase();
      if (nextCode && nextCode !== "-" && nextCode !== "CANCELLED") {
        const savedPendingRecord = await handleActiveDateCodeSelect(nextCode, origPermit);
        if (!savedPendingRecord) {
          clipboardSession.rejectBlob(new Error("Failed to save pending replacement code"));
          return;
        }
        await handleAction(savedPendingRecord, true, true, false, clipboardSession, effectiveRecipientOverride);
        return;
      }
    }

    clipboardSession.rejectBlob(new Error("No unused replacement voucher codes available"));
    setAssignmentError("No unused replacement voucher codes available for this permit's date range. Upload vouchers or use Edit / Choose Code.");
    setTimeout(() => setAssignmentError(null), 6000);
  };

  const handleReportWrongEmail = useCallback((record: CsvPermitRecord, permitFromISO?: string) => {
    const resolvedRequester = resolveRequesterContactForRecord(record);
    const eligibility = getWrongEmailReportEligibility({
      ...record,
      requesterEmail: resolvedRequester.requesterEmail
    });
    if (!eligibility.allowed) return;
    const { subject, plainText } = getWrongEmailReportContent({
      vrm: record.vrm,
      requesterName: resolvedRequester.requesterName,
      driverName: record.driverName,
      driverEmail: eligibility.driverEmail,
      validFrom: permitFromISO || record.validFrom || record.dateRequired || ""
    });
    const savedClient = safeLocalStorage.getItem("outlook_permit_client_type") as "app" | "web" | "live" | null;
    const clientType = savedClient === "web" || savedClient === "live" ? savedClient : "app";
    const url = buildOutlookComposeUrl(eligibility.requesterEmail, subject, plainText, clientType);
    try {
      if (url.startsWith("mailto:")) {
        const link = document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      console.warn("Could not open Outlook link for wrong email report:", err);
    }
  }, []);

  const handleCheckVehicleRegistration = useCallback((record: CsvPermitRecord, permitFromISO?: string) => {
    const eligibility = getCheckVrmEligibility(record);
    if (!eligibility.allowed) return;
    const { subject, plainText } = getCheckVrmContent({
      vrm: record.vrm,
      driverName: record.driverName,
      validFrom: permitFromISO || record.validFrom || record.dateRequired || ""
    });
    const savedClient = safeLocalStorage.getItem("outlook_permit_client_type") as "app" | "web" | "live" | null;
    const clientType = savedClient === "web" || savedClient === "live" ? savedClient : "app";
    const url = buildOutlookComposeUrl(eligibility.driverEmail, subject, plainText, clientType);
    try {
      if (url.startsWith("mailto:")) {
        const link = document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      console.warn("Could not open Outlook link for vehicle registration check:", err);
    }
  }, []);

  const handleCancelNoEmail = useCallback(async (record: CsvPermitRecord) => {
    if (!record) return;
    const key = String(record.formId ?? record.id ?? record.vrm);
    setBusyKey(key);
    try {
      const updatedRecord: CsvPermitRecord = {
        ...record,
        noEmailResolvedAt: new Date().toISOString()
      };
      await onSaveRecord?.(updatedRecord);
    } catch (err: any) {
      setAssignmentError(err?.message || "Failed to mark permit as cancelled without email");
      setTimeout(() => setAssignmentError(null), 6000);
    } finally {
      setBusyKey(null);
    }
  }, [onSaveRecord]);

  const executeConfirmedUnsend = useCallback(async (record: CsvPermitRecord) => {
    if (!record) return;
    const key = String(record.formId ?? record.id ?? record.vrm);
    setBusyKey(key);
    setUnsendConfirmBusy(true);
    try {
      const res: any = await onUnsendRecord?.(record);
      if (res === false) {
        const label = String(record.formId || record.id || record.vrm || "permit").trim();
        setAssignmentError(`Could not unsend #${label}. The row was left unchanged.`);
        setTimeout(() => setAssignmentError(null), 6000);
        return;
      }
      setUnsendConfirmModal(null);
    } catch (err: any) {
      setAssignmentError(err?.message || "Failed to unsend permit. The row was left unchanged.");
      setTimeout(() => setAssignmentError(null), 6000);
    } finally {
      setBusyKey(null);
      setUnsendConfirmBusy(false);
    }
  }, [onUnsendRecord]);

  const executeConfirmedUndoNoEmail = useCallback(async (record: CsvPermitRecord) => {
    if (!record) return;
    const key = String(record.formId ?? record.id ?? record.vrm);
    setBusyKey(key);
    setUnsendConfirmBusy(true);
    try {
      const updatedRecord: CsvPermitRecord = {
        ...record,
        noEmailResolvedAt: undefined
      };
      const res: any = await onSaveRecord?.(updatedRecord);
      if (res === false) {
        const label = String(record.formId || record.id || record.vrm || "permit").trim();
        setAssignmentError(`Failed to undo 'Cancel – no email' for #${label}. The row was left unchanged.`);
        setTimeout(() => setAssignmentError(null), 6000);
        return;
      }
      setUnsendConfirmModal(null);
    } catch (err: any) {
      setAssignmentError(err?.message || "Failed to undo 'Cancel – no email'. The row was left unchanged.");
      setTimeout(() => setAssignmentError(null), 6000);
    } finally {
      setBusyKey(null);
      setUnsendConfirmBusy(false);
    }
  }, [onSaveRecord]);

  const handleUndoNoEmail = useCallback((record: CsvPermitRecord) => {
    if (!record) return;
    const replacedInfo = getReplacedRowInfo(
      record,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      customIsDispatchedLookup,
      true,
      emailTracking
    );
    if (replacedInfo) {
      setReplacedEditModalInfo({
        rowId: replacedInfo.rowId || String(record.formId ?? record.id ?? "").trim(),
        replacedById: replacedInfo.replacedById,
        targetRecord: replacedInfo.replacedByPermit || null
      });
      return;
    }
    setUnsendConfirmModal({
      kind: "undo_no_email",
      record,
      rowId: String(record.formId ?? record.id ?? "").trim()
    });
  }, [vrmIndexMap, dispatchedKeysSet, unsentKeysSet, customIsDispatchedLookup, emailTracking]);

  const handleGoToReplacedTarget = useCallback((info: { rowId: string; replacedById: string; targetRecord: CsvPermitRecord | null }) => {
    setReplacedEditModalInfo(null);
    const targetId = String(info.replacedById || "").trim();
    const resolvedTarget =
      (info.targetRecord && database.find(r => isRecordMatch(r, info.targetRecord!))) ||
      info.targetRecord ||
      (targetId
        ? database.find(r =>
            String(r?.formId ?? "").trim() === targetId ||
            String(r?.id ?? "").trim() === targetId
          )
        : undefined) ||
      null;

    if (!resolvedTarget) {
      if (targetId) {
        setAssignmentError(`Could not find permit #${targetId} in the loaded list.`);
        setTimeout(() => setAssignmentError(null), 6000);
      }
      return;
    }

    const isVisibleInFiltered = filteredRecords.some(r => isRecordMatch(r, resolvedTarget));
    if (!isVisibleInFiltered) {
      setLocalSearchInput("");
      setDebouncedSearchQuery("");
      if (isControlled && onSearchQueryChange && searchQueryProp !== "") {
        onSearchQueryChange("");
      }
      setStatusFilter("ALL");
      setHospitalFilter("ALL");
      setWardFilter("ALL");
      setDateFilter("ALL");
      setCustomStartDate("");
      setCustomEndDate("");
      onDateRangeFilterChange?.("all");
    }

    const targetRowKey = String(resolvedTarget.formId ?? resolvedTarget.id ?? resolvedTarget.vrm);
    setSelectedRowRecord(resolvedTarget);
    onSelectRecord(resolvedTarget);
    setHighlightedRowKey(targetRowKey);
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedRowKey(prev => (prev === targetRowKey ? null : prev));
      highlightTimerRef.current = null;
    }, 3000);
    setPendingScrollToTarget({ rowKey: targetRowKey, record: resolvedTarget });
  }, [
    database,
    filteredRecords,
    isControlled,
    onSearchQueryChange,
    searchQueryProp,
    onDateRangeFilterChange,
    onSelectRecord
  ]);

  useEffect(() => {
    if (!pendingScrollToTarget) return;
    const targetIndex = sortedRecords.findIndex(r => isRecordMatch(r, pendingScrollToTarget.record));
    if (targetIndex === -1) return;

    if (pageSize !== 0) {
      const targetPage = Math.floor(targetIndex / effectivePageSize) + 1;
      if (safePage !== targetPage) {
        setCurrentPage(targetPage);
        return;
      }
    }

    const el = rowElementsRef.current.get(pendingScrollToTarget.rowKey);
    if (!el) {
      if (isAllMode && virtualizer.isVirtual && tableContainerRef.current) {
        tableContainerRef.current.scrollTop = Math.max(0, targetIndex * 48 - 96);
      }
      return;
    }

    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    setPendingScrollToTarget(null);
  }, [pendingScrollToTarget, sortedRecords, pageSize, effectivePageSize, safePage, isAllMode, virtualizer.isVirtual, paginatedRecords]);

  const handleExportZip = () => {
    try {
      exportToExcel(filteredRecords, "Concessions_Permits_Export.xlsx", customVouchers, processingDate);
    } catch (e) {
      console.error("Export failed:", e);
    }
  };

  const handleGoToPage = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const pageNum = parseInt(goToPageInput, 10);
    if (!isNaN(pageNum)) {
      const clamped = Math.min(Math.max(1, pageNum), totalPages);
      setCurrentPage(clamped);
      setGoToPageInput("");
    }
  };

  return (
    <section className="w-full bg-white dark:bg-[#030C1B] border border-slate-200 dark:border-[#0D223C] rounded-2xl p-4 md:p-6 shadow-2xl text-slate-700 dark:text-slate-200 transition-colors">
      <div className="flex flex-col gap-3 pb-4 border-b border-slate-200 dark:border-[#0D223C]">
        <div className="flex flex-wrap items-center gap-2.5 w-full pb-0.5">
          <div className="flex flex-wrap sm:flex-nowrap items-stretch gap-2 flex-1 basis-0 min-w-fit">
            <span
              role="button"
              tabIndex={0}
              onClick={handleCycleAvgPeriod}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleCycleAvgPeriod(); } }}
              title={`Average codes used per day over the last ${avgPeriodDays} days. Cancelled permits excluded. Click to change period.`}
              className="flex-1 min-w-fit flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-xl border border-blue-200/80 dark:border-blue-500/30 bg-gradient-to-br from-blue-50/95 via-white to-blue-50/60 dark:from-blue-950/55 dark:via-[#07152b] dark:to-blue-950/30 shadow-sm shadow-blue-500/10 dark:shadow-blue-950/40 hover:border-blue-400 dark:hover:border-blue-400 hover:ring-2 hover:ring-blue-500/20 active:translate-y-[1px] transition cursor-pointer select-none whitespace-nowrap"
            >
              <span className="w-5 h-5 rounded-md bg-blue-500 dark:bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-blue-500/25">
                <TrendingUp size={12} className="shrink-0" />
              </span>
              <span className="text-[11px] font-medium text-blue-700/85 dark:text-blue-300/85 whitespace-nowrap">
                Avg/day
              </span>
              <span className="text-xs font-bold font-mono text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                {avgCodesPerDay.toFixed(1)}
              </span>
              <span className="text-[10px] font-semibold font-mono leading-none px-1.5 py-0.5 rounded-md bg-blue-100 text-blue-700 dark:bg-blue-500/25 dark:text-blue-200 whitespace-nowrap">
                {avgPeriodDays}d
              </span>
            </span>

            <span
              title={stockRunway.title}
              className="flex-1 min-w-fit flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-xl border border-cyan-200/80 dark:border-cyan-500/30 bg-gradient-to-br from-cyan-50/95 via-white to-cyan-50/60 dark:from-cyan-950/55 dark:via-[#07152b] dark:to-cyan-950/30 shadow-sm shadow-cyan-500/10 dark:shadow-cyan-950/40 whitespace-nowrap"
            >
              <span className="w-5 h-5 rounded-md bg-cyan-500 dark:bg-cyan-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-cyan-500/25">
                <Hourglass size={12} className="shrink-0" />
              </span>
              <span className="text-[11px] font-medium text-cyan-700/85 dark:text-cyan-300/85 whitespace-nowrap">
                Stock
              </span>
              <span className={`text-xs font-bold font-mono whitespace-nowrap ${stockRunway.colorClass}`}>
                {stockRunway.label}
              </span>
            </span>

            {(() => {
              const coverText =
                voucherBatchBadge.coverToText ||
                (voucherBatchBadge.text.startsWith("Cover to ") ? voucherBatchBadge.text : "Cover to --/-- · 0d");
              const isNoActiveCodes = voucherBatchBadge.text !== coverText;
              const coverDays = voucherBatchBadge.coverDaysRemaining ?? voucherBatchBadge.daysDiff ?? 0;
              const coverDetail = coverText.replace(/^Cover to\s+/, "");
              const coverIcon = isNoActiveCodes ? "▲" : voucherBatchBadge.icon;
              const isRedCover = isNoActiveCodes || voucherBatchBadge.type === "red";
              const isAmberCover = !isRedCover && voucherBatchBadge.type === "amber";
              const coverTileClass = isRedCover
                ? "text-red-700 dark:text-red-300 border-red-300/90 dark:border-red-500/40 bg-gradient-to-br from-red-50/95 via-white to-red-50/60 dark:from-red-950/55 dark:via-[#07152b] dark:to-red-950/30 shadow-sm shadow-red-500/10 dark:shadow-red-950/40"
                : isAmberCover
                  ? "text-amber-800 dark:text-amber-300 border-amber-300/90 dark:border-amber-500/40 bg-gradient-to-br from-amber-50/95 via-white to-amber-50/60 dark:from-amber-950/55 dark:via-[#07152b] dark:to-amber-950/30 shadow-sm shadow-amber-500/10 dark:shadow-amber-950/40"
                  : "text-emerald-800 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-500/30 bg-gradient-to-br from-emerald-50/95 via-white to-emerald-50/60 dark:from-emerald-950/55 dark:via-[#07152b] dark:to-emerald-950/30 shadow-sm shadow-emerald-500/10 dark:shadow-emerald-950/40";
              const coverIconBoxClass = isRedCover
                ? "bg-red-500 dark:bg-red-600 shadow-red-500/25"
                : isAmberCover
                  ? "bg-amber-500 dark:bg-amber-600 shadow-amber-500/25"
                  : "bg-emerald-500 dark:bg-emerald-600 shadow-emerald-500/25";
              const coverLabelClass = isRedCover
                ? "text-red-700/85 dark:text-red-300/85"
                : isAmberCover
                  ? "text-amber-800/85 dark:text-amber-300/85"
                  : "text-emerald-700/85 dark:text-emerald-300/85";
              const coverTitle = isNoActiveCodes
                ? (
                    voucherBatchBadge.coverToFormatted
                      ? `No active codes available — furthest voucher validFrom ${voucherBatchBadge.coverToFormatted} (${coverDays} days ahead)`
                      : `No active codes available — add new batch`
                  )
                : `Vouchers are loaded for permits starting up to ${voucherBatchBadge.coverToFormatted || voucherBatchBadge.formattedDate || ""} (${coverDays} days ahead)`;

              return (
                <span
                  data-testid="voucher-cover-badge"
                  title={coverTitle}
                  className={`flex-1 min-w-fit flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-xl border whitespace-nowrap ${coverTileClass}`}
                >
                  <span className={`w-5 h-5 rounded-md text-white flex items-center justify-center shrink-0 shadow-sm ${coverIconBoxClass}`}>
                    <ShieldCheck size={12} className="shrink-0" />
                  </span>
                  {(isRedCover || isAmberCover) && (
                    <span className={`text-[9px] leading-none select-none shrink-0 ${coverLabelClass}`}>{coverIcon}</span>
                  )}
                  <span className={`text-[11px] font-medium whitespace-nowrap ${coverLabelClass}`}>
                    Cover to{" "}
                  </span>
                  <span className="text-xs font-bold font-mono whitespace-nowrap">
                    {coverDetail}
                  </span>
                </span>
              );
            })()}
          </div>

          <div className="w-px h-6 bg-slate-300 dark:bg-slate-600 shrink-0" aria-hidden="true" />

          <div className="flex items-center justify-center gap-2 shrink-0 mx-auto xl:mx-0">
            <button
              type="button"
              onClick={onBrowseConcessions}
              className="flex items-center gap-1.5 bg-[#1A73E8] hover:bg-[#1557b0] text-white rounded-lg h-8 px-3 transition-colors whitespace-nowrap shadow-sm cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span className="text-[11px] font-medium leading-none">Concessions</span>
              <span className="bg-blue-600/60 text-white text-xs font-bold px-1.5 py-0.5 rounded-full font-mono leading-none">
                {totalDbCount.toLocaleString('en-GB')}
              </span>
            </button>

            <button
              type="button"
              onClick={onBrowseVouchers}
              title={`Available ${voucherSummary.breakdown.available} · Used ${voucherSummary.breakdown.used} · Withdrawn ${voucherSummary.breakdown.withdrawn} · Older batches ${voucherSummary.breakdown.expired}`}
              className="flex items-center gap-1.5 bg-[#1A73E8] hover:bg-[#1557b0] text-white rounded-lg h-8 px-3 transition-colors whitespace-nowrap shadow-sm cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span className="text-[11px] font-medium leading-none">Vouchers</span>
              <span className="bg-blue-600/60 text-white text-xs font-bold px-1.5 py-0.5 rounded-full font-mono leading-none">
                {totalVouchersCount.toLocaleString('en-GB')}
              </span>
            </button>
          </div>

          <div className="w-px h-6 bg-slate-300 dark:bg-slate-600 shrink-0" aria-hidden="true" />

          <div className="flex flex-wrap sm:flex-nowrap items-stretch gap-2 flex-1 basis-0 min-w-fit">
            <span
              title={activeRecord ? `Selected permit #${activeRecord.formId || activeRecord.id} · ${activeRecord.vrm || 'No VRM'}` : "No permit selected"}
              className="flex-1 min-w-fit shrink-0 flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-xl border border-purple-200/80 dark:border-purple-500/30 bg-gradient-to-br from-purple-50/95 via-white to-purple-50/60 dark:from-purple-950/55 dark:via-[#07152b] dark:to-purple-950/30 shadow-sm shadow-purple-500/10 dark:shadow-purple-950/40 whitespace-nowrap"
            >
              <span className="w-5 h-5 rounded-md bg-purple-500 dark:bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-purple-500/25">
                <Car size={12} className="shrink-0" />
              </span>
              <span className="text-[11px] font-medium text-purple-700/85 dark:text-purple-300/85 whitespace-nowrap">
                Selected
              </span>
              <span className="text-xs font-bold font-mono text-purple-700 dark:text-purple-300 whitespace-nowrap">
                {activeRecord ? `#${activeRecord.formId || activeRecord.id} · ${activeRecord.vrm || 'No VRM'}` : "No permit selected"}
              </span>
            </span>

            {(() => {
              const w = getPermitVoucherWindow(activeRecord);
              const fromUK = formatDateUK(w.fromISO);
              const toUK = formatDateUK(w.toISO);
              const shortFrom = fromUK.length >= 5 ? fromUK.substring(0, 5) : fromUK;
              const shortTo = toUK.length >= 5 ? toUK.substring(0, 5) : toUK;
              return (
                <span
                  title={`${fromUK} – ${toUK}`}
                  className="flex-1 min-w-fit flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-xl border border-pink-200/80 dark:border-pink-500/30 bg-gradient-to-br from-pink-50/95 via-white to-pink-50/60 dark:from-pink-950/55 dark:via-[#07152b] dark:to-pink-950/30 shadow-sm shadow-pink-500/10 dark:shadow-pink-950/40 whitespace-nowrap"
                >
                  <span className="w-5 h-5 rounded-md bg-pink-500 dark:bg-pink-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-pink-500/25">
                    <Calendar size={12} className="shrink-0" />
                  </span>
                  <span className="text-[11px] font-medium text-pink-700/85 dark:text-pink-300/85 whitespace-nowrap">
                    Valid
                  </span>
                  <span className="text-xs font-bold font-mono text-pink-700 dark:text-pink-300 whitespace-nowrap">
                    {shortFrom} – {shortTo}
                  </span>
                </span>
              );
            })()}

            {(() => {
              const availableCount = filteredUnusedVouchers.length;
              const w = getPermitVoucherWindow(activeRecord);
              const totalInWindow = vouchersDatabase.filter(v => isVoucherForPermitDateRange(v, w.fromISO, w.toISO)).length;
              const stockLvl = getStockLevel(availableCount);
              const barColor = stockLvl === 'green' ? 'bg-emerald-500' : stockLvl === 'amber' ? 'bg-amber-500' : 'bg-rose-500';
              const pct = totalInWindow > 0 ? Math.min(100, Math.max(0, (availableCount / totalInWindow) * 100)) : 0;
              const needsWarningIcon = stockLvl === 'amber' || stockLvl === 'red';
              const countColor = stockLvl === 'green' ? 'text-emerald-600 dark:text-emerald-400' : stockLvl === 'amber' ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400';

              return (
                <div
                  title={`${availableCount} of ${totalInWindow} codes left for ${formatDateUK(w.fromISO)} – ${formatDateUK(w.toISO)}`}
                  className="flex-1 min-w-fit flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-xl border border-amber-200/80 dark:border-amber-500/30 bg-gradient-to-br from-amber-50/95 via-white to-amber-50/60 dark:from-amber-950/55 dark:via-[#07152b] dark:to-amber-950/30 shadow-sm shadow-amber-500/10 dark:shadow-amber-950/40 whitespace-nowrap"
                >
                  <span className="w-5 h-5 rounded-md bg-amber-500 dark:bg-amber-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-amber-500/25">
                    <QrCode size={12} className="shrink-0" />
                  </span>
                  <span className="text-[11px] font-medium text-amber-800/85 dark:text-amber-300/85 whitespace-nowrap">
                    Codes
                  </span>
                  {needsWarningIcon && <span className="text-amber-500 text-[10px] leading-none">▲</span>}
                  <span className={`text-xs font-bold font-mono whitespace-nowrap ${countColor}`}>
                    {availableCount}/{totalInWindow}
                  </span>
                  <div className="w-9 h-1.5 bg-amber-200/70 dark:bg-slate-800 rounded-full overflow-hidden shrink-0">
                    <div className={`h-full ${barColor} transition-all`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })()}

            {filteredUnusedVouchers.length === 0 && vouchersDatabase.length > 0 && (
              <button
                type="button"
                onClick={onBrowseVouchers}
                className="bg-rose-600 hover:bg-rose-700 text-white rounded-lg h-9 px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shadow-sm cursor-pointer shrink-0"
              >
                Upload new batch
              </button>
            )}
          </div>
        </div>

        {assignmentError && (
          <div className="text-xs text-rose-600 dark:text-rose-400 font-medium">
            {assignmentError}
          </div>
        )}

        <div className="flex flex-col gap-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[220px]">
              <div className="flex items-center w-full bg-white dark:bg-[#020B19] border border-slate-300 dark:border-[#132A4A] focus-within:border-[#1A73E8] focus-within:ring-2 focus-within:ring-[#1A73E8]/20 rounded-xl px-3.5 py-2 transition shadow-inner">
                <Search className="w-4 h-4 text-sky-500 dark:text-sky-400 shrink-0 mr-2" />
                <input
                  type="text"
                  value={localSearchInput}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Search driver, VRN, hospital, voucher..."
                  className="w-full bg-transparent text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none font-normal"
                />
                {localSearchInput && (
                  <button
                    type="button"
                    onClick={() => handleSearchChange("")}
                    className="text-slate-400 hover:text-slate-900 dark:hover:text-white p-0.5 rounded transition cursor-pointer"
                    title="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="relative shrink-0">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="h-9.5 pl-3.5 pr-8 bg-white dark:bg-[#020B19] border border-slate-300 dark:border-[#132A4A] text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:outline-none focus:border-[#1A73E8] transition appearance-none cursor-pointer"
              >
                <option value="ALL" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">Status: All</option>
                <option value="PENDING" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">PENDING</option>
                <option value="SENT" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">SENT</option>
                <option value="CANCELLED" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">CANCELLED</option>
                <option value="REPLACED" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">REPLACED</option>
                <option value="REAPPLIED" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">Re-applied ({reappliedCount})</option>
                <option value="BLOCKED" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">BLOCKED</option>
                <option value="REPLACEMENT" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">REPLACEMENT</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
            </div>

            <div className="relative shrink-0">
              <select
                value={hospitalFilter}
                onChange={(e) => setHospitalFilter(e.target.value)}
                className="h-9.5 pl-3.5 pr-8 bg-white dark:bg-[#020B19] border border-slate-300 dark:border-[#132A4A] text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:outline-none focus:border-[#1A73E8] transition appearance-none cursor-pointer truncate max-w-[200px]"
              >
                <option value="ALL" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">Hospital: All</option>
                {allHospitalsList.map(h => (
                  <option key={h} value={h} className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">{h}</option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
            </div>

            <div className="relative shrink-0">
              <select
                value={wardFilter}
                onChange={(e) => setWardFilter(e.target.value)}
                className="h-9.5 pl-3.5 pr-8 bg-white dark:bg-[#020B19] border border-slate-300 dark:border-[#132A4A] text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:outline-none focus:border-[#1A73E8] transition appearance-none cursor-pointer truncate max-w-[200px]"
              >
                <option value="ALL" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">Ward: All</option>
                {allWardsList.map(w => (
                  <option key={w} value={w} className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">{w}</option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
            </div>

            <div className="relative shrink-0">
              <select
                id="date-filter-dropdown"
                value={dateFilter}
                onChange={(e) => {
                  const next = e.target.value as "ALL" | "TODAY" | "THIS_WEEK" | "THIS_MONTH" | "CUSTOM";
                  setDateFilter(next);
                  if (next === "THIS_WEEK") {
                    onDateRangeFilterChange?.("7days");
                  } else if (next === "THIS_MONTH") {
                    onDateRangeFilterChange?.("30days");
                  } else {
                    onDateRangeFilterChange?.("all");
                  }
                  if (next === "ALL") {
                    setCustomStartDate("");
                    setCustomEndDate("");
                  }
                }}
                className="h-9.5 pl-3.5 pr-8 bg-white dark:bg-[#020B19] border border-slate-300 dark:border-[#132A4A] text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:outline-none focus:border-[#1A73E8] transition appearance-none cursor-pointer"
              >
                <option value="ALL" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">{isLoadingHistory ? "Loading..." : "Date: All Time"}</option>
                <option value="TODAY" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">Today</option>
                <option value="THIS_WEEK" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">This Week</option>
                <option value="THIS_MONTH" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">This Month</option>
                <option value="CUSTOM" className="bg-white dark:bg-[#020B19] text-slate-900 dark:text-white">Custom Range</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          {dateFilter === "CUSTOM" && (
            <div className="flex flex-wrap items-center gap-3 p-2.5 bg-blue-50/70 dark:bg-[#0b2138] border border-blue-200 dark:border-[#183d63] rounded-xl text-xs animate-in fade-in">
              <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
                <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-[#38bdf8]" />
                <span>Custom Date Range:</span>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">From:</label>
                <input
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="px-2.5 py-1 bg-white dark:bg-[#041222] border border-slate-300 dark:border-[#1b436c] rounded-lg text-slate-900 dark:text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex items-center gap-2">
                <label className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">To:</label>
                <input
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="px-2.5 py-1 bg-white dark:bg-[#041222] border border-slate-300 dark:border-[#1b436c] rounded-lg text-slate-900 dark:text-white font-mono text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
              {(customStartDate || customEndDate) && (
                <button
                  type="button"
                  onClick={() => { setCustomStartDate(""); setCustomEndDate(""); }}
                  className="text-[11px] text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-200 underline font-semibold cursor-pointer ml-1"
                >
                  Reset Dates
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="w-full mt-4 border border-slate-200 dark:border-[#163657] rounded-xl bg-white dark:bg-[#061424] overflow-hidden shadow-xs dark:shadow-inner">
        {vrmHistoryState.status === "unavailable" && (
          <div
            data-testid="vrm-history-unavailable"
            role="status"
            className="flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-800/50"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>VRM history check unavailable</span>
          </div>
        )}
        <div ref={tableContainerRef} className="overflow-x-auto w-full">
          <table className="min-w-[1180px] w-full text-xs text-left border-collapse table-auto">
            <thead className="bg-slate-50 dark:bg-[#081b30] border-b border-slate-200 dark:border-[#163657] text-slate-600 dark:text-slate-300 font-bold uppercase tracking-wider text-[10px] sticky top-0 z-10 select-none">
              <tr>
                <th 
                  scope="col" 
                  onClick={() => handleSort("id")}
                  className={`py-3 px-3 text-center w-12 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "id" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Number"
                >
                  <div className="flex items-center justify-center gap-1">
                    <span>#</span>
                    {renderSortIndicator("id")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("submitted")}
                  className={`py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "submitted" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Submitted timestamp"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>SUBMITTED</span>
                    {renderSortIndicator("submitted")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("driverName")}
                  className={`py-3 px-3 w-[200px] min-w-[200px] max-w-[200px] border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "driverName" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Driver's Name"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>DRIVER'S NAME</span>
                    {renderSortIndicator("driverName")}
                  </div>
                </th>

                <th
                  scope="col"
                  className="py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap text-[10px] font-bold uppercase tracking-wider"
                >
                  PHONE
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("vrm")}
                  className={`py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "vrm" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by VRM"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>VRM</span>
                    {renderSortIndicator("vrm")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("voucherCode")}
                  className={`py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "voucherCode" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Voucher Code"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>VOUCHER CODE</span>
                    {renderSortIndicator("voucherCode")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  className="py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap text-center select-none w-[90px] min-w-[90px] text-[10px] font-bold uppercase tracking-wider"
                >
                  <div className="flex items-center justify-center">
                    <span>CODES</span>
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("validFrom")}
                  className={`py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "validFrom" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Valid From date"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>VALID FROM</span>
                    {renderSortIndicator("validFrom")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("validTo")}
                  className={`py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "validTo" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Valid To date"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>VALID TO</span>
                    {renderSortIndicator("validTo")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("ward")}
                  className={`py-3 px-3 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "ward" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Ward"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>WARD</span>
                    {renderSortIndicator("ward")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("hospital")}
                  className={`py-3 px-3.5 border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap min-w-[185px] cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "hospital" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Hospital Site"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>HOSPITAL</span>
                    {renderSortIndicator("hospital")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("status")}
                  className={`py-3 px-3 text-center border-r border-slate-200 dark:border-[#143252]/50 whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "status" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Status"
                >
                  <div className="flex items-center justify-center gap-1">
                    <span>STATUS</span>
                    {renderSortIndicator("status")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  onClick={() => handleSort("actions")}
                  className={`py-3 px-3 text-center whitespace-nowrap cursor-pointer transition-colors group select-none text-[10px] font-bold uppercase tracking-wider ${
                    sortKey === "actions" ? "bg-blue-50 text-blue-700 dark:bg-[#0c2847] dark:text-[#38bdf8] font-bold" : "hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-[#0b2440] dark:hover:text-white"
                  }`}
                  title="Click to sort by Action state"
                >
                  <div className="flex items-center justify-center gap-1">
                    <span>ACTIONS</span>
                    {renderSortIndicator("actions")}
                  </div>
                </th>

                <th 
                  scope="col" 
                  className="py-3 px-1.5 w-[76px] max-w-[76px] text-center border-l border-slate-200 dark:border-[#143252]/50 whitespace-nowrap select-none text-[9px] font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200"
                >
                  <div className="flex items-center justify-center gap-1">
                    <span>REPEATS</span>
                  </div>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#102947]">
              {virtualizer.isVirtual && virtualizer.topSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualizer.topSpacerHeight}px` }}>
                  <td colSpan={14} style={{ padding: 0, border: 0 }} />
                </tr>
              )}
              {paginatedRecords.map((record, pIdx) => {
                const index = (virtualizer.isVirtual ? virtualizer.startIndex : startIndex) + pIdx;
                const recordIso = parseDateToISO(record?.dateRequired || record?.validFrom);
                const expiresIso = recordIso ? addDays(recordIso, 6) : "";

                const reqDate = getRequestedPermitDateISO(record, processingDate);
                const isBlocked = isVrmSilentBlockedSync(record?.vrm);
                const isCancelled = getIsCancelled(record, index);
                const recordKey = String(record?.formId || record?.id || index);

                const permitFromISO = getRequestedPermitDateISO(record) || parseDateToISO(record?.validFrom || record?.dateRequired) || "";
                const permitToISO = (() => {
                  if (record?.validTo) {
                    const iso = parseDateToISO(record.validTo);
                    if (iso) return iso;
                  }
                  if (record?.dateExpiry) {
                    const iso = parseDateToISO(record.dateExpiry);
                    if (iso) return iso;
                  }
                  const rawDate = record?.dateRequired || record?.validFrom;
                  if (rawDate) {
                    const range = parseDateRange(String(rawDate));
                    if (range && range.endISO) {
                      return range.endISO;
                    }
                  }
                  if (permitFromISO) {
                    return addDays(permitFromISO, 6);
                  }
                  return "";
                })();

                const isDispatched = checkIsRecordDispatched(record, record?.vrm, record?.driverName, record?.dateRequired, dispatchedKeysSet, unsentKeysSet);
                const isDisp = isDispatched;
                const replacementPending = !isBlocked && !isCancelled && isReplacementPending(record);
                const isCancelledRow = Boolean(isCancelled || (record.status && String(record.status).trim().toUpperCase() === "CANCELLED"));
                const noEmailResolvedValue = record?.noEmailResolvedAt || (record as any)?.no_email_resolved_at;
                const hasManualNoEmailResolved = Boolean(
                  !isBlocked &&
                  !isDispatched &&
                  isCancelledRow &&
                  noEmailResolvedValue &&
                  String(noEmailResolvedValue).trim() !== ""
                );
                const noEmailReplacedOriginal = hasManualNoEmailResolved
                  ? getNoEmailReplacedOriginalPermit(record)
                  : null;
                const isManualNoEmailReplaced = Boolean(hasManualNoEmailResolved && noEmailReplacedOriginal);
                const isBeforeCutoff = isSubmittedBeforeReplacementCutoff(record);
                const origSentPermit = (!isBlocked && isCancelledRow && !isBeforeCutoff)
                  ? findOriginalSentPermit(
                      record,
                      vrmIndexMap,
                      dispatchedKeysSet,
                      unsentKeysSet,
                      customIsDispatchedLookup,
                      emailTracking
                    )
                  : null;
                const repSent = hasReplacementBeenSent(origSentPermit, record, emailTracking);
                const noEmailResolution = (!isBlocked && !isDispatched && isCancelledRow && !hasManualNoEmailResolved)
                  ? getCancelledNoEmailResolution(
                      record,
                      vrmIndexMap,
                      dispatchedKeysSet,
                      unsentKeysSet,
                      customIsDispatchedLookup,
                      isCancelledRow,
                      emailTracking
                    )
                  : null;
                const earlierUnsentPermit = (!isBlocked && !isDispatched && isCancelledRow && !hasManualNoEmailResolved && !noEmailResolution)
                  ? findEarlierUnsentPermit(
                      record,
                      vrmIndexMap,
                      dispatchedKeysSet,
                      unsentKeysSet,
                      customIsDispatchedLookup
                    )
                  : null;
                const earlierUnsentId = earlierUnsentPermit
                  ? String(earlierUnsentPermit.formId || earlierUnsentPermit.id || "").trim()
                  : "";
                const showSendOrderBlockedAction = Boolean(earlierUnsentPermit && earlierUnsentId);
                const isReplacedReapplicationRow = isReplacedRow(record, index);
                const showSendReplacementAction = Boolean(
                  !isBlocked &&
                  isCancelledRow &&
                  origSentPermit &&
                  !repSent &&
                  !hasManualNoEmailResolved &&
                  !isManualNoEmailReplaced &&
                  !noEmailResolution &&
                  !isReplacedReapplicationRow &&
                  !showSendOrderBlockedAction
                );
                const showUnsendReplacementSent = Boolean(noEmailResolution && !showSendReplacementAction);
                const replacedOriginalId = isReplacedReapplicationRow
                  ? String(
                      noEmailReplacedOriginal?.formId ||
                      noEmailReplacedOriginal?.id ||
                      noEmailResolution?.relatedPermit?.formId ||
                      noEmailResolution?.relatedPermit?.id ||
                      origSentPermit?.formId ||
                      origSentPermit?.id ||
                      ""
                    ).trim()
                  : "";
                const replacedRowVrm = isReplacedReapplicationRow && record?.vrm
                  ? String(record.vrm).trim().toUpperCase()
                  : "";
                const origBusyKey = origSentPermit ? String(origSentPermit.formId ?? origSentPermit.id ?? origSentPermit.vrm) : "";
                const recordPk = getRecordPrimaryKey(record) || record?.vrm || String(record?.id || "");
                const cleanVrmKey = record?.vrm ? record.vrm.toUpperCase().replace(/\s+/g, "") : "";
                const trackInfo = emailTracking?.[recordPk] || (cleanVrmKey ? emailTracking?.[cleanVrmKey] : undefined) || (record?.formId ? emailTracking?.[String(record.formId)] : undefined);
                let displayCode = recordCodeMap.get(recordKey);

                if (isBlocked) {
                  displayCode = "BLOCKED";
                } else if (isCancelled) {
                  displayCode = "CANCELLED";
                } else if (replacementPending) {
                  displayCode = getPendingReplacementCode(record) || (isSameSelectedRecord(record) && formData?.voucherCodesText ? formData.voucherCodesText : (recordCodeMap.get(recordKey) || record.voucherCode || "-"));
                } else if (displayCode === undefined || displayCode === null || displayCode === "CANCELLED" || displayCode === "BLOCKED") {
                  const cleanVrmStr = record?.vrm ? String(record.vrm).toUpperCase().replace(/\s+/g, "") : "";
                  const hasStableId = Boolean(
                    (record?.formId !== undefined && record?.formId !== null && String(record?.formId).trim() !== "") ||
                    (record?.id !== undefined && record?.id !== null && String(record?.id).trim() !== "")
                  );
                  const rawCode = String(
                    record.voucherCode ||
                    (customVouchers && (
                      customVouchers[recordKey] ||
                      (record.formId ? customVouchers[String(record.formId)] : undefined) ||
                      (record.id ? customVouchers[String(record.id)] : undefined) ||
                      (!hasStableId && !isPlaceholderVrm(cleanVrmStr) ? (customVouchers[`${cleanVrmStr}_${reqDate}`] || customVouchers[cleanVrmStr]) : undefined)
                    )) ||
                    ""
                  ).trim();
                  const cleanRaw = cleanVoucherCodeValue(rawCode).toUpperCase();
                  
                  const codeExists = cleanRaw && cleanRaw !== "-" && cleanRaw !== "CANCELLED" && cleanRaw !== "BLOCKED" &&
                    voucherIndex.codeMap.has(cleanRaw);
                  
                  displayCode = codeExists ? rawCode : "-";
                }

                if (
                  displayCode &&
                  displayCode !== "-" &&
                  displayCode !== "CANCELLED" &&
                  displayCode !== "BLOCKED"
                ) {
                  const cleanDisplay = cleanVoucherCodeValue(displayCode).toUpperCase();
                  const candidates = vouchersDatabase && vouchersDatabase.length > 0
                    ? voucherIndex.codeMap.get(cleanDisplay)
                    : undefined;

                  const validInCsvForDate = Boolean(
                    candidates &&
                    permitFromISO &&
                    permitToISO &&
                    candidates.some(v =>
                      isVoucherForPermitDateRange(v, permitFromISO, permitToISO)
                    )
                  );

                  if (!validInCsvForDate) {
                    displayCode = "-";
                  }
                }
                const rowKey = String(record.formId ?? record.id ?? record.vrm ?? index);

                const excelId = (() => {
                  if (record.formId !== undefined && record.formId !== null) {
                    const s = String(record.formId).trim();
                    if (s && s !== "-" && !s.startsWith("row-")) return s;
                  }
                  if (record.id !== undefined && record.id !== null) {
                    const s = String(record.id).trim();
                    if (s && s !== "-" && !s.startsWith("row-")) return s;
                  }
                  return String(index + 1);
                })();

                const hospitalDisplay = getHospital(record);

                const cleanUpperDisplay = String(displayCode || "").trim().toUpperCase();
                const candidatesForDisplay = voucherIndex.codeMap.get(cleanUpperDisplay);
                const isStaleCode = Boolean(
                  !isBlocked &&
                  !isCancelled &&
                  !isDispatched &&
                  !isReplacedReapplicationRow &&
                  displayCode &&
                  displayCode !== "-" &&
                  (!candidatesForDisplay || !candidatesForDisplay.some(v => isVoucherForPermitDateRange(v, permitFromISO, permitToISO)))
                );
                
                const { total: totalForRow, remaining: remainingForRow } = getRowVoucherStats(permitFromISO, permitToISO, record?.vrm || "");
                
                const percentRemainingRow = totalForRow > 0
                  ? (remainingForRow / totalForRow) * 100
                  : 0;
                
                const isRowStockLow = totalForRow === 0 || remainingForRow <= 5 || percentRemainingRow <= 5;

                const isSelectedRow = Boolean(activeRecord && isRecordMatch(record, activeRecord));
                const isHighlightedRow = Boolean(highlightedRowKey && highlightedRowKey === rowKey);

                return (
                  <tr 
                    key={`dispatch_${rowKey}_${index}`}
                    ref={(el) => {
                      if (el) {
                        rowElementsRef.current.set(rowKey, el);
                      } else {
                        rowElementsRef.current.delete(rowKey);
                      }
                    }}
                    data-row-key={rowKey}
                    data-row-id={excelId}
                    data-highlighted={isHighlightedRow ? "true" : undefined}
                    onClick={() => handleRowClick(record)}
                    className={`transition-colors cursor-pointer text-slate-800 dark:text-slate-200 ${
                      isHighlightedRow
                        ? "bg-amber-100/90 dark:bg-amber-900/40 font-medium ring-2 ring-inset ring-amber-500"
                        : isSelectedRow
                          ? "bg-blue-50/80 dark:bg-[#0c2847]/90 font-medium ring-1 ring-inset ring-blue-500/30 dark:ring-blue-400/30"
                          : "hover:bg-blue-50/50 dark:hover:bg-[#0b233d]/70"
                    }`}
                  >
                    <td className="py-3 px-3 text-center text-slate-500 dark:text-slate-400 font-mono font-normal border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {excelId}
                    </td>

                    <td className="py-3 px-3 font-mono font-normal text-slate-700 dark:text-slate-200 border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {formatSubmittedDateTime(record)}
                    </td>

                    <td className="py-3 px-3 w-[200px] min-w-[200px] max-w-[200px] overflow-hidden font-normal text-slate-900 dark:text-white border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px] relative">
                      {(() => {
                        const fullDriverName = record.driverName ? toTitleCase(String(record.driverName)) : "";
                        return (
                          <div className="flex items-center gap-1.5 min-w-0 max-w-full">
                            <span
                              className="block truncate max-w-[176px]"
                              title={fullDriverName || undefined}
                            >
                              {fullDriverName || "-"}
                            </span>
                          </div>
                        );
                      })()}
                    </td>

                    <td className="py-3 px-3 font-normal text-slate-700 dark:text-slate-200 border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {record.phone || "-"}
                    </td>

                    <td className="py-3 px-3 font-mono font-normal text-slate-900 dark:text-white uppercase border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {(() => {
                        const vrmCheck = evaluateRecordVrmCheck(
                          record,
                          vrmHistoryIndex,
                          vrmHistoryState.status === "unavailable"
                        );
                        const displayVrm = record.vrm ? String(record.vrm).toUpperCase() : "-";
                        const normalizedCurrentVrm = normalizeVrmForVrmCheck(record.vrm);
                        const vrmDismissKey = normalizedCurrentVrm ? `${rowKey}|${normalizedCurrentVrm}` : "";
                        const isVrmWarningDismissed = Boolean(vrmDismissKey && dismissedVrmWarnings.has(vrmDismissKey));
                        const hasVrmWarning =
                          !isCancelledRow &&
                          !isBlocked &&
                          !isReplacedReapplicationRow &&
                          !isVrmWarningDismissed &&
                          (vrmCheck.overSevenChars || vrmCheck.historyMismatch);
                        const isVrmWarningOpen = hasVrmWarning && openVrmWarningKey === rowKey;

                        const groupedPrevVrms: Array<{ vrm: string; ids: string[] }> = [];
                        if (vrmCheck.historyMismatch) {
                          const prevVrmMap = new Map<string, string[]>();
                          for (const m of vrmCheck.matches) {
                            let ids = prevVrmMap.get(m.vrm);
                            if (!ids) {
                              ids = [];
                              prevVrmMap.set(m.vrm, ids);
                              groupedPrevVrms.push({ vrm: m.vrm, ids });
                            }
                            const idLabel = `#${m.id}`;
                            if (!ids.includes(idLabel)) ids.push(idLabel);
                          }
                        }

                        const rowEmailDisplay = String(record.email || record.driverEmail || "").trim();
                        const rowPhoneDisplay = String(record.phone || "").trim();
                        const rowNameDisplay = vrmCheck.matchedNameDisplay ? toTitleCase(vrmCheck.matchedNameDisplay) : "";
                        const popoverCheckVrmEligibility = isVrmWarningOpen ? getCheckVrmEligibility(record) : null;

                        const popoverTop = (() => {
                          if (!vrmWarningAnchorRect) return 0;
                          if (typeof window === "undefined") return vrmWarningAnchorRect.bottom + 6;
                          const approxHeight = 210;
                          if (
                            vrmWarningAnchorRect.bottom + approxHeight + 12 > window.innerHeight &&
                            vrmWarningAnchorRect.top > approxHeight + 12
                          ) {
                            return Math.max(8, vrmWarningAnchorRect.top - approxHeight - 6);
                          }
                          return vrmWarningAnchorRect.bottom + 6;
                        })();
                        const popoverLeft = (() => {
                          if (!vrmWarningAnchorRect) return 12;
                          if (typeof window === "undefined") return Math.max(12, vrmWarningAnchorRect.left - 12);
                          return Math.max(12, Math.min(vrmWarningAnchorRect.left - 12, window.innerWidth - 404));
                        })();

                        return (
                          <div className="inline-flex items-center gap-1.5">
                            <span className={hasVrmWarning ? "font-semibold" : undefined}>
                              {displayVrm}
                            </span>
                            {hasVrmWarning && (
                              <button
                                type="button"
                                data-testid="vrm-warning-badge"
                                data-vrm-warning-trigger="true"
                                aria-expanded={isVrmWarningOpen}
                                aria-label={`Check this VRM: ${displayVrm}`}
                                title="Check this VRM"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isVrmWarningOpen) {
                                    setOpenVrmWarningKey(null);
                                    setVrmWarningAnchorRect(null);
                                  } else {
                                    setOpenActionDropdownKey(null);
                                    setActionDropdownAnchorRect(null);
                                    setActiveUserPopoverKey(null);
                                    setPopoverAnchorRect(null);
                                    setOpenVrmWarningKey(rowKey);
                                    setVrmWarningAnchorRect(e.currentTarget.getBoundingClientRect());
                                  }
                                }}
                                className="inline-flex items-center justify-center w-[19px] h-[19px] rounded border border-amber-500/80 bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-400 shrink-0 cursor-pointer transition-colors"
                              >
                                <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                              </button>
                            )}
                            {isVrmWarningOpen && vrmWarningAnchorRect && createPortal(
                              <div
                                ref={vrmWarningPopoverRef}
                                data-testid="vrm-warning-popover"
                                role="dialog"
                                aria-label={`Check this VRM: ${displayVrm}`}
                                className="fixed z-[99999] w-[380px] max-w-[calc(100vw-24px)] rounded-xl border border-amber-500/80 bg-white dark:bg-[#071c36] text-slate-800 dark:text-slate-100 shadow-2xl px-4 py-3.5 text-left font-sans normal-case tracking-normal"
                                style={{ top: `${popoverTop}px`, left: `${popoverLeft}px` }}
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="flex items-center gap-1.5 text-slate-900 dark:text-white font-bold leading-snug">
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-300 shrink-0" aria-hidden="true" />
                                  <span className="text-[13px]">Check this VRM: {displayVrm}</span>
                                </div>
                                {vrmCheck.overSevenChars && (
                                  <p className="mt-1 text-[12px] text-slate-700 dark:text-slate-200 leading-snug">
                                    Longer than 7 characters.
                                  </p>
                                )}
                                {vrmCheck.historyMismatch && (
                                  <>
                                    <div className="mt-2 space-y-0.5 text-[12px] text-slate-700 dark:text-slate-200 leading-snug">
                                      {vrmCheck.matchedEmail && rowEmailDisplay && (
                                        <p>✓ Same email: {rowEmailDisplay}</p>
                                      )}
                                      {vrmCheck.matchedPhone && rowPhoneDisplay && (
                                        <p>✓ Same phone: {rowPhoneDisplay}</p>
                                      )}
                                      {vrmCheck.matchedName && rowNameDisplay && (
                                        <p>Also same name: {rowNameDisplay}</p>
                                      )}
                                    </div>
                                    <p className="mt-2 text-[12px] text-slate-700 dark:text-slate-200 leading-snug">
                                      Used before:{" "}
                                      {groupedPrevVrms.map((g, idx) => (
                                        <React.Fragment key={g.vrm}>
                                          {idx > 0 && ", "}
                                          <strong className="font-bold text-slate-900 dark:text-white">{g.vrm}</strong>{" "}
                                          ({g.ids.join(", ")})
                                        </React.Fragment>
                                      ))}
                                      .{" "}
                                      <strong className="font-bold text-slate-900 dark:text-white">{displayVrm}</strong>{" "}
                                      never used.
                                    </p>
                                  </>
                                )}
                                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    data-testid="vrm-warning-report-btn"
                                    disabled={!popoverCheckVrmEligibility?.allowed}
                                    title={popoverCheckVrmEligibility?.allowed ? `Email ${popoverCheckVrmEligibility.driverEmail}` : popoverCheckVrmEligibility?.reason}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!popoverCheckVrmEligibility?.allowed) return;
                                      setOpenVrmWarningKey(null);
                                      setVrmWarningAnchorRect(null);
                                      handleCheckVehicleRegistration(record, permitFromISO);
                                    }}
                                    className={`px-2.5 py-1 rounded-md border transition-colors ${
                                      popoverCheckVrmEligibility?.allowed
                                        ? "border-slate-300 dark:border-[#2a4a72] bg-slate-50 dark:bg-[#0d2444] text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#15345c] cursor-pointer"
                                        : "border-slate-200 dark:border-[#1c3452] bg-slate-100/70 dark:bg-[#0a1a30] text-slate-400 dark:text-slate-500 cursor-not-allowed opacity-70"
                                    }`}
                                  >
                                    <span className="text-[11px] font-medium whitespace-nowrap">Report wrong VRM</span>
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="vrm-warning-edit-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setOpenVrmWarningKey(null);
                                      setVrmWarningAnchorRect(null);
                                      setSelectedRowRecord(record);
                                      onSelectRecord(record);
                                      if (onEditRecord) {
                                        const resolvedCode =
                                          displayCode && displayCode !== "-" && displayCode !== "CANCELLED" && displayCode !== "BLOCKED"
                                            ? displayCode
                                            : "";
                                        const finalVoucherForRecord = isCancelled
                                          ? "CANCELLED"
                                          : (isBlocked ? "BLOCKED" : resolvedCode);
                                        onEditRecord(
                                          {
                                            ...record,
                                            voucherCode: finalVoucherForRecord,
                                            prePaidCode: finalVoucherForRecord,
                                            status: isDispatched ? "SENT" : (record.status || "PENDING"),
                                            isDispatched
                                          },
                                          resolvedCode
                                        );
                                      }
                                    }}
                                    className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#2a4a72] bg-slate-50 dark:bg-[#0d2444] text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#15345c] cursor-pointer transition-colors"
                                  >
                                    <span className="text-[11px] font-medium whitespace-nowrap">Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    data-testid="vrm-warning-dismiss-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      dismissVrmWarning(vrmDismissKey);
                                    }}
                                    className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-[#2a4a72] bg-slate-50 dark:bg-[#0d2444] text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#15345c] cursor-pointer transition-colors"
                                  >
                                    <span className="text-[11px] font-medium whitespace-nowrap">VRM is correct</span>
                                  </button>
                                </div>
                              </div>,
                              document.body
                            )}
                          </div>
                        );
                      })()}
                    </td>

                    <td className="py-3 px-3 font-mono font-normal border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {isBlocked ? (
                        <span className="text-rose-600 dark:text-rose-400 font-normal">
                          BLOCKED
                        </span>
                      ) : isReplacedReapplicationRow ? (
                        <span
                          role="button"
                          tabIndex={0}
                          title={
                            isManualNoEmailReplaced || noEmailResolution?.reason === "original_sent_after_request"
                              ? `Cancelled as a duplicate. No email sent; original #${replacedOriginalId} already sent. Click to show all permits for ${replacedRowVrm}.`
                              : `Replacement sent on #${replacedOriginalId}. Click to show all permits for ${replacedRowVrm}.`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!replacedRowVrm) return;
                            setLocalSearchInput(replacedRowVrm);
                            setDebouncedSearchQuery(replacedRowVrm);
                            if (isControlled && onSearchQueryChange && searchQueryProp !== replacedRowVrm) {
                              onSearchQueryChange(replacedRowVrm);
                            }
                            setCurrentPage(1);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              if (!replacedRowVrm) return;
                              setLocalSearchInput(replacedRowVrm);
                              setDebouncedSearchQuery(replacedRowVrm);
                              if (isControlled && onSearchQueryChange && searchQueryProp !== replacedRowVrm) {
                                onSearchQueryChange(replacedRowVrm);
                              }
                              setCurrentPage(1);
                            }
                          }}
                          className="text-amber-700 dark:text-amber-500/80 font-normal hover:underline cursor-pointer"
                        >
                          {`→ #${replacedOriginalId}`}
                        </span>
                      ) : (isCancelled || displayCode === "CANCELLED") ? (
                        <span className="text-red-600 dark:text-[#FF453A] font-normal">
                          CANCELLED
                        </span>
                      ) : replacementPending ? (
                        <span className="text-amber-500 font-bold inline-flex items-center gap-1.5">
                          <RefreshCw className="h-2.5 w-2.5 text-amber-500" aria-hidden="true" />
                          {displayCode || "-"}
                        </span>
                      ) : isStaleCode ? (
                        <span 
                          className="text-orange-600 dark:text-orange-400 font-normal inline-flex items-center gap-1"
                          title="This code isn't in the currently loaded voucher batch for this date range — likely assigned before the latest Vouchers.csv was uploaded."
                        >
                          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                          {displayCode}
                        </span>
                      ) : (
                        <span className="text-slate-800 dark:text-slate-200 font-normal inline-flex items-center gap-1.5 flex-wrap">
                          <span>{displayCode || "-"}</span>
                          {!isDispatched && !isReplacedReapplicationRow && !isCancelledRow && !isBlocked && String(record.status || "").trim().toUpperCase() !== "REPLACED" && vouchersDatabase && vouchersDatabase.length > 0 && displayCode && displayCode !== "-" && displayCode !== "CANCELLED" && displayCode !== "BLOCKED" && (!voucherIndex.codeMap.has(cleanUpperDisplay) || voucherIndex.codeMap.get(cleanUpperDisplay)?.some(v => String(v.status || "").toLowerCase() === "withdrawn" || v.notInLatestExport === true)) && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" title="Code not in latest voucher export">
                              Code not in latest voucher export
                            </span>
                          )}
                        </span>
                      )}
                    </td>

                    <td className="py-3 px-3 border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-center text-[10px]">
                      <div className="flex flex-col items-center justify-center gap-1 mx-auto w-[74px]">
                        <div 
                          className="w-[74px] h-[5px] rounded overflow-hidden"
                          style={{ backgroundColor: isRowStockLow ? "#fee2e2" : "#dcfce7" }}
                        >
                          <div 
                            className="h-full rounded transition-all duration-300"
                            style={{ 
                              width: `${Math.min(100, Math.max(0, percentRemainingRow))}%`,
                              backgroundColor: isRowStockLow ? "#dc2626" : "#16a34a" 
                            }} 
                          />
                        </div>
                        <span 
                          className="text-[9px] font-medium leading-none select-none tracking-tight"
                          style={{ color: isRowStockLow ? "#b91c1c" : "#15803d" }}
                        >
                          {remainingForRow} left
                        </span>
                      </div>
                    </td>

                    <td className="py-3 px-3 font-mono font-normal text-slate-700 dark:text-slate-200 border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {formatDate(record?.dateRequired || record?.validFrom)}
                    </td>

                    <td className="py-3 px-3 font-mono font-normal text-slate-700 dark:text-slate-200 border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {formatDate(record?.validTo || record?.dateExpiry || expiresIso)}
                    </td>

                    <td className="py-3 px-3 font-normal text-slate-700 dark:text-slate-200 border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]">
                      {record.ward ? toTitleCase(String(record.ward)) : "-"}
                    </td>

                    <td className="py-3 px-3.5 font-normal text-slate-700 dark:text-slate-200 border-r border-slate-100 dark:border-[#102947]/60 whitespace-nowrap min-w-[185px] text-[10px]">
                      {hospitalDisplay}
                    </td>

                    <td className="py-3 px-3 text-center border-r border-slate-100 dark:border-[#102947]/60 select-none whitespace-nowrap text-[10px]">
                      {isBlocked ? (
                        <span className="border border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 font-bold px-2 py-0.5 rounded text-[9px] tracking-wider uppercase inline-flex items-center justify-center whitespace-nowrap">
                          BLOCKED
                        </span>
                      ) : isReplacedReapplicationRow ? (
                        <span
                          title={
                            isManualNoEmailReplaced || noEmailResolution?.reason === "original_sent_after_request"
                              ? `Cancelled as a duplicate. No email sent; original #${replacedOriginalId} already sent.`
                              : `Cancelled as a duplicate. Replacement sent on #${replacedOriginalId}.`
                          }
                          className="border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 font-bold px-2 py-0.5 rounded text-[9px] tracking-wider uppercase inline-flex items-center justify-center gap-1 whitespace-nowrap"
                        >
                          <RefreshCw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>REPLACED</span>
                        </span>
                      ) : isCancelledRow ? (
                        <span className="border border-red-300 dark:border-red-800/60 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400 font-bold px-2 py-0.5 rounded text-[9px] tracking-wider uppercase inline-flex items-center justify-center gap-1 whitespace-nowrap">
                          <XCircle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>CANCELLED</span>
                        </span>
                      ) : replacementPending ? (
                        <span className="bg-amber-500/15 text-amber-400 border-amber-500/30 border font-bold px-2 py-0.5 rounded text-[9px] tracking-wider uppercase inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
                          <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                          REPLACEMENT
                        </span>
                      ) : isDispatched ? (
                        <span 
                          title={trackInfo?.sentAt ? `Dispatched & sent: ${new Date(trackInfo.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : "Dispatched"}
                          className="border border-emerald-300 dark:border-[#32D74B]/40 bg-emerald-50 dark:bg-[#32D74B]/15 text-emerald-700 dark:text-[#32D74B] font-bold px-2 py-0.5 rounded text-[9px] tracking-wider uppercase inline-flex items-center justify-center gap-1 whitespace-nowrap"
                        >
                          <CheckCircle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>SENT</span>
                        </span>
                      ) : (
                        <span className="border border-blue-300 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400 font-bold px-2 py-0.5 rounded text-[9px] tracking-wider uppercase inline-flex items-center justify-center gap-1 whitespace-nowrap">
                          <Clock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>PENDING</span>
                        </span>
                      )}
                    </td>

                    <td className="py-3 px-3 text-center whitespace-nowrap text-[10px]" onClick={e => e.stopPropagation()}>
                      <div className="inline-flex items-center justify-center gap-1.5 rounded-md">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isReplacedReapplicationRow) {
                              const replacedInfo = getReplacedRowInfo(
                                record,
                                vrmIndexMap,
                                dispatchedKeysSet,
                                unsentKeysSet,
                                customIsDispatchedLookup,
                                isCancelledRow,
                                emailTracking
                              );
                              setReplacedEditModalInfo({
                                rowId: replacedInfo?.rowId || excelId,
                                replacedById: replacedInfo?.replacedById || replacedOriginalId,
                                targetRecord:
                                  replacedInfo?.replacedByPermit ||
                                  noEmailReplacedOriginal ||
                                  noEmailResolution?.relatedPermit ||
                                  origSentPermit ||
                                  null
                              });
                              return;
                            }
                            setSelectedRowRecord(record);
                            onSelectRecord(record);
                            if (onEditRecord) {
                              const resolvedCode =
                                displayCode && displayCode !== "-" && displayCode !== "CANCELLED" && displayCode !== "BLOCKED"
                                  ? displayCode
                                  : "";
                              const finalVoucherForRecord = isCancelled
                                ? "CANCELLED"
                                : (isBlocked ? "BLOCKED" : resolvedCode);
                              onEditRecord(
                                {
                                  ...record,
                                  voucherCode: finalVoucherForRecord,
                                  prePaidCode: finalVoucherForRecord,
                                  status: isDispatched ? "SENT" : (record.status || "PENDING"),
                                  isDispatched
                                },
                                resolvedCode
                              );
                            } else {
                              onSelectRecord(record);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded shadow-xs hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer transition-colors"
                          title="Edit Record"
                        >
                          <Pencil className="w-2.5 h-2.5 text-slate-500 dark:text-slate-400" />
                          <span>Edit</span>
                        </button>
                        {(() => {
                          const baseActionLabel = (showUnsendReplacementSent || isManualNoEmailReplaced || hasManualNoEmailResolved)
                            ? "Unsend"
                            : getRowState({ isBlocked, isCancelled, isDispatched, replacementPending }).actionLabel;
                          const isActionBusy = busyKey === rowKey || (Boolean(origBusyKey) && busyKey === origBusyKey);
                          const canOpenCancelledNoEmailOption = Boolean(
                            !isBlocked &&
                            isCancelledRow &&
                            !isDispatched &&
                            !showUnsendReplacementSent &&
                            !hasManualNoEmailResolved
                          );
                          const canShowReportWrongEmail = Boolean(
                            !isBlocked &&
                            !isCancelledRow &&
                            !isReplacedReapplicationRow &&
                            !replacementPending &&
                            isDispatched
                          );
                          const resolvedRequester = canShowReportWrongEmail
                            ? resolveRequesterContactForRecord(record)
                            : null;
                          const wrongEmailEligibility = canShowReportWrongEmail
                            ? getWrongEmailReportEligibility({
                                ...record,
                                requesterEmail: resolvedRequester?.requesterEmail
                              })
                            : null;
                          const canShowCheckVrm = Boolean(
                            !isBlocked &&
                            !isCancelledRow &&
                            !isReplacedReapplicationRow &&
                            !replacementPending
                          );
                          const checkVrmEligibility = canShowCheckVrm
                            ? getCheckVrmEligibility(record)
                            : null;
                          const canShowFallbackAction = Boolean(
                            !showUnsendReplacementSent &&
                            !hasManualNoEmailResolved &&
                            (showSendReplacementAction || canOpenCancelledNoEmailOption)
                          );
                          const canOpenActionDropdown = Boolean(canShowFallbackAction || canShowReportWrongEmail || canShowCheckVrm);
                          const isDropdownOpen = canOpenActionDropdown && openActionDropdownKey === rowKey;
                          const fallbackActionLabel = isDispatched ? "Unsend" : "Send cancellation";

                          const isReplacementAction = showSendReplacementAction || replacementPending;
                          const sendOrderBlockedTooltip = showSendOrderBlockedAction
                            ? `Send permit #${earlierUnsentId} first before sending this duplicate cancellation email.`
                            : undefined;
                          const splitActionStyle = isBlocked
                            ? {
                                main: "bg-slate-400 dark:bg-slate-700 text-white cursor-not-allowed opacity-60",
                              }
                            : showSendOrderBlockedAction
                              ? {
                                  main: "bg-slate-400 dark:bg-slate-700 text-white cursor-not-allowed opacity-60",
                                }
                              : isReplacementAction
                                ? {
                                    main: "cursor-pointer bg-amber-600 hover:bg-amber-700 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-200",
                                  }
                                : (showUnsendReplacementSent || isManualNoEmailReplaced || hasManualNoEmailResolved || isDispatched)
                                  ? {
                                      main: "cursor-pointer bg-[#dc2626] hover:bg-[#b91c1c] text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-200",
                                    }
                                  : {
                                      main: "cursor-pointer bg-[#1d75f2] hover:bg-[#1565d8] text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-200",
                                    };

                          const disabledRedUnsendTooltip = noEmailResolution?.tooltip;

                          return (
                            <div className="relative inline-flex items-center gap-1.5">
                              <button 
                                type="button" 
                                disabled={isActionBusy || isBlocked || showUnsendReplacementSent || showSendOrderBlockedAction} 
                                onClick={() => {
                                  if (isBlocked || showUnsendReplacementSent || showSendOrderBlockedAction) return;
                                  if (isManualNoEmailReplaced) {
                                    const replacedInfo = getReplacedRowInfo(
                                      record,
                                      vrmIndexMap,
                                      dispatchedKeysSet,
                                      unsentKeysSet,
                                      customIsDispatchedLookup,
                                      isCancelledRow,
                                      emailTracking
                                    );
                                    setReplacedEditModalInfo({
                                      rowId: replacedInfo?.rowId || excelId,
                                      replacedById: replacedInfo?.replacedById || replacedOriginalId,
                                      targetRecord:
                                        replacedInfo?.replacedByPermit ||
                                        noEmailReplacedOriginal ||
                                        noEmailResolution?.relatedPermit ||
                                        origSentPermit ||
                                        null
                                    });
                                    return;
                                  }
                                  if (hasManualNoEmailResolved) {
                                    handleUndoNoEmail(record);
                                    return;
                                  }
                                  if (showSendReplacementAction && origSentPermit) {
                                    setOpenActionDropdownKey(null);
                                    setActionDropdownAnchorRect(null);
                                    handleSendReplacement(origSentPermit);
                                    return;
                                  }
                                  handleAction(record, isDispatched, replacementPending, isCancelled);
                                }} 
                                title={
                                  isBlocked
                                    ? "This VRM is on the Manage Blocklist — dispatch disabled"
                                    : isManualNoEmailReplaced
                                      ? "Unsend – restores this row to how it was before Cancel – no email"
                                      : hasManualNoEmailResolved
                                        ? "Unsend – removes 'Cancel – no email' and returns this permit to pending"
                                        : showUnsendReplacementSent
                                          ? disabledRedUnsendTooltip
                                          : showSendOrderBlockedAction
                                            ? sendOrderBlockedTooltip
                                            : showSendReplacementAction && origSentPermit
                                              ? `Send replacement email for original permit #${origSentPermit.formId || origSentPermit.id}`
                                              : undefined
                                }
                                className={`flex items-center gap-1 px-2 py-0.5 rounded-md shadow-xs text-[10px] font-medium transition-colors ${(showUnsendReplacementSent || showSendOrderBlockedAction) ? "" : "disabled:opacity-50 "}whitespace-nowrap ${splitActionStyle.main}`}
                              >
                                {isActionBusy ? (
                                  <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                                ) : (
                                  (showSendReplacementAction || replacementPending) ? (
                                    <RefreshCw className="w-2.5 h-2.5" aria-hidden="true" />
                                  ) : (showUnsendReplacementSent || isManualNoEmailReplaced || hasManualNoEmailResolved || isDispatched) ? (
                                    <Undo2 className="w-2.5 h-2.5" aria-hidden="true" />
                                  ) : (
                                    <Mail className="w-2.5 h-2.5" aria-hidden="true" />
                                  )
                                )}
                                <span>{showSendOrderBlockedAction ? `Send #${earlierUnsentId} first` : showSendReplacementAction ? "Send replacement" : baseActionLabel}</span>
                              </button>
                              {canOpenActionDropdown ? (
                                <button
                                  type="button"
                                  disabled={isBlocked || isActionBusy || showUnsendReplacementSent}
                                  data-action-dropdown-trigger={rowKey}
                                  aria-haspopup="menu"
                                  aria-expanded={isDropdownOpen}
                                  aria-label="More actions"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isBlocked || showUnsendReplacementSent) return;
                                    if (isDropdownOpen) {
                                      setOpenActionDropdownKey(null);
                                      setActionDropdownAnchorRect(null);
                                    } else {
                                      setActionDropdownAnchorRect(e.currentTarget.getBoundingClientRect());
                                      setOpenActionDropdownKey(rowKey);
                                    }
                                  }}
                                  className="inline-flex items-center justify-center px-1 py-0.5 text-[10px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded shadow-xs hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer transition-colors disabled:opacity-50"
                                  title="More actions"
                                >
                                  <MoreVertical className="w-3 h-3" />
                                </button>
                              ) : (
                                <span className="inline-block w-[22px]" aria-hidden="true" />
                              )}
                              {isDropdownOpen && actionDropdownAnchorRect && (() => {
                                const hasTopSection = Boolean(canShowFallbackAction || canOpenCancelledNoEmailOption);
                                const showWrongEmailItem = Boolean(canShowReportWrongEmail && wrongEmailEligibility);
                                const showCheckVrmItem = Boolean(canShowCheckVrm && checkVrmEligibility);
                                const hasReportSection = showWrongEmailItem || showCheckVrmItem;
                                const estimatedMenuHeight =
                                  (hasTopSection ? (canShowFallbackAction ? 36 : 0) + (canOpenCancelledNoEmailOption ? 36 : 0) + 12 : 0) +
                                  (hasReportSection ? 26 + (showWrongEmailItem ? 60 : 0) + (showCheckVrmItem ? 60 : 0) : 0) +
                                  20;
                                const spaceBelow = window.innerHeight - actionDropdownAnchorRect.bottom - 12;
                                const spaceAbove = actionDropdownAnchorRect.top - 12;
                                const openUpward = spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow;
                                const maxMenuHeight = Math.max(120, Math.min(window.innerHeight - 24, openUpward ? spaceAbove : spaceBelow));

                                return createPortal(
                                  <div
                                    ref={actionDropdownRef}
                                    role="menu"
                                    aria-label="Fallback permit actions"
                                    className="fixed z-[99999] w-[232px] overflow-y-auto rounded-xl border border-slate-200/90 dark:border-[#1e436c]/90 bg-gradient-to-b from-white to-slate-50/95 dark:from-[#0b2342] dark:to-[#07182f] p-2 shadow-[0_18px_42px_-12px_rgba(15,23,42,0.28)] dark:shadow-[0_20px_48px_-10px_rgba(0,0,0,0.68)] text-left"
                                    style={{
                                      ...(openUpward
                                        ? { bottom: `${Math.max(12, window.innerHeight - actionDropdownAnchorRect.top + 4)}px` }
                                        : { top: `${actionDropdownAnchorRect.bottom + 4}px` }),
                                      right: `${Math.max(12, window.innerWidth - actionDropdownAnchorRect.right)}px`,
                                      maxHeight: `${maxMenuHeight}px`
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {hasTopSection && (
                                      <div className="space-y-0.5">
                                        {canShowFallbackAction && (
                                          <button
                                            type="button"
                                            role="menuitem"
                                            disabled={isActionBusy || showSendOrderBlockedAction}
                                            title={showSendOrderBlockedAction ? sendOrderBlockedTooltip : undefined}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setOpenActionDropdownKey(null);
                                              setActionDropdownAnchorRect(null);
                                              handleAction(record, isDispatched, replacementPending, isCancelled);
                                            }}
                                            className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[11px] font-medium transition-colors ${
                                              showSendOrderBlockedAction
                                                ? "text-slate-400 dark:text-slate-500 cursor-not-allowed opacity-60"
                                                : "text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#113159]/80 cursor-pointer"
                                            }`}
                                          >
                                            <Mail className="w-3.5 h-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                                            <span>{fallbackActionLabel}</span>
                                          </button>
                                        )}
                                        {canOpenCancelledNoEmailOption && (
                                          <button
                                            type="button"
                                            role="menuitem"
                                            disabled={isActionBusy}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setOpenActionDropdownKey(null);
                                              setActionDropdownAnchorRect(null);
                                              handleCancelNoEmail(record);
                                            }}
                                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#113159]/80 cursor-pointer transition-colors"
                                          >
                                            <XSquare className="w-3.5 h-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                                            <span>Cancel – no email</span>
                                          </button>
                                        )}
                                      </div>
                                    )}
                                    {hasReportSection && (
                                      <div className={hasTopSection ? "pt-2 mt-1.5 border-t border-slate-200/80 dark:border-[#1e436c]/70" : ""}>
                                        <div className="px-1 pb-1.5 text-[9.5px] font-bold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400 select-none">
                                          REPORT A PROBLEM
                                        </div>
                                        <div className="space-y-1.5">
                                          {showWrongEmailItem && wrongEmailEligibility && (
                                            <button
                                              type="button"
                                              role="menuitem"
                                              disabled={!wrongEmailEligibility.allowed}
                                              title={wrongEmailEligibility.allowed ? `Email ${wrongEmailEligibility.requesterEmail}` : wrongEmailEligibility.reason}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                if (!wrongEmailEligibility.allowed) return;
                                                setOpenActionDropdownKey(null);
                                                setActionDropdownAnchorRect(null);
                                                handleReportWrongEmail(record, permitFromISO);
                                              }}
                                              className={`group w-full flex items-center gap-2.5 p-2 rounded-lg border transition-all text-left ${
                                                wrongEmailEligibility.allowed
                                                  ? "bg-amber-50/75 dark:bg-amber-500/[0.08] border-amber-200/90 dark:border-amber-500/25 hover:border-amber-400 dark:hover:border-amber-400/70 hover:bg-amber-50 dark:hover:bg-amber-500/[0.15] hover:shadow-[0_0_0_1px_rgba(245,158,11,0.18),0_4px_14px_-4px_rgba(245,158,11,0.35)] cursor-pointer"
                                                  : "bg-slate-100/80 dark:bg-slate-800/45 border-slate-200/80 dark:border-slate-700/60 cursor-not-allowed opacity-80"
                                              }`}
                                            >
                                              <span
                                                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                                                  wrongEmailEligibility.allowed
                                                    ? "bg-amber-500 text-white shadow-sm"
                                                    : "bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400"
                                                }`}
                                              >
                                                <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                                              </span>
                                              <span className="min-w-0 flex-1 flex flex-col leading-tight">
                                                <span
                                                  className={`text-[11px] font-semibold ${
                                                    wrongEmailEligibility.allowed
                                                      ? "text-amber-900 dark:text-amber-200"
                                                      : "text-slate-500 dark:text-slate-400"
                                                  }`}
                                                >
                                                  Report wrong email
                                                </span>
                                                <span
                                                  className={`text-[9.5px] font-normal mt-0.5 leading-snug ${
                                                    wrongEmailEligibility.allowed
                                                      ? "text-amber-700/85 dark:text-amber-300/75"
                                                      : "text-slate-400 dark:text-slate-500"
                                                  }`}
                                                >
                                                  {wrongEmailEligibility.allowed
                                                    ? "Email the requester"
                                                    : (wrongEmailEligibility.reason || "Unavailable")}
                                                </span>
                                              </span>
                                              {wrongEmailEligibility.allowed && (
                                                <ChevronRight
                                                  className="w-3.5 h-3.5 shrink-0 text-amber-500/80 dark:text-amber-400/80 transition-transform group-hover:translate-x-0.5"
                                                  aria-hidden="true"
                                                />
                                              )}
                                            </button>
                                          )}
                                          {showCheckVrmItem && checkVrmEligibility && (
                                            <button
                                              type="button"
                                              role="menuitem"
                                              disabled={!checkVrmEligibility.allowed}
                                              title={checkVrmEligibility.allowed ? `Email ${checkVrmEligibility.driverEmail}` : checkVrmEligibility.reason}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                if (!checkVrmEligibility.allowed) return;
                                                setOpenActionDropdownKey(null);
                                                setActionDropdownAnchorRect(null);
                                                handleCheckVehicleRegistration(record, permitFromISO);
                                              }}
                                              className={`group w-full flex items-center gap-2.5 p-2 rounded-lg border transition-all text-left ${
                                                checkVrmEligibility.allowed
                                                  ? "bg-blue-50/75 dark:bg-blue-500/[0.08] border-blue-200/90 dark:border-blue-500/25 hover:border-blue-400 dark:hover:border-blue-400/70 hover:bg-blue-50 dark:hover:bg-blue-500/[0.15] hover:shadow-[0_0_0_1px_rgba(59,130,246,0.18),0_4px_14px_-4px_rgba(59,130,246,0.35)] cursor-pointer"
                                                  : "bg-slate-100/80 dark:bg-slate-800/45 border-slate-200/80 dark:border-slate-700/60 cursor-not-allowed opacity-80"
                                              }`}
                                            >
                                              <span
                                                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                                                  checkVrmEligibility.allowed
                                                    ? "bg-blue-600 dark:bg-blue-500 text-white shadow-sm"
                                                    : "bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400"
                                                }`}
                                              >
                                                <Car className="w-3.5 h-3.5" aria-hidden="true" />
                                              </span>
                                              <span className="min-w-0 flex-1 flex flex-col leading-tight">
                                                <span
                                                  className={`text-[11px] font-semibold ${
                                                    checkVrmEligibility.allowed
                                                      ? "text-blue-900 dark:text-blue-200"
                                                      : "text-slate-500 dark:text-slate-400"
                                                  }`}
                                                >
                                                  Report wrong VRM
                                                </span>
                                                <span
                                                  className={`text-[9.5px] font-normal mt-0.5 leading-snug ${
                                                    checkVrmEligibility.allowed
                                                      ? "text-blue-700/85 dark:text-blue-300/75"
                                                      : "text-slate-400 dark:text-slate-500"
                                                  }`}
                                                >
                                                  {checkVrmEligibility.allowed
                                                    ? "Email the driver"
                                                    : (checkVrmEligibility.reason || "Unavailable")}
                                                </span>
                                              </span>
                                              {checkVrmEligibility.allowed && (
                                                <ChevronRight
                                                  className="w-3.5 h-3.5 shrink-0 text-blue-500/80 dark:text-blue-400/80 transition-transform group-hover:translate-x-0.5"
                                                  aria-hidden="true"
                                                />
                                              )}
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    )}
                                  </div>,
                                  document.body
                                );
                              })()}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (onPreviewRecord) {
                                    onPreviewRecord(record);
                                  } else {
                                    onSelectRecord?.(record);
                                  }
                                }}
                                title="Preview Permit Card"
                                className="p-1 text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                    </td>

                    <td className="py-3 px-1.5 w-[76px] max-w-[76px] text-center border-l border-slate-100 dark:border-[#102947]/60 whitespace-nowrap text-[10px]" onClick={e => e.stopPropagation()}>
                      {(() => {
                        const rKey = String(record.formId ?? record.id ?? `${record.vrm}_${record.dateRequired}_${index}`);
                        const identifier = recordToUserMap.get(rKey);
                        if (!identifier) return null;

                        const userEntry = userSubmissionsMap.get(identifier);
                        if (!userEntry || userEntry.count < 1) return null;

                        const popoverKey = `repeat_user_${rowKey}`;
                        const isPopoverOpen = activeUserPopoverKey === popoverKey;

                        return (
                          <div className="relative inline-block" onClick={e => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isPopoverOpen) {
                                  setActiveUserPopoverKey(null);
                                  setPopoverAnchorRect(null);
                                } else {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  setPopoverAnchorRect(rect);
                                  setActiveUserPopoverKey(popoverKey);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-blue-600/20 hover:bg-blue-600/30 text-blue-500 dark:text-blue-300 border border-blue-500/30 font-mono text-[9px] font-bold transition-colors cursor-pointer select-none"
                              title={`Repeat User: ${userEntry.count} concession form submissions`}
                              aria-label={`${userEntry.displayName}: ${userEntry.count} concession form submissions`}
                            >
                              <User className="w-3 h-3" aria-hidden="true" />
                              <span>×{userEntry.count}</span>
                            </button>

                            {isPopoverOpen && popoverAnchorRect && (() => {
                              const sortedUserPermits = [...userEntry.records].sort((a, b) => {
                                const fromA = parseDateToISO(a?.dateRequired || a?.validFrom) || "";
                                const fromB = parseDateToISO(b?.dateRequired || b?.validFrom) || "";
                                if (fromB !== fromA) return fromB.localeCompare(fromA);
                                return getNumericFormId(b) - getNumericFormId(a);
                              });

                              return createPortal(
                                <div
                                  ref={popoverRef}
                                  className="fixed z-[99999] w-80 bg-white dark:bg-[#071b30] border border-slate-200 dark:border-[#1e436c] rounded-lg shadow-xl p-3 text-left font-normal"
                                  style={{
                                    ...(popoverAnchorRect.top < 220 ? {
                                      top: `${popoverAnchorRect.bottom + 6}px`,
                                    } : {
                                      bottom: `${window.innerHeight - popoverAnchorRect.top + 6}px`,
                                    }),
                                    right: `${Math.max(12, window.innerWidth - popoverAnchorRect.right)}px`
                                  }}
                                  onClick={e => e.stopPropagation()}
                                >
                                  <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-100 dark:border-[#132A4A]">
                                    <span className="font-semibold text-slate-900 dark:text-white text-[10px]">Repeat User Details</span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setActiveUserPopoverKey(null);
                                        setPopoverAnchorRect(null);
                                      }}
                                      className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-0.5 cursor-pointer"
                                      aria-label="Close repeat user details"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>

                                  <div className="font-semibold text-slate-900 dark:text-white text-[11px] truncate">{userEntry.displayName}</div>
                                  {userEntry.email && (
                                    <div className="text-[9px] text-slate-500 dark:text-slate-400 font-mono truncate mt-0.5">{userEntry.email}</div>
                                  )}
                                  <div className="text-[9px] text-slate-500 dark:text-slate-400 mt-0.5 mb-2.5">
                                    {userEntry.count === 1 ? "1 concession" : `${userEntry.count} concessions`}
                                  </div>

                                  <div className="max-h-60 overflow-y-auto space-y-1 pr-0.5">
                                    {sortedUserPermits.map((item, itemIdx) => {
                                      const itemFormId = (() => {
                                        if (item?.formId !== undefined && item?.formId !== null) {
                                          const s = String(item.formId).trim();
                                          if (s && s !== "-" && !s.startsWith("row-")) return s;
                                        }
                                        if (item?.id !== undefined && item?.id !== null) {
                                          const s = String(item.id).trim();
                                          if (s && s !== "-" && !s.startsWith("row-")) return s;
                                        }
                                        return "-";
                                      })();
                                      const itemIso = parseDateToISO(item?.dateRequired || item?.validFrom);
                                      const itemExpIso = itemIso ? addDays(itemIso, 6) : "";
                                      const itemFromText = formatDate(item?.dateRequired || item?.validFrom);
                                      const itemToText = formatDate(item?.validTo || item?.dateExpiry || itemExpIso);
                                      const itemStatus = isReplacedRow(item) ? "REPLACED" : getStatusStr(item);
                                      const itemStatusClass =
                                        itemStatus === "SENT"
                                          ? "border-emerald-300 dark:border-[#32D74B]/40 bg-emerald-50 dark:bg-[#32D74B]/15 text-emerald-700 dark:text-[#32D74B]"
                                          : itemStatus === "REPLACED"
                                            ? "border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300"
                                            : itemStatus === "CANCELLED"
                                              ? "border-red-300 dark:border-red-800/60 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400"
                                              : itemStatus === "BLOCKED"
                                                ? "border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300"
                                                : itemStatus === "REPLACEMENT"
                                                  ? "border-amber-500/30 bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                                  : "border-blue-300 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-400";
                                      const itemStatusIcon =
                                        itemStatus === "SENT" ? (
                                          <CheckCircle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                        ) : itemStatus === "REPLACED" || itemStatus === "REPLACEMENT" ? (
                                          <RefreshCw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                        ) : itemStatus === "CANCELLED" ? (
                                          <XCircle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                        ) : itemStatus === "BLOCKED" ? null : (
                                          <Clock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                        );

                                      return (
                                        <div
                                          key={`${itemFormId}_${itemIdx}`}
                                          className="flex items-center justify-between gap-2 text-[10px] leading-tight py-1 px-1.5 rounded bg-slate-50/70 dark:bg-[#041222]/80 border border-slate-100 dark:border-[#132A4A]/70 whitespace-nowrap"
                                        >
                                          <span className="font-mono text-slate-700 dark:text-slate-200 truncate">
                                            {`#${itemFormId}  ${itemFromText} → ${itemToText}`}
                                          </span>
                                          <span className={`px-2 py-0.5 rounded border font-bold text-[9px] tracking-wider uppercase inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0 ${itemStatusClass}`}>
                                            {itemStatusIcon}
                                            <span>{itemStatus}</span>
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>,
                                document.body
                              );
                            })()}
                          </div>
                        );
                      })()}
                    </td>
                  </tr>
                );
              })}
              {virtualizer.isVirtual && virtualizer.bottomSpacerHeight > 0 && (
                <tr aria-hidden="true" style={{ height: `${virtualizer.bottomSpacerHeight}px` }}>
                  <td colSpan={14} style={{ padding: 0, border: 0 }} />
                </tr>
              )}
              {filteredRecords.length === 0 && (
                <tr>
                  <td colSpan={14} className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Filter className="w-6 h-6 text-slate-400 stroke-1" />
                      <p className="font-semibold text-sm text-slate-700 dark:text-slate-300">No matching permits found</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {isFiltered ? "Try adjusting or clearing your active filters." : `No records found for date ${formatDate(processingDate)}.`}
                      </p>
                      {isFiltered && (
                        <button
                          type="button"
                          onClick={handleClearAllFilters}
                          className="mt-2 px-3 py-1.5 text-xs bg-blue-50 dark:bg-[#0c2847] text-blue-600 dark:text-[#38bdf8] hover:bg-blue-100 rounded-lg font-medium border border-blue-200 dark:border-[#1e436c] transition cursor-pointer"
                        >
                          Clear all filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-center justify-between gap-3.5 mt-3 px-1 text-xs text-slate-600 dark:text-slate-300">
        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto justify-between sm:justify-start">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            Showing <span className="font-semibold text-slate-900 dark:text-white">{totalFilteredCount === 0 ? 0 : (startIndex + 1).toLocaleString()}</span>
            {" – "}
            <span className="font-semibold text-slate-900 dark:text-white">{endIndex.toLocaleString()}</span> of{" "}
            <span className="font-semibold text-slate-900 dark:text-white">{totalFilteredCount.toLocaleString()}</span> permits
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <span>Rows per page:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setCurrentPage(1);
              }}
              className="px-2 py-1 bg-white dark:bg-[#071b30] border border-slate-300 dark:border-[#1d436e] rounded-md text-slate-800 dark:text-slate-200 font-medium focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={0}>All ({totalFilteredCount})</option>
            </select>
          </div>
        </div>

        {totalPages > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto justify-center sm:justify-end">
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-medium text-xs transition cursor-pointer ${
                safePage <= 1
                  ? "opacity-40 cursor-not-allowed bg-slate-100 dark:bg-[#061424] border-slate-200 dark:border-[#122b47] text-slate-400"
                  : "bg-white dark:bg-[#071b30] hover:bg-slate-100 dark:hover:bg-[#0c2847] border-slate-300 dark:border-[#1e436c] text-slate-700 dark:text-slate-200 shadow-2xs"
              }`}
              title="Previous Page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Prev</span>
            </button>

            <div className="inline-flex items-center gap-1">
              {pageNumbers.map((p, idx) => {
                if (typeof p === "string") {
                  return (
                    <span key={`ellipsis-${idx}`} className="px-1 text-slate-400 font-medium select-none">
                      ...
                    </span>
                  );
                }
                const isActive = p === safePage;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setCurrentPage(p)}
                    className={`min-w-[32px] h-8 px-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                      isActive
                        ? "bg-blue-600 text-white shadow-sm shadow-blue-500/30"
                        : "bg-white dark:bg-[#071b30] hover:bg-slate-100 dark:hover:bg-[#0c2847] border border-slate-300 dark:border-[#1e436c] text-slate-700 dark:text-slate-200"
                    }`}
                  >
                    {p}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-medium text-xs transition cursor-pointer ${
                safePage >= totalPages
                  ? "opacity-40 cursor-not-allowed bg-slate-100 dark:bg-[#061424] border-slate-200 dark:border-[#122b47] text-slate-400"
                  : "bg-white dark:bg-[#071b30] hover:bg-slate-100 dark:hover:bg-[#0c2847] border-slate-300 dark:border-[#1e436c] text-slate-700 dark:text-slate-200 shadow-2xs"
              }`}
              title="Next Page"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>

            <form onSubmit={handleGoToPage} className="flex items-center gap-1 ml-1 sm:ml-2">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Go to:</span>
              <input
                type="number"
                min={1}
                max={totalPages}
                value={goToPageInput}
                onChange={(e) => setGoToPageInput(e.target.value)}
                placeholder={`${safePage}`}
                className="w-12 h-8 px-1.5 text-center bg-white dark:bg-[#071b30] border border-slate-300 dark:border-[#1e436c] rounded-lg text-xs text-slate-900 dark:text-white font-mono focus:outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                className="h-8 px-2 bg-slate-100 hover:bg-slate-200 dark:bg-[#0c2847] dark:hover:bg-[#12365e] border border-slate-300 dark:border-[#1e436c] text-slate-700 dark:text-slate-200 rounded-lg text-xs font-medium transition cursor-pointer"
              >
                Go
              </button>
            </form>
          </div>
        )}
      </div>
      {replacedEditModalInfo && (
        <RedConfirmModal
          title={`#${replacedEditModalInfo.rowId} was replaced`}
          message={getReplacedRowBlockedMessage(replacedEditModalInfo)}
          primaryLabel={`Go to #${replacedEditModalInfo.replacedById}`}
          secondaryLabel="Cancel"
          primaryFirst
          onPrimary={() => handleGoToReplacedTarget(replacedEditModalInfo)}
          onSecondary={() => setReplacedEditModalInfo(null)}
          onDismiss={() => setReplacedEditModalInfo(null)}
        />
      )}
      {unsendConfirmModal && (
        <RedConfirmModal
          title={
            unsendConfirmModal.kind === "undo_no_email"
              ? "Unsend"
              : "Mark as not sent"
          }
          message={
            unsendConfirmModal.kind === "sent_unsend"
              ? `Mark #${unsendConfirmModal.rowId} as not sent? The email cannot be recalled, so the driver still has the code. The row will go back to Send with the same code.`
              : unsendConfirmModal.kind === "cancelled_unsend"
                ? `Mark the cancellation on #${unsendConfirmModal.rowId} as not sent? Any email already received cannot be recalled.`
                : `Unsend #${unsendConfirmModal.rowId}? No email was sent. The permit will return to pending.`
          }
          primaryLabel="No"
          secondaryLabel="Yes"
          busy={unsendConfirmBusy}
          onPrimary={() => setUnsendConfirmModal(null)}
          onSecondary={() => {
            const target = unsendConfirmModal;
            if (target.kind === "undo_no_email") {
              void executeConfirmedUndoNoEmail(target.record);
            } else {
              void executeConfirmedUnsend(target.record);
            }
          }}
          onDismiss={() => setUnsendConfirmModal(null)}
        />
      )}
      {recipientChoiceModal && (
        <RecipientChoiceModal
          candidate={recipientChoiceModal.candidate}
          onCancel={() => setRecipientChoiceModal(null)}
          onChoose={(override) => {
            const pending = recipientChoiceModal;
            setRecipientChoiceModal(null);
            if (pending.mode === "sendReplacement") {
              void handleSendReplacement(pending.record, override);
            } else {
              void handleAction(
                pending.record,
                pending.sent,
                pending.replacement,
                pending.cancelled,
                undefined,
                override
              );
            }
          }}
        />
      )}
    </section>
  );
}

export const DispatchCentre = React.memo(DispatchCentreComponent);