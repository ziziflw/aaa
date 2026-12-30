import type { ColumnDef } from "@tanstack/react-table";
import { Plus } from "lucide-react";
import { data, Link, useLoaderData } from "react-router";
import type {
  ActionFunctionArgs,
  LinksFunction,
  LoaderFunctionArgs,
  MetaFunction,
  ShouldRevalidateFunctionArgs,
} from "react-router";
import { z } from "zod";
import { assetsEmptyStateContent } from "~/components/assets/assets-index/assets-empty-state";
import { AssetsList } from "~/components/assets/assets-index/assets-list";
import { BulkDeleteAssetsSchema } from "~/components/assets/bulk-delete-dialog";
import { ImportButton } from "~/components/assets/import-button";
import { NewAssetDropdown } from "~/components/assets/new-asset-dropdown";
import Header from "~/components/layout/header";
import { DataTable } from "~/components/pineapple/data-table/data-table";
import { DataTableColumnHeader } from "~/components/pineapple/data-table/data-table-column-header";
import {
  ASSET_STATUS_LABELS,
  EmptyState,
  PageHeader,
  Pagination,
  SearchForm,
  StatusPill,
} from "~/components/pineapple/page-ui";
import { DateS } from "~/components/shared/date";
import { Button } from "~/components/ui/button";
import When from "~/components/when/when";
import { db } from "~/database/db.server";

import { useSearchParams } from "~/hooks/search-params";
import { useAssetIndexViewState } from "~/hooks/use-asset-index-view-state";
import { useCanViewArchivedAssets } from "~/hooks/use-can-view-archived-assets";
import { useOrganizationRoles } from "~/hooks/use-organization-roles";
import {
  advancedModeLoader,
  simpleModeLoader,
} from "~/modules/asset/data.server";
import { lastAuditDateAccessFor } from "~/modules/asset/last-audit-date-access.server";
import { resolveBookableListScope } from "~/modules/asset/list-scope.server";
import { bulkDeleteAssets } from "~/modules/asset/service.server";
import { CurrentSearchParamsSchema } from "~/modules/asset/utils.server";
import {
  CreatePresetFormSchema,
  RenamePresetFormSchema,
  DeletePresetFormSchema,
} from "~/modules/asset-filter-presets/schemas";
import {
  createPreset,
  deletePreset,
  togglePresetStar,
  listPresetsForUser,
  renamePreset,
} from "~/modules/asset-filter-presets/service.server";
import {
  changeMode,
  getAssetIndexSettings,
} from "~/modules/asset-index-settings/service.server";
import assetCss from "~/styles/assets.css?url";
import calendarStyles from "~/styles/layout/calendar.css?url";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { checkExhaustiveSwitch } from "~/utils/check-exhaustive-switch";
import { getClientHint } from "~/utils/client-hints";
import { resolveUserFormatPrefsById } from "~/utils/date-format.server";

import { sendNotification } from "~/utils/emitter/send-notification.server";
import { ShelfError, makeShelfError } from "~/utils/error";
import { payload, error, parseData } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { userHasPermission } from "~/utils/permissions/permission.validator.client";
import { requirePermission } from "~/utils/roles.server";

