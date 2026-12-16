/**
 * 菠萝后台导航配置。
 *
 * 只控制展示层菜单；真正的权限仍由各路由 loader/action 的
 * requirePermission 与资源归属校验决定。
 */
import type { LucideIcon } from "lucide-react";
import {
  BarChart3,
  CalendarDays,
  ClipboardList,
  History,
  LayoutDashboard,
  MapPin,
  Package,
  ScanLine,
  Settings,
  Tags,
  UserRound,
  Users,
} from "lucide-react";
import { QR_FEATURES_ENABLED } from "~/config/features";
import type { PineappleRole } from "./role";
import { isAdminLike, isManagerLike } from "./role";

export type PineappleNavItem = {
  title: string;
  href: string;
  icon: LucideIcon;
  /** 允许看到该入口的角色；空表示全部角色可见。 */
  roles?: PineappleRole[];
  /** 是否要求完整工作空间（Team）而非个人空间。 */
  requiresTeam?: boolean;
  badge?: number;
};

export type PineappleNavGroup = {
  title: string;
  items: PineappleNavItem[];
};

export const NAV_GROUPS: PineappleNavGroup[] = [
  {
    title: "工作台",
    items: [
      {
        title: "总览",
        href: "/home",
        icon: LayoutDashboard,
        // 与权限矩阵一致：只有 Owner / Admin 拥有 dashboard:read
        roles: ["OWNER", "ADMIN"],
      },
    ],
  },
  {
    title: "设备",
    items: [
      { title: "设备列表", href: "/assets", icon: Package },
      {
        title: "设备分类",
        href: "/categories",
        icon: Tags,
        roles: ["OWNER", "ADMIN"],
      },
      {
        title: "存放位置",
        href: "/locations",
        icon: MapPin,
        roles: ["OWNER", "ADMIN", "MANAGER"],
      },
    ],
  },
  {
    title: "预约与借还",
    items: [
      {
        title: "预约管理",
        href: "/bookings",
        icon: ClipboardList,
        requiresTeam: true,
        badge: 0,
      },
      {
        title: "预约日历",
        href: "/calendar",
        icon: CalendarDays,
        requiresTeam: true,
      },
      {
        title: "扫码借还",
        href: "/scanner",
        icon: ScanLine,
        requiresTeam: true,
      },
    ],
  },
  {
    title: "人员",
    items: [
      {
        title: "团队成员",
        href: "/settings/team",
        icon: Users,
        roles: ["OWNER", "ADMIN"],
      },
      { title: "我的借用", href: "/me/bookings", icon: History },
      { title: "我的设备", href: "/me/assets", icon: UserRound },
    ],
  },
  {
    title: "统计与记录",
    items: [
      {
        title: "统计报表",
        href: "/reports",
        icon: BarChart3,
        roles: ["OWNER", "ADMIN"],
      },
    ],
  },
  {
    title: "系统",
    items: [
      {
        title: "工作空间设置",
        href: "/settings/general",
        icon: Settings,
        roles: ["OWNER", "ADMIN"],
      },
    ],
  },
];

export function filterNavForRole(
  groups: PineappleNavGroup[],
  role: PineappleRole,
  isPersonalWorkspace: boolean
) {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (item.requiresTeam && isPersonalWorkspace) return false;
        if (item.href === "/scanner" && !QR_FEATURES_ENABLED) return false;
        if (!item.roles?.length) return true;
        return item.roles.includes(role);
      }),
    }))
    .filter((group) => group.items.length > 0);
}

export const PAGE_TITLES: Record<string, string> = {
  "/home": "总览",
  "/assets": "设备列表",
  "/assets/new": "新增设备",
  "/categories": "设备分类",
  "/locations": "存放位置",
  "/locations/new": "新增位置",
  "/bookings": "预约管理",
  "/bookings/new": "新建预约",
  "/calendar": "预约日历",
  "/scanner": "扫码借还",
  "/settings/team": "团队成员",
  "/settings/team/users": "成员列表",
  "/settings/team/invites": "邀请记录",
  "/settings/general": "工作空间设置",
  "/reports": "统计报表",
  "/me/bookings": "我的借用",
  "/me/assets": "我的设备",
  "/account-details": "账户设置",
};

export function pageTitleForPath(pathname: string) {
  if (PAGE_TITLES[pathname]) return PAGE_TITLES[pathname];
  if (pathname.startsWith("/assets/")) return "设备详情";
  if (pathname.startsWith("/bookings/")) return "预约详情";
  if (pathname.startsWith("/account-details")) return "账户设置";
  if (pathname.startsWith("/settings")) return "工作空间设置";
  if (pathname.startsWith("/reports")) return "统计报表";
  return "页面";
}

/** 供外壳使用的图标/权限辅助，避免页面重复判断。 */
export function canManageTeam(role: PineappleRole) {
  return isAdminLike(role);
}

export function canApproveBookings(role: PineappleRole) {
  return isManagerLike(role);
}
