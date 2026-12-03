/**
 * @file Report content dispatcher.
 *
 * Routes the loader's payload to the right per-report Content component
 * based on `reportId`. Also owns the empty-state branch so the route
 * page doesn't have to know about it.
 *
 * This is the seam where the route-loaded payload (loosely typed via
 * `ReportPayload<any>` upstream) gets cast to the per-report row type
 * each Content component expects. The casts mirror what the original
 * inline switch in the route did before the extraction.
 *
 * @see {@link file://./../../routes/_layout+/reports.$reportId.tsx}
 */

import { useLocation } from "react-router";
import type {
  AssetActivityRow,
  AssetInventoryRow,
  AssetUtilizationRow,
  AuditCompletionRow,
  BookingComplianceRow,
  ChartSeries,
  ComplianceData,
  CustodySnapshotRow,
  DistributionBreakdown,
  IdleAssetRow,
  MonthlyBookingTrendRow,
  OverdueItemRow,
  ReportKpi,
  ResolvedTimeframe,
  TopBookedAssetRow,
  TopBookedKitRow,
} from "~/modules/reports/types";

import { AssetActivityContent } from "./asset-activity-content";
import { AssetDistributionContent } from "./asset-distribution-content";
import { AssetInventoryContent } from "./asset-inventory-content";
import { AssetUtilizationContent } from "./asset-utilization-content";
import { AuditCompletionContent } from "./audit-completion-content";
import { BookingComplianceContent } from "./booking-compliance-content";
import { CustodySnapshotContent } from "./custody-snapshot-content";
import { IdleAssetsContent } from "./idle-assets-content";
import { MonthlyBookingTrendsContent } from "./monthly-booking-trends-content";
import { OverdueItemsContent } from "./overdue-items-content";
import { ReportEmptyState } from "./report-empty-state";
import { TopBookedAssetsContent } from "./top-booked-assets-content";
import { TopBookedKitsContent } from "./top-booked-kits-content";
import type { ReportRowHandlers } from "./use-report-row-handlers";

/** Props for {@link ReportContentSwitch}. */
type Props = {
  /** Active report id; drives which Content component renders. */
  reportId: string;
  /** Page slice of rows for this report (typed loosely; cast per
   *  branch to the report's row type). */
  rows: unknown[];
  /** KPI cards aggregated for the page. */
  kpis: ReportKpi[];
  /** Total row count across all pages (display in tables). */
  totalRows: number;
  /** Resolved timeframe — used by some Content components for the
   *  hero label. */
  timeframe: ResolvedTimeframe;
  /** Booking-compliance-only payload extra. */
  complianceData?: ComplianceData;
  /** Top-booked-assets-only payload extra (the singular #1 asset). */
  topBookedAsset?: TopBookedAssetRow | null;
  /** Top-booked-kits-only payload extra (the singular #1 kit). */
  topBookedKit?: TopBookedKitRow | null;
  /** Distribution-only payload extra. */
  distributionBreakdown?: DistributionBreakdown;
  /** Monthly-booking-trends-only payload extra. */
  chartSeries?: ChartSeries[];
  /** Stable row-click handlers from `useReportRowHandlers`. */
  handlers: ReportRowHandlers;
  /** Whether the filter bar narrows the report. An empty result then means
   *  "nothing matches", not "nothing happened in the timeframe". */
  hasActiveFilters?: boolean;
};

/**
 * Renders the right Content component for `reportId`, or an empty
 * state when there are no rows.
 */