export type AssetIndexLoaderData = typeof loader;

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: assetCss },
  { rel: "stylesheet", href: calendarStyles },
];

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;
  try {
    /** Validate permissions and fetch user */
    const [
      {
        organizationId,
        organizations,
        currentOrganization,
        role,
        canUseBarcodes,
        access,
      },
      user,
    ] = await Promise.all([
      requirePermission({
        userId,
        request,
        entity: PermissionEntity.asset,
        action: PermissionAction.read,
      }),
      db.user
        .findUniqueOrThrow({
          where: {
            id: userId,
          },
          select: {
            firstName: true,
            displayName: true,
          },
        })
        .catch((cause) => {
          throw new ShelfError({
            cause,
            message:
              "We can't find your user data. Please try again or contact support.",
            additionalData: { userId },
            label: "Assets",
          });
        }),
    ]);

    const settings = await getAssetIndexSettings({
      userId,
      organizationId,
      canUseBarcodes,
      role,
    });
    const mode = settings.mode;

    /** The advanced index is a per-role capability; switch back if the role lacks it. */
    if (mode === "ADVANCED" && !access.policy.ui.advancedAssetIndex) {
      await changeMode({
        userId,
        organizationId,
        mode: "SIMPLE",
      });
      throw new ShelfError({
        cause: null,
        title: "Not allowed",
        message:
          "You don't have permission to access the advanced mode. We will automatically switch you back to 'simple' mode. Please reload the page.",
        label: "Assets",
        status: 403,
        shouldBeCaptured: false,
      });
    }

    return mode === "SIMPLE"
      ? await simpleModeLoader({
          request,
          userId,
          organizationId,
          organizations,
          role,
          currentOrganization,
          user,
          settings,
          canSeeAllCustody: access.custody.seeAll,
          access,
        })
      : await advancedModeLoader({
          request,
          userId,
          organizationId,
          organizations,
          role,
          currentOrganization,
          user,
          settings,
          canSeeAllCustody: access.custody.seeAll,
          access,
        });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export async function action({ context, request }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const formData = await request.formData();

    const IntentSchema = z.enum([
      "bulk-delete",
      "create-preset",
      "rename-preset",
      "delete-preset",
      "toggle-star-preset",
    ]);

    const { intent } = parseData(formData, z.object({ intent: IntentSchema }));

    const intent2ActionMap: Record<
      z.infer<typeof IntentSchema>,
      PermissionAction
    > = {
      "bulk-delete": PermissionAction.delete,
      "create-preset": PermissionAction.read,
      "rename-preset": PermissionAction.read,
      "delete-preset": PermissionAction.read,
      "toggle-star-preset": PermissionAction.read,
    };

    const {
      organizationId,
      canUseBarcodes,
      role,
      access,
      currentOrganization,
    } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.asset,
      action: intent2ActionMap[intent],
    });

    // Fetch asset index settings to determine mode
    const settings = await getAssetIndexSettings({
      userId,
      organizationId,
      canUseBarcodes,
      role,
    });

    switch (intent) {
      case "bulk-delete": {
        const { assetIds, confirmation, currentSearchParams } = parseData(
          formData,
          BulkDeleteAssetsSchema.and(CurrentSearchParamsSchema)
        );

        // Acting user's timezone: when "select all" is active the deletion set
        // is resolved from the current date filters, which must truncate the
        // day in the user's tz (avoids an off-by-one for non-UTC users).
        const { timeZone } = await resolveUserFormatPrefsById(
          userId,
          getClientHint(request)
        );

        await bulkDeleteAssets({
          assetIds,
          organizationId,
          userId,
          currentSearchParams,
          settings,
          lastAuditDateAccess: lastAuditDateAccessFor(
            access,
            currentOrganization
          ),
          bookableScope: resolveBookableListScope({ access, userId }),
          confirmation,
          timeZone,
        });

        sendNotification({
          title: "设备已删除",
          message: "设备已成功删除。",
          icon: { name: "success", variant: "success" },
          senderId: authSession.userId,
        });

        return payload({ success: true });
      }

      case "create-preset": {
        const { name, query } = parseData(formData, CreatePresetFormSchema);

        await createPreset({
          organizationId,
          ownerId: userId,
          name,
          query,
        });

        const savedFilterPresets = await listPresetsForUser({
          organizationId,
          ownerId: userId,
        });

        return payload({ savedFilterPresets });
      }

      case "rename-preset": {
        const { presetId, name } = parseData(formData, RenamePresetFormSchema);

        await renamePreset({
          id: presetId,
          organizationId,
          ownerId: userId,
          name,
        });

        const savedFilterPresets = await listPresetsForUser({
          organizationId,
          ownerId: userId,
        });

        return payload({ savedFilterPresets });
      }

      case "delete-preset": {
        const { presetId } = parseData(formData, DeletePresetFormSchema);

        await deletePreset({
          id: presetId,
          organizationId,
          ownerId: userId,
        });

        const savedFilterPresets = await listPresetsForUser({
          organizationId,
          ownerId: userId,
        });

        return payload({ savedFilterPresets });
      }

      case "toggle-star-preset": {
        const { presetId, starred } = parseData(
          formData,
          z.object({
            presetId: z.string().min(1),
            starred: z.string().transform((val) => val === "true"),
          })
        );

        await togglePresetStar({
          id: presetId,
          starred,
          organizationId,
          ownerId: userId,
        });

        const savedFilterPresets = await listPresetsForUser({
          organizationId,
          ownerId: userId,
        });

        return payload({ savedFilterPresets });
      }

      default: {
        checkExhaustiveSwitch(intent);
        return payload(null);
      }
    }
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}

export function shouldRevalidate({
  actionResult,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  /**
   * If we are toggling the sidebar, no need to revalidate this loader.
   * Revalidation happens in _layout
   */
  if (actionResult?.isTogglingSidebar) {
    return false;
  }

  return defaultShouldRevalidate;
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: appendToMetaTitle(data?.header.title) },
];

/** The asset index's empty-state content for the current view. */
function useAssetsEmptyState(canImportAssets: boolean) {
  const [searchParams] = useSearchParams();
  return assetsEmptyStateContent({
    archivedView: searchParams.get("archived"),
    canImportAssets,
  });
}

type AssetRow = {
  id: string;
  title: string;
  status: string;
  type?: string | null;
  quantity?: number | null;
  sequentialId?: string | null;
  category?: { id: string; name: string } | null;
  createdAt?: string | Date;
};

