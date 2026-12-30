/**
 * Report CSV Export Route
 *
 * Generates a CSV file for the requested report with current filters.
 * Follows the same pattern as assets.export.$fileName[.csv].tsx.
 *
 * @see {@link file://../../modules/reports/helpers.server.ts}
 */

import { AUDIT_STATUS_LABELS } from "@shelf/labels";
import { data, type LoaderFunctionArgs } from "react-router";

import { getQrUrl } from "~/modules/qr/qr-url.server";
import { auditCompletionReport } from "~/modules/reports/audit-completion.server";
import { formatDateForCsv } from "~/modules/reports/csv-format";
import { resolveReportFilters } from "~/modules/reports/filters.server";
import {
  resolveTimeframe,
  bookingComplianceReport,
  custodySnapshotReport,
  overdueItemsReport,
  idleAssetsReport,
  topBookedAssetsReport,
  topBookedKitsReport,
  assetInventoryReport,
  assetUtilizationReport,
  ACTIVITY_EXPORT_MAX_ROWS,
  assetActivityReport,
  assetDistributionReport,
  monthlyBookingTrendsReport,
  type BookingComplianceSortColumn,
} from "~/modules/reports/helpers.server";
import { getReportById } from "~/modules/reports/registry";
import type {
  AssetActivityType,
  AuditCompletionRow,
} from "~/modules/reports/types";
import type {
  TimeframePreset,
  BookingComplianceRow,
  CustodySnapshotRow,
  OverdueItemRow,
  IdleAssetRow,
  TopBookedAssetRow,
  TopBookedKitRow,
  AssetInventoryRow,
  AssetUtilizationRow,
  AssetActivityRow,
  DistributionBreakdown,
  MonthlyBookingTrendRow,
} from "~/modules/reports/types";
import { getClientHint } from "~/utils/client-hints";
import { neutralizeCsvFormula } from "~/utils/csv-cells";
import { csvResponse } from "~/utils/csv-utf8";
import { type ResolvedFormatPrefs } from "~/utils/date-format";
import { resolveUserFormatPrefsById } from "~/utils/date-format.server";
import { makeShelfError, ShelfError } from "~/utils/error";
import {
  buildContentDisposition,
  error,
  getCurrentSearchParams,
} from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";
import { getIntParam } from "~/utils/search-params-number";
import { assertUserCanUseReports } from "~/utils/subscription.server";

/**
 * Builds the report named by `?reportId` as a CSV download, applying the same
 * filters as the report page but reading up to 10,000 rows instead of one page.
 * The Asset Activity Summary reads every event in the timeframe instead, up
 * to its own ceiling.
 *
 * @returns The CSV as an attachment, or the failure with its status: 400 without
 *   a report id, 404 for an unknown report, 403 for one that does not export or
 *   when the workspace's plan does not include reports
 */
