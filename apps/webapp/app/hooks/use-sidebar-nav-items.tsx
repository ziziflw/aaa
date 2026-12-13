import type { ReactNode } from "react";
import { useMemo } from "react";
import {
  AlarmClockIcon,
  BellIcon,
  BoxesIcon,
  CalendarRangeIcon,
  ChartLineIcon,
  ClipboardCheckIcon,
  FileBarChartIcon,
  HomeIcon,
  MapPinIcon,
  MessageCircleIcon,
  Package,
  PackageOpenIcon,
  QrCodeIcon,
  ScanBarcodeIcon,
  SettingsIcon,
  TagsIcon,
  UsersRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { useLoaderData } from "react-router";
import { UpgradeMessage } from "~/components/marketing/upgrade-message";
import When from "~/components/when/when";
import type { loader } from "~/routes/_layout+/_layout";
import { isPersonalOrg } from "~/utils/organization";
import type { AdminArea } from "~/utils/permissions/admin-areas";
import { canSeeAdminArea } from "~/utils/permissions/admin-areas";
import {
  visibleSettingsTabs,
  visibleTeamTabs,
} from "~/utils/permissions/settings-tabs";
import { useCurrentOrganization } from "./use-current-organization";
import { useOrganizationRoles } from "./use-organization-roles";
import { useRememberedListHref } from "./use-remembered-list-href";

type BaseNavItem = {
  title: string;
  hidden?: boolean;
  Icon: LucideIcon;
  disabled?: boolean | { reason: ReactNode };
  badge?: {
    show: boolean;
    variant?: "unread";
    /** A number to show next to the title, e.g. requests waiting for a decision. */
    count?: number;
  };
};

export type ChildNavItem = BaseNavItem & {
  type: "child";
  to: string;
  target?: string;
};

export type ParentNavItem = BaseNavItem & {
  type: "parent";
  children: Omit<ChildNavItem, "type" | "Icon">[];
};

type LabelNavItem = Omit<BaseNavItem, "Icon"> & {
  type: "label";
};

type ButtonNavItem = BaseNavItem & {
  type: "button";
  onClick: () => void;
};

export type NavItem =
  | ChildNavItem
  | ParentNavItem
  | LabelNavItem
  | ButtonNavItem;

/**
 * The sidebar's navigation items for the current member and workspace.
 * Admin areas, Team and Workspace settings show with the matrix grant of the
 * page they open (`admin-areas.ts`, `settings-tabs.ts`); hidden items are
 * removed before the lists are returned.
 *
 * @returns The top and bottom menu items, hidden entries already removed
 */
export function useSidebarNavItems() {
  const {
    isAdmin,
    canUseBookings,
    subscription,
    unreadUpdatesCount,
    pendingApprovalCount,
  } = useLoaderData<typeof loader>();
  const roles = useOrganizationRoles();
  const currentOrganization = useCurrentOrganization();
  // Lists open on their remembered filters, so the loader need not redirect.
  const withListFilters = useRememberedListHref();
  const isPersonalOrganization = isPersonalOrg(currentOrganization);

  /** Each admin area shows with the matrix grant of the page it opens. */
  const can = (area: AdminArea) => canSeeAdminArea({ roles, area });
  const settingsTabs = visibleSettingsTabs({
    roles,
    isPersonalOrg: isPersonalOrganization,
  }).map((t) => t.to);
  // The Team entries are listed even in personal workspaces (disabled with an
  // upgrade reason), so their visibility ignores the personal-workspace rule.
  const teamTabsAnyWorkspace = visibleTeamTabs({
    roles,
    isPersonalOrg: false,
  }).map((t) => t.to);
  const showTeam = teamTabsAnyWorkspace.length > 0;
  const showWorkspaceSettings = settingsTabs.some((t) => t !== "team");

  const bookingDisabled = useMemo(() => {
    if (canUseBookings) {
      return false;
    }

    return {
      reason: (
        <div>
          <h5>Disabled</h5>
          <p>
            Booking is a premium feature only available for Team workspaces.
          </p>

          <When truthy={!!subscription} fallback={<UpgradeMessage />}>
            <p>Please switch to your team workspace to access this feature.</p>
          </When>
        </div>
      ),
    };
  }, [canUseBookings, subscription]);

  /**
   * Personal workspaces can't invite registered users. Rather than hide the
   * "Users" / "Pending invites" items, we show them disabled with an upgrade
   * reason, mirroring how bookings are surfaced on Personal workspaces.
   */
  const teamInviteDisabled = useMemo(() => {
    if (!isPersonalOrganization) {
      return false;
    }

    return { reason: "Inviting users is available on Team workspaces" };
  }, [isPersonalOrganization]);

  const topMenuItems: NavItem[] = [
    {
      type: "child",
      title: "管理后台",
      to: "/admin-dashboard/users",
      Icon: ChartLineIcon,
      hidden: !isAdmin,
    },
    {
      type: "label",
      title: "设备管理",
    },
    {
      type: "child",
      title: "总览",
      to: "/home",
      Icon: HomeIcon,
      hidden: !can("home"),
    },
    {
      type: "child",
      title: "设备",
      to: withListFilters("/assets"),
      Icon: PackageOpenIcon,
    },
    {
      type: "child",
      title: "套件",
      to: withListFilters("/kits"),
      Icon: Package,
    },
    {
      type: "child",
      title: "设备分类",
      to: "/categories",
      Icon: BoxesIcon,
      hidden: !can("categories"),
    },
    {
      type: "child",
      title: "标签",
      to: "/tags",
      Icon: TagsIcon,
      hidden: !can("tags"),
    },
    {
      type: "child",
      title: "存放位置",
      to: "/locations",
      Icon: MapPinIcon,
      hidden: !can("locations"),
    },
    {
      type: "child",
      title: "盘点",
      to: "/audits",
      Icon: ClipboardCheckIcon,
      hidden: !can("audits"),
    },
    {
      type: "parent",
      title: "预约",
      Icon: CalendarRangeIcon,
      disabled: bookingDisabled,
      children: [
        {
          title: "预约管理",
          to: withListFilters("/bookings"),
          disabled: bookingDisabled,
          // Requests waiting for this viewer's decision; the layout loader
          // sends 0 for everyone who cannot approve.
          badge: {
            show: (pendingApprovalCount || 0) > 0,
            count: pendingApprovalCount || 0,
          },
        },
        {
          title: "预约日历",
          to: "/calendar",
          disabled: bookingDisabled,
        },
      ],
    },
    {
      type: "child",
      title: "提醒",
      Icon: AlarmClockIcon,
      hidden: !can("reminders"),
      to: "/reminders",
    },
    {
      type: "child",
      title: "统计报表",
      Icon: FileBarChartIcon,
      hidden: !can("reports"),
      to: "/reports",
    },
    {
      type: "label",
      title: "组织",
      hidden: !(showTeam || showWorkspaceSettings),
    },
    {
      type: "parent",
      title: "团队成员",
      Icon: UsersRoundIcon,
      hidden: !showTeam,
      children: [
        {
          title: "用户",
          to: "/settings/team/users",
          disabled: teamInviteDisabled,
          hidden: !teamTabsAnyWorkspace.includes("users"),
        },
        {
          title: "待接受邀请",
          to: "/settings/team/invites",
          disabled: teamInviteDisabled,
          hidden: !teamTabsAnyWorkspace.includes("invites"),
        },
        {
          title: "非注册成员",
          to: "/settings/team/nrm",
          hidden: !teamTabsAnyWorkspace.includes("nrm"),
        },
      ],
    },
    {
      type: "parent",
      title: "工作空间设置",
      Icon: SettingsIcon,
      hidden: !showWorkspaceSettings,
      children: [
        {
          title: "常规",
          to: "/settings/general",
          hidden: !settingsTabs.includes("general"),
        },
        {
          title: "预约",
          to: "/settings/bookings",
          // Team-workspace only: the tab list already drops it in a personal one.
          hidden: !settingsTabs.includes("bookings"),
        },
        {
          title: "自定义字段",
          to: "/settings/custom-fields",
          hidden: !settingsTabs.includes("custom-fields"),
        },
        {
          title: "设备型号",
          to: "/settings/asset-models",
          hidden: !settingsTabs.includes("asset-models"),
        },
      ],
    },
  ];

  const bottomMenuItems: NavItem[] = [
    {
      type: "child",
      title: "设备标签",
      to: `https://store.shelf.nu/?ref=shelf_webapp_sidebar`,
      Icon: QrCodeIcon,
      target: "_blank",
    },
    {
      type: "child",
      title: "扫码借还",
      to: "/scanner",
      Icon: ScanBarcodeIcon,
    },
    {
      type: "button",
      title: "更新",
      Icon: BellIcon,
      badge: {
        show: (unreadUpdatesCount || 0) > 0,
        variant: "unread" as const,
      },
      onClick: () => {
        // This will be handled by the sidebar component with popover
      },
    },
    {
      type: "button",
      title: "问题与反馈",
      Icon: MessageCircleIcon,
      onClick: () => {
        // Handled by FeedbackNavItem in sidebar-nav.tsx
      },
    },
  ];

  return {
    topMenuItems: removeHiddenNavItems(topMenuItems),
    bottomMenuItems: removeHiddenNavItems(bottomMenuItems),
  };
}

function removeHiddenNavItems(navItems: NavItem[]) {
  return navItems
    .filter((item) => !item.hidden)
    .map((item) => {
      if (item.type === "parent") {
        return {
          ...item,
          children: item.children.filter((child) => !child.hidden),
        };
      }

      return item;
    });
}
