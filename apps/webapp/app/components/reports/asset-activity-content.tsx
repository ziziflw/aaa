/**
 * @file Asset Activity report content.
 *
 * Renders the body of the "Asset Activity" report: a hero section summarising
 * total activity counts (assignments, check-ins/outs, most active asset) plus
 * a chronological table of recent asset events with semantic activity-type
 * badges and a plain-words description of each change.
 *
 * The route owns data fetching, loader/action wiring, and row-click
 * navigation; this component only renders the report body it is handed.
 *
 * @see {@link file://./../../routes/_layout+/reports.$reportId.tsx}
 * @see {@link file://./report-table.tsx}
 * @see {@link file://./report-empty-state.tsx}
 */

import { useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";

import { ReportEmptyState } from "~/components/reports/report-empty-state";
import {
  AssetCell,
  DateCell,
  ReportTable,
} from "~/components/reports/report-table";
import type {
  AssetActivityRow,
  AssetActivityType,
  ReportKpi,
} from "~/modules/reports/types";
import { tw } from "~/utils/tw";

/**
 * One change's description in the Details column.
 *
 * Table cells never wrap; this one does, so a long change such as
 * "Location changed: Main warehouse → Unit 4, Leeds" stays readable. A
 * rewritten asset description can run to pages, so three lines show, and a
 * "Show more" button (reachable by keyboard and touch) opens the rest in
 * place. The button appears only when the text is actually cut off.
 *
 * @param props.text - The row's plain-words description
 */
const DESCRIPTION_LABELS: Record<string, string> = {
  "Asset created": "设备创建",
  "Asset updated": "设备更新",
  "Checked out": "已借出",
  "Checked in": "已归还",
  "Location changed": "位置变更",
  "Category changed": "分类变更",
  Archived: "已归档",
  Reinstated: "已恢复",
};

function DetailsCell({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);

  /**
   * Measures the collapsed text when it mounts or re-renders. A ref callback
   * rather than an effect: it runs with the laid-out element in hand.
   */
  const measure = (element: HTMLSpanElement | null) => {
    if (!element || expanded) return;
    const isClamped = element.scrollHeight > element.clientHeight;
    if (isClamped !== clamped) setClamped(isClamped);
  };

  return (
    <div className="flex min-w-48 max-w-xs flex-col items-start gap-1">
      <span
        ref={measure}
        className={tw(
          "whitespace-normal text-gray-700",
          !expanded && "line-clamp-3"
        )}
      >
        {DESCRIPTION_LABELS[text] ?? text}
      </span>
      {clamped || expanded ? (
        <button
          type="button"
          className="text-xs font-medium text-primary-700 underline-offset-2 hover:underline focus-visible:underline"
          aria-expanded={expanded}
          // The row itself opens the asset; this button only toggles the text.
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((open) => !open);
          }}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Column definitions for the Asset Activity table. They live at module scope
 * so the table receives the same array on every render.
 */
const ASSET_ACTIVITY_COLUMNS: ColumnDef<AssetActivityRow>[] = [
  {
    accessorKey: "assetName",
    header: "设备",
    cell: ({ row }) => (
      <AssetCell
        name={row.original.assetName}
        thumbnailImage={row.original.thumbnailImage}
        mainImage={row.original.mainImage}
        assetId={row.original.assetId}
        assetModel={row.original.assetModel}
      />
    ),
  },
  {
    accessorKey: "activityType",
    header: "活动",
    cell: ({ row }) => {
      const type = row.original.activityType;
      // Plain English labels — no jargon or internal codes
      // Keyed by every activity type, so a new type cannot ship without its
      // label and color.
      const labels: Record<AssetActivityType, string> = {
        CREATED: "设备创建",
        UPDATED: "设备更新",
        CUSTODY_ASSIGNED: "分配给成员",
        CUSTODY_RELEASED: "成员归还",
        BOOKING_CHECKED_OUT: "已借出",
        BOOKING_CHECKED_IN: "已归还",
        LOCATION_CHANGED: "位置变更",
        CATEGORY_CHANGED: "分类变更",
        ARCHIVED: "已归档",
        REINSTATED: "已恢复",
      };
      // Semantic colors for activity types
      const colors: Record<AssetActivityType, string> = {
        CREATED: "bg-green-100 text-green-700",
        UPDATED: "bg-blue-100 text-blue-700",
        CUSTODY_ASSIGNED: "bg-violet-100 text-violet-700",
        CUSTODY_RELEASED: "bg-violet-100 text-violet-700",
        BOOKING_CHECKED_OUT: "bg-orange-100 text-orange-700",
        BOOKING_CHECKED_IN: "bg-green-100 text-green-700",
        LOCATION_CHANGED: "bg-blue-100 text-blue-700",
        CATEGORY_CHANGED: "bg-blue-100 text-blue-700",
        // Taken out of service and back: neutral, like the archived badge.
        ARCHIVED: "bg-gray-100 text-gray-700",
        REINSTATED: "bg-gray-100 text-gray-700",
      };
      return (
        <span
          className={tw(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
            colors[type] || "bg-gray-100 text-gray-700"
          )}
        >
          {labels[type] || type}
        </span>
      );
    },
  },
  {
    accessorKey: "description",
    header: "详情",
    cell: ({ row }) => <DetailsCell text={row.original.description} />,
  },
  {
    accessorKey: "performedBy",
    header: "操作人",
    cell: ({ row }) =>
      row.original.performedBy || <span className="text-gray-400">System</span>,
  },
  {
    accessorKey: "occurredAt",
    header: "日期与时间",
    // `includeTime` renders date + time in the user's format, matching the
    // "Date & Time" column header.
    cell: ({ row }) => <DateCell date={row.original.occurredAt} includeTime />,
  },
];

/** Props for {@link AssetActivityContent}. */
type Props = {
  /** Asset activity rows for the table body. */
  rows: AssetActivityRow[];
  /** KPI values for the hero metrics (`total_activities`, `custody_changes`, `booking_activities`, `most_active_asset`). */
  kpis: ReportKpi[];
  /** Total row count shown in the table header pill. */
  totalRows: number;
  /** Click handler for table rows; usually navigates to the related asset/booking. */
  onRowClick?: (row: AssetActivityRow) => void;
};

/**
 * Renders the Asset Activity report body — hero KPIs, activity-type legend,
 * and the recent activity table.
 */
export function AssetActivityContent({
  rows,
  kpis,
  totalRows,
  onRowClick,
}: Props) {
  // Stable reference is guaranteed by `ASSET_ACTIVITY_COLUMNS` living at
  // module scope (see its JSDoc for why that matters).
  const columns = ASSET_ACTIVITY_COLUMNS;

  // Extract KPI values
  const totalActivities =
    (kpis.find((k) => k.id === "total_activities")?.rawValue as number) || 0;
  const custodyChanges =
    (kpis.find((k) => k.id === "custody_changes")?.rawValue as number) || 0;
  const bookingActivities =
    (kpis.find((k) => k.id === "booking_activities")?.rawValue as number) || 0;
  const mostActiveAsset =
    kpis.find((k) => k.id === "most_active_asset")?.value || "—";

  return (
    <div className="flex flex-col gap-4">
      {/* Hero section */}
      <div className="rounded border border-gray-200 bg-white">
        <div className="flex flex-col gap-4 p-4 md:flex-row md:items-center md:justify-between md:p-6">
          {/* Main metric */}
          <div className="flex items-center gap-4">
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-semibold text-gray-900">
                {totalActivities}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-sm font-medium text-gray-700">
                活动总数
              </span>
            </div>
          </div>

          {/* Supporting stats */}
          <div className="flex gap-6 border-t border-gray-100 pt-3 md:border-l md:border-t-0 md:pl-6 md:pt-0">
            <div className="flex flex-col">
              <span className="text-xs text-gray-500">分配</span>
              <span className="text-lg font-medium text-gray-900">
                {custodyChanges}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-xs text-gray-500">借还次数</span>
              <span className="text-lg font-medium text-gray-900">
                {bookingActivities}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-xs text-gray-500">最活跃设备</span>
              <span
                className="max-w-[120px] truncate text-lg font-medium text-gray-900"
                title={mostActiveAsset}
              >
                {mostActiveAsset}
              </span>
            </div>
          </div>
        </div>

        {/* Activity types legend */}
        <div className="border-t border-gray-100 bg-gray-50 px-4 py-3 md:px-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="text-xs font-medium text-gray-700">
              活动类型：
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">
              设备创建
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">
              更新 / 移动
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-700">
              保管变更
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-700">
              已借出
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">
              已归还
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
              归档 / 恢复
            </span>
          </div>
        </div>
      </div>

      {/* Data table */}
      <div className="overflow-hidden rounded border border-gray-200 bg-white">
        <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-3 md:px-6">
          <h3 className="text-sm font-semibold text-gray-900">最近活动</h3>
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
            {totalRows}
          </span>
        </div>
        <ReportTable
          data={rows}
          columns={columns}
          onRowClick={onRowClick}
          emptyContent={
            <ReportEmptyState
              reason="no_data"
              title="No activity"
              description="No asset activity recorded in this timeframe."
            />
          }
        />
      </div>
    </div>
  );
}