export const loader = async ({
  context,
  request,
  params,
}: LoaderFunctionArgs) => {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    // `currentOrganization` supplies the workspace currency for the reports
    // whose KPI strings carry money values.
    const { organizationId, organizations, currentOrganization, access } =
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.reports,
        action: PermissionAction.export,
      });

    // Reports are part of the Plus and Team plans. This is a download URL, so
    // a workspace without them gets the 403 as JSON rather than a page.
    await assertUserCanUseReports({ organizationId, organizations });

    const currency = currentOrganization.currency;

    const searchParams = getCurrentSearchParams(request);
    const reportId = searchParams.get("reportId");

    if (!reportId) {
      throw new ShelfError({
        cause: null,
        message: "Report ID is required for export",
        label: "Report",
        status: 400,
      });
    }

    // Validate report exists and supports export
    const reportDef = getReportById(reportId);
    if (!reportDef) {
      throw new ShelfError({
        cause: null,
        message: `Report "${reportId}" not found`,
        label: "Report",
        status: 404,
      });
    }

    if (!reportDef.exportable) {
      throw new ShelfError({
        cause: null,
        message: `Report "${reportDef.title}" does not support export`,
        label: "Report",
        status: 403,
      });
    }

    // Parse filters
    const timeframePreset =
      (searchParams.get("timeframe") as TimeframePreset) || "last_30d";
    const customFrom = searchParams.get("from");
    const customTo = searchParams.get("to");

    // Resolve the acting user's date/time formatting preferences so timeframe
    // labels (e.g. custom ranges) render in their configured format.
    const formatPrefs = await resolveUserFormatPrefsById(
      userId,
      getClientHint(request)
    );

    const timeframe = resolveTimeframe(
      timeframePreset,
      customFrom ? new Date(customFrom) : undefined,
      customTo ? new Date(customTo) : undefined,
      formatPrefs
    );

    // The client forwards the page's full query string, and the filters are
    // resolved by the same function the page loader uses, so each case hands
    // its query function exactly the filters the filtered page showed. Paging
    // is the one deliberate difference: exports read page 1 with a 10k page
    // size, except the Asset Activity Summary, which reads every event.
    const reportFilters = await resolveReportFilters({
      organizationId,
      searchParams,
      reportDef,
    });

    let csvString: string;

    switch (reportId) {
      case "booking-compliance": {
        // Sort params mirror the page so the CSV row order matches the table.
        const sortBy = (searchParams.get("sortBy") ||
          "scheduledEnd") as BookingComplianceSortColumn;
        const sortOrder = (searchParams.get("sortOrder") || "desc") as
          | "asc"
          | "desc";
        const reportData = await bookingComplianceReport({
          organizationId,
          timeframe,
          // Anchor trend-chart axis labels in the acting user's timezone (D2).
          timeZone: formatPrefs.timeZone,
          statusFilter:
            reportFilters.bookingStatuses.length > 0
              ? reportFilters.bookingStatuses
              : undefined,
          custodianTeamMemberId: reportFilters.teamMemberId ?? undefined,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000, // Export up to 10k rows
          sortBy,
          sortOrder,
        });
        csvString = generateBookingComplianceCsv(
          reportData.rows as BookingComplianceRow[],
          formatPrefs
        );
        break;
      }

      case "custody-snapshot": {
        const reportData = await custodySnapshotReport({
          organizationId,
          currency,
          teamMemberId: reportFilters.teamMemberId ?? undefined,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateCustodySnapshotCsv(
          reportData.rows as CustodySnapshotRow[],
          formatPrefs
        );
        break;
      }

      case "overdue-items": {
        const reportData = await overdueItemsReport({
          organizationId,
          currency,
          custodianTeamMemberId: reportFilters.teamMemberId ?? undefined,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateOverdueItemsCsv(
          reportData.rows as OverdueItemRow[],
          formatPrefs
        );
        break;
      }

      case "idle-assets": {
        // Same floor as the report page, so the CSV matches what was on screen.
        const idleThreshold = getIntParam(searchParams, "days", 30, {
          min: 1,
        });
        const reportData = await idleAssetsReport({
          organizationId,
          currency,
          idleThresholdDays: idleThreshold,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateIdleAssetsCsv(
          reportData.rows as IdleAssetRow[],
          formatPrefs
        );
        break;
      }

      case "top-booked-assets": {
        const reportData = await topBookedAssetsReport({
          organizationId,
          timeframe,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateTopBookedAssetsCsv(
          reportData.rows as TopBookedAssetRow[]
        );
        break;
      }

      case "top-booked-kits": {
        const reportData = await topBookedKitsReport({
          organizationId,
          timeframe,
          kitFilter: {
            categoryIds: reportFilters.params.categoryIds,
            locationIds: reportFilters.params.locationIds,
          },
          page: 1,
          pageSize: 10000,
        });
        csvString = generateTopBookedKitsCsv(
          reportData.rows as TopBookedKitRow[]
        );
        break;
      }

      case "asset-inventory": {
        const reportData = await assetInventoryReport({
          organizationId,
          currency,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateAssetInventoryCsv(
          reportData.rows as AssetInventoryRow[],
          formatPrefs
        );
        break;
      }

      case "asset-utilization": {
        const reportData = await assetUtilizationReport({
          organizationId,
          timeframe,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateAssetUtilizationCsv(
          reportData.rows as AssetUtilizationRow[]
        );
        break;
      }

      case "asset-activity": {
        const reportData = await assetActivityReport({
          organizationId,
          timeframe,
          assetId: reportFilters.assetId ?? undefined,
          assetFilter: reportFilters.assetFilter,
          allRows: true,
        });
        csvString = generateAssetActivityCsv(
          reportData.rows,
          reportData.totalRows,
          formatPrefs
        );
        break;
      }

      case "distribution": {
        const reportData = await assetDistributionReport({
          organizationId,
          currency,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateDistributionCsv(reportData.distributionBreakdown);
        break;
      }

      case "monthly-booking-trends": {
        const reportData = await monthlyBookingTrendsReport({
          organizationId,
          timeframe,
          assetFilter: reportFilters.assetFilter,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateMonthlyBookingTrendsCsv(
          reportData.rows as MonthlyBookingTrendRow[]
        );
        break;
      }

      case "audit-completion": {
        const reportData = await auditCompletionReport({
          organizationId,
          // The CSV carries the same assignment scoping as the page: an
          // export is just the page's data in a file.
          userId,
          assignedOnly: !access.audits.seeAll,
          timeframe,
          page: 1,
          pageSize: 10000,
        });
        csvString = generateAuditCompletionCsv(
          reportData.rows as AuditCompletionRow[],
          formatPrefs
        );
        break;
      }

      default:
        throw new ShelfError({
          cause: null,
          message: `Export not implemented for report "${reportId}"`,
          label: "Report",
          status: 500,
        });
    }

    // Get filename from URL params (e.g., "booking-compliance-last_30d-2026-04-22")
    const fileName = params.fileName || `${reportId}-export`;

    return csvResponse(csvString, {
      headers: {
        "content-disposition": buildContentDisposition(null, {
          fallback: `${reportId}-export`,
          filename: `${fileName}.csv`,
        }),
        "cache-control": "no-cache",
      },
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
};

/**
 * Generate CSV for Booking Compliance report.
 *
 * Columns match the UI table display:
 * - Status: booking status (Complete, Ongoing, etc.)
 * - Return Status: "On time" or lateness duration (e.g., "4h 30m late")
 */
function generateBookingComplianceCsv(
  rows: BookingComplianceRow[],
  prefs: ResolvedFormatPrefs
): string {
  const headers = [
    "预约 ID",
    "预约名称",
    "状态",
    "预约人",
    "设备数",
    "计划开始时间",
    "应还时间",
    "归还状态",
  ];

  const csvRows = rows.map((row) => [
    row.bookingId,
    row.bookingName,
    formatStatus(row.status),
    row.custodian || "",
    row.assetCount.toString(),
    // Datetime columns: include the time part.
    formatDateForCsv(row.scheduledStart, prefs, { includeTime: true }),
    formatDateForCsv(row.scheduledEnd, prefs, { includeTime: true }),
    formatReturnStatus(row.isOnTime, row.latenessMs),
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Custody Snapshot report.
 */
function generateCustodySnapshotCsv(
  rows: CustodySnapshotRow[],
  prefs: ResolvedFormatPrefs
): string {
  const headers = [
    "设备 ID",
    "设备名称",
    "分类",
    "存放位置",
    "保管人",
    "保管开始日期",
    "已保管天数",
    "保管数量",
    "单价",
    "总价值",
  ];

  const csvRows = rows.map((row) => [
    row.assetId,
    row.assetName,
    row.category || "",
    row.location || "",
    row.custodianName,
    // Datetime column: include the time part.
    formatDateForCsv(row.assignedAt, prefs, { includeTime: true }),
    row.daysInCustody.toString(),
    // Units held in THIS custody row (`Custody.quantity`), the multiplier
    // for this surface; null means one unit.
    (row.quantity ?? 1).toString(),
    row.valuation?.toString() || "",
    row.valuation == null
      ? ""
      : (row.valuation * (row.quantity ?? 1)).toString(),
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Format booking status for CSV (human-readable).
 */
function formatStatus(status: string): string {
  const labels: Record<string, string> = {
    DRAFT: "草稿",
    RESERVED: "已预留",
    ONGOING: "借用中",
    OVERDUE: "已超期",
    COMPLETE: "已完成",
    CANCELLED: "已取消",
    ARCHIVED: "已归档",
  };
  return labels[status] || status;
}

/**
 * Format return status for CSV - matches the UI table display.
 * Shows "On time" or the lateness duration (e.g., "4h 30m late").
 */
function formatReturnStatus(
  isOnTime: boolean,
  latenessMs: number | null
): string {
  if (isOnTime) {
    return "准时";
  }

  if (latenessMs === null) {
    return "待确认";
  }

  // Format lateness as human-readable
  const absMs = Math.abs(latenessMs);
  const minutes = Math.floor(absMs / (1000 * 60));
  const hours = Math.floor(absMs / (1000 * 60 * 60));
  const days = Math.floor(absMs / (1000 * 60 * 60 * 24));

  let value: string;
  if (days > 0) {
    const remainingHours = hours % 24;
    value = remainingHours > 0 ? `${days}天 ${remainingHours}小时` : `${days}天`;
  } else if (hours > 0) {
    const remainingMinutes = minutes % 60;
    value =
      remainingMinutes > 0
        ? `${hours}小时 ${remainingMinutes}分钟`
        : `${hours}小时`;
  } else {
    value = `${minutes}分钟`;
  }

  return latenessMs > 0 ? `延误 ${value}` : `提前 ${value}`;
}

/**
 * Assembles a CSV document, escaping EVERY cell.
 *
 * Escaping lives here and nowhere else. Headers and body cells alike pass
 * through {@link escapeCsvField}, so a contributor adding a column gets a safe
 * cell with no per-field decision to make. Cells carry user-controlled
 * workspace values — custodian and member names, categories, locations — so
 * the guarantee has to be unconditional rather than applied where it looks
 * needed.
 *
 * Callers pass raw values: a cell escaped before it arrives is escaped twice.
 *
 * @param headers - Column headers, escaped like any other cell
 * @param rows - Row cells, already stringified and formatted, NOT escaped
 * @returns The complete CSV document
 */
function buildCsv(headers: string[], rows: string[][]): string {
  return [
    headers.map(escapeCsvField).join(","),
    ...rows.map((row) => row.map(escapeCsvField).join(",")),
  ].join("\n");
}

/**
 * Escape a field for CSV format.
 */
function escapeCsvField(field: string): string {
  // Neutralize spreadsheet formula injection (CWE-1236) with the guard every
  // Shelf CSV export uses. Applied here so every report export is protected.
  const safeField = neutralizeCsvFormula(field);
  // `\r` is quoted alongside `\n`: a bare carriage return terminates a record in
  // consumers that accept CR as a line ending, so an unquoted one lets a
  // user-controlled value split the row and forge structure — which also puts
  // the injected content at the start of a "line", back inside formula range.
  if (
    safeField.includes(",") ||
    safeField.includes('"') ||
    safeField.includes("\n") ||
    safeField.includes("\r")
  ) {
    return `"${safeField.replace(/"/g, '""')}"`;
  }
  return safeField;
}

/**
 * Generate CSV for Overdue Items report.
 */
function generateOverdueItemsCsv(
  rows: OverdueItemRow[],
  prefs: ResolvedFormatPrefs
): string {
  const headers = [
    "预约 ID",
    "预约名称",
    "预约人",
    "设备数",
    "应还时间",
    "超期天数",
    "风险价值",
  ];

  const csvRows = rows.map((row) => [
    row.bookingId,
    row.bookingName,
    row.custodian || "",
    row.assetCount.toString(),
    // Datetime column: include the time part.
    formatDateForCsv(row.scheduledEnd, prefs, { includeTime: true }),
    row.daysOverdue.toString(),
    row.valueAtRisk?.toString() || "",
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Idle Assets report.
 */
function generateIdleAssetsCsv(
  rows: IdleAssetRow[],
  prefs: ResolvedFormatPrefs
): string {
  const headers = [
    "设备 ID",
    "设备名称",
    "分类",
    "存放位置",
    "最近预约日期",
    "闲置天数",
    "估值",
  ];

  const csvRows = rows.map((row) => [
    row.assetId,
    row.assetName,
    row.category || "",
    row.location || "",
    // Date-only column: no time part.
    row.lastBookedAt ? formatDateForCsv(row.lastBookedAt, prefs) : "从未",
    row.daysSinceLastUse.toString(),
    row.valuation?.toString() || "",
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Top Booked Assets report.
 */
function generateTopBookedAssetsCsv(rows: TopBookedAssetRow[]): string {
  const headers = [
    "排名",
    "设备 ID",
    "设备名称",
    "分类",
    "存放位置",
    "预约次数",
    "预约总天数",
    "平均每次预约天数",
  ];

  const csvRows = rows.map((row, index) => [
    (index + 1).toString(),
    row.assetId,
    row.assetName,
    row.category || "",
    row.location || "",
    row.bookingCount.toString(),
    row.totalDaysBooked.toString(),
    row.bookingCount > 0
      ? (row.totalDaysBooked / row.bookingCount).toFixed(1)
      : "0",
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Top Booked Kits report.
 */
function generateTopBookedKitsCsv(rows: TopBookedKitRow[]): string {
  const headers = [
    "排名",
    "套件 ID",
    "套件名称",
    "分类",
    "存放位置",
    "预约次数",
    "预约总天数",
    "平均每次预约天数",
  ];

  const csvRows = rows.map((row, index) => [
    (index + 1).toString(),
    row.kitId,
    row.kitName,
    row.category || "",
    row.location || "",
    row.bookingCount.toString(),
    row.totalDaysBooked.toString(),
    row.bookingCount > 0
      ? (row.totalDaysBooked / row.bookingCount).toFixed(1)
      : "0",
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Asset Inventory report.
 */
function generateAssetInventoryCsv(
  rows: AssetInventoryRow[],
  prefs: ResolvedFormatPrefs
): string {
  const headers = [
    "设备 ID",
    "设备名称",
    "分类",
    "存放位置",
    "状态",
    "保管人",
    "数量",
    "单价",
    "总价值",
    "创建日期",
    "二维码 ID",
    "二维码链接",
  ];

  const csvRows = rows.map((row) => [
    row.assetId,
    row.assetName,
    row.category || "",
    row.location || "",
    formatAssetStatus(row.status),
    row.custodian || "",
    // Workspace stock, the value multiplier for this surface; null means one.
    (row.quantity ?? 1).toString(),
    row.valuation?.toString() || "",
    row.valuation == null
      ? ""
      : (row.valuation * (row.quantity ?? 1)).toString(),
    // Date-only column: no time part.
    formatDateForCsv(row.createdAt, prefs),
    row.qrId || "",
    // The URL the printed code encodes, for label-printer software.
    getQrUrl(row.qrId),
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Asset Utilization report.
 */
function generateAssetUtilizationCsv(rows: AssetUtilizationRow[]): string {
  const headers = [
    "设备 ID",
    "设备名称",
    "分类",
    "存放位置",
    "预约次数",
    "使用天数",
    "总天数",
    "利用率",
  ];

  const csvRows = rows.map((row) => [
    row.assetId,
    row.assetName,
    row.category || "",
    row.location || "",
    row.bookingCount.toString(),
    row.daysInUse.toString(),
    row.totalDays.toString(),
    `${row.utilizationRate}%`,
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Asset Activity report.
 */
function generateAssetActivityCsv(
  rows: AssetActivityRow[],
  totalRows: number,
  prefs: ResolvedFormatPrefs
): string {
  const headers = [
    "日期",
    "设备 ID",
    "SAM ID",
    "二维码 ID",
    "设备名称",
    "活动类型",
    "描述",
    "原值",
    "新值",
    "操作人",
  ];

  const csvRows = rows.map((row) => [
    // Datetime column ("Date & Time"): include the time part.
    formatDateForCsv(row.occurredAt, prefs, { includeTime: true }),
    row.assetId,
    row.samId || "",
    row.qrId || "",
    row.assetName,
    formatActivityType(row.activityType),
    row.description || "",
    // Both sides of a change, names rather than ids, so a sheet can filter
    // "every move into Warehouse B" without parsing the description.
    row.changedFrom || "",
    row.changedTo || "",
    row.performedBy || "系统",
  ]);

  // A file that does not hold every counted event says why, rather than
  // ending silently: either it reached its ceiling, or assets joined or left
  // the filter while it was being written. The note is a full-width row with
  // the sentence under Description, so strict CSV parsers still read the file.
  const written = rows.length.toLocaleString("en-US");
  const total = totalRows.toLocaleString("en-US");
  const noteRow = (sentence: string) =>
    headers.map((header) => (header === "描述" ? sentence : ""));
  if (rows.length >= ACTIVITY_EXPORT_MAX_ROWS && totalRows > rows.length) {
    csvRows.push(
      noteRow(
        `导出在 ${total} 条中的第 ${written} 条停止。请缩小日期范围后导出剩余数据。`
      )
    );
  } else if (rows.length !== totalRows) {
    csvRows.push(
      noteRow(
        `本文件包含 ${written} 条记录，导出开始时统计为 ${total} 条。导出期间设备数据发生了变化；请重新导出以获取一致的文件。`
      )
    );
  }

  return buildCsv(headers, csvRows);
}

/**
 * Format asset status for CSV.
 * Labels match asset-status-badge.tsx for consistency.
 */
function formatAssetStatus(status: string): string {
  const labels: Record<string, string> = {
    AVAILABLE: "可借出",
    IN_CUSTODY: "保管中",
    CHECKED_OUT: "已借出",
  };
  return labels[status] || status;
}

/**
 * Format activity type for CSV.
 */
function formatActivityType(type: AssetActivityType): string {
  const labels: Record<AssetActivityType, string> = {
    CREATED: "设备已创建",
    UPDATED: "设备已更新",
    CUSTODY_ASSIGNED: "已分配保管",
    CUSTODY_RELEASED: "已解除保管",
    BOOKING_CHECKED_OUT: "已借出",
    BOOKING_CHECKED_IN: "已归还",
    LOCATION_CHANGED: "存放位置已变更",
    CATEGORY_CHANGED: "分类已变更",
    ARCHIVED: "已归档",
    REINSTATED: "已恢复",
  };
  return labels[type] || type;
}

/**
 * Generate CSV for Asset Distribution report.
 *
 * Exports all four breakdowns (by category, location, status and asset model)
 * in a single CSV.
 * Each section is labeled with a "Breakdown Type" column for clarity.
 */
function generateDistributionCsv(breakdown: DistributionBreakdown): string {
  const headers = [
    "统计维度",
    "分组",
    "设备数",
    "占比",
    "总估值",
  ];

  const formatRows = (
    type: string,
    rows: DistributionBreakdown["byCategory"]
  ) =>
    rows.map((row) => [
      type,
      row.groupName,
      row.assetCount.toString(),
      `${row.percentage.toFixed(1)}%`,
      row.totalValue?.toString() || "",
    ]);

  const allRows = [
    ...formatRows("分类", breakdown.byCategory),
    ...formatRows("存放位置", breakdown.byLocation),
    ...formatRows("状态", breakdown.byStatus),
    ...formatRows("设备型号", breakdown.byAssetModel),
  ];

  return buildCsv(headers, allRows);
}

/**
 * Generate CSV for the Audit Completion report.
 *
 * Columns match the UI table: raw counters, accuracy, and the lifecycle
 * dates. Status uses the shared `AUDIT_STATUS_LABELS` words so the export
 * reads the same as every badge in the app.
 */
function generateAuditCompletionCsv(
  rows: AuditCompletionRow[],
  prefs: ResolvedFormatPrefs
): string {
  const headers = [
    "盘点 ID",
    "名称",
    "状态",
    "应盘点",
    "已找到",
    "缺失",
    "异常",
    "准确率",
    "创建人",
    "开始时间",
    "截止日期",
    "完成时间",
  ];

  const csvRows = rows.map((row) => [
    row.id,
    row.name,
    AUDIT_STATUS_LABELS[row.status] || row.status,
    row.expectedAssetCount.toString(),
    row.foundAssetCount.toString(),
    // Null until completion (counter still counts "not scanned"): empty cell.
    row.missingAssetCount !== null ? row.missingAssetCount.toString() : "",
    row.unexpectedAssetCount.toString(),
    // Null accuracy (0 expected assets) exports as an empty cell, not "0%".
    row.accuracy !== null ? `${row.accuracy}%` : "",
    row.createdByName,
    // Datetime columns: include the time part; empty when unset.
    row.startedAt
      ? formatDateForCsv(row.startedAt, prefs, { includeTime: true })
      : "",
    row.dueDate
      ? formatDateForCsv(row.dueDate, prefs, { includeTime: true })
      : "",
    row.completedAt
      ? formatDateForCsv(row.completedAt, prefs, { includeTime: true })
      : "",
  ]);

  return buildCsv(headers, csvRows);
}

/**
 * Generate CSV for Monthly Booking Trends report.
 */
function generateMonthlyBookingTrendsCsv(
  rows: MonthlyBookingTrendRow[]
): string {
  const headers = [
    "月份",
    "新建预约数",
    "完成预约数",
    "预约设备数",
    "环比变化",
  ];

  const csvRows = rows.map((row) => [
    row.month,
    row.bookingsCreated.toString(),
    row.bookingsCompleted.toString(),
    row.uniqueAssetsBooked.toString(),
    row.momChange !== null
      ? `${row.momChange > 0 ? "+" : ""}${row.momChange}%`
      : "—",
  ]);

  return buildCsv(headers, csvRows);
}
