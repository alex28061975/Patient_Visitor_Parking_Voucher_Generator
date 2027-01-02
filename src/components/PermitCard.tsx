import React, { useState, useEffect, useMemo, useRef, useCallback, useImperativeHandle, forwardRef } from "react";
import { createPortal } from "react-dom";
import QRCode from "qrcode";
import { PermitData } from "../types";
import { motion } from "motion/react";
import { 
  CsvPermitRecord, 
  ParsedVoucherData, 
  parseDateToISO, 
  parseDateRange, 
  addDays, 
  getTodayISO, 
  getMatchingPermits, 
  getUnusedVouchersForDate, 
  getSpreadsheetMatchingAssignedCodes, 
  isDateRequiredOutsideValidWindow, 
  MAX_DAYS_AHEAD,
  checkIsBlockedDuplicate, 
  isRecordStrictlyEarlier, 
  extractRecordSubmissionTimeMs, 
  extractRecordNumericFormId, 
  resolvePermitDate,
  isRecordCancelled,
  getRequestedPermitDateISO,
  getVoucherDateISO,
  isVoucherInValidityPeriod,
  cleanVoucherCodeValue,
  getCancelledNoEmailResolution,
  findAutoNoEmailDuplicatesForSentPermit,
  findEarlierUnsentPermit,
  isReappliedReplacementSentUnsend,
  isRecordDispatchedForBackdate,
  getReplacedRowInfo,
  getReplacedRowBlockedMessage,
  findNewestReplacedRecipientForLiveRow,
  type RecipientOverride,
  type ReplacedRecipientCandidate
} from "../utils/csvParser";
import { RecipientChoiceModal } from "./RecipientChoiceModal";
import { RedConfirmModal } from "./RedConfirmModal";
import { getRecordKeys, checkIsRecordDispatched, getRecordPrimaryKey, startQrClipboardWrite, type ClipboardWriteSession } from "../utils/dispatchUtils";
export { startQrClipboardWrite, type ClipboardWriteSession };
import { 
  getReplacementEmailContent, 
  getResendConcessionEmailContent,
  getSendEmailContent,
  getCancellationEmailContent, 
  resolveCancellationDetails,
  formatVrmForEmail,
  formatDriverNameForEmail,
  deriveDateRangeForEmail,
  NHS_SUPPORT_EMAIL
} from "../utils/emailTemplateUtils";
import { safeLocalStorage } from "../utils/safeLocalStorage";
import { isVrmSilentBlocked } from "../lib/blocklist";
import { 
  Download, 
  Copy, 
  Check, 
  Printer, 
  Sparkles, 
  ExternalLink,
  ShieldAlert,
  Send,
  Mail,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Layers,
  History,
  Play,
  Settings,
  AlertCircle,
  AlertTriangle,
  Info,
  FileImage,
  RotateCcw,
  Undo2,
  Monitor,
  Globe,
  Clock,
  X
} from "lucide-react";

export interface PermitCardHandle {
  send: (record?: CsvPermitRecord, options?: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; skipAutoNoEmail?: boolean; recipientOverride?: RecipientOverride }) => Promise<boolean | void>;
  sendOne: (record?: CsvPermitRecord, options?: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; skipAutoNoEmail?: boolean; recipientOverride?: RecipientOverride }) => Promise<boolean | void>;
  bulkEmail: (records?: CsvPermitRecord[]) => Promise<boolean | void>;
  unsend: (record?: CsvPermitRecord) => Promise<boolean | void>;
  print: () => void;
}

interface PermitCardProps {
  data: PermitData;
  database?: CsvPermitRecord[];
  vouchersDatabase?: ParsedVoucherData[];
  dispatchedKeys?: string[];
  unsentKeys?: string[];
  dispatchHistoryLoaded?: boolean;
  dispatchBy?: {[key: string]: string};
  emailTracking?: Record<string, { status?: string; sentAt?: string; [key: string]: any }>;
  markAsDispatched?: (vrm?: string, email?: string, record?: CsvPermitRecord) => Promise<boolean | void> | boolean | void;
  unmarkAsDispatched?: (vrm?: string, email?: string, record?: CsvPermitRecord) => Promise<boolean | void> | boolean | void;
  onSelectRecord?: (record: CsvPermitRecord) => void;
  onChange?: (updates: Partial<PermitData>) => void;
  onSaveRecord?: (record: CsvPermitRecord) => Promise<boolean | void> | boolean | void;
  previewOnly?: boolean;
  isOffscreen?: boolean;
}

// Exported status helpers for use across components (PermitCard, TableView, PermitForm)
export { isRecordCancelled };

// Helper to format date to UK standard DD/MM/YYYY
function formatDate(d: string): string {
  if (!d) return "";
  const iso = parseDateToISO(d);
  if (!iso) return d;
  const parts = iso.split("-");
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : d;
}

// Helper to format UK registration mark with standard spacing (e.g. AB12 CDE)
function formatUKPlate(vrm: string): string {
  if (!vrm) return "";
  const clean = vrm.trim().toUpperCase().replace(/\s+/g, "");
  if (clean.length === 7) {
    const isStandard = /^[A-Z]{2}[0-9]{2}[A-Z]{3}$/.test(clean);
    if (isStandard) {
      return `${clean.slice(0, 4)} ${clean.slice(4)}`;
    }
  }
  return vrm.trim().toUpperCase();
}

// Helper to format string to Title Case (capitalize each word)
function toTitleCase(str: string): string {
  if (!str || str === "-") return str;
  return str
    .toLowerCase()
    .replace(/(?:^|\s|-)\S/g, (char) => char.toUpperCase());
}

const EMAIL_QR_SIZE = 180;
const REPLACEMENT_QR_SIZE = 180;

