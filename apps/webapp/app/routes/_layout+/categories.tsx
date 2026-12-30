import type { ColumnDef } from "@tanstack/react-table";
import { Plus } from "lucide-react";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import {
  data,
  Link,
  Outlet,
  useLoaderData,
  useSearchParams,
} from "react-router";
import { z } from "zod";
import { ErrorContent } from "~/components/errors";
import type { HeaderData } from "~/components/layout/header/types";
import { DataTable } from "~/components/pineapple/data-table/data-table";
import { DataTableColumnHeader } from "~/components/pineapple/data-table/data-table-column-header";
import {
  EmptyState,
  PageHeader,
  Pagination,
  SearchForm,
} from "~/components/pineapple/page-ui";
import { Button } from "~/components/ui/button";
import { getAssetIndexModeForUser } from "~/modules/asset-index-settings/service.server";
import {
  assertCategoryDeleteConfirmed,
  deleteCategory,
  getCategories,
} from "~/modules/category/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import {
  setCookie,
  updateCookieWithPerPage,
  userPrefs,
} from "~/utils/cookies.server";
import { DeleteConfirmationSchema } from "~/utils/delete-confirmation";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import { makeShelfError } from "~/utils/error";
import { computeHasActiveFilters } from "~/utils/filter-params";
import {
  payload,
  error,
  getCurrentSearchParams,
  parseData,
} from "~/utils/http.server";
import { getParamsValues } from "~/utils/list";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, access } = await requirePermission({
      userId: authSession.userId,
      request,
      entity: PermissionEntity.category,
      action: PermissionAction.read,
    });

    const searchParams = getCurrentSearchParams(request);
    const { page, perPageParam, search } = getParamsValues(searchParams);
    const hasActiveFilters = computeHasActiveFilters(searchParams);
    const cookie = await updateCookieWithPerPage(request, perPageParam);
    const { perPage } = cookie;

    const [{ categories, totalCategories }, assetIndexMode] = await Promise.all(
      [
        getCategories({
          organizationId,
          page,
          perPage,
          search,
        }),
        // Decides the filter grammar of each row's link into the asset index
        getAssetIndexModeForUser({
          userId,
          organizationId,
          ui: access.policy.ui,
        }),
      ]
    );
    const totalPages = Math.ceil(totalCategories / perPage);

    const header: HeaderData = {
      title: "Categories",
    };
    const modelName = {
      singular: "分类",
      plural: "分类",
    };

    return data(
      payload({
        header,
        items: categories,
        search,
        page,
        totalItems: totalCategories,
        totalPages,
        perPage,
        modelName,
        hasActiveFilters,
        assetIndexMode,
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

export async function action({ context, request }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId } = await requirePermission({
      userId: authSession.userId,
      request,
      entity: PermissionEntity.category,
      action: PermissionAction.delete,
    });

    const { id, confirmation } = parseData(
      await request.formData(),
      z
        .object({
          id: z.string(),
        })
        .merge(DeleteConfirmationSchema),
      {
        additionalData: { userId },
      }
    );

    // A category in use needs its name typed, as the dialog asks; an unused
    // one deletes with one click.
    await assertCategoryDeleteConfirmed({ id, organizationId, confirmation });

    await deleteCategory({ id, organizationId });

    sendNotification({
      title: "分类已删除",
      message: "分类已成功删除。",
      icon: { name: "trash", variant: "error" },
      senderId: userId,
    });

    return payload({ success: true });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}

export const handle = {
  breadcrumb: () => <Link to="/categories">Categories</Link>,
};
export const ErrorBoundary = () => <ErrorContent />;

type CategoryRow = {
  id: string;
  name: string;
  description?: string | null;
  color?: string | null;
  _count: { assets: number };
};

const columns: ColumnDef<CategoryRow>[] = [
  {
    accessorKey: "name",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="分类名称" />
    ),
    cell: ({ row }) => (
      <span className="flex items-center gap-2 font-medium text-gray-900">
        <span
          className="size-2.5 rounded-full"
          style={{ backgroundColor: row.original.color ?? "#EF6820" }}
        />
        {row.original.name}
      </span>
    ),
  },
  {
    id: "description",
    header: "描述",
    cell: ({ row }) => (
      <span className="block max-w-md truncate text-muted-foreground">
        {row.original.description || "无描述"}
      </span>
    ),
  },
  {
    id: "assets",
    header: "设备数",
    cell: ({ row }) => (
      <Link
        to={`/assets?category=${row.original.id}`}
        className="font-medium text-primary hover:underline"
      >
        {row.original._count.assets}
      </Link>
    ),
  },
  {
    id: "actions",
    header: () => <div className="text-right">操作</div>,
    cell: ({ row }) => (
      <div className="text-right">
        <Button type="button" asChild variant="ghost" size="sm">
          <Link to={`/categories/${row.original.id}/edit`}>编辑</Link>
        </Button>
      </div>
    ),
  },
];

export default function CategoriesPage() {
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
    ? `/categories?${clearSearchQuery}`
    : "/categories";

  return (
    <div>
      <PageHeader
        title="设备分类"
        description="用分类组织设备，便于筛选与统计。"
        actions={
          <Button type="button" asChild>
            <Link to="/categories/new">
              <Plus className="mr-1.5 size-4" />
              新建设备分类
            </Link>
          </Button>
        }
      />

      <div className="mb-4">
        <SearchForm
          placeholder="搜索分类名称或描述"
          defaultValue={search ?? ""}
        />
      </div>

      <div className="overflow-hidden rounded-xl border bg-white">
        {items.length > 0 ? (
          <DataTable columns={columns} data={items} showPagination={false} />
        ) : hasSearch ? (
          <EmptyState
            title="没有找到匹配的设备分类"
            description={`没有找到与“${searchTerm}”匹配的设备分类，请检查关键词后重试。`}
            actionHref={clearSearchHref}
            actionLabel="清除搜索"
          />
        ) : hasActiveFilters ? (
          <EmptyState
            title="当前筛选条件下没有设备分类"
            description="请调整筛选条件后再试。"
          />
        ) : (
          <EmptyState
            title="还没有设备分类"
            description="分类能帮助团队按类型管理设备。先创建一个分类，再登记设备。"
            actionHref="/categories/new"
            actionLabel="创建第一个分类"
          />
        )}
        <Pagination
          page={page}
          totalPages={totalPages}
          totalItems={totalItems}
          basePath="/categories"
        />
      </div>
      <Outlet />
    </div>
  );
}
