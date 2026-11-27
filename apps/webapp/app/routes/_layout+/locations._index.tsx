import { useMemo } from "react";
import type { Prisma } from "@prisma/client";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, useLoaderData } from "react-router";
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
import { Button } from "~/components/shared/button";
import { Td, Th } from "~/components/table";
import { Plus } from "lucide-react";
import { Link } from "react-router";
import {
  EmptyState,
  PageHeader,
  Pagination,
  SearchForm,
} from "~/components/pineapple/page-ui";
import { Button as UiButton } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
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
      singular: "location",
      plural: "locations",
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

export default function LocationsIndexPage() {
  const { items, page, totalPages, totalItems, search } = useLoaderData<
    typeof loader
  >();

  return (
    <div>
      <PageHeader
        title="存放位置"
        description="按楼栋、房间或货架组织设备存放位置。"
        actions={
          <UiButton asChild>
            <Link to="/locations/new">
              <Plus className="mr-1.5 size-4" />
              新增位置
            </Link>
          </UiButton>
        }
      />

      <div className="mb-4">
        <SearchForm placeholder="搜索位置名称或地址" defaultValue={search ?? ""} />
      </div>

      <div className="overflow-hidden rounded-xl border bg-white">
        {items.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>位置</TableHead>
                <TableHead>上级位置</TableHead>
                <TableHead>子位置</TableHead>
                <TableHead>设备</TableHead>
                <TableHead>套件</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <Link
                      to={`/locations/${item.id}`}
                      className="font-medium text-gray-900 hover:text-primary"
                    >
                      {item.name}
                    </Link>
                    <p className="max-w-xs truncate text-xs text-muted-foreground">
                      {item.address || item.description || "未填写地址"}
                    </p>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {item.parent?.name ?? "无"}
                  </TableCell>
                  <TableCell>{item._count?.children ?? 0}</TableCell>
                  <TableCell>{item._count?.assetLocations ?? 0}</TableCell>
                  <TableCell>{item._count?.kits ?? 0}</TableCell>
                  <TableCell className="text-right">
                    <UiButton asChild variant="ghost" size="sm">
                      <Link to={`/locations/${item.id}/edit`}>编辑</Link>
                    </UiButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