export function ReportContentSwitch({
  reportId,
  rows,
  kpis,
  totalRows,
  timeframe,
  complianceData,
  topBookedAsset,
  topBookedKit,
  distributionBreakdown,
  chartSeries,
  handlers,
  hasActiveFilters = false,
}: Props) {
  const { search } = useLocation();

  // Distribution is the one report with no row table — it's purely
  // donut-driven, so `hasData` is meaningless there. Always render it
  // and let `AssetDistributionContent` handle its own empty state.
  if (reportId === "distribution") {
    return (
      <AssetDistributionContent
        kpis={kpis}
        distributionBreakdown={distributionBreakdown}
      />
    );
  }

  // Every other report falls back to a shared empty state when no
  // rows came back. Rows can be empty while `totalRows` is not: the URL's
  // `page` is past the last page (filter dropdowns keep `page`), so offer
  // the way back to page 1 instead of claiming nothing matches.
  if (rows.length === 0 && totalRows > 0) {
    const firstPage = new URLSearchParams(search);
    firstPage.delete("page");
    return (
      <div className="rounded border border-gray-200 bg-white">
        <ReportEmptyState
          reason="no_results"
          title="No results on this page"
          description={`This page is past the end of the ${totalRows.toLocaleString()} matching results.`}
          ctaTo={`?${firstPage.toString()}`}
          ctaLabel="Go to page 1"
        />
      </div>
    );
  }

  // With filters on, the filters are the likely cause of an empty report,
  // so say so instead of the report's "nothing happened yet" copy.
  if (rows.length === 0 && hasActiveFilters) {
    return (
      <div className="rounded border border-gray-200 bg-white">
        <ReportEmptyState reason="no_results" />
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="rounded border border-gray-200 bg-white">
        <ReportEmptyState
          reason="no_data"
          title={getEmptyStateTitle(reportId)}
          description={getEmptyStateDescription(reportId)}
          ctaTo={getEmptyStateCta(reportId)?.to}
          ctaLabel={getEmptyStateCta(reportId)?.label}
        />
      </div>
    );
  }

  switch (reportId) {
    case "booking-compliance":
      return (
        <BookingComplianceContent
          rows={rows as BookingComplianceRow[]}
          complianceData={complianceData}
          totalBookings={totalRows}
          timeframeLabel={timeframe.label}
          onRowClick={handlers.onBookingRowClick}
        />
      );

    case "overdue-items":
      return (
        <OverdueItemsContent
          rows={rows as OverdueItemRow[]}
          kpis={kpis}
          totalRows={totalRows}
          onRowClick={handlers.onBookingRowClick}
        />
      );

    case "idle-assets":
      return (
        <IdleAssetsContent
          rows={rows as IdleAssetRow[]}
          kpis={kpis}
          totalRows={totalRows}
          timeframeLabel={timeframe.label}
          onRowClick={handlers.onAssetRowClick}
        />
      );

    case "custody-snapshot":
      return (
        <CustodySnapshotContent
          rows={rows as CustodySnapshotRow[]}
          kpis={kpis}
          totalRows={totalRows}
          onRowClick={handlers.onAssetRowClick}
        />
      );

    case "top-booked-assets":
      return (
        <TopBookedAssetsContent
          rows={rows as TopBookedAssetRow[]}
          kpis={kpis}
          totalRows={totalRows}
          timeframeLabel={timeframe.label}
          topBookedAsset={topBookedAsset}
          onRowClick={handlers.onAssetRowClick}
        />
      );

    case "top-booked-kits":
      return (
        <TopBookedKitsContent
          rows={rows as TopBookedKitRow[]}
          kpis={kpis}
          totalRows={totalRows}
          timeframeLabel={timeframe.label}
          topBookedKit={topBookedKit}
          onRowClick={handlers.onKitRowClick}
        />
      );

    case "asset-inventory":
      return (
        <AssetInventoryContent
          rows={rows as AssetInventoryRow[]}
          kpis={kpis}
          totalRows={totalRows}
          onRowClick={handlers.onAssetRowClick}
        />
      );

    case "monthly-booking-trends":
      return (
        <MonthlyBookingTrendsContent
          rows={rows as MonthlyBookingTrendRow[]}
          kpis={kpis}
          totalRows={totalRows}
          chartSeries={chartSeries}
        />
      );

    case "asset-utilization":
      return (
        <AssetUtilizationContent
          rows={rows as AssetUtilizationRow[]}
          kpis={kpis}
          totalRows={totalRows}
          onRowClick={handlers.onAssetRowClick}
        />
      );

    case "asset-activity":
      return (
        <AssetActivityContent
          rows={rows as AssetActivityRow[]}
          kpis={kpis}
          totalRows={totalRows}
          onRowClick={handlers.onAssetRowClick}
        />
      );

    case "audit-completion":
      return (
        <AuditCompletionContent
          rows={rows as AuditCompletionRow[]}
          kpis={kpis}
          totalRows={totalRows}
          timeframeLabel={timeframe.label}
          onRowClick={handlers.onAuditRowClick}
        />
      );

    default:
      return (
        <ReportEmptyState
          reason="error"
          title="Report not implemented"
          description="This report type is not yet supported."
        />
      );
  }
}