// Helper to convert base64 Data URL to Blob synchronously
function dataURLtoBlob(dataurl: string): Blob {
  const parts = dataurl.split(",");
  const mimeMatch = parts[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : "image/png";
  const bstr = atob(parts[1]);
  let n = bstr.length;
  const u8arr = new Uint8Array(n);
  while (n--) {
    u8arr[n] = bstr.charCodeAt(n);
  }
  return new Blob([u8arr], { type: mime });
}

function PermitCardInner({ 
  data, 
  database = [], 
  vouchersDatabase = [], 
  dispatchedKeys = [],
  unsentKeys = [],
  dispatchHistoryLoaded = true,
  dispatchBy = {},
  emailTracking,
  markAsDispatched,
  unmarkAsDispatched,
  onSelectRecord, 
  onChange,
  onSaveRecord,
  previewOnly = false,
  isOffscreen = false
}: PermitCardProps, ref: React.ForwardedRef<PermitCardHandle>) {
  const dispatchedKeysSet = useMemo(
    () => new Set(dispatchedKeys || []),
    [dispatchedKeys]
  );
  const unsentKeysSet = useMemo(
    () => new Set(unsentKeys || []),
    [unsentKeys]
  );
  const backdateCheckOptions = useMemo(
    () => ({ dispatchedKeys: dispatchedKeysSet, unsentKeys: unsentKeysSet, dispatchHistoryLoaded }),
    [dispatchedKeysSet, unsentKeysSet, dispatchHistoryLoaded]
  );
  const [qrUrl, setQrUrl] = useState<string>("");
  const [qrUrlSmall, setQrUrlSmall] = useState<string>("");
  const [isSilentBlocked, setIsSilentBlocked] = useState<boolean>(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "success" | "error">("idle");
  const [downloadStatus, setDownloadStatus] = useState<"idle" | "success">("idle");
  const [showUnsendConfirm, setShowUnsendConfirm] = useState<boolean>(false);
  const [unsendBusy, setUnsendBusy] = useState<boolean>(false);
  const [replacedPopupInfo, setReplacedPopupInfo] = useState<{
    rowId: string;
    replacedById: string;
  } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const lastQrPayloadRef = useRef<string>("");

  const [batchDownloadProgress, setBatchDownloadProgress] = useState<number | null>(null);
  const [batchDownloadType, setBatchDownloadType] = useState<"qr" | "card" | null>(null);
  const [currentCardIndex, setCurrentCardIndex] = useState<number>(0);
  const [showPendingModal, setShowPendingModal] = useState<boolean>(false);
  const [recipientChoiceModal, setRecipientChoiceModal] = useState<{
    candidate: ReplacedRecipientCandidate;
    targetRecordArg?: CsvPermitRecord;
    options?: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; skipAutoNoEmail?: boolean };
    directOutlook?: boolean;
  } | null>(null);

  useEffect(() => {
    if (isOffscreen || !showPendingModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && showPendingModal) {
        setShowPendingModal(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOffscreen, showPendingModal]);

  useEffect(() => {
    if (isOffscreen) return;
    let active = true;
    const checkBlocked = async () => {
      if (!data.vrm) {
        setIsSilentBlocked(false);
        return;
      }
      const blocked = await isVrmSilentBlocked(data.vrm);
      if (active) {
        setIsSilentBlocked(blocked);
        if (blocked) {
          setQrUrl("");
          setQrUrlSmall("");
        }
      }
    };
    checkBlocked();

    const handleStorageUpdate = () => {
      checkBlocked();
    };
    window.addEventListener("blocklist_updated", handleStorageUpdate);
    return () => {
      active = false;
      window.removeEventListener("blocklist_updated", handleStorageUpdate);
    };
  }, [isOffscreen, data.vrm]);

  // Target ISO for the permit being viewed
  const targetIso = useMemo(() => {
    // 1. Highest priority: The selected permit record's requested date
    const permitIso = getRequestedPermitDateISO(data);
    if (permitIso && /^\d{4}-\d{2}-\d{2}$/.test(permitIso)) {
      return permitIso;
    }
    // 2. Fallback: processing date
    const processingIso = data.todayDate ? parseDateToISO(String(data.todayDate)) : "";
    if (processingIso && /^\d{4}-\d{2}-\d{2}$/.test(processingIso)) {
      return processingIso;
    }
    return getTodayISO();
  }, [data.validFrom, data.dateRequired, data.startTime, data.createdAt, data.todayDate]);

  // Use the requested permit date for matching permits
  const matchingPermits = useMemo(() => {
    if (!targetIso) return [];
    return getMatchingPermits(database, targetIso);
  }, [database, targetIso]);

  // =========================================================================
  // 1. unusedVouchersForDay: Filters vouchers to only unused codes matching the target ISO date
  // =========================================================================
  const unusedVouchersForDay = useMemo<ParsedVoucherData[]>(() => {
    if (isOffscreen || !targetIso) return [];

    const vouchers = getUnusedVouchersForDate(
      vouchersDatabase, 
      database, 
      targetIso, 
      data.vrm, 
      data, 
      matchingPermits
    );

    const dateFiltered = vouchers.filter(v => isVoucherInValidityPeriod(v, targetIso));

    const spreadsheetAssignedCodes = getSpreadsheetMatchingAssignedCodes(
      matchingPermits,
      database,
      targetIso,
      vouchersDatabase
    );

    return dateFiltered.filter(v => {
      const codeUpper = (v.code || "").trim().toUpperCase();
      return !spreadsheetAssignedCodes.has(codeUpper);
    });
  }, [
    isOffscreen,
    vouchersDatabase, 
    database, 
    matchingPermits,
    targetIso,
    data
  ]);

  const availableVouchersForDate = unusedVouchersForDay;
  const availableCodesCount = unusedVouchersForDay.length;

  // Derive activeIndex directly from currentCardIndex, safely clamped
  const activeIndex = useMemo(() => {
    if (matchingPermits.length === 0) return -1;
    if (currentCardIndex >= 0 && currentCardIndex < matchingPermits.length) {
      return currentCardIndex;
    }
    return 0;
  }, [matchingPermits.length, currentCardIndex]);

  // Keep currentCardIndex synchronized if date changes or if external selection occurs
  useEffect(() => {
    if (matchingPermits.length === 0) {
      if (currentCardIndex !== 0) setCurrentCardIndex(0);
      return;
    }

    if (currentCardIndex >= matchingPermits.length) {
      setCurrentCardIndex(0);
      return;
    }

    const curr = matchingPermits[currentCardIndex];
    const dataId = String(data.formId ?? data.id ?? "");
    const dataDate = parseDateToISO(data.validFrom || data.dateRequired || "");

    if (curr) {
      const currId = String(curr.formId ?? curr.id ?? "");
      if (dataId && currId && (currId === dataId || String(curr.formId) === dataId || String(curr.id) === dataId)) {
        return;
      }
      const dataVrm = (data.vrm || "").toUpperCase().replace(/\s+/g, "");
      const dataName = (data.name || "").toUpperCase().replace(/\s+/g, "");
      const currVrm = (curr.vrm || "").toUpperCase().replace(/\s+/g, "");
      const currName = (curr.driverName || "").toUpperCase().replace(/\s+/g, "");
      const currDate = parseDateToISO(curr.dateRequired || curr.validFrom || "");
      if (dataVrm && currVrm === dataVrm && (!dataName || currName === dataName) && (!dataDate || !currDate || dataDate === currDate)) {
        return;
      }
    }

    const dataVrm = (data.vrm || "").toUpperCase().replace(/\s+/g, "");
    const dataName = (data.name || "").toUpperCase().replace(/\s+/g, "");
    if (!dataId && !dataVrm) return;

    const foundIdx = matchingPermits.findIndex(p => {
      const pId = String(p.formId ?? p.id ?? "");
      if (dataId && pId && (pId === dataId || String(p.formId) === dataId || String(p.id) === dataId)) {
        return true;
      }
      const pVrm = (p?.vrm || "").toUpperCase().replace(/\s+/g, "");
      const pName = (p?.driverName || "").toUpperCase().replace(/\s+/g, "");
      const pDate = parseDateToISO(p.dateRequired || p.validFrom || "");
      if (pVrm === dataVrm && (!dataName || pName === dataName)) {
        if (dataDate && pDate) {
          return pDate === dataDate;
        }
        return true;
      }
      return false;
    });

    if (foundIdx !== -1 && foundIdx !== currentCardIndex) {
      setCurrentCardIndex(foundIdx);
    }
  }, [data.vrm, data.name, data.formId, data.id, data.validFrom, data.dateRequired, matchingPermits]);

  const isRecordDispatched = useCallback((item: CsvPermitRecord) => {
    return checkIsRecordDispatched(item, item.vrm, item.driverName, item.dateRequired, dispatchedKeys, unsentKeys);
  }, [dispatchedKeys, unsentKeys]);

  const isCurrentDispatched = useMemo(() => {
    if (activeIndex !== -1 && matchingPermits[activeIndex]) {
      const activeRec = matchingPermits[activeIndex];
      return checkIsRecordDispatched(activeRec, activeRec.vrm, activeRec.driverName, activeRec.dateRequired, dispatchedKeys, unsentKeys);
    }
    const targetRecord = (database ? database.find(r => (data.formId && (r.formId === data.formId || r.id === data.formId))) : undefined) || data;
    return checkIsRecordDispatched(targetRecord, data.vrm, data.name, data.validFrom || data.todayDate, dispatchedKeys, unsentKeys);
  }, [activeIndex, matchingPermits, data, database, dispatchedKeys, unsentKeys]);

  const [lastDispatchedCodeMap, setLastDispatchedCodeMap] = useState<Record<string, string>>({});

  const recordKeyStr = useMemo(() => {
    const activeRec = activeIndex !== -1 ? matchingPermits[activeIndex] : null;
    const vrm = (activeRec?.vrm || data.vrm || "").trim().toUpperCase();
    const name = (activeRec?.driverName || data.name || "").trim().toLowerCase();
    const date = (activeRec?.dateRequired || data.validFrom || data.todayDate || "").trim();
    const id = activeRec?.id || activeRec?.formId || "";
    return id ? `id_${id}` : `${vrm}_${name}_${date}`;
  }, [activeIndex, matchingPermits, data.vrm, data.name, data.validFrom, data.todayDate]);

  const currentSelectedCode = useMemo(() => {
    const raw = data.voucherCodesText || data.voucherCode || data.prePaidCode || "";
    if (!raw) return "";
    const firstLine = raw.split("\n")[0]?.trim() || "";
    return firstLine.toUpperCase();
  }, [data.voucherCodesText, data.voucherCode, data.prePaidCode]);

  useEffect(() => {
    if (!isCurrentDispatched || !recordKeyStr) return;
    setLastDispatchedCodeMap(prev => {
      const existing = (prev[recordKeyStr] ?? "").trim().toUpperCase();
      if (existing && existing !== "-" && existing !== "CANCELLED") {
        return prev;
      }
      const matchedRec = activeIndex !== -1 ? matchingPermits[activeIndex] : null;
      const initialCode = matchedRec
        ? (matchedRec.voucherCode || matchedRec.prePaidCode || matchedRec.voucherCodesText || "")
        : (data.voucherCodesText || data.voucherCode || "");
      const cleanInit = (initialCode && initialCode !== "-" && initialCode.toUpperCase() !== "CANCELLED")
        ? initialCode.trim().toUpperCase()
        : "";
      if (!cleanInit) return prev;
      return { ...prev, [recordKeyStr]: cleanInit };
    });
  }, [isCurrentDispatched, recordKeyStr, activeIndex, matchingPermits, data.voucherCodesText, data.voucherCode]);

  const originalVoucherCode = useMemo(() => {
    const frozen = (lastDispatchedCodeMap[recordKeyStr] ?? "").trim().toUpperCase();
    if (frozen && frozen !== "-" && frozen !== "CANCELLED") {
      return frozen;
    }
    if (!isCurrentDispatched) {
      return "";
    }
    const matchedRec = activeIndex !== -1 ? matchingPermits[activeIndex] : (database?.find(r => (data.formId && (r.formId === data.formId || r.id === data.formId))));
    const dbCode = (matchedRec?.voucherCode || matchedRec?.prePaidCode || matchedRec?.voucherCodesText || "").trim().toUpperCase();
    return dbCode && dbCode !== "-" && dbCode !== "CANCELLED" ? dbCode : "";
  }, [activeIndex, matchingPermits, database, data.formId, lastDispatchedCodeMap, recordKeyStr, isCurrentDispatched]);

  const qrCodeChanged = useMemo(() => {
    if (!currentSelectedCode || currentSelectedCode === "-" || currentSelectedCode === "CANCELLED") {
      return false;
    }
    if (!originalVoucherCode) {
      return false;
    }
    return currentSelectedCode !== originalVoucherCode;
  }, [currentSelectedCode, originalVoucherCode]);

  const currentSenderName = useMemo(() => {
    if (!isCurrentDispatched) return "";
    const keys = activeIndex !== -1 && matchingPermits[activeIndex]
      ? getRecordKeys(matchingPermits[activeIndex], data.vrm, data.name, data.validFrom || data.todayDate)
      : getRecordKeys(null, data.vrm, data.name, data.validFrom || data.todayDate);
    for (const k of keys) {
      if (dispatchBy[k]) return dispatchBy[k];
    }
    return "";
  }, [isCurrentDispatched, data, activeIndex, matchingPermits, dispatchBy]);

  // ⭐ Pre-calculate record cancellation statuses once per dataset update
  const recordCancellationStatus = useMemo(() => {
    if (isOffscreen) return new WeakMap<object, boolean>();
    const records = (database && database.length > 0) ? database : matchingPermits;
    const cancelledMap = new WeakMap<object, boolean>();
    records.forEach(p => {
      if (!p || typeof p !== "object") return;
      if (p.isCancelled === true) {
        cancelledMap.set(p, true);
        return;
      }
      if (typeof p.status === "string" && p.status.trim().toLowerCase().includes("cancel")) {
        cancelledMap.set(p, true);
        return;
      }
      const recProcessingDate = p.todayDate || p.createdAt || p.created_at || data.todayDate || "";
      const recCancelled = isRecordCancelled(p, recProcessingDate, database, backdateCheckOptions);
      cancelledMap.set(p, recCancelled);
    });
    return cancelledMap;
  }, [isOffscreen, database, matchingPermits, data.todayDate, backdateCheckOptions]);

  const vrmIndexMap = useMemo(() => {
    const map = new Map<string, CsvPermitRecord[]>();
    const source = (database && database.length > 0) ? database : matchingPermits;
    for (let i = 0; i < source.length; i++) {
      const r = source[i];
      const cleanVrm = (r?.vrm || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!cleanVrm) continue;
      let list = map.get(cleanVrm);
      if (!list) {
        list = [];
        map.set(cleanVrm, list);
      }
      list.push(r);
    }
    return map;
  }, [database, matchingPermits]);

  const matchingStats = useMemo(() => {
    // Metrics are per permit, never per dispatch-key alias.
    const unique = new Map<string, CsvPermitRecord>();
    matchingPermits.forEach((p, index) => {
      const key = getRecordPrimaryKey(p) || `row_${index}`;
      if (!unique.has(key)) unique.set(key, p);
    });
    const records = Array.from(unique.values());
    const sent = records.filter(isRecordDispatched).length;
    const cancelledOrSuperseded = records.filter(p => {
      if (isRecordDispatched(p)) return false;
      if (p.noEmailResolvedAt && String(p.noEmailResolvedAt).trim() !== "") return true;
      const recCancelled = recordCancellationStatus.has(p)
        ? recordCancellationStatus.get(p)!
        : (p.isCancelled === true || (typeof p.status === "string" && p.status.trim().toLowerCase().includes("cancel")));
      return recCancelled || isReappliedReplacementSentUnsend(p, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, isRecordDispatched, emailTracking);
    }).length;
    const total = records.length;
    const pending = Math.max(0, total - sent - cancelledOrSuperseded);
    return { sent, pending, total };
  }, [matchingPermits, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, isRecordDispatched, recordCancellationStatus, emailTracking]);

  const allPendingRecords = useMemo(() => {
    if (isOffscreen || !showPendingModal) return [];
    const records = (database && database.length > 0) ? database : matchingPermits;

    return records.filter(p => {
      if (p.noEmailResolvedAt && String(p.noEmailResolvedAt).trim() !== "") return false;
      const recCancelled = recordCancellationStatus.has(p) 
        ? recordCancellationStatus.get(p)! 
        : (p.isCancelled === true || (typeof p.status === "string" && p.status.trim().toLowerCase().includes("cancel")));

      return !recCancelled && !isRecordDispatched(p);
    });
  }, [isOffscreen, showPendingModal, database, matchingPermits, isRecordDispatched, recordCancellationStatus]);

  const dbStats = useMemo(() => {
    if (isOffscreen) {
      return { sent: 0, pending: 0, expired: 0, cancelled: 0, processed: 0, total: 0, progressPct: 0, pendingPct: 0 };
    }
    const sourceRecords = (database && database.length > 0) ? database : matchingPermits;
    // A permit can expose PRIMARY_/FORM_/numeric aliases. Deduplicate by its
    // canonical primary record key before calculating any metric.
    const unique = new Map<string, CsvPermitRecord>();
    sourceRecords.forEach((p, index) => {
      const key = getRecordPrimaryKey(p) || `row_${index}`;
      if (!unique.has(key)) unique.set(key, p);
    });
    const records = Array.from(unique.values());
    let sent = 0;
    let cancelled = 0;
    let resolvedNoEmail = 0;
    const total = records.length;
    if (total === 0) return { sent: 0, pending: 0, expired: 0, cancelled: 0, processed: 0, total: 0, progressPct: 0, pendingPct: 0 };

    records.forEach(p => {
      const recCancelled = recordCancellationStatus.has(p)
        ? recordCancellationStatus.get(p)!
        : (p.isCancelled === true || (typeof p.status === "string" && p.status.trim().toLowerCase().includes("cancel")));

      if (recCancelled) {
        cancelled++;
      } else if (isRecordDispatched(p)) {
        sent++;
      } else if (p.noEmailResolvedAt && String(p.noEmailResolvedAt).trim() !== "") {
        resolvedNoEmail++;
      }
    });

    const processed = sent + cancelled;
    const pending = Math.max(0, total - processed - resolvedNoEmail);

    let progressPct = 0;
    if (total > 0) {
      if (pending === 0 || processed >= total) {
        progressPct = 100;
      } else {
        progressPct = Math.min(100, Math.round((processed / total) * 100));
      }
    }
    const pendingPct = total > 0 ? Math.max(0, 100 - progressPct) : 0;

    return { sent, pending, expired: 0, cancelled, processed, total, progressPct, pendingPct };
  }, [isOffscreen, database, matchingPermits, isRecordDispatched, recordCancellationStatus]);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastType, setToastType] = useState<string>("info");
  const [emailTemplate, setEmailTemplate] = useState<"new" | "replacement">("new");

  // Replacement mode is initiated only by the explicit Choose a code or EDIT
  // workflows, which set data.replacementCode. Row selection, code comparisons
  // and historical email flags must never create replacement mode.
  useEffect(() => {
    setEmailTemplate(data.replacementCode ? "replacement" : "new");
  }, [data.replacementCode]);

  const isCancelled = useMemo(() => {
    if (data.cancellationReason === "MANUAL" || data.cancellationReason === "BLOCKLIST") return true;
    if (data.cancellationReason !== "DUPLICATE_VRM") {
      if (data.isCancelled === true) return true;
      if (typeof data.status === "string" && data.status.trim().toLowerCase().includes("cancel")) return true;
      if (
        data.voucherCode === "CANCELLED" ||
        data.voucherCodesText === "CANCELLED" ||
        data.prePaidCode === "CANCELLED" ||
        (typeof data.voucherCode === "string" && data.voucherCode.trim().toUpperCase() === "CANCELLED") ||
        (typeof data.voucherCodesText === "string" && data.voucherCodesText.trim().toUpperCase() === "CANCELLED") ||
        (typeof data.prePaidCode === "string" && data.prePaidCode.trim().toUpperCase() === "CANCELLED")
      ) {
        return true;
      }
    }
    const refSubDate = data.submissionDate || (data as any).completionTime || (data as any).startTime || (data as any).createdAt || data.todayDate;
    if (
      dispatchHistoryLoaded !== false &&
      !isRecordDispatchedForBackdate(data, backdateCheckOptions) &&
      isDateRequiredOutsideValidWindow(data.validFrom || data.dateRequired, refSubDate)
    ) {
      return true;
    }
    const dataToCheck = {
      ...data,
      voucherCode: data.voucherCode === "CANCELLED" ? "CANCELLED" : "-",
      voucherCodesText: data.voucherCodesText === "CANCELLED" ? "CANCELLED" : "-",
      prePaidCode: data.prePaidCode === "CANCELLED" ? "CANCELLED" : "-",
    };
    return isRecordCancelled(data, refSubDate, database, backdateCheckOptions) || isRecordCancelled(dataToCheck, refSubDate, database, backdateCheckOptions);
  }, [data.todayDate, data.submissionDate, (data as any).completionTime, (data as any).startTime, (data as any).createdAt, data.validFrom, data.dateRequired, data.isCancelled, data.status, data.voucherCodesText, data.voucherCode, data.prePaidCode, data, database, backdateCheckOptions]);

  // isDateRequiredOutsideValidWindow covers both "too far in the future" and
  // "too far in the past" in one boolean - this distinguishes which, purely
  // for choosing an accurate caption below (does not affect isCancelled itself).
  const isCancelledInFuture = useMemo(() => {
    if (!isCancelled) return false;
    const validFromStr = data.validFrom || data.dateRequired || "";
    const validFromISO = parseDateToISO(validFromStr);
    const refSubDate = data.submissionDate || (data as any).completionTime || (data as any).startTime || (data as any).createdAt || data.todayDate;
    const refDateISO = parseDateToISO(refSubDate) || getTodayISO();
    if (!validFromISO) return true;
    return validFromISO > refDateISO;
  }, [isCancelled, data.validFrom, data.dateRequired, data.submissionDate, (data as any).completionTime, (data as any).startTime, (data as any).createdAt, data.todayDate]);

  const daysActive = useMemo(() => {
    const validFromISO = parseDateToISO(data.validFrom || data.dateRequired || "");
    const refDateISO = parseDateToISO(data.todayDate) || getTodayISO();
    if (!validFromISO) return 0;
    const diff = Math.round((new Date(refDateISO).getTime() - new Date(validFromISO).getTime()) / (1000 * 60 * 60 * 24));
    return Math.max(0, diff);
  }, [data.validFrom, data.dateRequired, data.todayDate]);

  const refSubDate = useMemo(() => {
    return data.submissionDate || (data as any).completionTime || (data as any).startTime || (data as any).createdAt || data.todayDate;
  }, [data.submissionDate, (data as any).completionTime, (data as any).startTime, (data as any).createdAt, data.todayDate]);

  const cancellationDetails = useMemo(() => {
    return resolveCancellationDetails(data, database || [], refSubDate, backdateCheckOptions);
  }, [data, database, refSubDate, backdateCheckOptions]);

  const getCancellationEmailContentCallback = useCallback(() => {
    const details = resolveCancellationDetails(data, database || [], refSubDate, backdateCheckOptions);
    return getCancellationEmailContent({
      vrm: data.vrm,
      driverName: data.name,
      validFrom: data.validFrom,
      todayDate: refSubDate,
      submissionDate: refSubDate,
      dateRequired: data.dateRequired,
      reason: details.reason,
      cancellationReason: data.cancellationReason,
      currentExpiryDate: details.currentExpiryDate,
      earliestRenewalDate: details.earliestRenewalDate,
      activePermitExpiry: details.currentExpiryDate,
      reapplyDate: details.earliestRenewalDate,
    });
  }, [data, database, refSubDate, backdateCheckOptions]);

  const isReplacement = useMemo(() => {
    // Only Choose a code / EDIT can set replacementCode. Historical flags,
    // code comparisons and row selection must never infer replacement mode.
    return Boolean(data.replacementCode);
  }, [data.replacementCode]);

  const getEmailContent = useCallback((_template: "new" | "replacement") => {
    // Only an explicitly assigned replacementCode (Choose a code / EDIT)
    // can select replacement email content. Historical flags and code
    // comparisons are not evidence of a replacement.
    const isResentMode = Boolean(data.replacementCode);

    const params = {
      vrm: data.vrm,
      driverName: data.name,
      duration: "7 days",
      validFrom: data.validFrom,
      validTo: data.validTo,
      todayDate: data.todayDate,
      dateRequired: data.dateRequired,
    };

    if (isResentMode) {
      return getReplacementEmailContent(params);
    } else {
      return getSendEmailContent(params);
    }
  }, [data.name, data.vrm, data.validFrom, data.validTo, data.todayDate, data.dateRequired, data.replacementCode]);
  
  const showToast = (message: string, type?: string) => {
    setToastType(type || "info");
    setToastMessage(message);
  };

  useEffect(() => {
    if (toastMessage) {
      const timer = setTimeout(() => {
        setToastMessage(null);
      }, 4000);
      return () => clearTimeout(timer);
    }
  }, [toastMessage]);

  const handleResendConcessionEmail = async (options?: { clipboardSession?: ClipboardWriteSession; recipientOverride?: RecipientOverride }) => {
    const resendTargetRecord = (activeIndex !== -1 && matchingPermits[activeIndex])
      ? matchingPermits[activeIndex]
      : (database ? database.find(r => (data.formId && (r.formId === data.formId || r.id === data.formId))) : undefined) || {
          ...data,
          todayDate: data.todayDate || getTodayISO()
        };
    const recTodayDate = resendTargetRecord.todayDate || data.todayDate || getTodayISO();
    if (!resendTargetRecord.todayDate) {
      resendTargetRecord.todayDate = recTodayDate;
    }
    const recordToCheck = {
      ...resendTargetRecord,
      todayDate: recTodayDate,
      voucherCode: resendTargetRecord.voucherCode === "CANCELLED" ? "CANCELLED" : "-",
      voucherCodesText: resendTargetRecord.voucherCodesText === "CANCELLED" ? "CANCELLED" : "-",
      prePaidCode: resendTargetRecord.prePaidCode === "CANCELLED" ? "CANCELLED" : "-",
    };

    // CANCELLED records are intentionally allowed through to the email composer.
    // Route cancelled records to handleSendClick to prepare the cancellation email and open Outlook.
    const isCancelledCheck = isRecordCancelled(resendTargetRecord, recTodayDate, database, backdateCheckOptions) ||
                             isRecordCancelled(recordToCheck, recTodayDate, database, backdateCheckOptions);

    if (isCancelled || isCancelledCheck) {
      options?.clipboardSession?.rejectBlob(new Error("Permit is cancelled"));
      return handleSendClick(undefined, options);
    }
    setOutlookQrDataUrl("");
    setOutlookCopyStatus("idle");
    let qrImageCopied = false;

    // Reuse an already-initiated synchronous clipboard session when available,
    // otherwise initiate synchronously on this click tick before any awaits.
    const clipboardSession = options?.clipboardSession ?? startQrClipboardWrite();
    const resolveQrBlob = clipboardSession.resolveBlob;
    const rejectQrBlob = clipboardSession.rejectBlob;
    const clipboardWritePromise = clipboardSession.writePromise;

    const silentBlocked = await isVrmSilentBlocked(data.vrm || "");
    if (silentBlocked) {
      rejectQrBlob?.(new Error("VRM silently blocked"));
      setQrUrl("");
      setQrUrlSmall("");
      showToast("Unable to generate a QR code for this vehicle — please contact the parking admin team.");
      return;
    }

    const effectiveResendPayload = (data.qrOverride || "").trim() || data.replacementCode || currentSelectedCode || activeVoucherCode || qrPayload || "";
    if (effectiveResendPayload && (!qrUrl || qrCodeChanged || isReplacement)) {
      await generateQrUrls(effectiveResendPayload);
    }

    if (!qrUrl && !effectiveResendPayload) {
      rejectQrBlob?.(new Error("No QR code available"));
      showToast("Cannot resend email: No QR code is available for this permit. Please assign a valid voucher code.", "warning");
      return;
    }

    const recValidFrom = data.validFrom || data.dateRequired || resendTargetRecord.validFrom || resendTargetRecord.dateRequired || "";
    const recValidTo = data.validTo || resendTargetRecord.validTo || (recValidFrom ? addDays(recValidFrom, 6) : "") || "";
    const params = {
      vrm: data.vrm,
      driverName: options?.recipientOverride?.driverName ?? data.name,
      duration: "7 days",
      validFrom: recValidFrom,
      validTo: recValidTo,
      todayDate: data.todayDate || resendTargetRecord.todayDate || getTodayISO(),
      dateRequired: data.dateRequired || resendTargetRecord.dateRequired || recValidFrom
    };
    const content = getReplacementEmailContent(params);
    const subject = content.subject;
    const mailBody = content.plainText;
    const htmlText = content.htmlText;

    (window as unknown as { __styledEmailBody?: string }).__styledEmailBody = htmlText;

    const currentTargetRecord = (activeIndex !== -1 && matchingPermits[activeIndex])
      ? matchingPermits[activeIndex]
      : (database ? database.find(r => (data.formId && (r.formId === data.formId || r.id === data.formId))) : undefined) || {
          id: data.id,
          formId: data.formId,
          vrm: data.vrm,
          driverName: data.name,
          dateRequired: data.validFrom || data.todayDate,
          email: data.email,
          ward: data.ward
        };

    const effectiveResendDispatchEmail = (options?.recipientOverride?.email ?? data.email ?? "").toLowerCase().trim();
    let dispatchResult;
    try {
      dispatchResult = await markAsDispatched?.(data.vrm, effectiveResendDispatchEmail, currentTargetRecord);
    } catch (err) {
      console.error("Dispatch mutation error:", err);
      rejectQrBlob?.(err);
      showToast("Dispatch failed: Error updating status.", "error");
      return;
    }

    if (dispatchResult === false) {
      console.warn("Dispatch mutation failed or was rolled back due to database write error.");
      rejectQrBlob?.(new Error("Dispatch mutation failed"));
      showToast("Database write error: Failed to update status.", "error");
      return false;
    }

    onChange?.({
      replacementCode: undefined,
      isResend: false,
      emailType: "SEND_CONCESSION",
      emailTemplate: "new",
      status: "SENT"
    });

    if (currentSelectedCode && currentSelectedCode !== "-" && currentSelectedCode !== "CANCELLED") {
      setLastDispatchedCodeMap(prev => ({ ...prev, [recordKeyStr]: currentSelectedCode }));
    }

    const effectiveResendRecipient = (options?.recipientOverride?.email ?? recipientEmail).toLowerCase().trim();
    const formattedMailBody = mailBody.replace(/\r?\n/g, "\r\n");
    let url = "";
    if (outlookClientType === "web") {
      url = `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(effectiveResendRecipient)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedMailBody)}`;
    } else if (outlookClientType === "live") {
      url = `https://outlook.live.com/owa/?path=/mail/action/compose&to=${encodeURIComponent(effectiveResendRecipient)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedMailBody)}`;
    } else {
      url = `mailto:${encodeURIComponent(effectiveResendRecipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedMailBody)}`;
    }

    // Generate QR code data URL on demand if not cancelled
    let activeQrDataUrl = qrUrlSmall || qrUrl;
    if (!isCancelled) {
      const payload = (data.qrOverride || "").trim() || data.replacementCode || currentSelectedCode || activeVoucherCode || "";
      if (payload && payload !== "-" && payload !== "CANCELLED") {
        try {
          activeQrDataUrl = await QRCode.toDataURL(payload, {
            width: REPLACEMENT_QR_SIZE,
            margin: 1,
            errorCorrectionLevel: "M",
            color: { dark: "#111111", light: "#FFFFFF" }
          });
          setQrUrl(activeQrDataUrl);
          setQrUrlSmall(activeQrDataUrl);
        } catch (err) {
          console.error("QR Code Generation Error in Resend:", err);
        }
      }
    }

    // Hand the freshly-generated QR image to the clipboard write that was already
    // initiated at the top of this function (still inside the click's user-activation
    // window), rather than calling navigator.clipboard.write() again down here — by this
    // point the VRM check and Supabase dispatch write have created enough of an async gap
    // that the browser can silently refuse a fresh write() call.
    if (!isCancelled && activeQrDataUrl) {
      setOutlookQrDataUrl(activeQrDataUrl);
    }
    if (!isCancelled && activeQrDataUrl && resolveQrBlob) {
      try {
        resolveQrBlob(dataURLtoBlob(activeQrDataUrl));
      } catch (err) {
        rejectQrBlob?.(err);
      }
    } else {
      rejectQrBlob?.(new Error("No QR code available to copy"));
    }

    if (clipboardWritePromise) {
      try {
        window.focus();
        await clipboardWritePromise;
        qrImageCopied = true;
        setOutlookCopyStatus("success");
        setCopyStatus("success");
        setTimeout(() => setCopyStatus("idle"), 2000);
      } catch (err) {
        console.warn("Clipboard copy QR code error:", err);
        setOutlookCopyStatus("error");
      }
    } else if (!isCancelled) {
      setOutlookCopyStatus("error");
    }

    if (!isCancelled && !qrImageCopied) {
      setShowOutlookGuide(true);
    } else {
      setShowOutlookGuide(false);
    }

    // Automatically open Outlook / email composer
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
      console.warn("Could not auto-open Outlook link:", err);
    }

    showToast(qrImageCopied
      ? "QR image copied. Outlook opened — paste (Ctrl+V) into the email body."
      : "Outlook opened, but the QR image was not copied. Return to ParkPass and use Copy QR image.",
      qrImageCopied ? "success" : "warning");

    let nextUnsentRecord: CsvPermitRecord | null = null;
    if (matchingPermits.length > 0 && activeIndex !== -1) {
      for (let i = activeIndex + 1; i < matchingPermits.length; i++) {
        if (!isRecordDispatched(matchingPermits[i])) {
          nextUnsentRecord = matchingPermits[i];
          break;
        }
      }
      if (!nextUnsentRecord) {
        for (let i = 0; i < activeIndex; i++) {
          if (!isRecordDispatched(matchingPermits[i])) {
            nextUnsentRecord = matchingPermits[i];
            break;
          }
        }
      }
    }
    if (nextUnsentRecord) {
      onSelectRecord?.(nextUnsentRecord);
    }
    return true;
  };

  const handleSendClick = async (targetRecordArg?: CsvPermitRecord | any, options?: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; skipAutoNoEmail?: boolean; recipientOverride?: RecipientOverride }) => {
    const isRealRecord = (r: any): r is CsvPermitRecord => {
      return Boolean(r && typeof r === 'object' && !('nativeEvent' in r) && !('isTrusted' in r) && !('preventDefault' in r) && (r.vrm || r.formId || r.id || r.driverName || r.email));
    };
    const targetRecord = isRealRecord(targetRecordArg) ? targetRecordArg : undefined;
    const rec = targetRecord || (activeIndex !== -1 && matchingPermits[activeIndex] ? matchingPermits[activeIndex] : null);
    const record: any = rec || (database && data.formId ? database.find(r => r.formId === data.formId || r.id === data.formId) : null) || {
      id: data.id,
      formId: data.formId,
      vrm: data.vrm,
      driverName: data.name,
      dateRequired: data.dateRequired || data.validFrom || data.todayDate,
      email: data.email,
      ward: data.ward,
      site: data.site,
      validFrom: data.validFrom,
      validTo: data.validTo,
      todayDate: data.todayDate,
      isCancelled: data.isCancelled,
      status: data.status,
      voucherCode: data.voucherCode,
      voucherCodesText: data.voucherCodesText,
      prePaidCode: data.prePaidCode,
      cancellationReason: data.cancellationReason,
    };
    if (record && !record.cancellationReason && data.cancellationReason) {
      record.cancellationReason = data.cancellationReason;
    }
    const recTodayDate = record?.todayDate || data.todayDate || getTodayISO();
    if (!record.todayDate) {
      record.todayDate = recTodayDate;
    }

    // CANCELLED records are dispatchable. The existing targetIsCancelled
    // workflow below prepares the cancellation email and opens Outlook.
    const recordToCheck = {
      ...record,
      todayDate: record.todayDate,
      voucherCode: record.voucherCode === "CANCELLED" ? "CANCELLED" : "-",
      voucherCodesText: record.voucherCodesText === "CANCELLED" ? "CANCELLED" : "-",
      prePaidCode: record.prePaidCode === "CANCELLED" ? "CANCELLED" : "-",
    };
    const refSubDate = rec?.submissionDate || (rec as any)?.completionTime || (rec as any)?.startTime || (rec as any)?.createdAt || recTodayDate;
    const isCancelledOutsideWindow =
      dispatchHistoryLoaded !== false &&
      !isRecordDispatchedForBackdate(rec || record, backdateCheckOptions) &&
      isDateRequiredOutsideValidWindow(rec?.validFrom || rec?.dateRequired || record?.validFrom || record?.dateRequired, refSubDate);
    const isCancelled = isRecordCancelled(record, refSubDate, database, backdateCheckOptions) ||
                        isRecordCancelled(recordToCheck, refSubDate, database, backdateCheckOptions) ||
                        isCancelledOutsideWindow;

    const isCancelledRec = Boolean(
      (rec ? (isRecordCancelled(rec, refSubDate, database, backdateCheckOptions) || isCancelledOutsideWindow) : isCancelled) ||
      (rec && (
        rec.isCancelled === true ||
        (typeof rec.status === 'string' && rec.status.toLowerCase().includes('cancel')) ||
        rec.voucherCode === 'CANCELLED' ||
        rec.voucherCodesText === 'CANCELLED' ||
        rec.prePaidCode === 'CANCELLED' ||
        (typeof rec.voucherCode === 'string' && rec.voucherCode.toUpperCase() === 'CANCELLED') ||
        (typeof rec.voucherCodesText === 'string' && rec.voucherCodesText.toUpperCase() === 'CANCELLED') ||
        (typeof rec.prePaidCode === 'string' && rec.prePaidCode.toUpperCase() === 'CANCELLED')
      )) ||
      (!targetRecord && isCancelled)
    );
    const vrm = rec?.vrm || data.vrm || "";

    const isCancelledRow = isCancelledRec || Boolean(record.isCancelled || (record.status && String(record.status).trim().toUpperCase() === "CANCELLED"));
    const noEmailResolution = getCancelledNoEmailResolution(
      record,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      (r) => checkIsRecordDispatched(r, r === record ? vrm : r.vrm, r.driverName, r.dateRequired, dispatchedKeys, unsentKeys),
      isCancelledRow,
      emailTracking
    );
    if (noEmailResolution) {
      showToast(noEmailResolution.toastMessage);
      options?.clipboardSession?.rejectBlob(new Error(noEmailResolution.toastMessage));
      return false;
    }

    const recIsDispatched = checkIsRecordDispatched(record, vrm, record.driverName, record.dateRequired, dispatchedKeys, unsentKeys);
    if (!recIsDispatched && isCancelledRow) {
      const earlierUnsentPermit = findEarlierUnsentPermit(
        record,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        (r) => checkIsRecordDispatched(r, r === record ? vrm : r.vrm, r.driverName, r.dateRequired, dispatchedKeys, unsentKeys)
      );
      if (earlierUnsentPermit) {
        const earlierId = String(earlierUnsentPermit.formId || earlierUnsentPermit.id || "").trim();
        const blockMessage = earlierId
          ? `Send permit #${earlierId} first before sending this duplicate cancellation email.`
          : "Send the earlier overlapping permit first before sending this duplicate cancellation email.";
        showToast(blockMessage);
        options?.clipboardSession?.rejectBlob(new Error(blockMessage));
        return false;
      }
    }

    const clickReplacedInfo = getReplacedRowInfo(
      record,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      isRecordDispatched,
      isCancelledRow,
      emailTracking
    );
    if (clickReplacedInfo) {
      const blockedMsg = getReplacedRowBlockedMessage(clickReplacedInfo);
      options?.clipboardSession?.rejectBlob(new Error(blockedMsg));
      showToast(blockedMsg);
      return false;
    }

    const isInternalReplacementSend = Boolean(options?.skipDispatch && options?.isReplacement);
    let resolvedRecipientOverride = options?.recipientOverride;
    if (!isCancelledRec && !isInternalReplacementSend && !resolvedRecipientOverride) {
      const isReplacementAttempt = Boolean(options?.isReplacement || rec?.replacementCode || (!targetRecord && data.replacementCode));
      const recipientCandidate = findNewestReplacedRecipientForLiveRow(
        record,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        isRecordDispatched,
        emailTracking,
        isReplacementAttempt ? new Date().toISOString() : undefined
      );
      if (recipientCandidate) {
        if (recipientCandidate.differs) {
          options?.clipboardSession?.rejectBlob(new Error("Awaiting recipient confirmation"));
          setRecipientChoiceModal({
            candidate: recipientCandidate,
            targetRecordArg: targetRecord,
            options,
            directOutlook: false
          });
          return false;
        }
        resolvedRecipientOverride = {
          driverName: recipientCandidate.resolvedReplacedName,
          email: recipientCandidate.resolvedReplacedEmail
        };
      }
    }

    // Start clipboard session synchronously on this tick if not already started upstream
    if (isCancelledRec) {
      options?.clipboardSession?.rejectBlob(new Error("Permit is cancelled"));
    }
    const clipboardSession = !isCancelledRec
      ? (options?.clipboardSession ?? startQrClipboardWrite())
      : undefined;
    const effectiveOptions = {
      ...options,
      ...(clipboardSession ? { clipboardSession } : {}),
      ...(resolvedRecipientOverride ? { recipientOverride: resolvedRecipientOverride } : {})
    };

    const hasExplicitReplacement = Boolean(data.replacementCode || rec?.replacementCode);
    const shouldResendConcession = hasExplicitReplacement;
    if (!isCancelledRec && !targetRecord && shouldResendConcession) {
      const res = await handleResendConcessionEmail(effectiveOptions);
      if (res === false) {
        showToast("Failed to send. Please try again.", "error");
      }
      return;
    }

    const silentBlocked = await isVrmSilentBlocked(vrm);
    // CANCELLED is a dispatchable permit state (used for the cancellation
    // email workflow). Only an actual BLOCKED VRM prevents sending.
    if (silentBlocked && !isCancelledRec) {
      clipboardSession?.rejectBlob(new Error("VRM silently blocked"));
      if (!targetRecord) {
        setQrUrl("");
        setQrUrlSmall("");
      }
      showToast("Unable to generate a QR code for this vehicle — please contact the parking admin team.", "error");
      return;
    }
    
    const recCode = rec?.voucherCode || rec?.prePaidCode || (!targetRecord ? (activeVoucherCode || currentSelectedCode || qrUrl) : "");
    const effectivePayload = (data.qrOverride || "").trim() || recCode || qrPayload;
    if (effectivePayload && !qrUrl && !isCancelledRec) {
      await generateQrUrls(effectivePayload);
    }
    if (!isCancelledRec && !recCode && !qrUrl && !targetRecord) {
      clipboardSession?.rejectBlob(new Error("No QR code available"));
      showToast("Cannot send email: No QR code is available for this permit. Please assign a valid voucher code.", "warning");
      return;
    }
    const result = await handleSendWithOutlook(targetRecord, effectiveOptions);
    if (result !== false) {
      const targetPayloadCode = rec?.voucherCode || rec?.prePaidCode || (!targetRecord ? currentSelectedCode : "");
      const targetRecordKeyStr = rec ? (getRecordPrimaryKey(rec) || vrm) : recordKeyStr;
      if (targetPayloadCode && targetPayloadCode !== "-" && targetPayloadCode !== "CANCELLED") {
        setLastDispatchedCodeMap(prev => ({ ...prev, [targetRecordKeyStr]: targetPayloadCode }));
      }
    } else {
      showToast("Failed to send. Please try again.", "error");
    }
    return result;
  };

  const getActivePermitRecord = (): CsvPermitRecord => {
    return (activeIndex !== -1 && matchingPermits[activeIndex])
      ? matchingPermits[activeIndex]
      : (database ? database.find(r => (data.formId && (r.formId === data.formId || r.id === data.formId))) : undefined) || {
          id: data.id,
          formId: data.formId,
          vrm: data.vrm,
          driverName: data.name,
          dateRequired: data.validFrom || data.todayDate,
          email: data.email,
          ward: data.ward,
          hospital: data.site || "",
          status: isCancelled ? "CANCELLED" : (isCurrentDispatched ? "SENT" : "PENDING"),
          isCancelled
        };
  };

  const handleUnsendClick = () => {
    const matchedRecord = getActivePermitRecord();
    const replacedInfo = getReplacedRowInfo(
      matchedRecord,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      isRecordDispatched,
      isCancelled,
      emailTracking
    );
    if (replacedInfo) {
      setReplacedPopupInfo({
        rowId: replacedInfo.rowId || String(matchedRecord.formId ?? matchedRecord.id ?? "").trim(),
        replacedById: replacedInfo.replacedById
      });
      return;
    }
    if (!isCurrentDispatched) {
      showToast(`${data.name || "Driver"} is already set to SEND.`, "info");
      return;
    }
    setShowUnsendConfirm(true);
  };

  const handleConfirmUnsend = async () => {
    const matchedRecord = getActivePermitRecord();
    setUnsendBusy(true);
    try {
      const res = await unmarkAsDispatched?.(data.vrm, data.email, matchedRecord);
      if (res === false) {
        showToast("Failed to unsend. The row was left unchanged.", "error");
        return;
      }
      setShowUnsendConfirm(false);
      setLastDispatchedCodeMap(prev => {
        const next = { ...prev };
        delete next[recordKeyStr];
        return next;
      });
      showToast(`${data.name || "Driver"} marked as unsent. Send button now available.`, "success");
    } catch (err: any) {
      showToast(`${err?.message || "Failed to unsend. The row was left unchanged."}`, "error");
    } finally {
      setUnsendBusy(false);
    }
  };

  const handleCancelUnsend = () => {
    if (!unsendBusy) {
      setShowUnsendConfirm(false);
    }
  };

  const [showOutlookSettings, setShowOutlookSettings] = useState<boolean>(false);

  const [recipientEmail, setRecipientEmail] = useState<string>(() => {
    return safeLocalStorage.getItem("outlook_permit_last_recipient") || "";
  });
  const [outlookClientType, setOutlookClientType] = useState<"app" | "web" | "live">(() => {
    return (safeLocalStorage.getItem("outlook_permit_client_type") as "app" | "web" | "live" | null) || "app";
  });
  const [showOutlookGuide, setShowOutlookGuide] = useState<boolean>(false);
  const [outlookQrDataUrl, setOutlookQrDataUrl] = useState<string>("");
  const [outlookCopyStatus, setOutlookCopyStatus] = useState<"idle" | "success" | "error">("idle");
  const [copyTarget, setCopyTarget] = useState<"card" | "qr">("qr");
  const [copySubjectSuccess, setCopySubjectSuccess] = useState<boolean>(false);
  const [copyBodySuccess, setCopyBodySuccess] = useState<boolean>(false);

  useEffect(() => {
    if (isOffscreen) return;
    safeLocalStorage.setItem("outlook_permit_last_recipient", recipientEmail);
  }, [isOffscreen, recipientEmail]);

  useEffect(() => {
    if (isOffscreen) return;
    safeLocalStorage.setItem("outlook_permit_client_type", outlookClientType);
  }, [isOffscreen, outlookClientType]);

  useEffect(() => {
    setRecipientEmail((data.email || "").toLowerCase());
  }, [data.email]);

  const [activeVoucherIndex, setActiveVoucherIndex] = useState<number>(0);

  const voucherCodes = useMemo(() => {
    if (!data.voucherCodesText) return [];
    return data.voucherCodesText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && line.length > 4 && /[A-Z0-9]{4,}/i.test(line));
  }, [data.voucherCodesText]);

  useEffect(() => {
    if (activeVoucherIndex >= voucherCodes.length) {
      setActiveVoucherIndex(0);
    }
  }, [voucherCodes.length, activeVoucherIndex]);

  const activeVoucherCode = useMemo(() => {
    if (isCancelled) return "";
    if (voucherCodes.length > 0) {
      const idx = Math.min(activeVoucherIndex, voucherCodes.length - 1);
      const code = voucherCodes[idx];
      if (code && code !== "-" && code.toUpperCase() !== "CANCELLED") {
        return code;
      }
    }
    const raw = data.replacementCode || data.voucherCodesText || data.voucherCode || data.prePaidCode || data.qrCode || data.serialNumber;
    if (raw && raw !== "-" && raw.toUpperCase() !== "CANCELLED") {
      return raw.trim().toUpperCase();
    }
    if (data.formId) {
      const matched = database?.find(r => (r.formId === data.formId || r.id === data.formId));
      if (matched && matched.voucherCode && matched.voucherCode !== "CANCELLED" && matched.voucherCode !== "-") {
        return matched.voucherCode;
      }
    }

    // Auto-Assign QR Voucher Code from date-filtered vouchers only
    if (availableVouchersForDate.length > 0) {
      // Collect codes already used by other records in the database for this date
      const usedCodesByOthers = new Set<string>();
      const currentFormId = String(data.formId ?? data.id ?? "");
      const targetDate = data.validFrom || data.dateRequired || getTodayISO();
      const targetISO = parseDateToISO(targetDate);
      
      (database || []).forEach(r => {
        const rId = String(r.formId ?? r.id ?? "");
        if (currentFormId && rId && rId === currentFormId) return;
        
        // Only check records with the same date
        const rDate = parseDateToISO(r.dateRequired || r.validFrom || "");
        if (rDate !== targetISO) return;
        
        const rawCode = r.voucherCode || r.prePaidCode || r.qrCode || r.serialNumber;
        if (rawCode && rawCode !== "-" && rawCode.toUpperCase() !== "CANCELLED") {
          const lines = String(rawCode).split(/[\n,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
          lines.forEach(c => usedCodesByOthers.add(c));
        }
      });

      // Try matching VRM if restricted
      const currentVrm = (data.vrm || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (currentVrm) {
        const vrmMatch = availableVouchersForDate.find(v => {
          const vVrm = (v.vrm || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
          return vVrm && vVrm === currentVrm && !usedCodesByOthers.has(v.code);
        });
        if (vrmMatch && vrmMatch.code) return vrmMatch.code.trim().toUpperCase();
      }

      // Next available from active date pool
      const availableCode = availableVouchersForDate.find(v => !usedCodesByOthers.has(v.code));
      if (availableCode && availableCode.code) {
        return availableCode.code.trim().toUpperCase();
      }
    }

    return "";
  }, [isCancelled, voucherCodes, activeVoucherIndex, data.voucherCode, data.prePaidCode, data.qrCode, data.serialNumber, data.formId, data.dateRequired, data.startTime, data.validFrom, data.todayDate, data.vrm, data.id, database, availableVouchersForDate]);

  // View-only resolution for REPLACED rows in Permit Card Preview (eye icon).
  // Never mutates any row data, status, dispatch keys, voucher stock, or duplicate logic.
  const previewReplacedInfo = useMemo(() => {
    if (!previewOnly || isSilentBlocked) return null;
    const dataFormId = data.formId !== undefined && data.formId !== null ? String(data.formId).trim() : "";
    const dataId = data.id !== undefined && data.id !== null ? String(data.id).trim() : "";
    const matchedDbRecord =
      database && (dataFormId || dataId)
        ? database.find(r => {
            const rFormId = r.formId !== undefined && r.formId !== null ? String(r.formId).trim() : "";
            const rId = r.id !== undefined && r.id !== null ? String(r.id).trim() : "";
            return Boolean(
              (dataFormId && (rFormId === dataFormId || rId === dataFormId)) ||
              (dataId && (rId === dataId || rFormId === dataId))
            );
          })
        : undefined;
    const recordToInspect: CsvPermitRecord = matchedDbRecord || (data as unknown as CsvPermitRecord);
    const info = getReplacedRowInfo(
      recordToInspect,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      isRecordDispatched,
      isCancelled,
      emailTracking
    );
    if (!info || !info.replacedByPermit || !info.replacedById) return null;

    const live = info.replacedByPermit;
    const candidateCode = [
      live.replacementCode,
      live.voucherCode,
      live.voucherCodesText,
      live.prePaidCode,
      live.qrCode,
      live.serialNumber
    ]
      .map(v => String(v || "").trim())
      .find(v => {
        const up = v.toUpperCase();
        return Boolean(up && up !== "-" && up !== "CANCELLED" && up !== "BLOCKED" && up !== "PENDING");
      });

    if (!candidateCode) return null;

    const liveFromISO =
      getRequestedPermitDateISO(live) ||
      parseDateToISO(live.validFrom || live.dateRequired || "") ||
      "";
    const liveToISO = (() => {
      if (live.validTo) {
        const iso = parseDateToISO(live.validTo);
        if (iso) return iso;
      }
      if (live.dateExpiry) {
        const iso = parseDateToISO(live.dateExpiry);
        if (iso) return iso;
      }
      const rawDate = live.dateRequired || live.validFrom;
      if (rawDate) {
        const range = parseDateRange(String(rawDate));
        if (range?.endISO) return range.endISO;
      }
      return liveFromISO ? addDays(liveFromISO, 6) : "";
    })();

    return {
      replacedById: info.replacedById,
      voucherCode: candidateCode.toUpperCase(),
      validFrom: liveFromISO,
      validTo: liveToISO
    };
  }, [
    previewOnly,
    isSilentBlocked,
    data,
    database,
    vrmIndexMap,
    dispatchedKeysSet,
    unsentKeysSet,
    isRecordDispatched,
    isCancelled,
    emailTracking
  ]);

  const qrPayload = useMemo(() => {
    if (previewReplacedInfo?.voucherCode) {
      return previewReplacedInfo.voucherCode;
    }
    if ((data.qrOverride || "").trim()) {
      return (data.qrOverride || "").trim();
    }
    if (data.replacementCode && data.replacementCode !== "-" && data.replacementCode.toUpperCase() !== "CANCELLED") {
      return data.replacementCode.trim().toUpperCase();
    }
    if (activeVoucherCode && activeVoucherCode !== "-") {
      return activeVoucherCode;
    }
    return "";
  }, [previewReplacedInfo, data.qrOverride, data.replacementCode, activeVoucherCode]);

  const generateQrUrls = useCallback(async (payload: string): Promise<{ highRes: string; small: string }> => {
    if (!payload || payload === "-" || payload === "CANCELLED") {
      setQrUrl("");
      setQrUrlSmall("");
      return { highRes: "", small: "" };
    }
    try {
      const [highRes, small] = await Promise.all([
        QRCode.toDataURL(payload, {
          width: 600,
          margin: 1,
          errorCorrectionLevel: "H",
          color: { dark: "#111111", light: "#FFFFFF" }
        }),
        QRCode.toDataURL(payload, {
          width: EMAIL_QR_SIZE,
          margin: 1,
          errorCorrectionLevel: "M",
          color: { dark: "#111111", light: "#FFFFFF" }
        })
      ]);
      setQrUrl(highRes);
      setQrUrlSmall(small);
      return { highRes, small };
    } catch (err) {
      console.error("QR Code Generation Error:", err);
      return { highRes: "", small: "" };
    }
  }, []);

  // Gate expensive background generation:
  // When PermitCard is mounted inside the offscreen engine (#print-card-wrapper),
  // skip eager QR code generation on every record/database change.
  // Generation is performed on demand when print, send, copy, or beforeprint actions are triggered.
  useEffect(() => {
    const isHiddenEngine = isOffscreen || cardRef.current?.closest('.permit-card-engine') !== null;
    if (isHiddenEngine) {
      if (!qrPayload) {
        setQrUrl("");
        setQrUrlSmall("");
      }
      return;
    }

    if (!qrPayload) {
      setQrUrl("");
      setQrUrlSmall("");
      return;
    }

    generateQrUrls(qrPayload);
  }, [isOffscreen, qrPayload, generateQrUrls]);

  // Hook beforeprint to guarantee QR is generated if browser print dialog opens
  useEffect(() => {
    const handleBeforePrint = () => {
      if (qrPayload) {
        generateQrUrls(qrPayload);
      }
    };
    window.addEventListener("beforeprint", handleBeforePrint);
    return () => window.removeEventListener("beforeprint", handleBeforePrint);
  }, [qrPayload, generateQrUrls]);

  const generateHighResCanvas = (customData?: PermitData, customQrUrl?: string): Promise<HTMLCanvasElement> => {
    const activeData = customData || data;
    const activeQrUrl = customQrUrl || qrUrl;

    // Extract correct voucher code
    let activeVoucher = activeVoucherCode;
    if (customData) {
      const parsed = activeData.voucherCodesText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && line.length > 4 && /[A-Z0-9]{4,}/i.test(line));
      activeVoucher = parsed[0] || activeData.voucherCodesText || "";
    }

    return new Promise((resolve) => {
      const scale = 3;
      const width = 350 * scale;

      // Define logical layout measurements (all multiplied by scale at draw time)
      const topHeight = 48 * scale;
      const padding = 16 * scale;
      const spacing = 12 * scale;

      // Heights of components
      const plateHeight = 36 * scale;
      const qrBoxHeight = 186 * scale;
      const dateCardHeight = 42 * scale;
      const detailsBoxHeight = 92 * scale;
      const footerHeight = 32 * scale;

      // Compute total height
      const totalHeight = topHeight + padding + plateHeight + spacing + qrBoxHeight + spacing + dateCardHeight + (10 * scale) + detailsBoxHeight + (16 * scale) + footerHeight;

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = totalHeight;
      const ctx = canvas.getContext("2d")!;

      // Enable font anti-aliasing & nice scaling
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      // 1. Draw pure white background card with rounded corners
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(0, 0, width, totalHeight, 20 * scale);
      } else {
        ctx.rect(0, 0, width, totalHeight);
      }
      ctx.fill();

      // Clip subsequent drawings within the outer rounded rect
      ctx.save();
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(0, 0, width, totalHeight, 20 * scale);
      } else {
        ctx.rect(0, 0, width, totalHeight);
      }
      ctx.clip();

      // 2. Draw top header background (NHS Blue)
      ctx.fillStyle = "#005EB8";
      ctx.fillRect(0, 0, width, topHeight);

      // Draw title in header
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `bold ${9.5 * scale}px "Inter", Arial, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText((activeData.title || "Patient & Visitor Concessions").toUpperCase(), 16 * scale, topHeight / 2 - 5 * scale);

      // Draw Map Pin icon & Site subtitle
      const pinX = 16 * scale;
      const pinY = topHeight / 2 + 9 * scale;
      
      // Draw a small custom Map Pin icon
      ctx.fillStyle = "#EBF8FF";
      ctx.beginPath();
      ctx.arc(pinX + 3.5 * scale, pinY - 1.5 * scale, 1.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(pinX + 1.7 * scale, pinY - 1.5 * scale);
      ctx.lineTo(pinX + 3.5 * scale, pinY + 2.5 * scale);
      ctx.lineTo(pinX + 5.3 * scale, pinY - 1.5 * scale);
      ctx.fill();
      
      // Draw site name text next to map pin
      ctx.font = `bold ${7.5 * scale}px "Inter", Arial, sans-serif`;
      ctx.fillText(activeData.site || "NHS Whipps Cross Hospital", pinX + 8.5 * scale, pinY);

      // Draw authentic NHS logo badge on top right
      const nhsBadgeWidth = 26 * scale;
      const nhsBadgeHeight = 16 * scale;
      const nhsBadgeX = width - (16 * scale) - nhsBadgeWidth;
      const nhsBadgeY = (topHeight - nhsBadgeHeight) / 2;
      ctx.fillStyle = "#FFFFFF";
      if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(nhsBadgeX, nhsBadgeY, nhsBadgeWidth, nhsBadgeHeight, 3 * scale);
        ctx.fill();
      } else {
        ctx.fillRect(nhsBadgeX, nhsBadgeY, nhsBadgeWidth, nhsBadgeHeight);
      }
      ctx.fillStyle = "#005EB8";
      ctx.font = `black italic ${9 * scale}px "Inter", Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("NHS", nhsBadgeX + nhsBadgeWidth / 2, nhsBadgeY + nhsBadgeHeight / 2);

      ctx.restore(); // Remove header clipping

      // Define body/footer rendering function to defer until QR image is loaded (if present)
      const drawBodyAndFooter = () => {
        // 3. Draw Slate License Plate style display
        const plateY = topHeight + padding;
        const plateWidth = 200 * scale;
        const plateX = (width - plateWidth) / 2;

        ctx.fillStyle = "#0F172A"; // Slate-900
        ctx.strokeStyle = "#475569"; // Slate-600
        ctx.lineWidth = 1 * scale;
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(plateX, plateY, plateWidth, plateHeight, 5 * scale);
        } else {
          ctx.rect(plateX, plateY, plateWidth, plateHeight);
        }
        ctx.fill();
        ctx.stroke();

        // Blue UK strip on the left
        const stripWidth = 14 * scale;
        ctx.fillStyle = "#005EB8";
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(plateX, plateY, stripWidth, plateHeight, [5 * scale, 0, 0, 5 * scale]);
        } else {
          ctx.rect(plateX, plateY, stripWidth, plateHeight);
        }
        ctx.fill();

        // White "GB" text inside blue strip
        ctx.fillStyle = "#FFFFFF";
        ctx.font = `bold ${5.5 * scale}px "Inter", Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("GB", plateX + stripWidth / 2, plateY + plateHeight / 2);

        // License Plate Text (Standard UK plate text is black on yellow on back, but here in app it is premium white on dark)
        const vrmDisplay = activeData.vrm ? formatUKPlate(activeData.vrm).toUpperCase() : "-";
        ctx.fillStyle = "#FFFFFF";
        ctx.font = `900 ${15 * scale}px "JetBrains Mono", "Fira Code", Courier, monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(vrmDisplay, plateX + stripWidth + (plateWidth - stripWidth) / 2, plateY + plateHeight / 2);

        // 4. Draw QR Code Section Container (Centered rounded card box)
        const qrBoxY = plateY + plateHeight + 12 * scale;
        const qrBoxWidth = 210 * scale;
        const qrBoxX = (width - qrBoxWidth) / 2;

        ctx.fillStyle = "#F8FAFC"; // light slate grey bg-slate-50
        ctx.strokeStyle = "#F1F5F9"; // border-slate-100
        ctx.lineWidth = 1 * scale;
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(qrBoxX, qrBoxY, qrBoxWidth, qrBoxHeight, 12 * scale);
        } else {
          ctx.rect(qrBoxX, qrBoxY, qrBoxWidth, qrBoxHeight);
        }
        ctx.fill();
        ctx.stroke();

        // Draw QR Code Image inside the QR box
        const qrSize = 136 * scale;
        const qrX = qrBoxX + (qrBoxWidth - qrSize) / 2;
        const qrY = qrBoxY + 10 * scale;

        if (activeQrUrl && qrImageLoaded) {
          // Draw actual QR code with rounded/clean container
          ctx.fillStyle = "#FFFFFF";
          ctx.beginPath();
          if (ctx.roundRect) {
            ctx.roundRect(qrX, qrY, qrSize, qrSize, 6 * scale);
          } else {
            ctx.rect(qrX, qrY, qrSize, qrSize);
          }
          ctx.fill();
          
          ctx.drawImage(qrImage, qrX + 3 * scale, qrY + 3 * scale, qrSize - 6 * scale, qrSize - 6 * scale);
        } else {
          // Mock QR or empty state
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(qrX, qrY, qrSize, qrSize);
          ctx.strokeStyle = "#E2E8F0";
          ctx.lineWidth = 1 * scale;
          ctx.strokeRect(qrX, qrY, qrSize, qrSize);
          
          if (activeData.voucherCodesText === "-") {
            ctx.fillStyle = "#EF4444"; // red-500
            ctx.font = `bold ${8 * scale}px "Inter", Arial, sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("NO VOUCHER", qrX + qrSize / 2, qrY + qrSize / 2 - 6 * scale);
            ctx.font = `bold ${6 * scale}px "Inter", Arial, sans-serif`;
            ctx.fillStyle = "#94A3B8";
            ctx.fillText("Date Missing Code", qrX + qrSize / 2, qrY + qrSize / 2 + 6 * scale);
          } else {
            ctx.fillStyle = "#94A3B8";
            ctx.font = `bold ${8 * scale}px "Inter", Arial, sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("NO UNIQUE QR", qrX + qrSize / 2, qrY + qrSize / 2);
          }
        }

        // Voucher Code badge inside QR Code box
        const labelY = qrY + qrSize + 14 * scale;
        ctx.fillStyle = "#94A3B8"; // text-slate-400
        ctx.font = `bold ${7 * scale}px "Inter", Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("PRE-PAID PARKING CODE", qrBoxX + qrBoxWidth / 2, labelY);

        const codeY = qrY + qrSize + 26 * scale;
        ctx.fillStyle = "#10B981"; // emerald-500
        ctx.font = `bold ${10.5 * scale}px "JetBrains Mono", monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(activeVoucher || "-", qrBoxX + qrBoxWidth / 2, codeY);

        // 5. Draw Valid From & Expires side-by-side Cards
        const dateBoxY = qrBoxY + qrBoxHeight + 12 * scale;
        const dateCardWidth = (width - 32 * scale - 8 * scale) / 2;
        const leftCardX = 16 * scale;
        const rightCardX = 16 * scale + dateCardWidth + 8 * scale;

        const drawDateCard = (x: number, label: string, value: string) => {
          ctx.fillStyle = "#F8FAFC"; // bg-slate-50
          ctx.strokeStyle = "#E2E8F0"; // border-slate-200/60
          ctx.lineWidth = 0.75 * scale;
          ctx.beginPath();
          if (ctx.roundRect) {
            ctx.roundRect(x, dateBoxY, dateCardWidth, dateCardHeight, 6 * scale);
          } else {
            ctx.rect(x, dateBoxY, dateCardWidth, dateCardHeight);
          }
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = "#94A3B8"; // text-slate-400
          ctx.font = `bold ${7 * scale}px "Inter", Arial, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(label, x + dateCardWidth / 2, dateBoxY + 12 * scale);

          ctx.fillStyle = "#1E293B"; // slate-800
          ctx.font = `bold ${9 * scale}px "JetBrains Mono", monospace`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(value, x + dateCardWidth / 2, dateBoxY + 28 * scale);
        };

        const fromVal = activeData.validFrom ? formatDate(activeData.validFrom) : "-";
        const toVal = activeData.validTo ? formatDate(activeData.validTo) : "-";
        drawDateCard(leftCardX, "VALID FROM", fromVal);
        drawDateCard(rightCardX, "EXPIRES", toVal);

        // 6. Draw Details Inset Box (Driver Details Container)
        const detailsBoxY = dateBoxY + dateCardHeight + 10 * scale;
        const detailsBoxWidth = width - 32 * scale;
        const detailsBoxX = 16 * scale;

        ctx.fillStyle = "rgba(248, 250, 252, 0.5)"; // bg-slate-50/50
        ctx.strokeStyle = "#E2E8F0"; // border-slate-200/80
        ctx.lineWidth = 0.75 * scale;
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(detailsBoxX, detailsBoxY, detailsBoxWidth, detailsBoxHeight, 8 * scale);
        } else {
          ctx.rect(detailsBoxX, detailsBoxY, detailsBoxWidth, detailsBoxHeight);
        }
        ctx.fill();
        ctx.stroke();

        // Driver details rows inside
        const detailsRows = [
          { label: "DRIVER NAME", value: activeData.name && activeData.name !== "-" ? toTitleCase(activeData.name) : "-", icon: "driver" },
          { label: "DEPARTMENT", value: activeData.ward && activeData.ward !== "-" ? toTitleCase(activeData.ward) : "-", icon: "ward" },
          { label: "PHONE", value: activeData.phone || "-", icon: "phone" },
          { label: "EMAIL", value: activeData.email && activeData.email !== "-" ? activeData.email.toLowerCase() : "-", icon: "email" }
        ];

        const innerRowHeight = 20 * scale;
        const startY = detailsBoxY + 6 * scale;

        detailsRows.forEach((row, index) => {
          const rowCenterY = startY + (index * innerRowHeight) + (innerRowHeight / 2);
          const rowIconX = detailsBoxX + 12 * scale;
          const labelX = rowIconX + 14 * scale;

          // Draw Divider line between rows
          if (index > 0) {
            ctx.strokeStyle = "rgba(226, 232, 240, 0.5)";
            ctx.lineWidth = 0.5 * scale;
            ctx.beginPath();
            ctx.moveTo(detailsBoxX + 10 * scale, startY + index * innerRowHeight);
            ctx.lineTo(detailsBoxX + detailsBoxWidth - 10 * scale, startY + index * innerRowHeight);
            ctx.stroke();
          }

          // Draw Icon
          ctx.fillStyle = "#005EB8"; // NHS Blue for icons
          ctx.strokeStyle = "#005EB8";
          ctx.lineWidth = 1 * scale;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";

          if (row.icon === "driver") {
            // User icon
            ctx.beginPath();
            ctx.arc(rowIconX, rowCenterY - 2 * scale, 2.2 * scale, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(rowIconX, rowCenterY + 4 * scale, 4 * scale, Math.PI, Math.PI * 2);
            ctx.stroke();
          } else if (row.icon === "ward") {
            // Layers icon (overlapping diamonds)
            ctx.beginPath();
            ctx.moveTo(rowIconX, rowCenterY - 3 * scale);
            ctx.lineTo(rowIconX + 3.5 * scale, rowCenterY - 1 * scale);
            ctx.lineTo(rowIconX, rowCenterY + 1 * scale);
            ctx.lineTo(rowIconX - 3.5 * scale, rowCenterY - 1 * scale);
            ctx.closePath();
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(rowIconX - 3.5 * scale, rowCenterY + 1.5 * scale);
            ctx.lineTo(rowIconX, rowCenterY + 3.5 * scale);
            ctx.lineTo(rowIconX + 3.5 * scale, rowCenterY + 1.5 * scale);
            ctx.stroke();
          } else if (row.icon === "phone") {
            // Phone icon
            ctx.fillStyle = "transparent";
            ctx.beginPath();
            if (ctx.roundRect) {
              ctx.roundRect(rowIconX - 2.2 * scale, rowCenterY - 4.5 * scale, 4.4 * scale, 9 * scale, 1 * scale);
            } else {
              ctx.rect(rowIconX - 2.2 * scale, rowCenterY - 4.5 * scale, 4.4 * scale, 9 * scale);
            }
            ctx.stroke();
            // Screen line
            ctx.beginPath();
            ctx.moveTo(rowIconX - 2.2 * scale, rowCenterY + 2 * scale);
            ctx.lineTo(rowIconX + 2.2 * scale, rowCenterY + 2 * scale);
            ctx.stroke();
            // Home button
            ctx.fillStyle = "#005EB8";
            ctx.beginPath();
            ctx.arc(rowIconX, rowCenterY + 3.2 * scale, 0.4 * scale, 0, Math.PI * 2);
            ctx.fill();
          } else if (row.icon === "email") {
            // Envelope icon
            ctx.beginPath();
            ctx.rect(rowIconX - 4 * scale, rowCenterY - 2.8 * scale, 8 * scale, 5.6 * scale);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(rowIconX - 4 * scale, rowCenterY - 2.8 * scale);
            ctx.lineTo(rowIconX, rowCenterY + 0.2 * scale);
            ctx.lineTo(rowIconX + 4 * scale, rowCenterY - 2.8 * scale);
            ctx.stroke();
          }

          // Row Label
          ctx.fillStyle = "#94A3B8"; // text-slate-400
          ctx.font = `bold ${7 * scale}px "Inter", Arial, sans-serif`;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(row.label, labelX, rowCenterY);

          // Row Value
          ctx.fillStyle = "#1E293B"; // text-slate-800
          ctx.font = `bold ${8.5 * scale}px "Inter", Arial, sans-serif`;
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          // If value is email, make sure it is truncated nicely if too long
          let valStr = row.value;
          if (row.icon === "email" && valStr.length > 28) {
            valStr = valStr.substring(0, 25) + "...";
          }
          ctx.fillText(valStr, detailsBoxX + detailsBoxWidth - 10 * scale, rowCenterY);
        });

        // 7. Draw Footer Background & Border
        ctx.fillStyle = "#F8FAFC"; // light slate grey bg-slate-50
        ctx.fillRect(0, totalHeight - footerHeight, width, footerHeight);

        ctx.strokeStyle = "#E2E8F0";
        ctx.lineWidth = 0.75 * scale;
        ctx.beginPath();
        ctx.moveTo(0, totalHeight - footerHeight);
        ctx.lineTo(width, totalHeight - footerHeight);
        ctx.stroke();

        // Footer clock icon + text
        const footerCenterY = totalHeight - (footerHeight / 2);
        const footerTextX = width / 2;

        // Draw small clock icon in footer
        const clockX = 16 * scale;
        ctx.strokeStyle = "#3B82F6"; // blue-500
        ctx.lineWidth = 1 * scale;
        ctx.beginPath();
        ctx.arc(clockX, footerCenterY, 3.5 * scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(clockX, footerCenterY - 1.8 * scale);
        ctx.lineTo(clockX, footerCenterY);
        ctx.lineTo(clockX + 1.4 * scale, footerCenterY + 0.7 * scale);
        ctx.stroke();

        const selectedSiteClean = activeData.site ? activeData.site.replace(/^NHS\s+/i, "") : "-";
        ctx.fillStyle = "#94A3B8"; // text-slate-400
        ctx.font = `bold ${6.8 * scale}px "Inter", Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          `NHS ${selectedSiteClean.toUpperCase()} PARKING VALIDATION CARD`,
          footerTextX,
          footerCenterY
        );

        resolve(canvas);
      };

      // Handle QR Image loading
      let qrImageLoaded = false;
      const qrImage = new Image();

      if (activeQrUrl) {
        qrImage.onload = () => {
          qrImageLoaded = true;
          drawBodyAndFooter();
        };
        qrImage.onerror = () => {
          qrImageLoaded = false;
          drawBodyAndFooter();
        };
        qrImage.src = activeQrUrl;
      } else {
        drawBodyAndFooter();
      }
    });
  };

  const getDownloadFilename = (target: "qr" | "card", customData?: PermitData, customVoucher?: string) => {
    const activeData = customData || data;
    const activeVoucher = customVoucher || activeVoucherCode;
    const driverNameSlug = activeData.name 
      ? activeData.name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") 
      : "";
    
    if (target === "qr") {
      return driverNameSlug ? `${driverNameSlug}-qr.png` : `parking-qr-${activeVoucher || "code"}.png`;
    }

    if (driverNameSlug) {
      const titleLower = (activeData.title || "").toLowerCase();
      const isConcession = titleLower.includes("concess") || titleLower.includes("voucher") || titleLower.includes("concession");
      const suffix = isConcession ? "concession" : "permit";
      return `${driverNameSlug}-${suffix}.png`;
    }
    
    return `${(activeData.title || "parking-permit").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")}.png`;
  };

  const handleDownload = async (target?: "qr" | "card") => {
    const finalTarget = target || copyTarget;
    try {
      setDownloadStatus("idle");
      let dataUrl = "";
      if (finalTarget === "qr") {
        dataUrl = qrUrlSmall;
      } else {
        const canvas = await generateHighResCanvas();
        dataUrl = canvas.toDataURL("image/png");
      }

      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = getDownloadFilename(finalTarget);
      link.click();
      
      setDownloadStatus("success");
      setTimeout(() => setDownloadStatus("idle"), 2000);
    } catch (e) {
      console.error("Download failed:", e);
    }
  };

  const handleCopy = async (target?: "qr" | "card") => {
    const finalTarget = target || copyTarget;
    try {
      setCopyStatus("idle");
      window.focus();
      
      if (finalTarget === "qr") {
        if (isCancelled) {
          showToast("QR code copying is disabled for cancelled permits.", "warning");
          return;
        }
        if (!qrUrlSmall) {
          setCopyStatus("error");
          return;
        }
        const blob = dataURLtoBlob(qrUrlSmall);
        await navigator.clipboard.write([
          new ClipboardItem({ "image/png": blob })
        ]);
        setCopyStatus("success");
        setTimeout(() => setCopyStatus("idle"), 2000);
      } else {
        const canvas = await generateHighResCanvas();
        canvas.toBlob(async (blob) => {
          if (!blob) {
            setCopyStatus("error");
            return;
          }
          try {
            await navigator.clipboard.write([
              new ClipboardItem({ "image/png": blob })
            ]);
            setCopyStatus("success");
            setTimeout(() => setCopyStatus("idle"), 2000);
          } catch (e) {
            console.error("Clipboard copy error:", e);
            setCopyStatus("error");
            setTimeout(() => setCopyStatus("idle"), 3000);
          }
        }, "image/png");
      }
    } catch (e) {
      setCopyStatus("error");
      setTimeout(() => setCopyStatus("idle"), 3000);
    }
  };

  const handleCopyOutlookQr = async () => {
    if (!outlookQrDataUrl) {
      setOutlookCopyStatus("error");
      showToast("No QR image is available to copy for this email.");
      return;
    }
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.write !== "function" || typeof ClipboardItem === "undefined") {
        throw new Error("This browser does not support copying images to the clipboard.");
      }
      // A direct Blob write from this button click gets a fresh user-activation window.
      const imageBlob = dataURLtoBlob(outlookQrDataUrl);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": imageBlob })]);
      setOutlookCopyStatus("success");
      showToast("QR image copied. Return to Outlook and press Ctrl+V in the message body.");
    } catch (err) {
      console.error("Manual Outlook QR image copy failed:", err);
      setOutlookCopyStatus("error");
      showToast("The QR image could not be copied. Use Download QR and insert it into Outlook instead.");
    }
  };

  const handleDownloadOutlookQr = () => {
    if (!outlookQrDataUrl) {
      showToast("No QR image is available to download.");
      return;
    }
    const link = document.createElement("a");
    link.href = outlookQrDataUrl;
    link.download = getDownloadFilename("qr");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handlePrint = async () => {
    if (qrPayload && !qrUrl) {
      await generateQrUrls(qrPayload);
    }
    window.print();
  };

  // Derive active record directly from currentCardIndex
  const currentRecord = useMemo(() => {
    if (activeIndex !== -1 && matchingPermits[activeIndex]) return matchingPermits[activeIndex];
    return null;
  }, [activeIndex, matchingPermits]);

  // Previous Match Button Handler with pure array index math
  const handlePrevMatch = () => {
    if (matchingPermits.length === 0) return;
    const prevIndex = (currentCardIndex - 1 + matchingPermits.length) % matchingPermits.length;
    setCurrentCardIndex(prevIndex);
    const prevRecord = matchingPermits[prevIndex];
    if (prevRecord) {
      // Navigate to previous record only
      onSelectRecord?.(prevRecord);
    }
  };

  // Next Match Button Handler with pure array index math
  const handleNextMatch = () => {
    if (matchingPermits.length === 0) return;
    const nextIndex = (currentCardIndex + 1) % matchingPermits.length;
    setCurrentCardIndex(nextIndex);
    const nextRecord = matchingPermits[nextIndex];
    if (nextRecord) {
      // Navigate to next record only
      onSelectRecord?.(nextRecord);
    }
  };

  const handleBatchDownloadQrs = async () => {
    if (matchingPermits.length === 0) return;
    setBatchDownloadProgress(0);
    setBatchDownloadType("qr");
    
    try {
      for (let i = 0; i < matchingPermits.length; i++) {
        const record = matchingPermits[i];
        const payload = record.voucherCode || "-";
        
        const dataUrl = await QRCode.toDataURL(payload, { 
          width: 500, 
          margin: 1,
          color: {
            dark: "#000000",
            light: "#FFFFFF"
          }
        });
        
        const link = document.createElement("a");
        link.href = dataUrl;
        const driverNameClean = (record.driverName || "Driver").toUpperCase().replace(/[^A-Z0-9]/g, "_");
        const vrmClean = (record.vrm || "UNKNOWN").toUpperCase().replace(/[^A-Z0-9]/g, "");
        link.download = `QR_${vrmClean}_${driverNameClean}.png`;
        
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        
        setBatchDownloadProgress(Math.round(((i + 1) / matchingPermits.length) * 100));
        
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    } catch (err) {
      console.error("Batch download failed:", err);
    } finally {
      setTimeout(() => {
        setBatchDownloadProgress(null);
        setBatchDownloadType(null);
      }, 1500);
    }
  };

  const handleBatchDownloadCards = async () => {
    if (matchingPermits.length === 0) return;
    setBatchDownloadProgress(0);
    setBatchDownloadType("card");
    
    try {
      for (let i = 0; i < matchingPermits.length; i++) {
        const record = matchingPermits[i];
        const payload = record.voucherCode || "-";
        
        const qrDataUrl = await QRCode.toDataURL(payload, { 
          width: 600, 
          margin: 1,
          errorCorrectionLevel: "H",
          color: {
            dark: "#111111",
            light: "#FFFFFF"
          }
        });
        
        const permitData: PermitData = {
          title: record.permitType || data.title,
          site: record.site || data.site,
          name: record.driverName || "",
          phone: record.phone || "",
          vrm: record.vrm || "",
          validFrom: record.validFrom || "",
          validTo: record.validTo || "",
          ward: record.ward || "",
          email: record.email || "",
          voucherCodesText: payload,
          qrOverride: ""
        };

        const canvas = await generateHighResCanvas(permitData, qrDataUrl);
        const cardDataUrl = canvas.toDataURL("image/png");
        
        const link = document.createElement("a");
        link.href = cardDataUrl;
        link.download = getDownloadFilename("card", permitData, payload);
        
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        
        setBatchDownloadProgress(Math.round(((i + 1) / matchingPermits.length) * 100));
        
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    } catch (err) {
      console.error("Batch download cards failed:", err);
    } finally {
      setTimeout(() => {
        setBatchDownloadProgress(null);
        setBatchDownloadType(null);
      }, 1500);
    }
  };

  // ============================================
  // EMAIL TEMPLATE - Fixed
  // - No asterisks
  // - Yellow highlight only on dates
  // - Red text for non-refundable
  // - Blue clickable email link
  // ============================================
  const handleSendWithOutlook = async (targetRecordArg?: CsvPermitRecord | any, options?: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; skipAutoNoEmail?: boolean; recipientOverride?: RecipientOverride }) => {
    setOutlookQrDataUrl("");
    setOutlookCopyStatus("idle");
    let qrImageCopied = false;

    // Sanitize targetRecord: ensure it's not a React SyntheticEvent or other non-record object
    const isRealRecord = (r: any): r is CsvPermitRecord => {
      return Boolean(r && typeof r === 'object' && !('nativeEvent' in r) && !('isTrusted' in r) && !('preventDefault' in r) && (r.vrm || r.formId || r.id || r.driverName || r.email));
    };
    const targetRecord = isRealRecord(targetRecordArg) ? targetRecordArg : undefined;

    // 1. Identify the target record context strictly first
    const targetRec = targetRecord || (activeIndex !== -1 && matchingPermits[activeIndex] ? matchingPermits[activeIndex] : null) || (database && data.formId ? database.find(r => r.formId === data.formId || r.id === data.formId) : null) || {
      id: data.id,
      formId: data.formId,
      vrm: data.vrm,
      driverName: data.name,
      dateRequired: data.dateRequired || data.validFrom || data.todayDate,
      email: data.email,
      ward: data.ward,
      site: data.site,
      validFrom: data.validFrom,
      validTo: data.validTo,
      todayDate: data.todayDate,
      isCancelled: data.isCancelled,
      status: data.status,
      voucherCode: data.voucherCode,
      voucherCodesText: data.voucherCodesText,
      prePaidCode: data.prePaidCode,
      cancellationReason: data.cancellationReason,
    };
    if (targetRec && !targetRec.cancellationReason && data.cancellationReason) {
      targetRec.cancellationReason = data.cancellationReason;
    }

    const targetVrm = (targetRec.vrm || (targetRecord ? "" : data.vrm) || "").toUpperCase().trim();
    const targetDriverName = (targetRec.driverName || targetRec.name || (targetRecord ? "" : data.name) || "").trim();
    const targetEmail = (targetRec.email || targetRec.driverEmail || (targetRecord ? "" : data.email) || "").toLowerCase().trim();
    const targetWard = (targetRec.ward || (targetRecord ? "" : data.ward) || "").trim();
    const targetSite = (targetRec.site || targetRec.hospital || (targetRecord ? "" : data.site) || "").trim();
    const targetValidFrom = (!targetRecord
      ? (data.validFrom || data.dateRequired || targetRec.validFrom || targetRec.dateRequired || "")
      : (targetRec.validFrom || targetRec.dateRequired || "")) || "";
    const targetValidTo = (!targetRecord
      ? (data.validTo || targetRec.validTo || (targetValidFrom ? addDays(targetValidFrom, 6) : ""))
      : (targetRec.validTo || (targetValidFrom ? addDays(targetValidFrom, 6) : ""))) || "";
    const targetTodayDate = targetRec.todayDate || (targetRecord ? "" : data.todayDate) || getTodayISO();
    if (!targetRec.todayDate) {
      targetRec.todayDate = targetTodayDate;
    }
    const targetDateRequired = targetRec.dateRequired || targetRec.validFrom || (targetRecord ? "" : data.dateRequired) || "";
    
    // CANCELLED records are intentionally allowed through to the email composer.
    // targetIsCancelled below selects the existing cancellation-email template
    // and suppresses QR generation for these records.
    const targetToCheck = {
      ...targetRec,
      todayDate: targetTodayDate,
      voucherCode: targetRec.voucherCode === "CANCELLED" ? "CANCELLED" : "-",
      voucherCodesText: targetRec.voucherCodesText === "CANCELLED" ? "CANCELLED" : "-",
      prePaidCode: targetRec.prePaidCode === "CANCELLED" ? "CANCELLED" : "-",
    };

    const targetRefSubDate = targetRec.submissionDate || (targetRec as any).completionTime || (targetRec as any).startTime || (targetRec as any).createdAt || targetTodayDate;
    const isTargetOutsideWindow =
      dispatchHistoryLoaded !== false &&
      !isRecordDispatchedForBackdate(targetRec, backdateCheckOptions) &&
      isDateRequiredOutsideValidWindow(targetRec.validFrom || targetRec.dateRequired, targetRefSubDate);

    const targetIsCancelled = Boolean(
      (targetRecord ? isRecordCancelled(targetRec, targetRefSubDate, database, backdateCheckOptions) : isCancelled) ||
      isRecordCancelled(targetRec, targetRefSubDate, database, backdateCheckOptions) ||
      isTargetOutsideWindow ||
      targetRec.isCancelled === true ||
      (typeof targetRec.status === 'string' && targetRec.status.toLowerCase().includes('cancel')) ||
      targetRec.voucherCode === 'CANCELLED' ||
      targetRec.voucherCodesText === 'CANCELLED' ||
      targetRec.prePaidCode === 'CANCELLED' ||
      (typeof targetRec.voucherCode === 'string' && targetRec.voucherCode.toUpperCase() === 'CANCELLED') ||
      (typeof targetRec.voucherCodesText === 'string' && targetRec.voucherCodesText.toUpperCase() === 'CANCELLED') ||
      (typeof targetRec.prePaidCode === 'string' && targetRec.prePaidCode.toUpperCase() === 'CANCELLED') ||
      (!targetRecord && isCancelled)
    );
    const targetPayloadCode = (!targetRecord
      ? ((data.qrOverride || "").trim() || data.replacementCode || currentSelectedCode || activeVoucherCode || targetRec.replacementCode || targetRec.voucherCode || targetRec.voucherCodesText || targetRec.prePaidCode || "")
      : (targetRec.replacementCode || targetRec.voucherCode || targetRec.voucherCodesText || targetRec.prePaidCode || "")
    ).trim().toUpperCase();

    const replacedInfo = getReplacedRowInfo(
      targetRec,
      vrmIndexMap,
      dispatchedKeysSet,
      unsentKeysSet,
      isRecordDispatched,
      targetIsCancelled,
      emailTracking
    );
    if (replacedInfo) {
      const blockedMsg = getReplacedRowBlockedMessage(replacedInfo);
      options?.clipboardSession?.rejectBlob(new Error(blockedMsg));
      if (!targetRecord) {
        setQrUrl("");
        setQrUrlSmall("");
      }
      showToast(blockedMsg);
      return false;
    }

    const isInternalReplacementSend = Boolean(options?.skipDispatch && options?.isReplacement);
    let effectiveRecipientOverride = options?.recipientOverride;
    if (!targetIsCancelled && !isInternalReplacementSend && !effectiveRecipientOverride) {
      const isReplacementAttempt = Boolean(options?.isReplacement || targetRec.replacementCode || (!targetRecord && data.replacementCode));
      const recipientCandidate = findNewestReplacedRecipientForLiveRow(
        targetRec,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        isRecordDispatched,
        emailTracking,
        isReplacementAttempt ? new Date().toISOString() : undefined
      );
      if (recipientCandidate) {
        if (recipientCandidate.differs) {
          options?.clipboardSession?.rejectBlob(new Error("Awaiting recipient confirmation"));
          setRecipientChoiceModal({
            candidate: recipientCandidate,
            targetRecordArg: targetRecord,
            options,
            directOutlook: true
          });
          return false;
        }
        effectiveRecipientOverride = {
          driverName: recipientCandidate.resolvedReplacedName,
          email: recipientCandidate.resolvedReplacedEmail
        };
      }
    }

    const emailDriverName = (effectiveRecipientOverride?.driverName ?? targetDriverName).trim();
    const emailRecipient = (effectiveRecipientOverride?.email ?? targetEmail).toLowerCase().trim();

    // 2. Consume pre-initiated clipboard session (or initiate synchronously if invoked directly) ONLY if permit is NOT cancelled!
    // If cancelled, reject any upstream session, skip navigator.clipboard.write(), and clear clipboard text.
    let resolveQrBlob: ((blob: Blob) => void) | undefined;
    let rejectQrBlob: ((err: unknown) => void) | undefined;
    let clipboardWritePromise: Promise<void> | null = null;
    if (!targetIsCancelled) {
      const session = options?.clipboardSession ?? startQrClipboardWrite();
      resolveQrBlob = session.resolveBlob;
      rejectQrBlob = session.rejectBlob;
      clipboardWritePromise = session.writePromise;
    } else {
      options?.clipboardSession?.rejectBlob(new Error("Permit is cancelled"));
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          navigator.clipboard.writeText("").catch(() => {});
        } catch {
          // safe ignore
        }
      }
    }

    // 3. Silent block check
    const silentBlocked = await isVrmSilentBlocked(targetVrm || "");
    if (silentBlocked) {
      rejectQrBlob?.(new Error("VRM silently blocked"));
      if (!targetRecord) {
        setQrUrl("");
        setQrUrlSmall("");
      }
      showToast("Unable to generate a QR code for this vehicle — please contact the parking admin team.");
      return false;
    }

    // 4. Generate email content
    let subject = "";
    let mailBody = "";
    let htmlText = "";

    const params = {
      vrm: targetVrm,
      driverName: emailDriverName,
      duration: "7 days",
      validFrom: targetValidFrom,
      validTo: targetValidTo,
      todayDate: targetTodayDate,
      dateRequired: targetDateRequired,
    };

    const wasTargetAlreadyDispatched = Boolean(
      (targetRecord ? checkIsRecordDispatched(targetRecord, targetVrm, targetDriverName, targetDateRequired, dispatchedKeys, unsentKeys) : isCurrentDispatched) ||
      checkIsRecordDispatched(targetRec, targetVrm, targetDriverName, targetDateRequired, dispatchedKeys, unsentKeys) ||
      targetRec.isDispatched === true ||
      targetRec.status === "SENT" ||
      (targetRecord && (targetRecord.isDispatched === true || targetRecord.status === "SENT"))
    );
    const isTargetReplacement = Boolean(
      options?.isReplacement ||
      targetRec.replacementCode ||
      (!targetRecord && data.replacementCode)
    );

    if (targetIsCancelled) {
      const details = resolveCancellationDetails(targetRec, database || [], targetRefSubDate, backdateCheckOptions);
      const cancelContent = getCancellationEmailContent({
        vrm: targetVrm,
        driverName: targetDriverName,
        validFrom: targetValidFrom,
        todayDate: targetRefSubDate,
        submissionDate: targetRefSubDate,
        dateRequired: targetDateRequired,
        reason: details.reason,
        cancellationReason: targetRec.cancellationReason,
        currentExpiryDate: details.currentExpiryDate,
        earliestRenewalDate: details.earliestRenewalDate,
        activePermitExpiry: details.currentExpiryDate,
        reapplyDate: details.earliestRenewalDate,
      });
      subject = cancelContent.subject;
      mailBody = cancelContent.plainText;
      htmlText = cancelContent.htmlText;
    } else {
      // Replacement email is permitted only when an explicit replacement
      // code was assigned through Choose a code or EDIT.
      const effectiveTemplate = isTargetReplacement ? "replacement" : "new";
      const content = (effectiveTemplate === "replacement") ? getReplacementEmailContent(params) : getSendEmailContent(params);
      subject = content.subject;
      mailBody = content.plainText;
      htmlText = content.htmlText;
    }

    (window as unknown as { __styledEmailBody?: string }).__styledEmailBody = htmlText;

    // 5. Update dispatched status in database and local UI state strictly for THIS target record
    let dispatchResult = true;
    if (!options?.skipDispatch) {
      try {
        dispatchResult = (await markAsDispatched?.(targetVrm, emailRecipient, targetRec)) !== false;
      } catch (err) {
        console.error("Dispatch mutation error:", err);
        rejectQrBlob?.(err);
        showToast("Dispatch failed: Error updating status.", "error");
        return false;
      }

      if (dispatchResult === false) {
        console.warn("Dispatch mutation failed or was rolled back due to database write error.");
        rejectQrBlob?.(new Error("Dispatch mutation failed"));
        showToast("Database write error: Failed to update status.", "error");
        return false;
      }
    }

    if (targetIsCancelled) {
      setShowOutlookGuide(false);
    }
    const targetRecordKeyStr = getRecordPrimaryKey(targetRec) || targetVrm;
    if (targetPayloadCode && targetPayloadCode !== "-" && targetPayloadCode !== "CANCELLED") {
      setLastDispatchedCodeMap(prev => ({ ...prev, [targetRecordKeyStr]: targetPayloadCode }));
    }

    // 6. Build compose link based on client type selection
    const formattedMailBody = mailBody.replace(/\r?\n/g, "\r\n");
    const sendRecipient = emailRecipient || (targetRecord ? "" : recipientEmail) || "recipient@nhs.net";
    let url = "";
    if (outlookClientType === "web") {
      url = `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(sendRecipient)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedMailBody)}`;
    } else if (outlookClientType === "live") {
      url = `https://outlook.live.com/owa/?path=/mail/action/compose&to=${encodeURIComponent(sendRecipient)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedMailBody)}`;
    } else {
      url = `mailto:${encodeURIComponent(sendRecipient)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedMailBody)}`;
    }

    // 7. Generate QR code data URL on demand if not cancelled
    let activeQrDataUrl = (!targetRecord && (qrUrlSmall || qrUrl)) || "";
    if (!targetIsCancelled) {
      const payload = targetPayloadCode;
      if (payload && payload !== "-" && payload !== "CANCELLED") {
        try {
          activeQrDataUrl = await QRCode.toDataURL(payload, {
            width: EMAIL_QR_SIZE,
            margin: 1,
            errorCorrectionLevel: "M",
            color: { dark: "#111111", light: "#FFFFFF" }
          });
          if (!targetRecord) {
            setQrUrl(activeQrDataUrl);
            setQrUrlSmall(activeQrDataUrl);
          }
        } catch (err) {
          console.error("QR Code Generation Error in Send:", err);
        }
      }

      if (activeQrDataUrl) {
        setOutlookQrDataUrl(activeQrDataUrl);
      }
      if (!targetIsCancelled && activeQrDataUrl && resolveQrBlob) {
        try {
          resolveQrBlob(dataURLtoBlob(activeQrDataUrl));
        } catch (err) {
          rejectQrBlob?.(err);
        }
      } else if (!targetIsCancelled && resolveQrBlob) {
        rejectQrBlob?.(new Error("No QR code available to copy"));
      }

      if (clipboardWritePromise) {
        try {
          window.focus();
          await clipboardWritePromise;
          qrImageCopied = true;
          setOutlookCopyStatus("success");
          setCopyStatus("success");
          setTimeout(() => setCopyStatus("idle"), 2000);
        } catch (err) {
          console.warn("Clipboard copy QR code error:", err);
          setOutlookCopyStatus("error");
        }
      } else {
        setOutlookCopyStatus("error");
      }

      if (!qrImageCopied) {
        setShowOutlookGuide(true);
      } else {
        setShowOutlookGuide(false);
      }
    }

    // 8. Automatically open Outlook / email composer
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
      console.warn("Could not auto-open Outlook link:", err);
    }

    const recipientDisplay = targetDriverName || targetVrm || "permit";
    if (targetIsCancelled) {
      showToast(`Outlook opened for ${recipientDisplay} — cancellation notice prepared.`, "info");
    } else if (qrImageCopied) {
      showToast(`QR image copied. Outlook opened for ${recipientDisplay} — paste (Ctrl+V) into the email body.`, "success");
    } else {
      showToast(`Outlook opened for ${recipientDisplay}, but the QR image was not copied. Return to ParkPass and use Copy QR image.`, "warning");
    }

    // 9. Auto-progression: only when initiated from the card interface
    if (!targetRecord) {
      let nextUnsentRecord: CsvPermitRecord | null = null;
      if (matchingPermits.length > 0 && activeIndex !== -1) {
        for (let i = activeIndex + 1; i < matchingPermits.length; i++) {
          if (!isRecordDispatched(matchingPermits[i])) {
            nextUnsentRecord = matchingPermits[i];
            break;
          }
        }
        if (!nextUnsentRecord) {
          for (let i = 0; i < activeIndex; i++) {
            if (!isRecordDispatched(matchingPermits[i])) {
              nextUnsentRecord = matchingPermits[i];
              break;
            }
          }
        }
      }
      if (nextUnsentRecord) {
        onSelectRecord?.(nextUnsentRecord);
      }
    }

    if (!options?.skipAutoNoEmail && !options?.skipDispatch && !targetIsCancelled && !isTargetReplacement && onSaveRecord) {
      const autoDuplicates = findAutoNoEmailDuplicatesForSentPermit(
        targetRec,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        isRecordDispatched,
        Date.now(),
        wasTargetAlreadyDispatched
      );
      for (const dup of autoDuplicates) {
        try {
          await onSaveRecord({
            ...dup,
            noEmailResolvedAt: new Date().toISOString()
          });
        } catch (err: any) {
          console.error("Failed to auto-apply Cancel – no email to duplicate:", err);
          showToast(`Email sent, but failed to auto-mark duplicate #${dup.formId || dup.id || dup.vrm} as Cancel – no email: ${err?.message || "save failed"}`, "warning");
        }
      }
    }

    return true;
  };

  const sendOne = async (record?: CsvPermitRecord, options?: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; skipAutoNoEmail?: boolean; recipientOverride?: RecipientOverride }) => {
    if (record) {
      onSelectRecord?.(record);
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }
    return handleSendClick(record, options);
  };

  const bulkEmail = async (records?: CsvPermitRecord[]) => {
    const isExcludedReapplied = (r: CsvPermitRecord) => {
      if (r.noEmailResolvedAt && String(r.noEmailResolvedAt).trim() !== "") return true;
      const recCancelled = recordCancellationStatus.has(r) ? recordCancellationStatus.get(r)! : false;
      if (getCancelledNoEmailResolution(r, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, isRecordDispatched, recCancelled, emailTracking)) {
        return true;
      }
      if (recCancelled && !isRecordDispatched(r) && findEarlierUnsentPermit(r, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, isRecordDispatched)) {
        return true;
      }
      return false;
    };

    const targets = (records && records.length > 0
      ? records
      : matchingPermits.filter(r => !isRecordDispatched(r) && !isVrmSilentBlocked(r.vrm))
    ).filter(r => !isExcludedReapplied(r));

    if (targets.length === 0) {
      showToast("No unsent records to dispatch.");
      return;
    }

    showToast(`Initiating email dispatch for ${targets.length} record(s)...`);
    for (const record of targets) {
      onSelectRecord?.(record);
      await new Promise(resolve => setTimeout(resolve, 400));
      await handleSendClick(record);
      await new Promise(resolve => setTimeout(resolve, 600));
    }
  };

  // Keyboard shortcuts listener: Enter/Space to dispatch, Left/Right arrows to navigate
  useEffect(() => {
    if (isOffscreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (showPendingModal || showUnsendConfirm || recipientChoiceModal || replacedPopupInfo) {
        return;
      }
      const activeElem = document.activeElement;
      if (
        activeElem &&
        (activeElem.tagName === 'INPUT' ||
         activeElem.tagName === 'TEXTAREA' ||
         activeElem.tagName === 'SELECT' ||
         (activeElem as HTMLElement).isContentEditable)
      ) {
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (matchingPermits.length > 0 && activeIndex > 0) {
          onSelectRecord?.(matchingPermits[activeIndex - 1]);
        } else if (matchingPermits.length > 0) {
          onSelectRecord?.(matchingPermits[matchingPermits.length - 1]);
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (matchingPermits.length > 0 && activeIndex < matchingPermits.length - 1) {
          onSelectRecord?.(matchingPermits[activeIndex + 1]);
        } else if (matchingPermits.length > 0) {
          onSelectRecord?.(matchingPermits[0]);
        }
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if ((qrUrlSmall || isCancelled) && !isCurrentDispatched) {
          handleSendWithOutlook();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOffscreen, showPendingModal, showUnsendConfirm, recipientChoiceModal, replacedPopupInfo, matchingPermits, activeIndex, qrUrlSmall, isCurrentDispatched, onSelectRecord, handleSendWithOutlook]);

  useImperativeHandle(ref, () => ({
    send: (record?: CsvPermitRecord, options?: { skipDispatch?: boolean; isReplacement?: boolean; clipboardSession?: ClipboardWriteSession; skipAutoNoEmail?: boolean; recipientOverride?: RecipientOverride }) => handleSendClick(record, options),
    sendOne,
    bulkEmail,
    unsend: async (record?: CsvPermitRecord) => {
      const matchedRecord = record || (activeIndex !== -1 && matchingPermits[activeIndex] ? matchingPermits[activeIndex] : null) || (database ? database.find(r => (data.formId && (r.formId === data.formId || r.id === data.formId))) : undefined) || record;
      if (!matchedRecord) return false;
      const replacedInfo = getReplacedRowInfo(
        matchedRecord,
        vrmIndexMap,
        dispatchedKeysSet,
        unsentKeysSet,
        isRecordDispatched,
        undefined,
        emailTracking
      );
      if (replacedInfo) {
        showToast(getReplacedRowBlockedMessage(replacedInfo), "error");
        return false;
      }
      const targetVrm = record?.vrm || data.vrm;
      const targetEmail = record?.email || data.email;
      const result = await unmarkAsDispatched?.(targetVrm, targetEmail, matchedRecord);
      return result !== false;
    },
    print: handlePrint,
  }), [handleSendClick, sendOne, bulkEmail, isCurrentDispatched, activeIndex, matchingPermits, database, data, unmarkAsDispatched, handlePrint, vrmIndexMap, dispatchedKeysSet, unsentKeysSet, isRecordDispatched, emailTracking]);

  return (
    <div className={`flex flex-col items-center ${previewOnly ? "gap-0" : "gap-4"} w-full`}>
      <div 
        ref={cardRef}
        className="w-full max-w-[370px] bg-white dark:bg-slate-950 rounded-2xl shadow-xl border border-gray-200/80 dark:border-slate-800 overflow-hidden relative group transition-all hover:shadow-2xl print:border-none print:shadow-none font-sans text-gray-800 dark:text-slate-200"
        id="print-card-content"
      >
        <div className="absolute inset-0 bg-gradient-to-tr from-white/0 via-white/10 to-white/0 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none duration-700 mix-blend-overlay" />

        {/* Top Header - Concessions Parking Voucher */}
        <div className="bg-[#005EB8] p-3.5 text-white flex items-center justify-between">
          <div className="space-y-0.5 text-left">
            <h3 className="text-xs font-bold tracking-wide uppercase leading-tight">
              {data.title || "Patient & Visitor Concessions"}
            </h3>
            <p className="text-[10px] text-blue-100 font-semibold uppercase tracking-wider flex items-center gap-1">
              <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
                <circle cx="12" cy="10" r="3"/>
              </svg>
              <span>{data.site || "-"}</span>
            </p>
          </div>
          {/* Authentic NHS logo badge style */}
          <div className="bg-white text-[#005EB8] text-[10px] font-extrabold px-1.5 py-0.5 rounded shadow-sm select-none uppercase shrink-0 tracking-tighter">
            NHS
          </div>
        </div>

        {/* Card Body - Content & Details */}
        <div className="p-4 space-y-3.5">
          
          {/* Slate License Plate style display */}
          <div className="flex justify-center mt-0.5">
            <div className="bg-slate-900 text-white border border-slate-700/80 rounded-md py-1 px-3 flex items-center font-bold tracking-widest text-base shadow-sm select-none max-w-[200px] w-full justify-center relative overflow-hidden h-9">
              {/* Blue UK strip on the left */}
              <div className="absolute left-0 top-0 bottom-0 w-3.5 bg-[#005EB8] flex flex-col justify-between items-center py-0.5 text-[5px] text-white select-none">
                <span className="font-sans font-black">GB</span>
              </div>
              <span className="pl-3 uppercase text-white font-extrabold text-[15px] font-mono">
                {data.vrm ? formatUKPlate(data.vrm).toUpperCase() : "-"}
              </span>
            </div>
          </div>

          {/* Replaced row preview banner (view-only) */}
          {previewReplacedInfo && (
            <div className="w-full flex items-center justify-center gap-2 rounded-lg border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300 text-center">
              <span className="border border-amber-400/70 dark:border-amber-600/70 bg-amber-100/80 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 font-bold px-1.5 py-0.5 rounded text-[9px] tracking-wider uppercase shrink-0">
                REPLACED
              </span>
              <span>{`Replaced \u2013 showing code from #${previewReplacedInfo.replacedById}`}</span>
            </div>
          )}

          {/* QR Code section */}
          <div className="flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-900/60 p-3 rounded-xl border border-slate-100 dark:border-slate-850 max-w-[210px] mx-auto shadow-sm">
            {isSilentBlocked ? (
              <div className="w-36 h-36 flex flex-col items-center justify-center bg-rose-50 dark:bg-rose-950/30 rounded-lg p-2 text-center border border-rose-200 dark:border-rose-900/60 shadow-xs">
                <ShieldAlert className="w-7 h-7 text-rose-600 dark:text-rose-400 mb-1.5 shrink-0" />
                <span className="font-extrabold text-[9.5px] text-rose-700 dark:text-rose-300 uppercase tracking-wider leading-tight">
                  Unable to generate a QR code for this vehicle — please contact the parking admin team.
                </span>
              </div>
            ) : isCancelled && !previewReplacedInfo ? (
              <div className="w-36 h-36 flex flex-col items-center justify-center bg-rose-50 dark:bg-rose-950/30 rounded-lg p-2 text-center border border-rose-200 dark:border-rose-900/60 shadow-xs">
                <ShieldAlert className="w-7 h-7 text-rose-600 dark:text-rose-400 mb-1 shrink-0" />
                <span className="font-extrabold text-[11px] text-rose-700 dark:text-rose-300 uppercase tracking-wider">
                  CANCELLED
                </span>
                <span className="text-[8.5px] font-semibold text-rose-600/80 dark:text-rose-400/80 mt-1 leading-tight px-1">
                  {cancellationDetails.reason === 'duplicate'
                    ? "Duplicate Permit Request (Active Permit Found)"
                    : isCancelledInFuture
                      ? `Date Mismatch (≥ ${MAX_DAYS_AHEAD + 1} days in future)`
                      : `Validity period ended (${data.validTo ? formatDate(data.validTo) : (data.validFrom ? formatDate(addDays(data.validFrom, 6)) : "[Date Expiry]")})`}
                </span>
              </div>
            ) : qrUrl ? (
              <img 
                src={qrUrl} 
                alt="QR Code Ticket" 
                className="w-36 h-36 bg-white p-1 rounded-md border border-gray-150 select-none"
              />
            ) : previewReplacedInfo ? (
              <div className="w-36 h-36 bg-white dark:bg-slate-900 rounded-md border border-slate-200 dark:border-slate-800" aria-busy="true" />
            ) : data.voucherCodesText === "-" ? (
              <div className="w-36 h-36 flex flex-col items-center justify-center bg-rose-50/40 dark:bg-rose-950/10 rounded-lg p-2 text-center border border-dashed border-rose-200 dark:border-rose-900/30">
                <span className="font-sans font-black italic text-rose-500 dark:text-rose-400 text-4xl select-none leading-none mb-1">
                  -
                </span>
                <span className="font-bold text-[10px] text-rose-700 dark:text-rose-400">No Voucher Available</span>
                <span className="text-[8px] mt-0.5 text-rose-500/70 dark:text-rose-400/60">(Required Date Missing Code)</span>
              </div>
            ) : (
              <div className="w-36 h-36 flex flex-col items-center justify-center bg-slate-100 dark:bg-slate-950 rounded-lg text-xs text-slate-400 dark:text-slate-500 p-2 text-center border border-dashed border-slate-200 dark:border-slate-800">
                <span className="font-mono text-2xl text-slate-300 dark:text-slate-600 mb-1">-</span>
                <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500">No Code Assigned</span>
              </div>
            )}
            
            {/* Voucher Code badge */}
            <div className="mt-2 text-center">
              <span className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
                {isSilentBlocked ? "Blocklist Status" : previewReplacedInfo ? "Pre-Paid Parking Code" : isCancelled ? "Permit Status" : "Pre-Paid Parking Code"}
              </span>
              <span className={`text-sm font-bold tracking-wider ${
                isSilentBlocked || (isCancelled && !previewReplacedInfo)
                  ? "text-rose-600 dark:text-rose-400 font-mono" 
                  : "text-emerald-600 dark:text-emerald-400 font-mono"
              }`}>
                {isSilentBlocked ? "SILENT BLOCKED" : previewReplacedInfo ? previewReplacedInfo.voucherCode : isCancelled ? "CANCELLED" : (activeVoucherCode || "-")}
              </span>
              {previewReplacedInfo && (
                <div className="mt-1.5">
                  <span className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
                    Permit Status
                  </span>
                  <span className="text-xs font-bold tracking-wider text-amber-700 dark:text-amber-300 uppercase">
                    REPLACED
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Multiple Voucher Selector (Preserving dynamic multi-voucher picker) */}
          {voucherCodes.length > 1 && (
            <div className="w-full mb-3 px-1 print:hidden">
              <div className="flex items-center justify-between bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-lg p-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setActiveVoucherIndex((prev) => (prev > 0 ? prev - 1 : voucherCodes.length - 1))}
                  className="p-1 hover:bg-slate-200 dark:hover:bg-slate-800 rounded text-[#005EB8] dark:text-blue-400 font-bold transition-all select-none cursor-pointer"
                  title="Previous Voucher Code"
                >
                  ◀
                </button>
                <div className="flex flex-col items-center">
                  <span className="text-[9px] text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider">
                    Voucher {activeVoucherIndex + 1} of {voucherCodes.length}
                  </span>
                  <span className="font-mono font-bold text-slate-800 dark:text-slate-200 text-[11px]">
                    {activeVoucherCode}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveVoucherIndex((prev) => (prev < voucherCodes.length - 1 ? prev + 1 : 0))}
                  className="p-1 hover:bg-slate-200 dark:hover:bg-slate-800 rounded text-[#005EB8] dark:text-blue-400 font-bold transition-all select-none cursor-pointer"
                  title="Next Voucher Code"
                >
                  ▶
                </button>
              </div>
            </div>
          )}

          {/* Metadata details grid/table */}
          <div className="border-t border-slate-100 dark:border-slate-800 pt-3 text-[11px] space-y-2">
            
            {/* Valid From & Valid To Date Badges */}
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-slate-50 dark:bg-slate-900/60 p-1.5 rounded border border-slate-100 dark:border-slate-800 text-center">
                <span className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase block">Valid From</span>
                <span className="font-mono font-bold text-slate-800 dark:text-slate-200 block text-xs mt-0.5">
                  {previewReplacedInfo
                    ? (previewReplacedInfo.validFrom ? formatDate(previewReplacedInfo.validFrom) : "-")
                    : (data.validFrom ? formatDate(data.validFrom) : "-")}
                </span>
              </div>
              <div className="bg-slate-50 dark:bg-slate-900/60 p-1.5 rounded border border-slate-100 dark:border-slate-800 text-center">
                <span className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase block">Expires</span>
                <span className="font-mono font-bold text-slate-800 dark:text-slate-200 block text-xs mt-0.5">
                  {previewReplacedInfo
                    ? (previewReplacedInfo.validTo ? formatDate(previewReplacedInfo.validTo) : "-")
                    : (data.validTo ? formatDate(data.validTo) : "-")}
                </span>
              </div>
            </div>

            {/* Additional driver details rows in inset container */}
            <div className="space-y-1 bg-slate-50/50 dark:bg-slate-900/30 p-2 rounded-lg border border-slate-100 dark:border-slate-800/80">
              <div className="flex justify-between items-center py-0.5">
                <span className="text-slate-400 dark:text-slate-500 font-semibold flex items-center gap-1 text-left">
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#005EB8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/>
                    <circle cx="12" cy="7" r="4"/>
                  </svg>
                  <span>Driver Name:</span>
                </span>
                <span className="font-bold text-slate-800 dark:text-slate-200 truncate max-w-[170px] text-right">
                  {data.name && data.name !== "-" ? toTitleCase(data.name) : "-"}
                </span>
              </div>
              
              <div className="flex justify-between items-center py-0.5">
                <span className="text-slate-400 dark:text-slate-500 font-semibold flex items-center gap-1 text-left">
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#005EB8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                    <path d="m12 3-10 5 10 5 10-5-10-5Z"/>
                    <path d="m2 17 10 5 10-5"/>
                    <path d="m2 12 10 5 10-5"/>
                  </svg>
                  <span>Department:</span>
                </span>
                <span className="font-bold text-slate-800 dark:text-slate-200 truncate max-w-[170px] text-right">
                  {data.ward && data.ward !== "-" ? toTitleCase(data.ward) : "-"}
                </span>
              </div>

              {/* Phone and Email Sub-Section */}
              <div className="border-t border-slate-200/50 dark:border-slate-800/60 pt-1.5 mt-1.5 space-y-0.5 text-[10px]">
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-slate-400 dark:text-slate-500 font-semibold flex items-center gap-1 text-left">
                    <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#005EB8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
                    </svg>
                    <span>Phone:</span>
                  </span>
                  <span className="font-bold text-slate-600 dark:text-slate-400 font-mono text-right">
                    {data.phone || "-"}
                  </span>
                </div>
                <div className="flex justify-between items-center py-0.5">
                  <span className="text-slate-400 dark:text-slate-500 font-semibold flex items-center gap-1 text-left">
                    <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#005EB8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                      <rect width="20" height="16" x="2" y="4" rx="2"/>
                      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>
                    </svg>
                    <span>Email:</span>
                  </span>
                  <span className="font-semibold text-slate-600 dark:text-slate-400 truncate max-w-[170px] text-right">
                    {data.email && data.email !== "-" ? data.email.toLowerCase() : "-"}
                  </span>
                </div>
              </div>
            </div>

          </div>
        </div>

        {/* Card Footer - Scan / Stamp Info */}
        <div className="bg-slate-50 dark:bg-slate-900/60 p-2.5 border-t border-slate-150 dark:border-slate-800/80 text-center flex items-center justify-center gap-1.5 text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest leading-none select-none">
          <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <circle cx="12" cy="12" r="10"/>
            <polyline points="12 6 12 12 16 14"/>
          </svg>
          <span>NHS {data.site ? data.site.replace(/^NHS\s+/i, "") : "-"} Parking Validation Card</span>
        </div>
      </div>

      {!previewOnly && (
        <div className="w-full max-w-[370px] flex flex-col gap-3.5 print:hidden">
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800 p-3.5 space-y-3 text-left">
          <div className="flex flex-col gap-2 pb-2 border-b border-gray-150 dark:border-slate-800/60 select-none">
            <div className="flex items-center justify-between gap-1 text-xs overflow-hidden">
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-gray-500 dark:text-slate-400 font-bold text-xs tracking-tight whitespace-nowrap">Permit Status</span>
                <span className="text-[11px] text-gray-400 dark:text-slate-500 font-medium font-sans whitespace-nowrap">
                  (Pending: <button type="button" onClick={() => setShowPendingModal(true)} className="font-extrabold text-[#3b82f6] font-mono hover:underline cursor-pointer bg-transparent border-0 p-0 text-left inline" title="Click to view pending records">{matchingStats.pending}</button> | Sent: <span className="font-extrabold text-[#10b981] font-mono">{matchingStats.sent}</span>)
                </span>
              </div>
              {isCancelled ? (
                <span 
                  className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-bold uppercase tracking-wider text-[11px] shrink-0 whitespace-nowrap"
                  title="Cancelled"
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-500" />
                  <span>CANCELLED</span>
                </span>
              ) : isCurrentDispatched ? (
                <span 
                  className="inline-flex items-center text-emerald-600 dark:text-emerald-400 font-bold text-[11px] shrink-0 whitespace-nowrap"
                  title="Sent"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1.5 text-[#005EB8] dark:text-blue-400 font-bold uppercase tracking-wider text-[11px] shrink-0 whitespace-nowrap select-none"
                  title="Pending"
                >
                  <AlertCircle className="w-3.5 h-3.5 text-[#005EB8]" />
                  <span>PENDING</span>
                </span>
              )}
            </div>

            {/* Visual Progress Bar (Processed vs Pending) */}
            {dbStats.total > 0 && (
              <div className="w-full space-y-1 pt-0.5">
                <div className="flex items-center justify-between text-[10px] font-semibold text-gray-500 dark:text-slate-400">
                  <span>Progress: {dbStats.processed} of {dbStats.total} Processed ({dbStats.progressPct}%)</span>
                  <button
                    type="button"
                    onClick={() => setShowPendingModal(true)}
                    className="text-[#005EB8] dark:text-blue-400 font-bold cursor-pointer hover:underline hover:opacity-90 transition-all bg-transparent border-0 p-0 text-left"
                    title="Click to view pending records for active date"
                  >
                    {dbStats.pending} Pending
                  </button>
                </div>
                <div className="w-full h-2 bg-gray-100 dark:bg-slate-800 rounded-full overflow-hidden flex border border-gray-200/60 dark:border-slate-800">
                  <div 
                    className="h-full bg-emerald-500 transition-all duration-300" 
                    style={{ width: `${dbStats.progressPct}%` }}
                    title={`Processed: ${dbStats.progressPct}% (${dbStats.processed} of ${dbStats.total} processed)`}
                  />
                  <div 
                    onClick={() => setShowPendingModal(true)}
                    className="h-full bg-[#005EB8] dark:bg-blue-500 transition-all duration-300 cursor-pointer hover:brightness-125" 
                    style={{ width: `${dbStats.pendingPct}%` }}
                    title={`Pending: ${dbStats.pendingPct}% (${dbStats.pending} pending for active date) - Click to view pending records`}
                  />
                </div>
              </div>
            )}
          </div>

          {!isCancelled && !qrUrl && !isCurrentDispatched && (
            <div className="bg-amber-50/50 dark:bg-amber-950/15 border border-amber-200 dark:border-amber-900/40 rounded-xl p-[14px] space-y-1.5 shadow-sm text-left">
              <div className="flex gap-2 items-start">
                <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-500 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-800 dark:text-amber-400 space-y-0.5">
                  <div className="font-extrabold text-[12px] leading-snug">No QR Code Available</div>
                  <div className="font-medium leading-relaxed text-[10.5px] opacity-90">
                    Email dispatch is blocked. Please assign a unique voucher code or provide a custom override.
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowOutlookSettings(!showOutlookSettings)}
              className={`h-9 w-9 shrink-0 flex items-center justify-center rounded-xl border transition-all duration-250 ease-in-out cursor-pointer hover:shadow-xs active:scale-95 ${
                showOutlookSettings 
                  ? "bg-slate-100 border-gray-200 text-slate-800 dark:bg-slate-800 dark:border-slate-800 dark:text-white" 
                  : "bg-slate-50 border-gray-200 text-slate-500 hover:text-slate-800 hover:bg-slate-100/50 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-400 dark:hover:text-slate-300 dark:hover:bg-slate-850/50"
              }`}
              title="Outlook Settings, Quick Actions & Clipboard Backups"
            >
              <Settings className="w-4 h-4 transition-transform duration-300 hover:rotate-45" />
            </button>

            {isCurrentDispatched ? (
              // Already sent → Always show Unsend (Red outlined styling)
              <button
                type="button"
                onClick={handleUnsendClick}
                className="flex-1 h-9 flex items-center justify-center gap-1.5 rounded-xl transition-all duration-250 ease-in-out font-bold text-xs shadow-xs hover:shadow-md hover:scale-[1.01] active:scale-[0.98] bg-transparent hover:bg-red-50 dark:hover:bg-red-950/25 text-red-600 dark:text-red-400 border border-red-600 dark:border-red-500 cursor-pointer"
                title="Click to unsend and mark this permit as Pending"
              >
                <Undo2 className="w-3.5 h-3.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                <span>Unsend</span>
              </button>
            ) : (
              // Not sent → Show appropriate send button
              <button
                type="button"
                onClick={() => {
                  if (isCancelled) {
                    handleSendClick();
                  } else if (isReplacement) {
                    handleResendConcessionEmail();
                  } else {
                    handleSendClick();
                  }
                }}
                disabled={!isCancelled && !qrUrl}
                className={`flex-1 h-9 flex items-center justify-center gap-1.5 rounded-xl transition-all duration-250 ease-in-out font-bold text-xs shadow-xs hover:shadow-md hover:scale-[1.01] active:scale-[0.98] ${
                  !isCancelled && !qrUrl
                    ? "bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-700 cursor-not-allowed hover:scale-100 hover:shadow-xs active:scale-100"
                    : isCancelled
                      ? "bg-rose-600 hover:bg-rose-700 text-white cursor-pointer"
                      : isReplacement
                        ? "bg-amber-600 hover:bg-amber-700 text-white cursor-pointer"
                        : "bg-[#005EB8] hover:bg-blue-700 text-white cursor-pointer"
                }`}
                title={!isCancelled && !qrUrl ? "A valid QR code is required before sending." : ""}
              >
                {isCancelled ? (
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-white/90" />
                ) : (
                  <Mail className={`w-3.5 h-3.5 shrink-0 ${!isCancelled && !qrUrl ? "text-slate-400 dark:text-slate-500" : "text-white/90"}`} />
                )}
                <span>
                  {isCancelled
                    ? "Send Cancellation Notice" 
                    : isReplacement
                      ? "Resend Concession Email" 
                      : "Send Concession Email"}
                </span>
              </button>
            )}
          </div>

          {showOutlookSettings && (
            <div className="bg-slate-50 dark:bg-slate-950/60 p-3 rounded-xl border border-slate-200/60 dark:border-slate-800/80 space-y-3">
              <div className="flex flex-col gap-1">
                <label className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                  Email Template
                </label>
                <div className="grid grid-cols-2 gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-lg border border-slate-200 dark:border-slate-800/80 text-[10px]">
                  <button
                    type="button"
                    onClick={() => {
                      setEmailTemplate("new");
                      onChange?.({ emailTemplate: "new", emailType: "SEND_CONCESSION", isResend: false });
                    }}
                    className={`py-1 font-bold rounded transition-all cursor-pointer ${
                      emailTemplate === "new"
                        ? "bg-slate-100 dark:bg-slate-800 text-[#005EB8] dark:text-blue-300"
                        : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                    }`}
                  >
                    New
                  </button>
                  <span
                    aria-disabled="true"
                    className={`py-1 font-bold rounded text-center ${
                      data.replacementCode
                        ? "bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400"
                        : "text-slate-300 dark:text-slate-600"
                    }`}
                    title="Replacement email is enabled only after assigning a code through Choose a code or EDIT."
                  >
                    Replacement
                  </span>
                </div>
              </div>

              <div className="border-t border-slate-200/50 dark:border-slate-800/65 pt-0.5"></div>

              <div className="space-y-1.5">
                <span className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block">
                  Quick Actions
                </span>
                
                <div className="grid grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownload("qr")}
                    disabled={!qrUrl}
                    className="flex items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white p-1 rounded-lg transition-all active:scale-95 disabled:opacity-50 cursor-pointer h-8 shadow-sm"
                    title="Download high-resolution QR code image"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCopy("qr")}
                    disabled={!qrUrl || isCancelled}
                    className="flex items-center justify-center bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 p-1 rounded-lg transition-all active:scale-95 disabled:opacity-50 cursor-pointer h-8"
                    title={isCancelled ? "QR code copying is disabled for cancelled permits" : "Copy QR code image to clipboard"}
                  >
                    <Copy className="w-3.5 h-3.5 shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDownload("card")}
                    disabled={!qrUrl}
                    className="flex items-center justify-center bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 p-1 rounded-lg transition-all active:scale-95 disabled:opacity-50 cursor-pointer h-8"
                    title="Download full card graphic as PNG image"
                  >
                    <FileImage className="w-3.5 h-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  </button>

                  <button
                    type="button"
                    onClick={handlePrint}
                    className="flex items-center justify-center bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 p-1 rounded-lg transition-all active:scale-95 cursor-pointer h-8"
                    title="Open browser print dialogue for full permit card"
                  >
                    <Printer className="w-3.5 h-3.5 shrink-0" />
                  </button>
                </div>
              </div>

              <div className="border-t border-slate-200/50 dark:border-slate-800/65 pt-0.5"></div>

              <div className="flex flex-col gap-1">
                <label className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                  Send Bulk Card Graphics
                </label>
                <button
                  type="button"
                  onClick={handleBatchDownloadCards}
                  disabled={batchDownloadProgress !== null}
                  className="w-full flex items-center justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-200 p-2.5 rounded-lg transition-all cursor-pointer text-[11px] font-semibold disabled:opacity-60 disabled:cursor-not-allowed h-9 shadow-sm"
                >
                  <div className="flex items-center gap-1.5">
                    {batchDownloadProgress !== null && batchDownloadType === "card" ? (
                      <span className="w-3.5 h-3.5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <FileImage className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    )}
                    <span>Send Bulk Card Graphics</span>
                  </div>
                  <span className="text-[8px] bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 px-1.5 py-0.5 rounded font-bold border border-indigo-100 dark:border-indigo-900/40">
                    {batchDownloadProgress !== null && batchDownloadType === "card" ? `${batchDownloadProgress}%` : "DOWNLOAD ALL"}
                  </span>
                </button>
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                  Active Date Codes ({unusedVouchersForDay.length}):
                </label>
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2 text-center">
                  <span className="text-lg font-bold text-[#005EB8] dark:text-blue-400">
                    {unusedVouchersForDay.length}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 ml-1">
                    codes available for {data.validFrom || data.dateRequired || getTodayISO()}
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[9px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                  Outlook Client Link Mode
                </label>
                <div className="grid grid-cols-3 gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-lg border border-slate-200 dark:border-slate-800/80">
                  <button
                    type="button"
                    onClick={() => setOutlookClientType("app")}
                    className={`py-1 text-[10px] font-bold rounded transition-all cursor-pointer inline-flex items-center justify-center gap-1 ${
                      outlookClientType === "app"
                        ? "bg-slate-100 dark:bg-slate-800 text-[#005EB8] dark:text-blue-300 font-bold"
                        : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                    }`}
                  >
                    <Monitor className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>App</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutlookClientType("web")}
                    className={`py-1 text-[10px] font-bold rounded transition-all cursor-pointer inline-flex items-center justify-center gap-1 ${
                      outlookClientType === "web"
                        ? "bg-slate-100 dark:bg-slate-800 text-[#005EB8] dark:text-blue-300 font-bold"
                        : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                    }`}
                  >
                    <Globe className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>Web (O365)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutlookClientType("live")}
                    className={`py-1 text-[10px] font-bold rounded transition-all cursor-pointer inline-flex items-center justify-center gap-1 ${
                      outlookClientType === "live"
                        ? "bg-slate-100 dark:bg-slate-800 text-[#005EB8] dark:text-blue-300 font-bold"
                        : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                    }`}
                  >
                    <Mail className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>Live</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
      )}

      {!previewOnly && matchingPermits.length > 0 && (
        <div className="w-full max-w-[370px] space-y-3 print:hidden">
          <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl py-1.5 px-3 flex items-center justify-between text-xs font-semibold shadow-xs select-none">
            
            {/* Previous Match Button */}
            <button
              type="button"
              onClick={handlePrevMatch}
              className="group flex items-center gap-1 px-2 py-1 text-gray-500 hover:text-gray-900 dark:text-slate-400 dark:hover:text-white hover:bg-gray-50 dark:hover:bg-slate-800 rounded-lg transition-all duration-200 cursor-pointer active:scale-95"
              title="Step to previous matching record"
            >
              <ChevronLeft className="w-4 h-4 text-[#005EB8] dark:text-blue-400 transition-transform group-hover:-translate-x-0.5" />
              <span className="font-bold">Prev</span>
            </button>
            
            {/* Current Match Counter / Progress Indicator */}
            <div className="text-center py-0.5 px-3">
              <span className="text-[12px] text-indigo-600 dark:text-indigo-400 font-black block uppercase tracking-[0.18em] leading-none mb-0.5 font-mono">
                {(currentRecord?.vrm || data.vrm || "MATCHED").toUpperCase()}
              </span>
              <span className="text-[11px] font-bold text-gray-400 dark:text-slate-500 font-mono">
                {matchingPermits.length > 0 
                  ? `${currentCardIndex + 1} of ${matchingPermits.length} matches` 
                  : `${matchingPermits.length} matches`
                }
              </span>
            </div>

            {/* Next Match Button */}
            <button
              type="button"
              onClick={handleNextMatch}
              className="group flex items-center gap-1 px-2 py-1 text-gray-500 hover:text-gray-900 dark:text-slate-400 dark:hover:text-white hover:bg-gray-50 dark:hover:bg-slate-800 rounded-lg transition-all duration-200 cursor-pointer active:scale-95"
              title="Step to next matching record"
            >
              <span className="font-bold">Next</span>
              <ChevronRight className="w-4 h-4 text-[#005EB8] dark:text-blue-400 transition-transform group-hover:translate-x-0.5" />
            </button>
          </div>
        </div>
      )}

      {!previewOnly && showOutlookGuide && typeof document !== "undefined" && createPortal(
        <div className="fixed bottom-4 right-4 z-[10000] max-w-[300px] bg-slate-900 dark:bg-slate-950 text-white p-3 rounded-xl shadow-xl border border-slate-700/80 space-y-2.5">
          <div className="flex items-start gap-2">
            <div className={`${outlookCopyStatus === "success" ? "bg-emerald-500" : outlookCopyStatus === "error" ? "bg-amber-500" : "bg-slate-600"} text-white p-1 rounded-full shrink-0 mt-0.5`}>
              {outlookCopyStatus === "success" ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : <Copy className="w-3.5 h-3.5" />}
            </div>
            <div className="text-left flex-1 min-w-0">
              <h4 className="font-bold text-[11px] uppercase tracking-wider text-slate-200 font-sans">
                {outlookCopyStatus === "success" ? "QR image copied" : outlookCopyStatus === "error" ? "QR image not copied yet" : "Outlook email opened"}
              </h4>
              <p className="text-[10.5px] text-slate-300 mt-1 leading-normal">
                {outlookCopyStatus === "success"
                  ? <>Return to Outlook and press <strong className="text-white">Ctrl + V</strong> inside the message body.</>
                  : outlookCopyStatus === "error"
                    ? "The browser did not confirm that the QR image reached the clipboard. Use Copy QR image before pasting."
                    : "Preparing the QR image. Copy it here if automatic clipboard copying is unavailable."}
              </p>
              <div className="flex flex-wrap gap-2 mt-2.5 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={handleCopyOutlookQr}
                  disabled={!outlookQrDataUrl}
                  className="text-[10px] font-bold text-white bg-[#005EB8] hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer px-2.5 py-1.5 rounded"
                >
                  Copy QR image
                </button>
                <button
                  type="button"
                  onClick={handleDownloadOutlookQr}
                  disabled={!outlookQrDataUrl}
                  className="text-[10px] font-bold text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer px-2.5 py-1.5 rounded"
                >
                  Download QR
                </button>
                <button
                  type="button"
                  onClick={() => setShowOutlookGuide(false)}
                  className="text-[10px] font-bold text-blue-400 hover:text-blue-300 transition-colors cursor-pointer px-2 py-1.5 rounded"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {replacedPopupInfo && (
        <RedConfirmModal
          title={`#${replacedPopupInfo.rowId} was replaced`}
          message={getReplacedRowBlockedMessage(replacedPopupInfo)}
          primaryLabel={`Go to #${replacedPopupInfo.replacedById}`}
          secondaryLabel="Cancel"
          primaryFirst
          onPrimary={() => setReplacedPopupInfo(null)}
          onSecondary={() => setReplacedPopupInfo(null)}
          onDismiss={() => setReplacedPopupInfo(null)}
        />
      )}

      {showUnsendConfirm && (() => {
        const activeRow = getActivePermitRecord();
        const activeRowId = String(activeRow.formId ?? activeRow.id ?? data.formId ?? data.id ?? "").trim();
        const activeIsCancelled = Boolean(isCancelled || String(activeRow.status || "").trim().toUpperCase() === "CANCELLED");
        return (
          <RedConfirmModal
            title="Mark as not sent"
            message={
              activeIsCancelled
                ? `Mark the cancellation on #${activeRowId} as not sent? Any email already received cannot be recalled.`
                : `Mark #${activeRowId} as not sent? The email cannot be recalled, so the driver still has the code. The row will go back to Send with the same code.`
            }
            primaryLabel="No"
            secondaryLabel="Yes"
            busy={unsendBusy}
            onPrimary={handleCancelUnsend}
            onSecondary={() => { void handleConfirmUnsend(); }}
            onDismiss={handleCancelUnsend}
          />
        );
      })()}

      {!previewOnly && showPendingModal && (
        <div 
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowPendingModal(false)}
        >
          <div 
            className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[85vh] text-left"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-slate-800 bg-gray-50/70 dark:bg-slate-900/80 select-none">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-[#005EB8] dark:text-blue-400 flex items-center justify-center font-bold text-sm border border-blue-100 dark:border-blue-900/40">
                  <Clock className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-extrabold text-sm text-gray-900 dark:text-slate-100 flex items-center gap-2">
                    Pending Permits
                    <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/50 text-[#005EB8] dark:text-blue-300">
                      {allPendingRecords.length} Pending
                    </span>
                  </h3>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 font-medium mt-0.5">
                    All Pending Records Across Database
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowPendingModal(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                title="Close (Esc)"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content / Table */}
            <div className="p-4 overflow-y-auto flex-1">
              {allPendingRecords.length === 0 ? (
                <div className="py-12 text-center text-gray-400 dark:text-slate-500 text-xs flex flex-col items-center justify-center gap-2">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 opacity-60" />
                  <span className="font-semibold text-gray-600 dark:text-slate-300">No pending permits in the database</span>
                  <span className="text-[11px]">All permit records across the database have been dispatched or processed.</span>
                </div>
              ) : (
                <div className="border border-gray-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xs bg-white dark:bg-slate-950">
                  <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                    <table className="min-w-[650px] w-full text-xs text-left border-collapse table-auto">
                      <thead className="bg-gray-50 dark:bg-slate-900 text-gray-600 dark:text-slate-400 font-bold uppercase tracking-wider border-b border-gray-200 dark:border-slate-800 sticky top-0 z-10 select-none text-[10px]">
                        <tr>
                          <th scope="col" className="py-2.5 px-3 text-center whitespace-nowrap border-r border-gray-200/60 dark:border-slate-800/60">Status</th>
                          <th scope="col" className="py-2.5 px-3 whitespace-nowrap border-r border-gray-200/60 dark:border-slate-800/60">Driver's Name</th>
                          <th scope="col" className="py-2.5 px-3 whitespace-nowrap border-r border-gray-200/60 dark:border-slate-800/60">VRM / Plate</th>
                          <th scope="col" className="py-2.5 px-3 whitespace-nowrap border-r border-gray-200/60 dark:border-slate-800/60">Department</th>
                          <th scope="col" className="py-2.5 px-3 whitespace-nowrap border-r border-gray-200/60 dark:border-slate-800/60">Processing Date</th>
                          <th scope="col" className="py-2.5 px-3 text-right whitespace-nowrap">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-150 dark:divide-slate-800/80">
                        {allPendingRecords.map((record, index) => {
                          return (
                            <tr 
                              key={`pending_modal_${record.id || index}_${record.vrm}`}
                              onClick={() => {
                                if (onSelectRecord) {
                                  onSelectRecord(record);
                                }
                                setShowPendingModal(false);
                              }}
                              className="hover:bg-blue-50/60 dark:hover:bg-blue-950/30 transition-colors cursor-pointer text-gray-800 dark:text-slate-200 group"
                              title="Click to load this pending record into card"
                            >
                              <td 
                                className="py-2.5 px-3 text-center whitespace-nowrap border-r border-gray-150/60 dark:border-slate-800/60 cursor-default select-none"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span className="inline-flex items-center gap-1 bg-blue-50 dark:bg-blue-950/40 text-[#005EB8] dark:text-blue-400 text-[10px] font-bold px-2 py-0.5 rounded-full border border-blue-100 dark:border-blue-900/40 cursor-default select-none pointer-events-none">
                                  <AlertCircle className="w-3 h-3 text-[#005EB8] dark:text-blue-400" />
                                  <span>Pending</span>
                                </span>
                              </td>
                              <td className="py-2.5 px-3 font-semibold text-gray-900 dark:text-slate-100 group-hover:text-[#005EB8] dark:group-hover:text-blue-400 whitespace-nowrap border-r border-gray-150/60 dark:border-slate-800/60">
                                {record.driverName ? toTitleCase(record.driverName) : "-"}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap border-r border-gray-150/60 dark:border-slate-800/60">
                                <span className="font-mono font-extrabold bg-amber-100 dark:bg-amber-950/50 border border-yellow-200 dark:border-yellow-900/50 text-amber-950 dark:text-amber-300 px-2 py-0.5 rounded text-[11px] uppercase tracking-wider inline-block">
                                  {record.vrm ? record.vrm.toUpperCase() : "-"}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 font-medium text-gray-600 dark:text-slate-400 whitespace-nowrap border-r border-gray-150/60 dark:border-slate-800/60">
                                {record.department || record.ward ? toTitleCase(record.department || record.ward) : "-"}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-medium text-gray-600 dark:text-slate-400 whitespace-nowrap border-r border-gray-150/60 dark:border-slate-800/60">
                                {record.dateRequired ? formatDate(record.dateRequired) : "-"}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (onSelectRecord) {
                                      onSelectRecord(record);
                                    }
                                    setShowPendingModal(false);
                                  }}
                                  className="px-2.5 py-1 text-[11px] font-bold text-[#005EB8] dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 hover:bg-[#005EB8] hover:text-white dark:hover:bg-blue-600 dark:hover:text-white rounded-lg transition-all border border-blue-100 dark:border-blue-900/40 cursor-pointer"
                                >
                                  Load Record
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-between px-5 py-3 border-t border-gray-200 dark:border-slate-800 bg-gray-50/70 dark:bg-slate-900/80 text-xs select-none">
              <span className="text-gray-500 dark:text-slate-400 font-medium">
                Showing {allPendingRecords.length} pending {allPendingRecords.length === 1 ? 'record' : 'records'} across the entire database
              </span>
              <button
                type="button"
                onClick={() => setShowPendingModal(false)}
                className="px-4 py-1.5 bg-gray-200 hover:bg-gray-300 dark:bg-slate-800 dark:hover:bg-slate-700 text-gray-700 dark:text-slate-200 font-bold rounded-lg transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {toastMessage && (
        <div className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 text-white px-4 py-3 rounded-xl shadow-2xl animate-bounce font-semibold text-xs whitespace-nowrap ${
          toastType === "error"
            ? "bg-rose-950/95 border border-rose-600/80 text-rose-100"
            : toastType === "warning"
              ? "bg-amber-950/95 border border-amber-500/80 text-amber-100"
              : toastType === "success"
                ? "bg-emerald-950/95 border border-emerald-500/80 text-emerald-100"
                : "bg-slate-900/95 dark:bg-slate-950/95 border border-slate-700/80"
        }`}>
          {toastType === "error" && <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />}
          {toastType === "warning" && <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />}
          {toastType === "success" && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />}
          {toastType !== "error" && toastType !== "warning" && toastType !== "success" && (
            <Info className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          )}
          <span>{toastMessage}</span>
        </div>
      )}
      {recipientChoiceModal && (
        <RecipientChoiceModal
          candidate={recipientChoiceModal.candidate}
          onCancel={() => setRecipientChoiceModal(null)}
          onChoose={(override) => {
            const pending = recipientChoiceModal;
            setRecipientChoiceModal(null);
            const nextOpts = {
              ...pending.options,
              clipboardSession: undefined,
              recipientOverride: override
            };
            if (pending.directOutlook) {
              void handleSendWithOutlook(pending.targetRecordArg, nextOpts);
            } else {
              void handleSendClick(pending.targetRecordArg, nextOpts);
            }
          }}
        />
      )}
    </div>
  );
}

export const PermitCard = React.memo(forwardRef<PermitCardHandle, PermitCardProps>(PermitCardInner));
PermitCard.displayName = "PermitCard";
