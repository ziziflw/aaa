import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import { data, Link, Outlet, useLoaderData } from "react-router";
import { z } from "zod";
import { Plus } from "lucide-react";
import { ErrorContent } from "~/components/errors";
import type { HeaderData } from "~/components/layout/header/types";
import {
  EmptyState,
  PageHeader,
  Pagination,
  SearchForm,
} from "~/components/pineapple/page-ui";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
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
      singular: "category",
      plural: "categories",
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
      title: "Category deleted",
      message: "Your category has been deleted successfully",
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

export default function CategoriesPage() {
  const { items, page, totalPages, totalItems, search } = useLoaderData<
    typeof loader
  >();

  return (
    <div>
      <PageHeader
        title="设备分类"
        description="用分类组织设备，便于筛选与统计。"
        actions={
          <Button asChild>
            <Link to="/categories/new">
              <Plus className="mr-1.5 size-4" />
              新建设备分类
            </Link>
          </Button>
        }
      />

      <div className="mb-4">
        <SearchForm placeholder="搜索分类名称或描述" defaultValue={search ?? ""} />
      </div>

      <div className="overflow-hidden rounded-xl border bg-white">
        {items.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>分类名称</TableHead>
                <TableHead>描述</TableHead>
                <TableHead>设备数</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <span className="flex items-center gap-2 font-medium text-gray-900">
                      <span
                        className="size-2.5 rounded-full"
                        style={{ backgroundColor: item.color ?? "#EF6820" }}
                      />
                      {item.name}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-md truncate text-muted-foreground">
                    {item.description || "无描述"}
                  </TableCell>
                  <TableCell>
                    <Link
                      to={`/assets?category=${item.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {item._count.assets}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button asChild variant="ghost" size="sm">
                      <Link to={`/categories/${item.id}/edit`}>编辑</Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
