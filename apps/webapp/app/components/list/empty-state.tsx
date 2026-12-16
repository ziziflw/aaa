import type { ComponentProps, ReactNode } from "react";
import { useLoaderData, useLocation } from "react-router";

import { useSearchParams } from "~/hooks/search-params";
import { useCanViewArchivedAssets } from "~/hooks/use-can-view-archived-assets";
import type { SearchableIndexResponse } from "~/modules/types";
import { NON_FILTER_PARAMS } from "~/utils/filter-params";
import { tw } from "~/utils/tw";
import { Button } from "../shared/button";

export interface CustomEmptyState {
  className?: string;
  customContent?: {
    title: string;
    text: ReactNode;
    newButtonRoute?: string;
    newButtonContent?: string;
    buttonProps?: Partial<ComponentProps<typeof Button>>;
    /** An optional second link, shown after the main button. */
    secondaryButton?: { route: string; content: string };
  };
  modelName?: {
    singular: string;
    plural: string;
  };
}

/** Paths of the asset lists that offer the Active / Archived / All menu. */
const ARCHIVED_VIEW_LIST_PATH =
  /^\/(assets|kits\/[^/]+\/assets|locations\/[^/]+\/assets)\/?$/;

export const EmptyState = ({
  className,
  customContent,
  modelName,
}: CustomEmptyState) => {
  const {
    search,
    modelName: modelNameData,
    hasActiveFilters,
  } = useLoaderData<SearchableIndexResponse>();
  const [searchParams, setSearchParams] = useSearchParams();
  const singular = modelName?.singular || modelNameData.singular;
  const plural = modelName?.plural || modelNameData.plural;

  // When there's an active search OR filter, always show contextual "no results"
  // messaging — even if customContent is provided. customContent is only
  // used for the true zero-data state (nothing active, nothing in DB).
  const hasSearch = !!search;
  const isFiltered = hasSearch || !!hasActiveFilters;

  /**
   * "Did not match any assets in the database" can be untrue on a list that
   * hides archived assets: an archived asset IS in the database, just outside
   * the Active view. Say where it went instead.
   *
   * Limited to the lists that offer the Active / Archived / All menu (the asset
   * index, a kit's assets, a location's assets; pickers never offer archived
   * assets) and to the Active view, the only one that hides something.
   */
  const { pathname } = useLocation();
  const offersArchivedView = ARCHIVED_VIEW_LIST_PATH.test(pathname);
  const archivedParam = searchParams.get("archived");
  const viewHidesArchived =
    archivedParam !== "archived" && archivedParam !== "all";
  const searchMayBeHidingArchived =
    plural === "assets" && offersArchivedView && viewHidesArchived;
  /** The Archived view searches archived assets only, so it hides the rest. */
  const searchIsArchivedOnly =
    plural === "assets" && offersArchivedView && archivedParam === "archived";

  /**
   * Only members who may see archived assets get the view menu (see
   * `useCanViewArchivedAssets`),
   * so only they can be sent to it. Pointing BASE / SELF_SERVICE at a control
   * their role does not render would be worse than the original wording, so
   * they get the same fact plus the action actually open to them.
   */
  const canViewArchivedAssets = useCanViewArchivedAssets();

  /** 调用方传入的英文名词统一映射为中文，避免出现中英混排 */
  const nounMap: Record<string, string> = {
    assets: "设备",
    asset: "设备",
    kits: "套装",
    kit: "套装",
    bookings: "预约",
    booking: "预约",
    invites: "待处理邀请",
    invite: "待处理邀请",
    locations: "存放位置",
    location: "存放位置",
    audits: "盘点",
    audit: "盘点",
    tags: "标签",
    tag: "标签",
    categories: "分类",
    category: "分类",
    "team members": "团队成员",
    "team member": "团队成员",
  } as const;
  const zhPlural = nounMap[plural.toLowerCase()] ?? plural;
  const zhSingular = nounMap[singular.toLowerCase()] ?? singular;

  const filteredTexts = hasSearch
    ? {
        title: `找不到${zhPlural}`,
        // The server ignores `archived=` for members without the Archived
        // view, so only they are told about it.
        p:
          searchIsArchivedOnly && canViewArchivedAssets
            ? `没有已归档的${zhPlural}匹配“${search}”。未归档的${zhPlural}在此视图中已隐藏。请在列表标题的菜单中选择「未归档」或「全部」。`
            : !searchMayBeHidingArchived
            ? `没有找到与“${search}”匹配的${zhPlural}。`
            : canViewArchivedAssets
            ? `没有未归档的${zhPlural}匹配“${search}”。已归档的${zhPlural}在此视图中已隐藏。请在列表标题的菜单中选择「已归档」。`
            : `没有未归档的${zhPlural}匹配“${search}”。已归档的${zhPlural}对你不可见，请联系管理员确认。`,
      }
    : {
        title: `找不到${zhPlural}`,
        p: `没有${zhPlural}符合当前筛选条件，试试调整或清除筛选。`,
      };

  const zeroDataTexts = {
    title: `暂无${zhPlural}`,
    p: `还在等什么？现在就创建你的第一个${zhSingular}！`,
  };

  /** Determine which "clear" button to show */
  const clearButton = (() => {
    if (!isFiltered) return null;

    if (hasSearch && hasActiveFilters) {
      // Both search and filters active — single "Clear All" button
      return (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setSearchParams(() => new URLSearchParams());
          }}
        >
          清除全部
        </Button>
      );
    }

    if (hasSearch) {
      return (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setSearchParams((prev) => {
              const next = new URLSearchParams(prev);
              next.delete("s");
              return next;
            });
          }}
        >
          清除搜索
        </Button>
      );
    }

    // Only filters active
    return (
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setSearchParams((prev) => {
            const next = new URLSearchParams();
            prev.forEach((value, key) => {
              if (NON_FILTER_PARAMS.has(key)) {
                next.append(key, value);
              }
            });
            return next;
          });
        }}
      >
        清除筛选
      </Button>
    );
  })();

  return (
    <div
      className={tw(
        "flex h-full flex-col justify-center gap-[32px] px-4 py-[100px] text-center",
        className
      )}
    >
      <div className="flex flex-col items-center">
        <img
          src="/static/images/empty-state.svg"
          alt=""
          aria-hidden="true"
          className="h-auto w-[172px]"
        />
        {isFiltered ? (
          <div>
            <div className="text-text-lg font-semibold text-gray-900">
              {filteredTexts.title}
            </div>
            <p className="text-gray-600">{filteredTexts.p}</p>
          </div>
        ) : customContent ? (
          <div>
            <div className="text-text-lg font-semibold text-gray-900">
              {customContent.title}
            </div>
            <div className="text-gray-600">{customContent.text}</div>
          </div>
        ) : (
          <div>
            <div className="text-text-lg font-semibold text-gray-900">
              {zeroDataTexts.title}
            </div>
            <p className="text-gray-600">{zeroDataTexts.p}</p>
          </div>
        )}
      </div>
      <div className="flex flex-wrap justify-center gap-3">
        {isFiltered
          ? clearButton
          : customContent?.newButtonRoute && (
              <>
                <Button
                  to={customContent.newButtonRoute}
                  aria-label={`新建${zhSingular}`}
                  {...(customContent?.buttonProps || undefined)}
                >
                  {customContent?.newButtonContent
                    ? customContent.newButtonContent
                    : `新建${zhSingular}`}
                </Button>
                {customContent.secondaryButton ? (
                  <Button
                    to={customContent.secondaryButton.route}
                    variant="secondary"
                  >
                    {customContent.secondaryButton.content}
                  </Button>
                ) : null}
              </>
            )}
      </div>
    </div>
  );
};