// -----------------------------------------------------------------------------
// Empty-state copy
//
// Reports are analytics views, not action prompts. The primary guidance
// should help users find data (expand timeframe, adjust filters), not
// necessarily create new data.
// -----------------------------------------------------------------------------

function getEmptyStateTitle(reportId: string): string {
  switch (reportId) {
    case "booking-compliance":
      return "没有可分析的预约";
    case "overdue-items":
      return "暂无超期预约";
    case "idle-assets":
      return "暂无闲置设备";
    case "custody-snapshot":
      return "暂无保管中的设备";
    case "top-booked-assets":
      return "暂无预约活动";
    case "top-booked-kits":
      return "暂无套件预约活动";
    case "distribution":
      return "暂无设备";
    case "asset-inventory":
      return "库存中没有设备";
    case "monthly-booking-trends":
      return "暂无预约数据";
    case "asset-utilization":
      return "暂无使用率数据";
    case "asset-activity":
      return "暂无活动记录";
    case "audit-completion":
      return "没有可分析的盘点";
    default:
      return "所选时间范围内没有数据";
  }
}

function getEmptyStateDescription(reportId: string): string {
  switch (reportId) {
    case "booking-compliance":
      // This is an analytics report - focus on finding data, not creating it.
      // The report analyzes check-out/check-in compliance for bookings that
      // fall within the selected timeframe.
      return "该报表统计预约是否按时借出和归还。可选择更长的时间范围查看历史合规指标。";
    case "overdue-items":
      return "所有预约均正常，当前没有超期项目。";
    case "idle-assets":
      return "所选时间范围内设备均有使用。可调整闲置阈值查找利用率较低的设备。";
    case "custody-snapshot":
      return "当前没有成员保管设备。分配保管权后设备会显示在这里。";
    case "top-booked-assets":
      return "所选时间范围内没有设备预约。可选择更长的时间范围查看预约活动。";
    case "top-booked-kits":
      return "所选时间范围内没有套件预约。可选择更长的时间范围查看预约活动。";
    case "distribution":
      return "添加设备后，可按分类、位置和状态查看分布。";
    case "asset-inventory":
      return "库存为空。添加设备后即可在此筛选和导出。";
    case "monthly-booking-trends":
      return "所选时间范围内没有预约。可选择更长的时间范围查看趋势。";
    case "asset-utilization":
      return "所选时间范围内没有预约活动。设备需要预约才能计算使用率。";
    case "asset-activity":
      return "所选时间范围内没有设备活动。设备更新、预约或保管变更后会显示活动。";
    case "audit-completion":
      // Orgs without the audits add-on simply have no sessions, so this
      // doubles as their empty state. Keep it about finding data.
      return "所选时间范围内没有盘点。可选择更长的时间范围查看已完成盘点和结果。";
    default:
      return "请选择其他时间范围查看该报表数据。";
  }
}

/**
 * Returns a CTA for the empty state, if appropriate. For analytics
 * reports we intentionally return `null` because "create new data"
 * isn't the right action when viewing reports — the user came here
 * to analyze, not to create.
 */
function getEmptyStateCta(
  _reportId: string
): { to: string; label: string } | null {
  // For now, no reports have a CTA in their empty state.
  // The appropriate action is to adjust the timeframe, which is
  // already available via the TimeframePicker above.
  return null;
}
