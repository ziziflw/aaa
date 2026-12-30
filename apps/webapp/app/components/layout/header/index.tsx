import type { ReactNode } from "react";
import { useLoaderData } from "react-router";
import Heading from "~/components/shared/heading";
import SubHeading from "~/components/shared/sub-heading";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";
import { tw } from "~/utils/tw";
import { Breadcrumbs } from "../breadcrumbs";
import { CommandPaletteButton } from "../command-palette";
import type { HeaderData } from "./types";

type SlotKeys = "left-of-title" | "right-of-title" | "append-to-title";

/** 旧页面标题的中文映射；未命中的动态标题保持原样。 */
const TITLE_MAP: Record<string, string> = {
  Home: "总览",
  Assets: "设备列表",
  "New asset": "新增设备",
  Bookings: "预约管理",
  "New booking": "新建预约",
  Categories: "设备分类",
  "New category": "新建设备分类",
  Locations: "存放位置",
  "New location": "新增存放位置",
  Team: "团队成员",
  Users: "成员列表",
  Invites: "邀请记录",
  Settings: "设置",
  Calendar: "预约日历",
  Reports: "统计报表",
  Reminders: "提醒",
  Audits: "盘点",
  Kits: "设备套件",
  Tags: "标签",
  Updates: "公告",
  Scanner: "扫码",
  "Asset labels": "资产标签",
  "Account Details": "账户设置",
  "New workspace": "新建工作空间",
  "Workspace settings": "工作空间设置",
};

function translateTitle(title: string) {
  return TITLE_MAP[title] ?? title;
}

export default function Header({
  title = null,
  children,
  subHeading,
  preHeading,
  hidePageDescription = false,
  hideBreadcrumbs = false,
  classNames,
  slots,
}: {
  /** Pass a title to replace the default route title set in the loader
   * This is very useful for interactive adjustments of the title
   */
  title?: string | ReactNode | null;
  children?: ReactNode;
  subHeading?: ReactNode;
  preHeading?: ReactNode;
  hidePageDescription?: boolean;
  hideBreadcrumbs?: boolean;
  classNames?: string;
  slots?: {
    [key in SlotKeys]?: ReactNode;
  };
}) {
  const data = useLoaderData<{ header?: HeaderData }>();
  const header = data?.header;

  return header ? (
    <header className={tw("bg-white", classNames)}>
      {children ? (
        <div className="flex w-full items-center justify-end gap-3 border-b border-gray-100 px-1 py-2">
          <div className="header-buttons flex flex-wrap items-center gap-2">
            {children}
          </div>
        </div>
      ) : null}
      {!hidePageDescription && title ? (
        <div className="relative flex items-center px-1 py-3">
          {slots?.["left-of-title"] ? (
            <div className="relative">{slots["left-of-title"]}</div>
          ) : null}
          <div>
            {preHeading ? (
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
                {preHeading}
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <Heading as="h2" className="break-all text-xl font-semibold">
                {title}
              </Heading>
              {slots?.["append-to-title"] || null}
            </div>
            {SHOW_DESCRIPTIVE_TEXT && subHeading ? (
              <SubHeading>{subHeading}</SubHeading>
            ) : null}
          </div>
          {slots?.["right-of-title"] || null}
        </div>
      ) : null}
    </header>
  ) : null;
}
