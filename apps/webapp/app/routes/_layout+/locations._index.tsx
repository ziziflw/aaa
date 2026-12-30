import { useMemo } from "react";
import type { Prisma } from "@prisma/client";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus } from "lucide-react";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, useLoaderData, useSearchParams } from "react-router";
import { Link } from "react-router";
import ImageWithPreview from "~/components/image-with-preview/image-with-preview";

import Header from "~/components/layout/header";
import type { HeaderData } from "~/components/layout/header/types";
import { List } from "~/components/list";
import { ListContentWrapper } from "~/components/list/content-wrapper";
import { CountLink } from "~/components/list/count-link";
import { Filters } from "~/components/list/filters";
import { SortBy } from "~/components/list/filters/sort-by";
import BulkActionsDropdown from "~/components/location/bulk-actions-dropdown";
import { LocationBadge } from "~/components/location/location-badge";
import { LocationDescriptionColumn } from "~/components/location/location-description-column";
import LocationQuickActions from "~/components/location/location-quick-actions";
import { DataTable } from "~/components/pineapple/data-table/data-table";
import { DataTableColumnHeader } from "~/components/pineapple/data-table/data-table-column-header";
import {
  EmptyState,
  PageHeader,
  Pagination,
  SearchForm,
} from "~/components/pineapple/page-ui";
import { Button } from "~/components/shared/button";
import { Td, Th } from "~/components/table";
import { Button as UiButton } from "~/components/ui/button";
import {
  type ListContextLinkState,
  useListContextLinkState,
} from "~/hooks/use-list-context";
import { useOrganizationRoles } from "~/hooks/use-organization-roles";
import { LIST_DETAIL_PATH } from "~/modules/list-navigation/list-context";
import type { LOCATION_LIST_INCLUDE } from "~/modules/location/service.server";
import { getLocations } from "~/modules/location/service.server";
import { LOCATION_SORTING_OPTIONS } from "~/modules/location/utils";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import {
  setCookie,
  updateCookieWithPerPage,
  userPrefs,
} from "~/utils/cookies.server";
import { makeShelfError } from "~/utils/error";
import { computeHasActiveFilters } from "~/utils/filter-params";
import { payload, error, getCurrentSearchParams } from "~/utils/http.server";
import { getParamsValues } from "~/utils/list";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { userHasPermission } from "~/utils/permissions/permission.validator.client";
import { requirePermission } from "~/utils/roles.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId } = await requirePermission({
      userId: authSession.userId,
      request,
      entity: PermissionEntity.location,
      action: PermissionAction.read,
    });
    const searchParams = getCurrentSearchParams(request);
    const { page, perPageParam, search, orderBy, orderDirection } =
      getParamsValues(searchParams);
    const hasActiveFilters = computeHasActiveFilters(searchParams);
    const cookie = await updateCookieWithPerPage(request, perPageParam);
    const { perPage } = cookie;

    const { locations, totalLocations } = await getLocations({
      organizationId,
      page,
      perPage,
      search,
      orderBy,
      orderDirection,
    });
    const totalPages = Math.ceil(totalLocations / perPage);

    const header: HeaderData = {
      title: "Locations",
    };
    const modelName = {
      singular: "位置",
      plural: "位置",
    };

    return data(
      payload({
        header,
        items: locations,
        search,
        page,
        totalItems: totalLocations,
        totalPages,
        perPage,
        modelName,
        hasActiveFilters,
      }),
      {
        headers: [setCookie(await userPrefs.serialize(cookie))],
      }
    );
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.header.title) : "" },
];

type LocationRow = {
  id: string;
  name: string;
  address?: string | null;
  description?: string | null;
  parent?: { name: string } | null;
  _count?: { children: number; assetLocations: number; kits: number };
};

const columns: ColumnDef<LocationRow>[] = [
  {
    accessorKey: "name",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="位置" />
    ),
    cell: ({ row }) => (
      <div>
        <Link
          to={`/locations/${row.original.id}`}
          className="font-medium text-gray-900 hover:text-primary"
        >
          {row.original.name}
        </Link>
        <p className="max-w-xs truncate text-xs text-muted-foreground">
          {row.original.address || row.original.description || "未填写地址"}
        </p>
      </div>
    ),
  },
  {
    id: "parent",
    header: "上级位置",
    cell: ({ row }) => (
      <span className="text-muted-foreground">
        {row.original.parent?.name ?? "无"}
      </span>
    ),
  },
  {
    id: "children",
    header: "子位置",
    cell: ({ row }) => row.original._count?.children ?? 0,
  },
  {
    id: "assets",
    header: "设备",
    cell: ({ row }) => row.original._count?.assetLocations ?? 0,
  },
  {
    id: "kits",
    header: "套件",
    cell: ({ row }) => row.original._count?.kits ?? 0,
  },
  {
    id: "actions",
    header: () => <div className="text-right">操作</div>,
    cell: ({ row }) => (
      <div className="text-right">
        <UiButton type="button" asChild variant="ghost" size="sm">
          <Link to={`/locations/${row.original.id}/edit`}>编辑</Link>
        </UiButton>
      </div>
    ),
  },
];

export default function LocationsIndexPage() {
  const { items, page, totalPages, totalItems, search, hasActiveFilters } =
    useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const searchTerm = search?.trim() ?? "";
  const hasSearch = searchTerm.length > 0;
  const clearSearchParams = new URLSearchParams(params);
  clearSearchParams.delete("s");
  clearSearchParams.delete("page");
  const clearSearchQuery = clearSearchParams.toString();
  const clearSearchHref = clearSearchQuery
    ? `/locations?${clearSearchQuery}`
    : "/locations";

  return (
    <div>
      <PageHeader
        title="存放位置"
        description="按楼栋、房间或货架组织设备存放位置。"
        actions={
          <UiButton type="button" asChild>
            <Link to="/locations/new">
              <Plus className="mr-1.5 size-4" />
              新增位置
            </Link>
          </UiButton>
        }
      />

      <div className="mb-4">
        <SearchForm
          placeholder="搜索位置名称或地址"
          defaultValue={search ?? ""}
        />
      </div>

      <div className="overflow-hidden rounded-xl border bg-white">
        {items.length > 0 ? (
          <DataTable columns={columns} data={items} showPagination={false} />
        ) : hasSearch ? (
          <EmptyState
            title="没有找到匹配的存放位置"
            description={`没有找到与“${searchTerm}”匹配的存放位置，请检查关键词后重试。`}
            actionHref={clearSearchHref}
            actionLabel="清除搜索"
          />
        ) : hasActiveFilters ? (
          <EmptyState
            title="当前筛选条件下没有存放位置"
            description="请调整筛选条件后再试。"
          />
        ) : (
          <EmptyState
            title="还没有存放位置"
            description="创建位置后，可以把设备登记到具体房间或货架，方便查找和盘点。"
            actionHref="/locations/new"
            actionLabel="创建第一个位置"
          />
        )}
        <Pagination
          page={page}
          totalPages={totalPages}
          totalItems={totalItems}
          basePath="/locations"
        />
      </div>
    </div>
  );
}
