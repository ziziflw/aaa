import type { AuditAssetStatus } from "@prisma/client";
import {
  AUDIT_ASSET_STATUS_LABELS,
  auditAssetStatusLabel,
  type AuditAssetStatusLabel,
} from "@shelf/labels";

export type AuditFilterType =
  | "ALL"
  | "EXPECTED"
  | "FOUND"
  | "MISSING"
  | "UNEXPECTED";

interface EmptyStateContent {
  title: string;
  text: string;
}

interface AuditFilterMetadata {
  label: string;
  emptyState: EmptyStateContent;
}

const FILTER_METADATA: Record<AuditFilterType, AuditFilterMetadata> = {
  ALL: {
    label: "全部设备",
    emptyState: {
      title: "暂无设备",
      text: "该盘点没有设备。",
    },
  },
  EXPECTED: {
    label: "应有设备",
    emptyState: {
      title: "没有应有设备",
      text: "该盘点尚未分配设备。",
    },
  },
  FOUND: {
    label: "已找到设备",
    emptyState: {
      title: "暂无已找到设备",
      text: "还没有扫描任何设备。开始扫描后可在此查看。",
    },
  },
  MISSING: {
    label: `${AUDIT_ASSET_STATUS_LABELS.MISSING}设备`,
    emptyState: {
      title: "没有缺失设备",
      text: "所有应有设备均已找到。",
    },
  },
  UNEXPECTED: {
    label: "异常设备",
    emptyState: {
      title: "没有异常设备",
      text: "本次盘点未扫描到异常设备。",
    },
  },
};

/**
 * Get filter metadata (label and empty state) for a given audit filter type.
 * Falls back to ALL metadata if invalid filter type is provided.
 */
export function getAuditFilterMetadata(
  filterType: string | null,
  isAuditCompleted: boolean = false
): AuditFilterMetadata {
  // If no filter is provided, default to "ALL" (show all assets)
  const normalizedFilter = (filterType || "ALL") as AuditFilterType;
  const metadata = FILTER_METADATA[normalizedFilter] || FILTER_METADATA.ALL;

  // why: the MISSING filter is reached by clicking the statistics tile, and
  // that tile reads "Not scanned" until the audit is completed. Leaving this
  // heading as "Missing Assets" would contradict the control the user just
  // clicked, and would re-assert the very claim this rule removes: nothing is
  // missing until the audit closes. The URL key stays MISSING so existing
  // links keep working.
  if (normalizedFilter === "MISSING" && !isAuditCompleted) {
    return {
      label: `${AUDIT_ASSET_STATUS_LABELS.PENDING}设备`,
      emptyState: {
        title: "没有待扫描设备",
        text: "所有应有设备均已找到。",
      },
    };
  }

  return metadata;
}

/**
 * Canonical per-asset audit status label, owned by `@shelf/labels` so the
 * companion app renders the exact same words.
 */
export type AuditStatusLabel = AuditAssetStatusLabel;

/**
 * Determine the audit status label for an asset based on its audit data.
 * Used to display status badges in the "ALL" filter view.
 *
 * The label changes based on audit completion state:
 * - Active/Pending audit: expected assets show "Not scanned" or "Found"
 * - Completed audit: expected assets that weren't scanned show "Missing"
 *
 * @param auditData - The asset's audit status data
 * @param isAuditCompleted - Whether the audit has been completed (default: false)
 */
export function getAuditStatusLabel(
  auditData: { expected: boolean; auditStatus: AuditAssetStatus } | null,
  isAuditCompleted: boolean = false
): AuditStatusLabel {
  if (!auditData) return auditAssetStatusLabel("PENDING", isAuditCompleted);

  // Found: Expected asset that was scanned
  if (auditData.expected && auditData.auditStatus === "FOUND") {
    return AUDIT_ASSET_STATUS_LABELS.FOUND;
  }

  // Missing: Expected asset that wasn't scanned (always shows as Missing)
  if (auditData.expected && auditData.auditStatus === "MISSING") {
    return AUDIT_ASSET_STATUS_LABELS.MISSING;
  }

  // Unexpected: Asset that was scanned but not expected
  if (!auditData.expected && auditData.auditStatus === "UNEXPECTED") {
    return AUDIT_ASSET_STATUS_LABELS.UNEXPECTED;
  }

  // Expected assets with PENDING status:
  // - On a completed audit: "Missing" (they were never scanned)
  // - While the audit is open: "Not scanned" (still waiting to be reached)
  if (auditData.expected && auditData.auditStatus === "PENDING") {
    return auditAssetStatusLabel("PENDING", isAuditCompleted);
  }

  // Default fallback
  return auditAssetStatusLabel("PENDING", isAuditCompleted);
}
