/**
 * Reports Registry
 *
 * Single source of truth for all available reports. Each report is defined
 * with its metadata, supported filters, and capabilities. The registry is
 * consumed by:
 * - Reports index page (to render the grid of available reports)
 * - Report runner (to validate reportId and load configuration)
 * - Export endpoint (to validate export requests)
 *
 * @see {@link file://./types.ts}
 * @see {@link file://../../routes/_layout+/reports._index.tsx}
 */

import type { ReportDefinition } from "./types";

/**
 * All available reports. Order determines display order in the reports index.
 *
 * Reports are grouped by category:
 * - overview: Cross-cutting reports (inventory snapshots, distributions)
 * - bookings: Booking lifecycle and compliance
 * - assets: Asset-specific activity and utilization
 * - custody: Custody tracking and history
 * - audits: Audit completion and compliance
 */
export const REPORTS: ReportDefinition[] = [
  // -------------------------------------------------------------------------
  // Booking Reports
  // -------------------------------------------------------------------------
  {
    id: "booking-compliance",
    title: "预约合规",
    description: "跟踪预约生命周期：准时借出、延迟归还与超期项目。",
    category: "bookings",
    icon: "ClipboardCheck",
    enabled: true, // R2 — the first report we're building
    filters: [
      { type: "status", label: "Status", multi: true },
      { type: "team_member", label: "Custodian", multi: false },
      { type: "location", label: "Location", multi: true },
      { type: "category", label: "Category", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: true,
    exportable: true,
  },
  {
    id: "top-booked-assets",
    title: "热门预约设备",
    description: "查看预约最频繁的设备及其使用模式。",
    category: "bookings",
    icon: "TrendingUp",
    enabled: true, // R3
    filters: [
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: true,
    exportable: true,
  },
  {
    id: "top-booked-kits",
    title: "热门预约套件",
    description: "查看预约最频繁的套件及其使用模式。",
    category: "bookings",
    icon: "Boxes",
    enabled: true,
    filters: [
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: false },
    ],
    hasChart: false,
    exportable: true,
  },
  {
    id: "monthly-booking-trends",
    title: "月度预约趋势",
    description: "按月份对比预约数量变化趋势。",
    category: "bookings",
    icon: "BarChart3",
    enabled: true, // R9
    filters: [
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: true,
    exportable: true, // Monthly breakdown table can be exported
  },
  {
    id: "overdue-items",
    title: "超期项目",
    description: "实时查看当前所有需要处理的超期预约。",
    category: "bookings",
    icon: "AlertTriangle",
    enabled: true, // R6
    filters: [
      { type: "team_member", label: "Custodian", multi: false },
      { type: "location", label: "Location", multi: true },
      { type: "category", label: "Category", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: false,
    exportable: true,
  },

  // -------------------------------------------------------------------------
  // Asset Reports
  // -------------------------------------------------------------------------
  {
    id: "asset-inventory",
    title: "资产清单",
    description: "设备资产的完整快照，支持筛选与导出。",
    category: "assets",
    icon: "Package",
    enabled: true, // R1
    filters: [
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: true },
      { type: "status", label: "Status", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: false,
    exportable: true,
  },
  {
    id: "asset-activity",
    title: "资产活动汇总",
    description: "全部设备的活动历史，包括变更、保管与预约。",
    category: "assets",
    icon: "Activity",
    enabled: true, // R7
    filters: [
      { type: "asset", label: "Asset", multi: false },
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: true,
    exportable: true,
  },
  {
    id: "asset-utilization",
    title: "资产利用率",
    description: "根据预约与保管时长衡量设备使用效率。",
    category: "assets",
    icon: "PieChart",
    enabled: true, // R8
    filters: [
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: true,
    exportable: true,
  },
  {
    id: "idle-assets",
    title: "闲置资产",
    description: "查找近期未预约或未借出的设备。",
    category: "assets",
    icon: "Clock",
    enabled: true, // R4
    filters: [
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: false,
    exportable: true,
  },
  {
    id: "distribution",
    title: "资产分布",
    description: "按分类、位置和状态统计设备，用于库存规划。",
    category: "assets",
    icon: "LayoutGrid",
    enabled: true, // R10
    filters: [
      { type: "category", label: "Category", multi: true },
      { type: "location", label: "Location", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: true,
    exportable: true,
  },

  // -------------------------------------------------------------------------
  // Custody Reports
  // -------------------------------------------------------------------------
  {
    id: "custody-snapshot",
    title: "保管快照",
    description: "查看当前所有保管中的设备及保管人。",
    category: "custody",
    icon: "Users",
    enabled: true, // R5
    filters: [
      { type: "team_member", label: "Team Member", multi: false },
      { type: "location", label: "Location", multi: true },
      { type: "category", label: "Category", multi: true },
      { type: "asset_model", label: "Asset model", multi: true },
      { type: "custom_field", label: "Custom field", multi: true },
    ],
    hasChart: false,
    exportable: true,
  },

  // -------------------------------------------------------------------------
  // Audit Reports
  // -------------------------------------------------------------------------
  {
    id: "audit-completion",
    title: "盘点完成情况",
    description: "跟踪盘点完成率、超期盘点与缺失设备。",
    category: "audits",
    icon: "ClipboardCheck",
    enabled: true,
    filters: [],
    hasChart: false,
    exportable: true,
  },
];

/**
 * Get a report definition by ID.
 *
 * @param reportId - The report's unique identifier
 * @returns The report definition, or undefined if not found
 */
export function getReportById(reportId: string): ReportDefinition | undefined {
  return REPORTS.find((r) => r.id === reportId);
}

/**
 * Get all enabled reports.
 *
 * @returns Array of reports that are currently enabled
 */
export function getEnabledReports(): ReportDefinition[] {
  return REPORTS.filter((r) => r.enabled);
}

/**
 * Get reports grouped by category.
 *
 * @returns Object with category keys and arrays of reports
 */
export function getReportsByCategory(): Record<string, ReportDefinition[]> {
  return REPORTS.reduce(
    (acc, report) => {
      const category = report.category;
      if (!acc[category]) {
        acc[category] = [];
      }
      acc[category].push(report);
      return acc;
    },
    {} as Record<string, ReportDefinition[]>
  );
}

/** Category metadata for display */
export const REPORT_CATEGORIES: Record<
  ReportDefinition["category"],
  { label: string; description: string }
> = {
  overview: {
    label: "总览",
    description: "整体快照与分布",
  },
  bookings: {
    label: "预约",
    description: "预约生命周期与合规跟踪",
  },
  assets: {
    label: "设备",
    description: "设备活动、利用率与库存",
  },
  custody: {
    label: "保管",
    description: "保管分配与历史",
  },
  audits: {
    label: "盘点",
    description: "盘点完成情况与合规",
  },
};