const columns: ColumnDef<AssetRow>[] = [
  {
    accessorKey: "title",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="设备" />
    ),
    cell: ({ row }) => {
      const asset = row.original;
      return (
        <div>
          <Link
            to={`/assets/${asset.id}`}
            className="font-medium text-gray-900 hover:text-primary"
          >
            {asset.title}
          </Link>
          <p className="text-xs text-muted-foreground">
            {asset.sequentialId || "—"}
          </p>
        </div>
      );
    },
  },
  {
    id: "category",
    header: "分类",
    cell: ({ row }) => (
      <span className="text-muted-foreground">
        {row.original.category?.name ?? "未分类"}
      </span>
    ),
  },
  {
    id: "quantity",
    header: "数量",
    cell: ({ row }) =>
      row.original.type === "QUANTITY_TRACKED"
        ? `${row.original.quantity ?? 0} 件`
        : "单件",
  },
  {
    accessorKey: "status",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="状态" />
    ),
    cell: ({ row }) => {
      const st = ASSET_STATUS_LABELS[row.original.status] ?? {
        label: row.original.status,
        tone: "neutral" as const,
      };
      return <StatusPill tone={st.tone}>{st.label}</StatusPill>;
    },
  },
  {
    id: "createdAt",
    header: "登记时间",
    cell: ({ row }) => (
      <span className="text-muted-foreground">
        <DateS date={row.original.createdAt ?? null} />
      </span>
    ),
  },
  {
    id: "actions",
    header: () => <div className="text-right">操作</div>,
    cell: ({ row }) => (
      <div className="text-right">
        <Button type="button" asChild variant="ghost" size="sm">
          <Link to={`/assets/${row.original.id}`}>详情</Link>
        </Button>
      </div>
    ),
  },
];

export default function AssetIndexPage() {
  const data = useLoaderData<typeof loader>() as unknown as {
    items: Array<{
      id: string;
      title: string;
      status: string;
      type?: string | null;
      quantity?: number | null;
      sequentialId?: string | null;
      category?: { id: string; name: string } | null;
      createdAt?: string | Date;
    }>;
    page: number;
    totalPages: number;
    totalItems: number;
    search: string;
    hasActiveFilters: boolean;
  };
  const [params, setParams] = useSearchParams();
  const roles = useOrganizationRoles();
  const canCreateAsset = userHasPermission({
    roles,
    entity: PermissionEntity.asset,
    action: PermissionAction.create,
  });
  const status = params.get("status") ?? "";
  const searchTerm = data.search?.trim() ?? "";
  const hasSearch = searchTerm.length > 0;
  const hasActiveFilters = Boolean(data.hasActiveFilters);
  const clearSearchParams = new URLSearchParams(params);
  clearSearchParams.delete("s");
  clearSearchParams.delete("page");
  const clearSearchQuery = clearSearchParams.toString();
  const clearSearchHref = clearSearchQuery
    ? `/assets?${clearSearchQuery}`
    : "/assets";
  const tabs = [
    { label: "全部设备", value: "" },
    { label: "可借出", value: "AVAILABLE" },
    { label: "已借出", value: "CHECKED_OUT" },
    { label: "保管中", value: "IN_CUSTODY" },
  ];

  function selectStatus(value: string) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set("status", value);
      else next.delete("status");
      next.delete("page");
      return next;
    });
  }

  return (
    <div>
      <PageHeader
        title="设备列表"
        description="查看、搜索并管理当前工作空间的全部设备。"
        actions={canCreateAsset ? (
          <Button type="button" asChild>
            <Link to="/assets/new">
              <Plus className="mr-1.5 size-4" />
              新增设备
            </Link>
          </Button>
        ) : undefined}
      />

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <SearchForm
          placeholder="搜索设备名称、编号…"
          defaultValue={data.search}
        />
        <div className="flex flex-wrap gap-1 rounded-lg border bg-white p-1">
          {tabs.map((tab) => {
            const active = status === tab.value;
            return (
              <button
                key={tab.value || "all"}
                type="button"
                onClick={() => selectStatus(tab.value)}
                aria-pressed={active}
                className={
                  active
                    ? "rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white"
                    : "rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-gray-50"
                }
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border bg-white">
        {data.items.length > 0 ? (
          <DataTable
            columns={columns}
            data={data.items}
            showPagination={false}
          />
        ) : hasSearch ? (
          <EmptyState
            title="没有找到匹配的设备"
            description={`没有找到与“${searchTerm}”匹配的设备，请检查关键词或调整筛选条件后重试。`}
            actionHref={clearSearchHref}
            actionLabel="清除搜索"
          />
        ) : hasActiveFilters ? (
          <EmptyState
            title="当前筛选条件下没有设备"
            description="请调整筛选条件后再试。"
          />
        ) : (
          <EmptyState
            title="还没有设备"
            description={
              canCreateAsset
                ? "登记第一台设备后，就可以创建预约、借出和归还记录。"
                : "当前工作空间还没有设备，请联系管理员登记设备。"
            }
            actionHref={canCreateAsset ? "/assets/new" : undefined}
            actionLabel={canCreateAsset ? "登记第一台设备" : undefined}
          />
        )}
        <Pagination
          page={data.page}
          totalPages={data.totalPages}
          totalItems={data.totalItems}
          basePath="/assets"
        />
      </div>
    </div>
  );
}
